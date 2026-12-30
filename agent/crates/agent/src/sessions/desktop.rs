//! A desktop session (SPEC-DESKTOP): the screen of this machine's console
//! for one viewer. The `bmuster-desktop` crate does the work; this joins it
//! to the session socket.
//!
//! Threads: the pump (socket) and the desktop loop. The browser's text
//! frames go to the loop as they come; frames and control messages come
//! back through a small bounded channel, so a slow socket holds the loop
//! back instead of piling frames up (the loop's own pacing keeps it far
//! below that). The loop's last message is `ended` with the reason, which
//! the server reads as the session's last word.

use super::pump::{pump, Ended, Incoming as FromServer, Outgoing as ToServer};
use crate::socket::Socket;
use anyhow::{anyhow, bail, Context as _, Result};
use bmuster_desktop::control::{AgentMessage, ErrorCode};
use bmuster_desktop::session::{FiguresReport, FIGURES_EVERY};
use bmuster_desktop::{
    inbox, notice, Console, DesktopSession, EndReason, Mode, Outgoing, Platform, SessionEnd,
    SessionSlot,
};
use bmuster_protocol::checks::{SessionStats, STATS_EVERY_MS};
use bmuster_protocol::session::Consent;
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{self, SyncSender, TrySendError};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tungstenite::Message;

/// Frames waiting for the socket before the desktop loop waits too. The
/// pacing window (2–3 frames, each maybe several batches) fits well inside.
const OUTPUT_QUEUE: usize = 16;

/// How long a session that must end still waits for a socket that takes
/// nothing (a viewer who stopped reading), to say `ended`.
const LAST_WORD: Duration = Duration::from_millis(500);
/// How often a full output queue is tried again.
const FULL_RETRY: Duration = Duration::from_millis(2);

/// Hands `message` to the socket's queue, waiting while it is full. Fails
/// once the socket is gone, or when the session must end and the queue stays
/// full: held keys and the notice must not wait for the viewer.
fn hand_over(
    output: &SyncSender<ToServer>,
    message: ToServer,
    end: &SessionEnd,
) -> std::io::Result<()> {
    let gone = || std::io::Error::new(std::io::ErrorKind::BrokenPipe, "the socket is gone");
    let mut message = message;
    let mut ending_since = None;
    loop {
        match output.try_send(message) {
            Ok(()) => return Ok(()),
            Err(TrySendError::Disconnected(_)) => return Err(gone()),
            Err(TrySendError::Full(back)) => message = back,
        }
        if end.is_set() {
            let since = *ending_since.get_or_insert_with(Instant::now);
            if since.elapsed() >= LAST_WORD {
                return Err(gone());
            }
        }
        std::thread::sleep(FULL_RETRY);
    }
}

/// What the ticket asks for.
pub struct Request<'a> {
    pub permissions: &'a [String],
    pub consent: Consent,
    pub notice: bool,
}

/// A session that can start, or the machine is full.
pub enum Prepared {
    Ready(Box<Ready>),
    /// Already [`bmuster_desktop::session::MAX_SESSIONS`] desktop sessions.
    Busy,
}

pub struct Ready {
    session: DesktopSession,
    /// `Some` when the ticket asks for the notice bar: on this target, or
    /// with `None` on the screen a following session placed it on.
    notice: Option<Option<notice::Target>>,
    slot: SessionSlot,
}

/// Checks the ticket's terms and opens the screen. Errors are reported to
/// the console as `failed`.
pub fn prepare(
    request: &Request<'_>,
    open: impl FnOnce() -> Result<Console, String>,
) -> Result<Prepared> {
    if request.consent == Consent::Ask {
        // The server refuses these until the consent prompt exists; refuse
        // here too, so no screen is ever shown without the asked-for consent.
        bail!(
            "This session needs the person at the screen to allow it, and consent prompts are not built yet."
        );
    }
    let mode = Mode::from_permissions(request.permissions).map_err(|e| anyhow!(e))?;
    let Some(slot) = SessionSlot::try_acquire() else {
        return Ok(Prepared::Busy);
    };
    let now = Instant::now();
    let (session, notice_target) =
        match open().map_err(|e| anyhow!("Cannot open the screen: {e}"))? {
            Console::Fixed(Platform {
                capturer,
                make_input,
                notice_target,
            }) => (
                DesktopSession::new(mode, capturer, make_input, now)
                    .map_err(|e| anyhow!("Cannot control the screen: {e}"))?,
                Some(notice_target),
            ),
            // Opens what the screen shows now; waits with a reason when it
            // shows nothing BMuster can capture.
            Console::Following(watch) => (DesktopSession::following(mode, watch, now), None),
        };
    Ok(Prepared::Ready(Box::new(Ready {
        session,
        notice: request.notice.then_some(notice_target),
        slot,
    })))
}

/// Tells the browser the machine already has its most desktop sessions,
/// then ends the session with `too-many-sessions`.
pub fn refuse_busy(socket: &mut Socket) -> Result<Ended> {
    let messages = [
        AgentMessage::Error {
            code: ErrorCode::TooManySessions,
            message: format!(
                "This machine already has {} desktop sessions open.",
                bmuster_desktop::session::MAX_SESSIONS
            ),
        },
        AgentMessage::Ended {
            reason: EndReason::TooManySessions,
        },
    ];
    for message in messages {
        socket
            .send(Message::text(message.to_json()))
            .context("could not refuse the session")?;
    }
    let _ = socket.close(None);
    let _ = socket.flush();
    Ok(Ended::Finished)
}

/// Runs the session over `socket` until it ends from either side or `stop`.
pub fn run(
    socket: &mut Socket,
    ready: Ready,
    viewer: &str,
    stop: &Arc<AtomicBool>,
) -> Result<Ended> {
    let Ready {
        mut session,
        notice,
        slot,
    } = ready;
    // Windows: the display stays on while a control session runs
    // (SPEC-DESKTOP-WAKE); cleared on its own thread when this returns.
    #[cfg(windows)]
    let _display = display_on(session.mode());
    let (output, outgoing) = mpsc::sync_channel::<ToServer>(OUTPUT_QUEUE);
    let (to_session, incoming) = inbox();
    let end = session.end_order();
    let shown = notice.map(|target| notice::show(target.as_ref(), viewer, end.clone()));
    let timeline = crate::timeline::current();
    let worker = {
        let stop = Arc::clone(stop);
        let end = end.clone();
        std::thread::Builder::new()
            .name("desktop".into())
            .spawn(move || {
                let _entered = timeline.as_ref().map(crate::timeline::enter);
                let mut seen = Seen::default();
                let mut send = |message: Outgoing| {
                    if let Some(timeline) = &timeline {
                        seen.observe(timeline, &message);
                    }
                    let message = match message {
                        Outgoing::Binary(bytes) => ToServer::Bytes(bytes),
                        Outgoing::Text(text) => ToServer::Text(text),
                    };
                    hand_over(&output, message, &end)
                };
                let mut backend = String::new();
                let mut on_figures = |report: FiguresReport| {
                    let Some(timeline) = &timeline else {
                        return;
                    };
                    if report.backend != backend {
                        backend = report.backend.to_string();
                        timeline.step("backend", report.backend);
                    }
                    if report.figures.captures > 0 || report.interval >= FIGURES_EVERY {
                        crate::timeline::ship_stats(
                            &crate::logging::SHIP,
                            &stats_of(timeline.session_id(), &report),
                        );
                    }
                };
                let reason = bmuster_desktop::run(
                    &mut session,
                    &incoming,
                    &mut send,
                    &stop,
                    std::time::Duration::from_millis(STATS_EVERY_MS),
                    &mut on_figures,
                );
                // Off the bar and out of the count before the socket closes.
                drop(shown);
                drop(slot);
                reason
            })
            .context("could not start the desktop thread")?
    };

    let ended = pump(
        socket,
        &outgoing,
        stop,
        || true,
        |message| {
            if let FromServer::Text(text) = message {
                if to_session.send(text).is_err() && !end.is_set() {
                    log::warn!(
                        "Ending the desktop session for {viewer}: it sends more than the screen can take"
                    );
                    end.end(EndReason::Closed);
                }
            }
            Ok(())
        },
    );
    // The server closed or the socket broke: end the loop at once, whatever
    // input still waits (it releases every held key), and let a send it is
    // blocked on fail.
    end.end(match &ended {
        Ok(Ended::ServerClosed) => EndReason::Closed,
        Ok(Ended::Finished) | Ok(Ended::Stopped) | Err(_) => EndReason::AgentLost,
    });
    drop(outgoing);
    match worker.join() {
        Ok(reason) => log::info!("Desktop session for {viewer} ended: {reason:?}"),
        Err(_) => log::error!("The desktop thread for {viewer} panicked"),
    }
    ended
}

/// Holds the display on for a control session; nothing for a watch one.
#[cfg(windows)]
fn display_on(mode: bmuster_desktop::Mode) -> Option<crate::power::windows::ExecutionHold> {
    use crate::power::windows::{set_thread_execution_state, ExecutionInhibitor, DISPLAY_ON};
    use crate::power::Inhibit as _;
    if mode != bmuster_desktop::Mode::Control {
        return None;
    }
    match ExecutionInhibitor::new(set_thread_execution_state, DISPLAY_ON).take() {
        Ok(hold) => Some(hold),
        Err(reason) => {
            log::warn!("Could not keep the display on for the desktop session: {reason}");
            None
        }
    }
}

/// What the session's outgoing messages have shown so far, for its timeline.
#[derive(Default)]
pub(super) struct Seen {
    first_frame: bool,
    current: Option<String>,
    state: Option<String>,
}

impl Seen {
    /// Adds a step for the first frame, the screens found, each screen
    /// switch, each change of what the screen shows and each error. Frames
    /// are counted, never looked into.
    pub(super) fn observe(&mut self, timeline: &crate::timeline::Timeline, message: &Outgoing) {
        let text = match message {
            Outgoing::Binary(bytes) => {
                if !std::mem::replace(&mut self.first_frame, true) {
                    timeline.step("first-frame", &format!("{} bytes", bytes.len()));
                }
                return;
            }
            Outgoing::Text(text) => text,
        };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
            return;
        };
        let field = |name: &str| value.get(name).and_then(|v| v.as_str()).unwrap_or("");
        match field("type") {
            "displays" => {
                let current = field("current").to_string();
                let count = value
                    .get("list")
                    .and_then(|list| list.as_array())
                    .map_or(0, Vec::len);
                match &self.current {
                    None => timeline.step(
                        "screens",
                        &format!("{count} found, showing {}", label(&current)),
                    ),
                    Some(previous) if *previous != current => timeline.step(
                        "screen-switch",
                        &format!(
                            "{} to {} ({count} screens)",
                            label(previous),
                            label(&current)
                        ),
                    ),
                    Some(_) => {}
                }
                self.current = Some(current);
            }
            "state" => {
                let screen = value.get("screen");
                let kind = screen
                    .and_then(|s| s.get("kind"))
                    .and_then(|k| k.as_str())
                    .unwrap_or("");
                let reason = screen
                    .and_then(|s| s.get("reason").or_else(|| s.get("message")))
                    .and_then(|r| r.as_str())
                    .unwrap_or("");
                let state = if reason.is_empty() {
                    kind.to_string()
                } else {
                    format!("{kind}: {reason}")
                };
                if self.state.as_deref() != Some(state.as_str()) {
                    timeline.step("screen-state", &state);
                    self.state = Some(state);
                }
            }
            "error" => timeline.step("error", &format!("{}: {}", field("code"), field("message"))),
            _ => {}
        }
    }
}

fn label(display: &str) -> &str {
    if display.is_empty() {
        "nothing"
    } else {
        display
    }
}

/// The figures as the `session-stats` record carries them.
pub(super) fn stats_of(session_id: &str, report: &FiguresReport) -> SessionStats {
    let figures = &report.figures;
    let average = |total: std::time::Duration, count: u64| {
        if count == 0 {
            0.0
        } else {
            total.as_secs_f64() * 1000.0 / count as f64
        }
    };
    let seconds = report.interval.as_secs_f64();
    SessionStats {
        session_id: session_id.to_string(),
        interval_ms: u64::try_from(report.interval.as_millis()).unwrap_or(u64::MAX),
        frames_sent: figures.frames_sent,
        capture_ms_avg: average(figures.capture_time, figures.captures),
        encode_ms_avg: average(figures.encode_time, figures.encodes),
        bytes_per_second: if seconds > 0.0 {
            (figures.bytes_sent as f64 / seconds) as u64
        } else {
            0
        },
        dropped_frames: figures.dropped_frames,
        tiles: figures.tiles_sent,
        views: figures.views.readable,
        readable_ms_avg: average(figures.views.readable_time, figures.views.readable),
        sharp_ms_avg: average(figures.views.sharp_time, figures.views.sharp),
        backend: report.backend.to_string(),
    }
}

#[cfg(test)]
mod last_word {
    use super::*;

    #[test]
    fn as30_a_viewer_who_stops_reading_cannot_hold_up_the_end() {
        let (output, outgoing) = mpsc::sync_channel(1);
        let end = SessionEnd::default();
        let text = || ToServer::Text("frame".into());
        hand_over(&output, text(), &end).unwrap();
        let ending = {
            let end = end.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(100));
                end.end(EndReason::DisconnectedAtMachine);
            })
        };
        let started = Instant::now();
        assert!(hand_over(&output, text(), &end).is_err());
        let waited = started.elapsed();
        assert!(waited >= LAST_WORD, "{waited:?}");
        assert!(waited < Duration::from_secs(5), "{waited:?}");
        ending.join().unwrap();
        // With room, the last word still goes out.
        outgoing.recv().unwrap();
        hand_over(&output, text(), &end).unwrap();
        drop(outgoing);
        assert!(hand_over(&output, text(), &SessionEnd::default()).is_err());
    }
}

#[cfg(all(test, target_os = "linux"))]
pub(super) mod tests {
    use super::super::testing::{socket_pair, Server};
    use super::*;
    use bmuster_desktop::capture::{
        CaptureResult, Capturer, CursorImage, CursorState, Damage, DesktopState, DisplayInfo,
        Frame, View,
    };
    use bmuster_desktop::input::{InputBackend, InputResult};
    use bmuster_desktop::{Look, ScreenWatch};
    use serde_json::Value;

    /// A still 128×64 screen.
    struct Still {
        displays: Vec<DisplayInfo>,
        frame: Frame,
    }

    impl Still {
        fn new() -> Self {
            Still {
                displays: vec![DisplayInfo {
                    id: "screen-0".into(),
                    name: "Screen".into(),
                    x: 0,
                    y: 0,
                    width: 128,
                    height: 64,
                    scale: 1.0,
                    primary: true,
                }],
                frame: Frame::new(128, 64),
            }
        }
    }

    impl Capturer for Still {
        fn displays(&self) -> &[DisplayInfo] {
            &self.displays
        }
        fn view(&self) -> View {
            View::Display(0)
        }
        fn can_show_all(&self) -> bool {
            false
        }
        fn select(&mut self, _view: View) -> CaptureResult<()> {
            Ok(())
        }
        fn poll_layout(&mut self) -> CaptureResult<bool> {
            Ok(false)
        }
        fn capture(&mut self, full: bool) -> CaptureResult<Damage> {
            Ok(if full { Damage::Unknown } else { Damage::None })
        }
        fn frame(&self) -> &Frame {
            &self.frame
        }
        fn cursor(&mut self) -> CaptureResult<CursorState> {
            Ok(CursorState {
                id: 1,
                x: 0,
                y: 0,
                visible: false,
            })
        }
        fn cursor_image(&mut self, _id: u32) -> CaptureResult<Option<CursorImage>> {
            Ok(None)
        }
        fn state(&self) -> DesktopState {
            DesktopState::Desktop { user: None }
        }

        fn backend(&self) -> &'static str {
            "test"
        }
    }

    pub(in crate::sessions) fn still_platform() -> Result<Console, String> {
        Ok(Console::Fixed(Platform {
            capturer: Box::new(Still::new()),
            make_input: Box::new(|| -> InputResult<Box<dyn InputBackend>> {
                panic!("a watch-only session never builds an injector")
            }),
            notice_target: test_notice_target(),
        }))
    }

    /// A screen that shows a text console the whole time.
    struct TextConsole;

    impl ScreenWatch for TextConsole {
        fn look(&mut self) -> Look {
            Look {
                dark: false,
                key: "1:tty".into(),
                state: DesktopState::Unavailable {
                    reason: "Text console".into(),
                },
            }
        }
        fn open(&mut self) -> Result<Platform, String> {
            panic!("a text console is never opened")
        }
    }

    fn test_notice_target() -> notice::Target {
        bmuster_desktop::capture::x11_session::X11Target {
            display: ":99999".into(),
            xauthority: None,
        }
        .into()
    }

    fn request<'a>(permissions: &'a [String], consent: Consent) -> Request<'a> {
        Request {
            permissions,
            consent,
            notice: false,
        }
    }

    #[test]
    fn an_ask_ticket_is_refused_before_the_screen_is_opened() {
        let permissions = vec!["desktop-view".to_string()];
        let opened = std::cell::Cell::new(false);
        let result = prepare(&request(&permissions, Consent::Ask), || {
            opened.set(true);
            still_platform()
        });
        assert!(result.is_err());
        assert!(!opened.get(), "the screen was not opened");
    }

    #[test]
    fn a_ticket_without_desktop_view_is_refused() {
        let permissions = vec!["desktop-control".to_string()];
        assert!(prepare(&request(&permissions, Consent::Unattended), still_platform).is_err());
    }

    #[test]
    fn a_watch_session_sends_frames_and_ends_with_its_reason() {
        let permissions = vec!["desktop-view".to_string()];
        let Ok(Prepared::Ready(ready)) =
            prepare(&request(&permissions, Consent::Unattended), still_platform)
        else {
            panic!("the session did not start");
        };
        let (mut client, server) = socket_pair();
        let agent = std::thread::spawn(move || {
            let stop = Arc::new(AtomicBool::new(false));
            run(&mut client, *ready, "Jack", &stop).unwrap()
        });
        let mut server = Server::new(server);
        server.send_text(
            r#"{"type":"hello","codecs":["jpeg"],"viewport":{"width":800,"height":600,"pixelRatio":1}}"#,
        );
        let displays: Value = serde_json::from_str(&server.wait_for_text()).unwrap();
        assert_eq!(displays["type"], "displays");
        assert_eq!(displays["current"], "screen-0");
        server.send_text(r#"{"type":"pointer","x":1,"y":1,"buttons":1}"#);
        server.send_text(r#"{"type":"disconnect"}"#);
        let mut texts = Vec::new();
        while !texts.iter().any(|t: &String| t.contains("\"ended\"")) {
            texts.push(server.wait_for_text());
        }
        assert!(
            texts.iter().any(|t| t.contains("not-allowed")),
            "watch-only says no to input: {texts:?}"
        );
        assert_eq!(
            texts.last().map(String::as_str),
            Some(r#"{"type":"ended","reason":"closed"}"#)
        );
        // The keyframe came first: a tile batch (type 2), keyframe and last part.
        let output = server.output();
        assert_eq!(output[0], 2);
        assert_eq!(output[2] & 0b101, 0b101);
        server.close();
        assert_eq!(agent.join().unwrap(), Ended::Finished);
    }

    #[test]
    fn a_following_session_with_nothing_to_show_stays_open_with_the_reason() {
        let permissions = vec!["desktop-view".to_string(), "desktop-control".to_string()];
        let Ok(Prepared::Ready(ready)) =
            prepare(&request(&permissions, Consent::Unattended), || {
                Ok(Console::Following(Box::new(TextConsole)))
            })
        else {
            panic!("the session did not start");
        };
        let (mut client, server) = socket_pair();
        let agent = std::thread::spawn(move || {
            let stop = Arc::new(AtomicBool::new(false));
            run(&mut client, *ready, "Jack", &stop).unwrap()
        });
        let mut server = Server::new(server);
        server.send_text(
            r#"{"type":"hello","codecs":["jpeg"],"viewport":{"width":800,"height":600,"pixelRatio":1}}"#,
        );
        assert_eq!(
            server.wait_for_text(),
            r#"{"type":"displays","list":[],"current":"","allScreens":false}"#
        );
        assert_eq!(
            server.wait_for_text(),
            r#"{"type":"state","screen":{"kind":"unavailable","reason":"Text console"}}"#
        );
        server.send_text(r#"{"type":"pointer","x":1,"y":1,"buttons":1}"#);
        server.send_text(r#"{"type":"disconnect"}"#);
        assert_eq!(
            server.wait_for_text(),
            r#"{"type":"ended","reason":"closed"}"#
        );
        assert!(server.output().is_empty(), "no frames without a screen");
        server.close();
        assert_eq!(agent.join().unwrap(), Ended::Finished);
    }
}
