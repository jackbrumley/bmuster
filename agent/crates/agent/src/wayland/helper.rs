//! User-session portal owner. No private agent files or network credentials.
use super::{
    clipboard::{self, PortalClipboard},
    png_stream,
    wire::{self, Command, Event, Packet},
};
use anyhow::{bail, Context as _, Result};
use ashpd::desktop::{
    remote_desktop::{DeviceType, KeyState, RemoteDesktop},
    screencast::{CursorMode, Screencast, SourceType},
    PersistMode, Session,
};
use std::io::{BufReader, Read};
use std::os::fd::AsRawFd as _;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex};

type Output = Arc<Mutex<UnixStream>>;
fn event(output: &Output, value: &Event) -> Result<()> {
    wire::json(
        &mut *output
            .lock()
            .map_err(|_| anyhow::anyhow!("Capture output lock failed"))?,
        value,
    )
}

struct Capture(Child);
impl Drop for Capture {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn capture(fd: std::os::fd::OwnedFd, node: u32, output: Output) -> Result<Capture> {
    use std::os::unix::process::CommandExt as _;
    let mut command = std::process::Command::new("/usr/bin/gst-launch-1.0");
    command.args([
        "-q",
        "pipewiresrc",
        "fd=3",
        &format!("path={node}"),
        "do-timestamp=true",
        "!",
        "queue",
        "max-size-buffers=1",
        "max-size-bytes=0",
        "max-size-time=0",
        "leaky=downstream",
        "!",
        "videorate",
        "drop-only=true",
        "!",
        "video/x-raw,framerate=15/1",
        "!",
        "videoconvert",
        "!",
        "video/x-raw,format=RGB",
        "!",
        "pngenc",
        "compression-level=0",
        "!",
        "fdsink",
        "fd=1",
        "sync=false",
    ]);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    let raw = fd.as_raw_fd();
    // SAFETY: between fork and exec the closure calls only dup2 and fcntl, which
    // are async-signal-safe, and allocates nothing; `fd` stays open until after
    // the spawn below.
    unsafe {
        command.pre_exec(move || {
            if libc::dup2(raw, 3) < 0 || libc::fcntl(3, libc::F_SETFD, 0) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = Capture(command.spawn().context(
        "Wayland capture requires GStreamer tools, good plugins and the PipeWire plugin",
    )?);
    let mut stdout = child.0.stdout.take().context("Capture stdout missing")?;
    std::thread::Builder::new()
        .name("wayland pixels".into())
        .spawn(move || {
            let result = (|| -> Result<()> {
                loop {
                    let bytes = png_stream::read_png(&mut stdout)?;
                    wire::write(
                        &mut *output
                            .lock()
                            .map_err(|_| anyhow::anyhow!("Capture output lock failed"))?,
                        &Packet::Png(bytes),
                    )?;
                }
            })();
            if let Err(error) = result {
                let _ = event(
                    &output,
                    &Event::Failed {
                        message: format!("Wayland capture stopped: {error:#}"),
                    },
                );
            }
        })?;
    Ok(child)
}

/// The agent's first packet: whether to control, and a saved permission.
fn configuration(input: &mut impl Read) -> Result<(bool, Option<String>)> {
    let Packet::Json(config) = wire::read(input)? else {
        bail!("Missing helper configuration");
    };
    let Command::Configure {
        control,
        restore_token,
    } = serde_json::from_slice(&config)?
    else {
        bail!("Invalid helper configuration");
    };
    Ok((control, restore_token))
}

/// The agent's commands, until its socket closes; then `Stop`, so a closed
/// socket ends the helper.
fn forward_commands(mut input: impl Read, send: &tokio::sync::mpsc::Sender<Command>) {
    loop {
        let command = match wire::read(&mut input) {
            Ok(Packet::Json(bytes)) if bytes.len() <= wire::MAX_JSON => {
                serde_json::from_slice::<Command>(&bytes)
            }
            _ => break,
        };
        match command {
            Ok(command) => {
                if send.blocking_send(command).is_err() {
                    return;
                }
            }
            Err(_) => break,
        }
    }
    let _ = send.blocking_send(Command::Stop);
}

type Pending<'a> = std::pin::Pin<Box<dyn std::future::Future<Output = Option<Event>> + 'a>>;

/// The agent's commands for a started control session, until `Stop`.
/// Clipboard work runs beside the input, so a slow paste or a stuck
/// clipboard owner never holds the pointer and keys (SPEC-DESKTOP 21.9).
async fn control_loop(
    remote: &RemoteDesktop<'_>,
    session: &Session<'_, RemoteDesktop<'_>>,
    node: u32,
    clipboard: clipboard::Opened,
    receive: &mut tokio::sync::mpsc::Receiver<Command>,
    output: &Output,
) -> Result<()> {
    use futures_util::StreamExt as _;
    let (portal, mut signals, unavailable) = match clipboard {
        clipboard::Opened::Ready { portal, signals } => {
            (Some(portal), Some(signals), String::new())
        }
        clipboard::Opened::Unavailable(reason) => (None, None, reason),
    };
    let live = portal.as_ref().map(|portal| {
        PortalClipboard::new(clipboard::Live {
            clipboard: portal,
            session,
        })
    });
    let live = live.as_ref();
    let mut pending = futures_util::stream::FuturesUnordered::<Pending<'_>>::new();
    let failed = |id, error: anyhow::Error| Event::ClipboardFailed {
        id,
        message: format!("{error:#}"),
    };
    loop {
        let signal = async {
            match signals.as_mut() {
                Some(signals) => signals.next().await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            command = receive.recv() => {
                let Some(command) = command else { break };
                let down = |down| if down { KeyState::Pressed } else { KeyState::Released };
                match command {
                    Command::Pointer { x, y } => remote.notify_pointer_motion_absolute(session, node, f64::from(x), f64::from(y)).await?,
                    Command::Button { code, down: pressed } => remote.notify_pointer_button(session, code, down(pressed)).await?,
                    Command::Scroll { dx, dy } => remote.notify_pointer_axis(session, dx, dy, false).await?,
                    Command::Key { code, down: pressed } => remote.notify_keyboard_keycode(session, code, down(pressed)).await?,
                    Command::Character { character } => {
                        let code = if character as u32 <= 0xff { character as i32 } else { (character as u32 | 0x01000000) as i32 };
                        remote.notify_keyboard_keysym(session, code, KeyState::Pressed).await?;
                        remote.notify_keyboard_keysym(session, code, KeyState::Released).await?;
                    }
                    Command::ClipboardSet { id, text } => match live {
                        Some(live) => pending.push(Box::pin(async move {
                            Some(match live.set(text).await {
                                Ok(()) => Event::ClipboardSet { id },
                                Err(error) => failed(id, error),
                            })
                        })),
                        None => event(output, &Event::ClipboardFailed { id, message: unavailable.clone() })?,
                    },
                    Command::ClipboardGet { id } => match live {
                        Some(live) => pending.push(Box::pin(async move {
                            Some(match live.read().await {
                                Ok(text) => Event::ClipboardText { id, text },
                                Err(error) => failed(id, error),
                            })
                        })),
                        None => event(output, &Event::ClipboardFailed { id, message: unavailable.clone() })?,
                    },
                    Command::Stop => break,
                    Command::Configure { .. } => bail!("Helper cannot be reconfigured"),
                }
            }
            signal = signal => match (signal, live) {
                // The bus connection has gone: no more pastes.
                (None, _) => signals = None,
                (Some(clipboard::Signal::Transfer { mime_type, serial }), Some(live)) => {
                    pending.push(Box::pin(async move {
                        if let Err(error) = live.transfer(&mime_type, serial).await {
                            log::warn!("Wayland clipboard paste failed: {error:#}");
                        }
                        None
                    }));
                }
                (Some(clipboard::Signal::OwnerChanged { session_is_owner, mime_types }), Some(live)) => {
                    live.owner_changed(session_is_owner, mime_types);
                    // Clipboard sharing (SPEC-DESKTOP 21.11): another program copied.
                    if session_is_owner != Some(true) {
                        event(output, &Event::ClipboardChanged)?;
                    }
                }
                (Some(_), None) => {}
            },
            Some(answer) = pending.next(), if !pending.is_empty() => {
                if let Some(answer) = answer {
                    event(output, &answer)?;
                }
            }
        }
    }
    Ok(())
}

/// `bmuster-agent wayland-helper <socket>`: connects back to the agent
/// (SPEC-SESSION-UNITS, Version 2) and owns the portal session for it.
pub fn run(socket: &Path) -> Result<()> {
    // SAFETY: geteuid has no arguments and cannot fail.
    if unsafe { libc::geteuid() } == 0 {
        bail!("The Wayland helper must run as the signed-in user");
    }
    let stream = UnixStream::connect(socket)
        .with_context(|| format!("could not connect to {}", socket.display()))?;
    set_wayland_display()?;
    let mut input = BufReader::new(stream.try_clone()?);
    let (control, restore_token) = configuration(&mut input)?;
    let output = Arc::new(Mutex::new(stream));
    let (send, mut receive) = tokio::sync::mpsc::channel(32);
    std::thread::Builder::new()
        .name("wayland input".into())
        .spawn(move || forward_commands(input, &send))?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .worker_threads(2)
        .build()?;
    let result = runtime.block_on(async {
        let cast = Screencast::new().await?;
        if control {
            let remote = RemoteDesktop::new().await?;
            let session = remote.create_session().await?;
            remote.select_devices(&session, DeviceType::Keyboard | DeviceType::Pointer, restore_token.as_deref(), PersistMode::ExplicitlyRevoked).await?.response()?;
            cast.select_sources(&session, CursorMode::Embedded, SourceType::Monitor.into(), false, None, PersistMode::DoNot).await?.response()?;
            // Copy and paste is asked for before Start, so it is part of the
            // same approval (SPEC-DESKTOP 21.9); without it the session goes on.
            let clipboard = clipboard::open(&session).await;
            let start = async { remote.start(&session, None).await?.response() };
            let response = tokio::select! { result = tokio::time::timeout(std::time::Duration::from_secs(90), start) => result??, _ = receive.recv() => bail!("Approval cancelled") };
            if !response.devices().contains(DeviceType::Keyboard) || !response.devices().contains(DeviceType::Pointer) { bail!("The desktop did not grant keyboard and pointer access"); }
            event(&output, &Event::Token { token: response.restore_token().map(str::to_owned) })?;
            let stream = response.streams().and_then(|s| s.first()).context("The desktop did not grant a monitor")?;
            let node = stream.pipe_wire_node_id();
            let (x, y) = stream.position().unwrap_or((0, 0));
            let (width, height) = stream.size().context("The desktop portal did not report monitor geometry")?;
            if width <= 0 || height <= 0 || width > 32768 || height > 32768 {
                bail!("The desktop portal reported invalid monitor geometry");
            }
            let fd = cast.open_pipe_wire_remote(&session).await?;
            let _capture = capture(fd, node, Arc::clone(&output))?;
            event(&output, &Event::Ready {
                x,
                y,
                width,
                height,
            })?;
            control_loop(&remote, &session, node, clipboard, &mut receive, &output).await?;
            session.close().await?;
        } else {
            let session = cast.create_session().await?;
            cast.select_sources(&session, CursorMode::Embedded, SourceType::Monitor.into(), false, restore_token.as_deref(), PersistMode::ExplicitlyRevoked).await?.response()?;
            let start = async { cast.start(&session, None).await?.response() };
            let response = tokio::select! { result = tokio::time::timeout(std::time::Duration::from_secs(90), start) => result??, _ = receive.recv() => bail!("Approval cancelled") };
            event(&output, &Event::Token { token: response.restore_token().map(str::to_owned) })?;
            let stream = response.streams().first().context("The desktop did not grant a monitor")?;
            let node = stream.pipe_wire_node_id();
            let (x, y) = stream.position().unwrap_or((0, 0));
            let (width, height) = stream.size().context("The desktop portal did not report monitor geometry")?;
            if width <= 0 || height <= 0 || width > 32768 || height > 32768 {
                bail!("The desktop portal reported invalid monitor geometry");
            }
            let _capture = capture(cast.open_pipe_wire_remote(&session).await?, node, Arc::clone(&output))?;
            event(&output, &Event::Ready {
                x,
                y,
                width,
                height,
            })?;
            if let Some(command) = receive.recv().await { if !matches!(command, Command::Stop) { bail!("Watch sessions cannot send input"); } }
            session.close().await?;
        }
        Ok::<(), anyhow::Error>(())
    });
    if let Err(error) = &result {
        let _ = event(
            &output,
            &Event::Failed {
                message: format!("Wayland permission or capture failed: {error:#}"),
            },
        );
    }
    result
}

fn set_wayland_display() -> Result<()> {
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        return Ok(());
    }
    let runtime = std::env::var_os("XDG_RUNTIME_DIR")
        .context("The signed-in user's runtime directory is unavailable")?;
    let display = find_wayland_display(std::path::Path::new(&runtime))?;
    std::env::set_var("WAYLAND_DISPLAY", display);
    Ok(())
}

pub(crate) fn find_wayland_display(runtime: &std::path::Path) -> Result<String> {
    use std::os::unix::fs::FileTypeExt as _;
    let mut sockets = std::fs::read_dir(runtime)?
        .filter_map(std::result::Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name();
            let name = name.to_str()?;
            if !name.starts_with("wayland-") || !entry.file_type().ok()?.is_socket() {
                return None;
            }
            Some(name.to_owned())
        })
        .collect::<Vec<_>>();
    sockets.sort();
    match sockets.as_slice() {
        [display] => Ok(display.clone()),
        [] => bail!("The signed-in user's Wayland socket was not found"),
        _ => bail!("Several Wayland sockets exist; the session display is ambiguous"),
    }
}

#[cfg(test)]
mod tests {
    /// CB6: the helper's end of a real connect socket owned by its user
    /// reads its configuration and the agent's commands, and a closed
    /// socket ends it with `Stop`.
    #[test]
    fn over_socket() {
        use super::super::wire::{self, Command};
        use crate::exec::connect::{ConnectSocket, Folder, Peer, CONNECT_WAIT};
        use crate::exec::unit::Manager;
        use std::io::BufReader;
        use std::os::unix::net::UnixStream;
        let dir = tempfile::tempdir().unwrap();
        // SAFETY: geteuid cannot fail.
        let uid = unsafe { libc::geteuid() };
        let socket = ConnectSocket::create(&Folder::at(dir.path()), uid).unwrap();
        let path = socket.path().to_path_buf();
        let helper = std::thread::spawn(move || {
            let stream = UnixStream::connect(&path).unwrap();
            let mut input = BufReader::new(stream);
            let configured = super::configuration(&mut input).unwrap();
            let (send, mut receive) = tokio::sync::mpsc::channel(32);
            std::thread::spawn(move || super::forward_commands(input, &send));
            let mut commands = Vec::new();
            while let Some(command) = receive.blocking_recv() {
                let stop = matches!(command, Command::Stop);
                commands.push(command);
                if stop {
                    break;
                }
            }
            (configured, commands)
        });
        let unit = "bmuster-wayland-1-1.service";
        let mut agent = socket
            .accept_checked(
                &Peer::new(uid, unit, Manager::System),
                CONNECT_WAIT,
                &mut || None,
                &|_| Ok(format!("0::/system.slice/{unit}\n")),
            )
            .unwrap();
        wire::json(
            &mut agent,
            &Command::Configure {
                control: true,
                restore_token: Some("saved".into()),
            },
        )
        .unwrap();
        wire::json(
            &mut agent,
            &Command::Key {
                code: 30,
                down: true,
            },
        )
        .unwrap();
        agent.shutdown(std::net::Shutdown::Both).unwrap();
        let (configured, commands) = helper.join().unwrap();
        assert_eq!(configured, (true, Some("saved".to_string())));
        assert!(matches!(
            commands.as_slice(),
            [
                Command::Key {
                    code: 30,
                    down: true
                },
                Command::Stop
            ]
        ));
    }

    /// SPEC-DESKTOP C18: clipboard commands, the largest push included,
    /// reach the helper whole and in order with the input around them.
    #[test]
    fn c18_clipboard_commands_cross_the_pipe_with_input() {
        use super::super::wire::{self, Command};
        let text = "\u{1}".repeat(bmuster_desktop::control::MAX_CLIPBOARD_BYTES);
        let mut bytes = Vec::new();
        for command in [
            Command::Key {
                code: 30,
                down: true,
            },
            Command::ClipboardSet {
                id: 1,
                text: text.clone(),
            },
            Command::ClipboardGet { id: 2 },
        ] {
            wire::json(&mut bytes, &command).unwrap();
        }
        let (send, mut receive) = tokio::sync::mpsc::channel(32);
        super::forward_commands(bytes.as_slice(), &send);
        let mut commands = Vec::new();
        while let Ok(command) = receive.try_recv() {
            commands.push(command);
        }
        assert!(matches!(
            commands.as_slice(),
            [
                Command::Key { code: 30, .. },
                Command::ClipboardSet { id: 1, text: pushed },
                Command::ClipboardGet { id: 2 },
                Command::Stop,
            ] if *pushed == text
        ));
    }

    #[test]
    fn display_name_must_match_one_user_socket() {
        let dir = tempfile::tempdir().unwrap();
        assert!(super::find_wayland_display(dir.path()).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::net::UnixListener;
            let _socket = UnixListener::bind(dir.path().join("wayland-0")).unwrap();
            assert_eq!(
                super::find_wayland_display(dir.path()).unwrap(),
                "wayland-0"
            );
        }
    }
}
