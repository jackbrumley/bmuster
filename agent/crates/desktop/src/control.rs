//! Control messages (SPEC-DESKTOP 5) and the permission filter (section 7).
//!
//! Text frames, JSON, one object with a `type` per frame. Unknown types are
//! reported as [`Parsed::Unknown`] so the session can ignore them (logged
//! once); a known type with bad fields is [`Parsed::Bad`].

use crate::auto_quality::Level;
use crate::capture::{DesktopState, DisplayInfo};
use crate::pacing::Quality;
use serde::{Deserialize, Serialize};

/// Longest `text` message, in characters.
pub const MAX_TEXT_CHARS: usize = 256;
/// Longest `clipboard-push`, in bytes.
pub const MAX_CLIPBOARD_BYTES: usize = 1024 * 1024;

pub const PERMISSION_VIEW: &str = "desktop-view";
pub const PERMISSION_CONTROL: &str = "desktop-control";

/// What the ticket lets this session do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Watch,
    Control,
}

impl Mode {
    /// Reads the ticket's permissions. A desktop ticket always carries
    /// `desktop-view`; `desktop-control` on top of it means control.
    pub fn from_permissions<S: AsRef<str>>(permissions: &[S]) -> Result<Mode, String> {
        let has = |name: &str| permissions.iter().any(|p| p.as_ref() == name);
        match (has(PERMISSION_VIEW), has(PERMISSION_CONTROL)) {
            (true, true) => Ok(Mode::Control),
            (true, false) => Ok(Mode::Watch),
            (false, _) => Err("the ticket does not grant desktop-view".to_string()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Codec {
    H264,
    Jpeg,
    Webp,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Viewport {
    pub width: f64,
    pub height: f64,
    pub pixel_ratio: f64,
}

/// The `scale` setting: fit the viewer's viewport, or a fixed factor.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Scale {
    Fit,
    Factor(f64),
}

impl<'de> Deserialize<'de> for Scale {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Raw {
            Name(String),
            Number(f64),
        }
        match Raw::deserialize(deserializer)? {
            Raw::Name(name) if name == "fit" => Ok(Scale::Fit),
            Raw::Number(n) if [1.0, 0.75, 0.5, 0.25].contains(&n) => Ok(Scale::Factor(n)),
            _ => Err(serde::de::Error::custom(
                "scale must be 'fit', 1, 0.75, 0.5 or 0.25",
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WheelMode {
    Pixel,
    Line,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SpecialKey {
    CtrlAltDel,
    Win,
    AltTab,
    PrintScreen,
}

/// A message from the browser (SPEC-DESKTOP 5.1).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum ClientMessage {
    Hello {
        codecs: Vec<Codec>,
        viewport: Viewport,
        #[serde(default)]
        detail_tiles: bool,
    },
    /// What is on view while zoomed in, or `null` for the whole picture
    /// (SPEC-SHARP-PICTURE).
    DetailView {
        generation: u32,
        region: Option<crate::capture::Rect>,
        zoom: f64,
    },
    Keyframe,
    AskApproval,
    Ack {
        seq: u32,
    },
    SelectDisplay {
        display: String,
    },
    Settings {
        quality: Quality,
        scale: Scale,
        max_fps: u32,
        /// Where Auto starts: the level this viewer's last session on the
        /// machine sustained (SPEC-DESKTOP 20). Older consoles leave it out.
        auto_start: Option<Level>,
    },
    Pointer {
        x: f64,
        y: f64,
        buttons: u8,
    },
    Wheel {
        dx: f64,
        dy: f64,
        mode: WheelMode,
    },
    Key {
        code: String,
        key: String,
        down: bool,
        alt_gr: bool,
    },
    Text {
        text: String,
    },
    Special {
        name: SpecialKey,
    },
    ReleaseAll,
    ClipboardPush {
        text: String,
    },
    ClipboardPull,
    /// Clipboard sharing on or off for this session (SPEC-DESKTOP 21.11).
    ClipboardShare {
        on: bool,
    },
    /// The viewer's device clipboard, sent by itself while sharing is on;
    /// answered `clipboard-synced` (SPEC-DESKTOP 21.11).
    ClipboardSync {
        text: String,
    },
    Disconnect,
}

const KNOWN_TYPES: [&str; 18] = [
    "hello",
    "detail-view",
    "keyframe",
    "ask-approval",
    "ack",
    "select-display",
    "settings",
    "pointer",
    "wheel",
    "key",
    "text",
    "special",
    "release-all",
    "clipboard-push",
    "clipboard-pull",
    "clipboard-share",
    "clipboard-sync",
    "disconnect",
];

impl ClientMessage {
    /// Messages a watch-only session drops (SPEC-DESKTOP 7).
    pub fn needs_control(&self) -> bool {
        matches!(
            self,
            ClientMessage::Pointer { .. }
                | ClientMessage::Wheel { .. }
                | ClientMessage::Key { .. }
                | ClientMessage::Text { .. }
                | ClientMessage::Special { .. }
                | ClientMessage::ReleaseAll
                | ClientMessage::ClipboardPush { .. }
                | ClientMessage::ClipboardPull
                | ClientMessage::ClipboardShare { .. }
                | ClientMessage::ClipboardSync { .. }
        )
    }

    fn validate(self) -> Result<Self, String> {
        match &self {
            ClientMessage::Text { text } if text.chars().count() > MAX_TEXT_CHARS => {
                Err(format!("text is over {MAX_TEXT_CHARS} characters"))
            }
            ClientMessage::ClipboardPush { text } | ClientMessage::ClipboardSync { text }
                if text.len() > MAX_CLIPBOARD_BYTES =>
            {
                Err("clipboard text is over 1 MB".to_string())
            }
            ClientMessage::Settings { max_fps, .. } if ![5, 10, 15, 30].contains(max_fps) => {
                Err("maxFps must be 5, 10, 15 or 30".to_string())
            }
            ClientMessage::Pointer { x, y, .. } if !x.is_finite() || !y.is_finite() => {
                Err("pointer position must be a number".to_string())
            }
            ClientMessage::Wheel { dx, dy, .. } if !dx.is_finite() || !dy.is_finite() => {
                Err("wheel delta must be a number".to_string())
            }
            _ => Ok(self),
        }
    }
}

/// The result of reading one text frame.
#[derive(Debug, Clone, PartialEq)]
pub enum Parsed {
    Message(ClientMessage),
    /// A type this agent does not know (a newer browser); ignored.
    Unknown(String),
    /// Malformed JSON, or a known type with bad fields.
    Bad(String),
}

/// The buttons held in a `pointer` message, `None` for any other. Only a
/// short text is looked into: a pointer message is about 60 bytes.
pub fn pointer_buttons(text: &str) -> Option<u8> {
    if text.len() > 256 || !text.contains("pointer") {
        return None;
    }
    match parse(text) {
        Parsed::Message(ClientMessage::Pointer { buttons, .. }) => Some(buttons),
        _ => None,
    }
}

pub fn parse(text: &str) -> Parsed {
    match serde_json::from_str::<ClientMessage>(text) {
        Ok(message) => match message.validate() {
            Ok(message) => Parsed::Message(message),
            Err(reason) => Parsed::Bad(reason),
        },
        Err(error) => {
            let kind = serde_json::from_str::<serde_json::Value>(text)
                .ok()
                .and_then(|value| value.get("type")?.as_str().map(str::to_string));
            match kind {
                Some(kind) if !KNOWN_TYPES.contains(&kind.as_str()) => Parsed::Unknown(kind),
                _ => Parsed::Bad(error.to_string()),
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ErrorCode {
    NotAllowed,
    TooManySessions,
    CaptureFailed,
    EncoderFailed,
    BadMessage,
    /// Input the screen cannot take, like a character with no key on it.
    InputFailed,
    /// The screen has no clipboard BMuster can reach, or reading or setting
    /// it failed (SPEC-DESKTOP 21.3). The message never holds the text.
    ClipboardFailed,
    /// A `clipboard-sync` did not reach the machine's clipboard
    /// (SPEC-DESKTOP 21.11); the browser stays quiet about it.
    ClipboardSyncFailed,
}

/// Why a session ended (SPEC-DESKTOP 9).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum EndReason {
    Closed,
    Declined,
    TimedOut,
    DisconnectedAtMachine,
    NoBrowser,
    AgentLost,
    PermissionRemoved,
    TooManySessions,
}

/// A message to the browser (SPEC-DESKTOP 5.2, clipboard 21.3). Consent
/// and Wayland replies come with their phases.
#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum AgentMessage {
    Displays {
        list: Vec<DisplayInfo>,
        /// A display id, or `all` (SPEC-DESKTOP-ALL-SCREENS).
        current: String,
        /// Whether `select-display` with `all` works now. Older agents
        /// leave it out, so the browser never offers it to them.
        all_screens: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        viewport_generation: Option<u32>,
    },
    Stream {
        display: String,
        codec: Codec,
        width: u32,
        height: u32,
        scale: f64,
    },
    /// A new grid of sharp tiles over the whole display, and its size.
    DetailGrid {
        generation: u32,
        grid: u32,
        width: u32,
        height: u32,
    },
    /// What the screen at the machine shows; sent after `hello` and
    /// whenever it changes.
    State {
        screen: DesktopState,
    },
    Stalled,
    /// The level Auto picked, after `settings` turns Auto on and whenever
    /// it changes (SPEC-DESKTOP 20).
    AutoQuality {
        level: Level,
    },
    /// The machine's clipboard text, in reply to `clipboard-pull`.
    Clipboard {
        text: String,
    },
    /// A `clipboard-push` is on the machine's clipboard; its UTF-8 length.
    ClipboardSent {
        bytes: usize,
    },
    /// Clipboard sharing: new text on the machine's clipboard
    /// (SPEC-DESKTOP 21.11).
    ClipboardChanged {
        text: String,
    },
    /// A `clipboard-sync` is on the machine's clipboard; its UTF-8 length.
    ClipboardSynced {
        bytes: usize,
    },
    Error {
        code: ErrorCode,
        message: String,
    },
    Ended {
        reason: EndReason,
    },
}

impl AgentMessage {
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|error| {
            // Serialising these plain structs cannot fail; say so loudly if it does.
            format!(r#"{{"type":"error","code":"bad-message","message":"{error}"}}"#)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permissions_watch_and_control_from_the_ticket() {
        assert_eq!(Mode::from_permissions(&["desktop-view"]), Ok(Mode::Watch));
        assert_eq!(
            Mode::from_permissions(&["desktop-view", "desktop-control"]),
            Ok(Mode::Control)
        );
        assert!(Mode::from_permissions(&["desktop-control"]).is_err());
        assert!(Mode::from_permissions::<&str>(&[]).is_err());
    }

    #[test]
    fn permissions_control_messages_are_marked() {
        for text in [
            r#"{"type":"pointer","x":1,"y":2,"buttons":1}"#,
            r#"{"type":"wheel","dx":0,"dy":120,"mode":"pixel"}"#,
            r#"{"type":"key","code":"KeyA","key":"a","down":true,"altGr":false}"#,
            r#"{"type":"text","text":"hi"}"#,
            r#"{"type":"special","name":"ctrl-alt-del"}"#,
            r#"{"type":"release-all"}"#,
            r#"{"type":"clipboard-push","text":"x"}"#,
            r#"{"type":"clipboard-pull"}"#,
        ] {
            let Parsed::Message(message) = parse(text) else {
                panic!("{text} did not parse");
            };
            assert!(message.needs_control(), "{text}");
        }
        for text in [
            r#"{"type":"hello","codecs":["jpeg"],"viewport":{"width":800,"height":600,"pixelRatio":2}}"#,
            r#"{"type":"keyframe"}"#,
            r#"{"type":"ack","seq":4}"#,
            r#"{"type":"select-display","display":"DP-1"}"#,
            r#"{"type":"settings","quality":"auto","scale":"fit","maxFps":15}"#,
            r#"{"type":"disconnect"}"#,
        ] {
            let Parsed::Message(message) = parse(text) else {
                panic!("{text} did not parse");
            };
            assert!(!message.needs_control(), "{text}");
        }
    }

    #[test]
    fn control_parse_fields_and_limits() {
        assert_eq!(
            parse(r#"{"type":"settings","quality":"high","scale":0.5,"maxFps":30}"#),
            Parsed::Message(ClientMessage::Settings {
                quality: Quality::High,
                scale: Scale::Factor(0.5),
                max_fps: 30,
                auto_start: None
            })
        );
        assert_eq!(
            parse(
                r#"{"type":"settings","quality":"auto","scale":"fit","maxFps":15,"autoStart":"extra-high"}"#
            ),
            Parsed::Message(ClientMessage::Settings {
                quality: Quality::Auto,
                scale: Scale::Fit,
                max_fps: 15,
                auto_start: Some(Level::ExtraHigh)
            })
        );
        assert_eq!(
            AgentMessage::AutoQuality {
                level: Level::ExtraHigh
            }
            .to_json(),
            r#"{"type":"auto-quality","level":"extra-high"}"#
        );
        assert!(matches!(
            parse(r#"{"type":"settings","quality":"high","scale":0.6,"maxFps":30}"#),
            Parsed::Bad(_)
        ));
        assert!(matches!(
            parse(r#"{"type":"settings","quality":"high","scale":1,"maxFps":20}"#),
            Parsed::Bad(_)
        ));
        let long = "x".repeat(MAX_TEXT_CHARS + 1);
        assert!(matches!(
            parse(&format!(r#"{{"type":"text","text":"{long}"}}"#)),
            Parsed::Bad(_)
        ));
        assert!(matches!(parse("not json"), Parsed::Bad(_)));
        assert!(matches!(parse(r#"{"type":"ack"}"#), Parsed::Bad(_)));
        assert_eq!(
            parse(r#"{"type":"future-thing","x":1}"#),
            Parsed::Unknown("future-thing".to_string())
        );
    }

    #[test]
    fn clipboard_messages_serialise_and_limit() {
        let most = "a".repeat(MAX_CLIPBOARD_BYTES);
        assert_eq!(
            parse(&format!(r#"{{"type":"clipboard-push","text":"{most}"}}"#)),
            Parsed::Message(ClientMessage::ClipboardPush { text: most.clone() })
        );
        assert!(matches!(
            parse(&format!(r#"{{"type":"clipboard-push","text":"{most}a"}}"#)),
            Parsed::Bad(_)
        ));
        // The limit counts UTF-8 bytes, not characters.
        let wide = "é".repeat(MAX_CLIPBOARD_BYTES / 2 + 1);
        assert!(matches!(
            parse(&format!(r#"{{"type":"clipboard-push","text":"{wide}"}}"#)),
            Parsed::Bad(_)
        ));
        assert_eq!(
            parse(r#"{"type":"clipboard-pull"}"#),
            Parsed::Message(ClientMessage::ClipboardPull)
        );
        assert_eq!(
            AgentMessage::Clipboard {
                text: "héllo\n".into()
            }
            .to_json(),
            r#"{"type":"clipboard","text":"héllo\n"}"#
        );
        assert_eq!(
            AgentMessage::ClipboardSent { bytes: 6 }.to_json(),
            r#"{"type":"clipboard-sent","bytes":6}"#
        );
        assert_eq!(
            AgentMessage::Error {
                code: ErrorCode::ClipboardFailed,
                message: "no clipboard".into()
            }
            .to_json(),
            r#"{"type":"error","code":"clipboard-failed","message":"no clipboard"}"#
        );
    }

    #[test]
    fn control_agent_messages_serialise_as_the_spec_says() {
        let state = |screen| AgentMessage::State { screen }.to_json();
        assert_eq!(
            state(DesktopState::SignIn),
            r#"{"type":"state","screen":{"kind":"sign-in"}}"#
        );
        assert_eq!(
            state(DesktopState::Locked {
                user: Some("jack".into())
            }),
            r#"{"type":"state","screen":{"kind":"locked","user":"jack"}}"#
        );
        assert_eq!(
            state(DesktopState::Desktop { user: None }),
            r#"{"type":"state","screen":{"kind":"desktop","user":null}}"#
        );
        assert_eq!(
            state(DesktopState::Unavailable {
                reason: "Text console".into()
            }),
            r#"{"type":"state","screen":{"kind":"unavailable","reason":"Text console"}}"#
        );
        assert_eq!(
            AgentMessage::Error {
                code: ErrorCode::NotAllowed,
                message: "watch only".into()
            }
            .to_json(),
            r#"{"type":"error","code":"not-allowed","message":"watch only"}"#
        );
        assert_eq!(
            AgentMessage::Ended {
                reason: EndReason::DisconnectedAtMachine
            }
            .to_json(),
            r#"{"type":"ended","reason":"disconnected-at-machine"}"#
        );
        assert_eq!(AgentMessage::Stalled.to_json(), r#"{"type":"stalled"}"#);
        assert_eq!(
            AgentMessage::Displays {
                list: Vec::new(),
                current: "all".into(),
                viewport_generation: None,
                all_screens: true
            }
            .to_json(),
            r#"{"type":"displays","list":[],"current":"all","allScreens":true}"#
        );
        assert_eq!(
            AgentMessage::Error {
                code: ErrorCode::InputFailed,
                message: "no key".into()
            }
            .to_json(),
            r#"{"type":"error","code":"input-failed","message":"no key"}"#
        );
    }

    /// SPEC-DESKTOP C30: the sharing messages parse, need control, keep the
    /// 1 MiB limit, and serialise as section 21.11 says.
    #[test]
    fn c30_sharing_messages_serialise_and_limit() {
        let share = parse(r#"{"type":"clipboard-share","on":true}"#);
        assert_eq!(
            share,
            Parsed::Message(ClientMessage::ClipboardShare { on: true })
        );
        let most = "a".repeat(MAX_CLIPBOARD_BYTES);
        let sync = parse(&format!(r#"{{"type":"clipboard-sync","text":"{most}"}}"#));
        assert_eq!(
            sync,
            Parsed::Message(ClientMessage::ClipboardSync { text: most.clone() })
        );
        assert!(matches!(
            parse(&format!(r#"{{"type":"clipboard-sync","text":"{most}a"}}"#)),
            Parsed::Bad(_)
        ));
        for message in [
            ClientMessage::ClipboardShare { on: false },
            ClientMessage::ClipboardSync { text: "x".into() },
        ] {
            assert!(message.needs_control());
        }
        assert_eq!(
            AgentMessage::ClipboardChanged {
                text: "héllo".into()
            }
            .to_json(),
            r#"{"type":"clipboard-changed","text":"héllo"}"#
        );
        assert_eq!(
            AgentMessage::ClipboardSynced { bytes: 6 }.to_json(),
            r#"{"type":"clipboard-synced","bytes":6}"#
        );
        assert_eq!(
            AgentMessage::Error {
                code: ErrorCode::ClipboardSyncFailed,
                message: "no".into()
            }
            .to_json(),
            r#"{"type":"error","code":"clipboard-sync-failed","message":"no"}"#
        );
    }
}
