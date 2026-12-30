//! X11 capture and input against a nested X server (SPEC-DESKTOP 11.2):
//! `x11_capture`, `x11_input`, `displays` and `notice` tests, plus one
//! session end to end and one that follows a switch between two servers. Each test starts its own headless Xvfb (Xephyr only when asked for
//! with `BMUSTER_X_TESTS=xephyr`) and skips without one; see
//! `support/mod.rs`. Run them with `cargo test -p bmuster-desktop --test x11`.

#![cfg(target_os = "linux")]

mod support;

use bmuster_desktop::capture::x11::X11Capturer;
use bmuster_desktop::capture::x11_session::connect;
use bmuster_desktop::capture::x11_session::X11Target;
use bmuster_desktop::capture::{Capturer, Damage, DesktopState, Rect, View};
use bmuster_desktop::encode::tiles::TileEncoder;
use bmuster_desktop::input::x11::XTestInput;
use bmuster_desktop::input::{InputBackend, InputController};
use bmuster_desktop::{
    notice, DesktopSession, EndReason, Look, Mode, Outgoing, Platform, ScreenWatch, SessionEnd,
};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use support::NestedX;
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{
    AtomEnum, ConnectionExt as _, CreateGCAux, CreateWindowAux, EventMask, GetGeometryReply,
    InputFocus, KeyButMask, MapState, Rectangle, Window, WindowClass,
};
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;

/// The test's own X client on the nested server.
struct Client {
    connection: RustConnection,
    root: Window,
}

impl Client {
    fn new(x: &NestedX) -> Client {
        let (connection, screen) =
            connect(&x.target).expect("test client connects with the cookie");
        let root = connection.setup().roots[screen].root;
        Client { connection, root }
    }

    /// Waits until the server has handled everything sent so far.
    fn sync(&self) {
        self.connection.get_input_focus().unwrap().reply().unwrap();
    }

    fn fill_root(&self, rect: Rect, rgb: u32) {
        let gc = self.connection.generate_id().unwrap();
        self.connection
            .create_gc(
                gc,
                self.root,
                &CreateGCAux::new()
                    .foreground(rgb)
                    .subwindow_mode(x11rb::protocol::xproto::SubwindowMode::INCLUDE_INFERIORS),
            )
            .unwrap();
        self.connection
            .poly_fill_rectangle(
                self.root,
                gc,
                &[Rectangle {
                    x: rect.x as i16,
                    y: rect.y as i16,
                    width: rect.width as u16,
                    height: rect.height as u16,
                }],
            )
            .unwrap();
        self.connection.free_gc(gc).unwrap();
        self.sync();
    }

    /// A full-screen window that receives pointer and key events and has
    /// the keyboard focus, like a small `xev`.
    fn event_window(&self) -> Window {
        let window = self.connection.generate_id().unwrap();
        let events = EventMask::KEY_PRESS
            | EventMask::KEY_RELEASE
            | EventMask::BUTTON_PRESS
            | EventMask::BUTTON_RELEASE
            | EventMask::POINTER_MOTION
            | EventMask::STRUCTURE_NOTIFY;
        self.connection
            .create_window(
                x11rb::COPY_DEPTH_FROM_PARENT,
                window,
                self.root,
                0,
                0,
                1280,
                800,
                0,
                WindowClass::INPUT_OUTPUT,
                x11rb::COPY_FROM_PARENT,
                &CreateWindowAux::new()
                    .override_redirect(1)
                    .background_pixel(0x20_20_20)
                    .event_mask(events),
            )
            .unwrap();
        self.connection.map_window(window).unwrap();
        self.wait_for(Duration::from_secs(5), |e| matches!(e, Event::MapNotify(_)));
        self.connection
            .set_input_focus(InputFocus::POINTER_ROOT, window, x11rb::CURRENT_TIME)
            .unwrap();
        self.sync();
        window
    }

    /// Collects events until `done` matches one or the time runs out.
    fn wait_for(&self, timeout: Duration, done: impl Fn(&Event) -> bool) -> Vec<Event> {
        self.connection.flush().unwrap();
        let deadline = Instant::now() + timeout;
        let mut events = Vec::new();
        while Instant::now() < deadline {
            match self.connection.poll_for_event().unwrap() {
                Some(event) => {
                    let stop = done(&event);
                    events.push(event);
                    if stop {
                        return events;
                    }
                }
                None => std::thread::sleep(Duration::from_millis(5)),
            }
        }
        events
    }

    fn keysym(&self, keycode: u8, column: usize) -> u32 {
        let reply = self
            .connection
            .get_keyboard_mapping(keycode, 1)
            .unwrap()
            .reply()
            .unwrap();
        reply.keysyms[column]
    }

    fn pointer_mask(&self) -> KeyButMask {
        self.connection
            .query_pointer(self.root)
            .unwrap()
            .reply()
            .unwrap()
            .mask
    }
}

fn pixel(capturer: &X11Capturer, x: u32, y: u32) -> [u8; 3] {
    let row = capturer.frame().row(y);
    let p = &row[x as usize * 4..x as usize * 4 + 3];
    [p[2], p[1], p[0]]
}

fn controller(x: &NestedX) -> InputController {
    let backend: Box<dyn InputBackend> = Box::new(XTestInput::open(&x.target).unwrap());
    InputController::new(backend, SessionEnd::default())
}

fn key_presses(events: &[Event]) -> Vec<(u8, u16)> {
    events
        .iter()
        .filter_map(|e| match e {
            Event::KeyPress(k) => Some((k.detail, u16::from(k.state))),
            _ => None,
        })
        .collect()
}

#[test]
fn x11_capture_reads_drawn_pixels_through_the_xauthority_cookie() {
    let Some(x) = NestedX::start() else { return };
    let client = Client::new(&x);
    client.fill_root(Rect::new(0, 0, 1280, 800), 0x00_00_00);
    client.fill_root(Rect::new(100, 50, 200, 100), 0xFF_00_00);
    client.fill_root(Rect::new(700, 400, 64, 64), 0x00_80_FF);

    let mut capturer = X11Capturer::open(&x.target).unwrap();
    assert_eq!(capturer.displays().len(), 1);
    let display = &capturer.displays()[0];
    assert_eq!(
        (display.width, display.height, display.primary),
        (1280, 800, true)
    );

    assert_eq!(capturer.capture(true).unwrap(), Damage::Unknown);
    assert_eq!(pixel(&capturer, 150, 100), [0xFF, 0, 0]);
    assert_eq!(pixel(&capturer, 710, 410), [0, 0x80, 0xFF]);
    assert_eq!(pixel(&capturer, 5, 5), [0, 0, 0]);
}

#[test]
fn x11_capture_damage_yields_only_the_touching_tiles() {
    let Some(x) = NestedX::start() else { return };
    let client = Client::new(&x);
    client.fill_root(Rect::new(0, 0, 1280, 800), 0x10_10_10);
    let mut capturer = X11Capturer::open(&x.target).unwrap();
    let mut encoder = TileEncoder::new();
    capturer.capture(true).unwrap();
    let key = encoder
        .encode(capturer.frame(), &Damage::Unknown, true, 70)
        .unwrap();
    assert_eq!(key.tiles.len(), 20 * 13);

    assert_eq!(capturer.capture(false).unwrap(), Damage::None);

    client.fill_root(Rect::new(60, 60, 10, 10), 0x00_FF_00);
    let damage = capturer.capture(false).unwrap();
    let Damage::Rects(rects) = &damage else {
        panic!("expected damage rectangles, got {damage:?}");
    };
    assert!(rects
        .iter()
        .any(|r| r.intersect(&Rect::new(60, 60, 10, 10)).is_some()));
    assert_eq!(pixel(&capturer, 65, 65), [0, 0xFF, 0]);
    let encoded = encoder
        .encode(capturer.frame(), &damage, false, 70)
        .unwrap();
    let mut tiles: Vec<(u16, u16)> = encoded.tiles.iter().map(|t| (t.x, t.y)).collect();
    tiles.sort();
    assert_eq!(tiles, vec![(0, 0), (0, 64), (64, 0), (64, 64)]);
    assert_eq!(capturer.capture(false).unwrap(), Damage::None);
}

#[test]
fn displays_randr_lists_the_nested_monitor() {
    let Some(x) = NestedX::start() else { return };
    let mut capturer = X11Capturer::open(&x.target).unwrap();
    let displays = capturer.displays().to_vec();
    assert_eq!(displays.len(), 1);
    assert!(!displays[0].id.is_empty());
    assert_eq!((displays[0].x, displays[0].y), (0, 0));
    assert!(!capturer.poll_layout().unwrap(), "no layout change yet");
}

#[test]
fn x11_cursor_position_and_shape() {
    let Some(x) = NestedX::start() else { return };
    let mut capturer = X11Capturer::open(&x.target).unwrap();
    let mut input = controller(&x);
    input
        .pointer(Rect::new(0, 0, 1280, 800), 300.0, 200.0, 0)
        .unwrap();
    // Input goes on its own connection: the server may answer this one first.
    let until = Instant::now() + Duration::from_secs(5);
    let mut cursor = capturer.cursor().unwrap();
    while (cursor.x, cursor.y) != (300, 200) && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(10));
        cursor = capturer.cursor().unwrap();
    }
    assert_eq!((cursor.x, cursor.y), (300, 200));
    let image = capturer
        .cursor_image(cursor.id)
        .unwrap()
        .expect("cursor image");
    assert!(image.width > 0 && image.height > 0);
    assert_eq!(image.rgba.len(), (image.width * image.height * 4) as usize);
}

#[test]
fn x11_input_pointer_moves_and_clicks_arrive() {
    let Some(x) = NestedX::start() else { return };
    let client = Client::new(&x);
    client.event_window();
    let mut input = controller(&x);
    input
        .pointer(Rect::new(0, 0, 1280, 800), 400.0, 300.0, 0)
        .unwrap();
    input
        .pointer(Rect::new(0, 0, 1280, 800), 400.0, 300.0, 1)
        .unwrap();
    input
        .pointer(Rect::new(0, 0, 1280, 800), 400.0, 300.0, 0)
        .unwrap();
    let events = client.wait_for(Duration::from_secs(5), |e| {
        matches!(e, Event::ButtonRelease(_))
    });
    assert!(events
        .iter()
        .any(|e| matches!(e, Event::MotionNotify(m) if (m.root_x, m.root_y) == (400, 300))));
    assert!(events
        .iter()
        .any(|e| matches!(e, Event::ButtonPress(b) if b.detail == 1)));
    assert!(events
        .iter()
        .any(|e| matches!(e, Event::ButtonRelease(b) if b.detail == 1)));
    let pointer = client
        .connection
        .query_pointer(client.root)
        .unwrap()
        .reply()
        .unwrap();
    assert_eq!((pointer.root_x, pointer.root_y), (400, 300));
}

/// SPEC-DESKTOP-ALL-SCREENS A3, A5: two RandR monitors of different sizes
/// on one nested screen.
#[test]
fn x11_all_screens_is_the_root_box_with_the_gap_black_and_xtest_spans_it() {
    let Some(x) = NestedX::start() else { return };
    // Xvfb versions name their one output differently.
    let query = x.run_client("xrandr", &["--query"]);
    let listed = String::from_utf8_lossy(&query.stdout);
    let output = listed
        .lines()
        .find_map(|line| line.split_once(" connected").map(|(name, _)| name))
        .expect("Xvfb has one connected output");
    for (name, geometry, output) in [
        ("LEFT", "800/0x800/0+0+0", output),
        ("RIGHT", "480/0x400/0+800+0", "none"),
    ] {
        let set = x.run_client("xrandr", &["--setmonitor", name, geometry, output]);
        assert!(set.status.success(), "xrandr --setmonitor {name}: {set:?}");
    }
    let client = Client::new(&x);
    client.fill_root(Rect::new(0, 0, 800, 800), 0xFF_00_00);
    client.fill_root(Rect::new(800, 0, 480, 400), 0x00_00_FF);
    // Root pixels under no monitor: nobody at the machine sees them.
    client.fill_root(Rect::new(800, 400, 480, 400), 0x00_FF_00);

    let mut capturer = X11Capturer::open(&x.target).unwrap();
    let rects: Vec<Rect> = capturer.displays().iter().map(|d| d.rect()).collect();
    assert_eq!(
        rects,
        vec![Rect::new(0, 0, 800, 800), Rect::new(800, 0, 480, 400)]
    );
    assert!(capturer.can_show_all());
    capturer.select(View::All).unwrap();
    capturer.capture(true).unwrap();
    assert_eq!(
        (capturer.frame().width, capturer.frame().height),
        (1280, 800)
    );
    assert_eq!(pixel(&capturer, 799, 10), [0xFF, 0, 0]);
    assert_eq!(pixel(&capturer, 800, 10), [0, 0, 0xFF]);
    assert_eq!(pixel(&capturer, 900, 500), [0, 0, 0]);
    // Damage in the gap still comes out black.
    client.fill_root(Rect::new(1000, 600, 20, 20), 0xFF_FF_FF);
    capturer.capture(false).unwrap();
    assert_eq!(pixel(&capturer, 1005, 605), [0, 0, 0]);

    // XTest takes root coordinates: the combined frame's pixels as they are.
    let mut input = controller(&x);
    let all = Rect::new(0, 0, 1280, 800);
    for (at, expected) in [((799.0, 5.0), (799, 5)), ((800.0, 5.0), (800, 5))] {
        input.pointer(all, at.0, at.1, 0).unwrap();
        // The fake input comes on another connection: wait for it to land.
        let until = Instant::now() + Duration::from_secs(2);
        let landed = loop {
            let pointer = client
                .connection
                .query_pointer(client.root)
                .unwrap()
                .reply()
                .unwrap();
            let landed = (pointer.root_x, pointer.root_y);
            if landed == expected || Instant::now() > until {
                break landed;
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        assert_eq!(landed, expected);
        let cursor = capturer.cursor().unwrap();
        assert_eq!((cursor.x, cursor.y), (expected.0.into(), expected.1.into()));
    }
}

#[test]
fn x11_input_key_by_position_gives_the_keycode_for_a() {
    let Some(x) = NestedX::start() else { return };
    let client = Client::new(&x);
    client.event_window();
    let mut input = controller(&x);
    input.key("KeyA", "a", true, false).unwrap();
    input.key("KeyA", "a", false, false).unwrap();
    let events = client.wait_for(
        Duration::from_secs(5),
        |e| matches!(e, Event::KeyRelease(k) if k.detail != 38 && k.detail != 50),
    );
    let presses = key_presses(&events);
    assert_eq!(presses.len(), 1);
    assert_eq!(client.keysym(presses[0].0, 0), u32::from(b'a'));
}

#[test]
fn x11_input_alt_gr_q_on_a_german_layout_gives_at() {
    let Some(x) = NestedX::start() else { return };
    let output = x.run_client("setxkbmap", &["de"]);
    if !output.status.success() {
        eprintln!(
            "skipping AltGr test: setxkbmap de failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }
    let client = Client::new(&x);
    client.event_window();
    // Opened after the layout change, so it reads the German map.
    let mut input = controller(&x);
    assert_eq!(
        client.keysym(24, 4),
        u32::from(b'@'),
        "German layout active"
    );
    input.key("AltRight", "AltGraph", true, true).unwrap();
    input.key("KeyQ", "@", true, false).unwrap();
    input.key("KeyQ", "@", false, false).unwrap();
    input.key("AltRight", "AltGraph", false, true).unwrap();
    let events = client.wait_for(
        Duration::from_secs(5),
        |e| matches!(e, Event::KeyRelease(k) if k.detail == 24),
    );
    let (keycode, modifiers) = *key_presses(&events)
        .iter()
        .find(|(keycode, _)| *keycode == 24)
        .expect("KeyQ arrived");
    // Level 3 (column 4 of the core map) of Q on a German layout is '@', and
    // the press carries the level-3 modifier (Mod5).
    assert_eq!(client.keysym(keycode, 4), u32::from(b'@'));
    assert_ne!(modifiers & u16::from(KeyButMask::MOD5), 0, "AltGr held");
}

#[test]
fn x11_input_text_types_mapped_and_unmapped_characters() {
    let Some(x) = NestedX::start() else { return };
    let client = Client::new(&x);
    client.event_window();
    let mut input = controller(&x);
    input.text("A").unwrap();
    let events = client.wait_for(
        Duration::from_secs(5),
        |e| matches!(e, Event::KeyRelease(k) if k.detail == 38),
    );
    let presses = key_presses(&events);
    // Shift, then the `a` key with Shift held.
    let (keycode, modifiers) = *presses.last().expect("a key press");
    assert_eq!(keycode, 38);
    assert_ne!(modifiers & u16::from(KeyButMask::SHIFT), 0);

    // The US map has no Euro sign: it goes through a borrowed key code.
    input.text("€").unwrap();
    let events = client.wait_for(
        Duration::from_secs(5),
        |e| matches!(e, Event::KeyRelease(k) if k.detail != 38 && k.detail != 50),
    );
    let (keycode, _) = *key_presses(&events).last().expect("euro key press");
    let keysym = client.keysym(keycode, 0);
    assert!(
        keysym == 0x20AC || keysym == 0x0100_20AC,
        "keysym {keysym:#x}"
    );

    // The borrowed key code is cleared when the injector goes.
    drop(input);
    client.sync();
    assert_eq!(client.keysym(keycode, 0), 0);
}

#[test]
fn x11_input_release_all_leaves_no_modifier_or_button_down() {
    let Some(x) = NestedX::start() else { return };
    let client = Client::new(&x);
    client.event_window();
    let mut input = controller(&x);
    for code in ["ShiftLeft", "ControlLeft", "AltLeft", "MetaLeft"] {
        input.key(code, "", true, false).unwrap();
    }
    input.key("AltRight", "AltGraph", true, true).unwrap();
    input
        .pointer(Rect::new(0, 0, 1280, 800), 10.0, 10.0, 1 | 4)
        .unwrap();
    client.sync();
    assert_ne!(
        u16::from(client.pointer_mask()),
        0,
        "keys and buttons are held"
    );

    input.release_all().unwrap();
    client.sync();
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(u16::from(client.pointer_mask()), 0);
}

#[test]
fn x11_session_end_to_end_frames_and_pointer() {
    let Some(x) = NestedX::start() else { return };
    let client = Client::new(&x);
    client.fill_root(Rect::new(0, 0, 1280, 800), 0x33_66_99);
    let capturer = X11Capturer::open(&x.target).unwrap();
    let target = x.target.clone();
    let now = Instant::now();
    let mut session = DesktopSession::new(
        Mode::Control,
        Box::new(capturer),
        move || Ok(Box::new(XTestInput::open(&target)?) as Box<dyn InputBackend>),
        now,
    )
    .unwrap();
    let out = session.handle_text(
        r#"{"type":"hello","codecs":["jpeg"],"viewport":{"width":1280,"height":800,"pixelRatio":1}}"#,
        now,
    );
    assert_eq!(out.len(), 2);
    let out = session.tick(now);
    let frames: Vec<&Vec<u8>> = out
        .iter()
        .filter_map(|m| match m {
            Outgoing::Binary(b) if b[0] == 2 => Some(b),
            _ => None,
        })
        .collect();
    assert!(!frames.is_empty());
    // A one-colour screen is all solid tiles: 260 of 17 bytes plus headers.
    let total: usize = frames.iter().map(|b| b.len()).sum();
    assert_eq!(total, frames.len() * 22 + 260 * 17);

    session.handle_text(r#"{"type":"pointer","x":640,"y":400,"buttons":0}"#, now);
    let pointer = client
        .connection
        .query_pointer(client.root)
        .unwrap()
        .reply()
        .unwrap();
    assert_eq!((pointer.root_x, pointer.root_y), (640, 400));
}

/// The bar's window, found by its title among the root's children.
fn notice_window(client: &Client) -> Option<Window> {
    let tree = client
        .connection
        .query_tree(client.root)
        .unwrap()
        .reply()
        .unwrap();
    tree.children.into_iter().find(|&window| {
        client
            .connection
            .get_property(false, window, AtomEnum::WM_NAME, AtomEnum::STRING, 0, 64)
            .unwrap()
            .reply()
            .is_ok_and(|p| p.value == notice::BAR_TITLE.as_bytes())
    })
}

/// The bar's window once it shows. The bar has a connection of its own, so
/// the server may answer `client` before it has handled the bar's requests.
fn shown_notice(client: &Client) -> Window {
    let until = Instant::now() + Duration::from_secs(5);
    loop {
        let shown = notice_window(client).filter(|&window| {
            client
                .connection
                .get_window_attributes(window)
                .unwrap()
                .reply()
                .is_ok_and(|a| a.map_state == MapState::VIEWABLE)
        });
        if let Some(window) = shown {
            return window;
        }
        assert!(Instant::now() < until, "the bar shows");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn notice_bar_disconnect_through_xtest_ends_the_session() {
    let Some(x) = NestedX::start() else { return };
    let client = Client::new(&x);
    let end = SessionEnd::default();
    let shown = notice::show(Some(&x.target.clone().into()), "Kim", end.clone());
    let window = shown_notice(&client);
    let geometry = client
        .connection
        .get_geometry(window)
        .unwrap()
        .reply()
        .unwrap();
    assert_eq!(corner_of(&geometry), (1280 - 12, 800 - 100), "bottom right");
    let attributes = client
        .connection
        .get_window_attributes(window)
        .unwrap()
        .reply()
        .unwrap();
    assert!(attributes.override_redirect);

    // Disconnect is the right end of the bar.
    let mut input = controller(&x);
    let display = Rect::new(0, 0, 1280, 800);
    let (bx, by) = (
        f64::from(geometry.x) + f64::from(geometry.width) - 20.0,
        f64::from(geometry.y) + f64::from(geometry.height) / 2.0,
    );
    input.pointer(display, bx, by, 1).unwrap();
    input.pointer(display, bx, by, 0).unwrap();
    let until = Instant::now() + Duration::from_secs(5);
    while !end.is_set() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(end.reason(), Some(EndReason::DisconnectedAtMachine));

    drop(shown);
    let until = Instant::now() + Duration::from_secs(5);
    while notice_window(&client).is_some() {
        assert!(
            Instant::now() < until,
            "the bar closes with the last viewer"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The bar's bottom right corner. The nested server has no panel, so it is
/// 12 px from the right and 100 px up (SPEC-PHONE-SESSIONS E2).
fn corner_of(geometry: &GetGeometryReply) -> (i32, i32) {
    (
        i32::from(geometry.x) + i32::from(geometry.width),
        i32::from(geometry.y) + i32::from(geometry.height),
    )
}

/// The bar's width and height on the nested server.
fn notice_size(client: &Client, window: Window) -> (u16, u16) {
    let geometry = client
        .connection
        .get_geometry(window)
        .unwrap()
        .reply()
        .unwrap();
    (geometry.width, geometry.height)
}

/// Waits up to `limit` for the bar's size to satisfy `wanted`.
fn wait_for_size(
    client: &Client,
    window: Window,
    limit: Duration,
    wanted: impl Fn((u16, u16)) -> bool,
) -> (u16, u16) {
    let until = Instant::now() + limit;
    loop {
        let size = notice_size(client, window);
        if wanted(size) || Instant::now() >= until {
            return size;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn notice_bar_folds_to_a_pill_and_opens_on_hover() {
    use notice::state::{LINGER, OPEN_FOR};
    let Some(x) = NestedX::start() else { return };
    let client = Client::new(&x);
    let mut input = controller(&x);
    let display = Rect::new(0, 0, 1280, 800);
    // The pointer starts well away from the bar.
    input.pointer(display, 640.0, 100.0, 0).unwrap();
    let shown = notice::show(Some(&x.target.clone().into()), "Kim", SessionEnd::default());
    let window = shown_notice(&client);
    let full = notice_size(&client, window);

    let folded = wait_for_size(&client, window, OPEN_FOR + Duration::from_secs(2), |s| {
        s != full
    });
    assert!(
        folded.0 < full.0 && folded.1 < full.1,
        "folds to a smaller pill: {full:?} -> {folded:?}"
    );
    let geometry = client
        .connection
        .get_geometry(window)
        .unwrap()
        .reply()
        .unwrap();
    assert_eq!(corner_of(&geometry), (1280 - 12, 800 - 100), "same corner");

    // Hovering the pill opens the full bar again, and it stays open.
    input
        .pointer(display, 1260.0, 700.0 - f64::from(folded.1) / 2.0, 0)
        .unwrap();
    let opened = wait_for_size(&client, window, Duration::from_secs(5), |s| s == full);
    assert_eq!(opened, full, "opens on hover");

    // Leaving folds it again after the linger.
    input.pointer(display, 640.0, 100.0, 0).unwrap();
    let left = Instant::now();
    let again = wait_for_size(&client, window, LINGER + Duration::from_secs(2), |s| {
        s == folded
    });
    assert_eq!(again, folded, "folds after the pointer leaves");
    assert!(left.elapsed() >= LINGER - Duration::from_millis(200));
    drop(shown);
}

/// The screen the test says the seat shows: one of two nested servers.
struct TestSeat(Arc<Mutex<(Look, X11Target)>>);

impl ScreenWatch for TestSeat {
    fn look(&mut self) -> Look {
        self.0.lock().unwrap().0.clone()
    }
    fn open(&mut self) -> Result<Platform, String> {
        let target = self.0.lock().unwrap().1.clone();
        bmuster_desktop::x11_platform(target)
    }
}

/// The colour of the first tile of a keyframe, when `out` has one and that
/// tile is solid.
fn keyframe_colour(out: &[Outgoing]) -> Option<[u8; 3]> {
    out.iter().find_map(|m| match m {
        // Header (20), tile count (2), then x, y, w, h, format, length, data.
        Outgoing::Binary(b) if b[0] == 2 && b[2] & 1 != 0 && b[30] == 3 => {
            Some([b[35], b[36], b[37]])
        }
        _ => None,
    })
}

fn ack_all(session: &mut DesktopSession, out: &[Outgoing], now: Instant) {
    for message in out {
        if let Outgoing::Binary(b) = message {
            if b[0] == 2 && b[2] & 0b100 != 0 {
                let seq = u32::from_le_bytes([b[4], b[5], b[6], b[7]]);
                session.handle_text(&format!(r#"{{"type":"ack","seq":{seq}}}"#), now);
            }
        }
    }
}

fn pointer_at(client: &Client) -> (i16, i16) {
    let reply = client
        .connection
        .query_pointer(client.root)
        .unwrap()
        .reply()
        .unwrap();
    (reply.root_x, reply.root_y)
}

#[test]
fn follow_switch_between_two_x_servers_keeps_the_stream_and_moves_input_and_bar() {
    let Some((a, b)) = NestedX::start_two() else {
        return;
    };
    let full = Rect::new(0, 0, 1280, 800);
    let client_a = Client::new(&a);
    client_a.fill_root(full, 0x33_66_99);
    let client_b = Client::new(&b);
    client_b.fill_root(full, 0x99_33_33);
    let desktop = Look {
        dark: false,
        key: "a".into(),
        state: DesktopState::Desktop {
            user: Some("jack".into()),
        },
    };
    let seat = Arc::new(Mutex::new((desktop, a.target.clone())));
    let mut now = Instant::now();
    let mut session =
        DesktopSession::following(Mode::Control, Box::new(TestSeat(seat.clone())), now);
    let shown = notice::show(None, "Kim", SessionEnd::default());
    shown_notice(&client_a);

    let hello = session.handle_text(
        r#"{"type":"hello","codecs":["jpeg"],"viewport":{"width":1280,"height":800,"pixelRatio":1}}"#,
        now,
    );
    assert_eq!(hello.len(), 2);
    let out = session.tick(now);
    assert_eq!(keyframe_colour(&out), Some([0x33, 0x66, 0x99]));
    ack_all(&mut session, &out, now);
    session.handle_text(r#"{"type":"pointer","x":640,"y":400,"buttons":0}"#, now);
    assert_eq!(pointer_at(&client_a), (640, 400));

    // The sign-in screen on the other server.
    *seat.lock().unwrap() = (
        Look {
            dark: false,
            key: "b".into(),
            state: DesktopState::SignIn,
        },
        b.target.clone(),
    );
    now += Duration::from_secs(1);
    let out = session.tick(now);
    assert!(session.ended().is_none());
    let texts: Vec<String> = out
        .iter()
        .filter_map(|m| match m {
            Outgoing::Text(t) => Some(t.clone()),
            Outgoing::Binary(_) => None,
        })
        .collect();
    assert!(
        texts.iter().any(|t| t.contains(r#""kind":"sign-in""#)),
        "{texts:?}"
    );
    assert_eq!(
        keyframe_colour(&out),
        Some([0x99, 0x33, 0x33]),
        "the stream goes on with a keyframe from B"
    );
    session.handle_text(r#"{"type":"pointer","x":100,"y":200,"buttons":0}"#, now);
    // Input goes on its own connection: the server may answer this one first.
    let until = Instant::now() + Duration::from_secs(5);
    while pointer_at(&client_b) != (100, 200) {
        assert!(Instant::now() < until, "input goes to B");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(pointer_at(&client_a), (640, 400), "and not to A");

    shown_notice(&client_b);
    let until = Instant::now() + Duration::from_secs(5);
    while notice_window(&client_a).is_some() {
        assert!(Instant::now() < until, "the bar left A");
        std::thread::sleep(Duration::from_millis(50));
    }
    drop(shown);
}

/// Owns `CLIPBOARD` from the test's own client and hands `text` to the
/// first `UTF8_STRING` request in `INCR` parts of `part` bytes, as large
/// clipboards from GTK and Qt arrive.
fn incr_owner(x: &NestedX, text: Vec<u8>, part: usize) -> std::thread::JoinHandle<()> {
    use x11rb::protocol::xproto::{
        ChangeWindowAttributesAux, PropMode, Property, SelectionNotifyEvent, SELECTION_NOTIFY_EVENT,
    };
    use x11rb::wrapper::ConnectionExt as _;
    let client = Client::new(x);
    let atom = |name: &[u8]| {
        client
            .connection
            .intern_atom(false, name)
            .unwrap()
            .reply()
            .unwrap()
            .atom
    };
    let (clipboard, utf8, incr) = (atom(b"CLIPBOARD"), atom(b"UTF8_STRING"), atom(b"INCR"));
    let window = client.connection.generate_id().unwrap();
    client
        .connection
        .create_window(
            0,
            window,
            client.root,
            0,
            0,
            1,
            1,
            0,
            WindowClass::INPUT_ONLY,
            0,
            &CreateWindowAux::new(),
        )
        .unwrap();
    client
        .connection
        .set_selection_owner(window, clipboard, x11rb::CURRENT_TIME)
        .unwrap();
    client.sync();
    std::thread::spawn(move || {
        let conn = &client.connection;
        let request = loop {
            if let Event::SelectionRequest(request) = conn.wait_for_event().unwrap() {
                if request.target == utf8 {
                    break request;
                }
            }
        };
        let (requestor, property) = (request.requestor, request.property);
        conn.change_window_attributes(
            requestor,
            &ChangeWindowAttributesAux::new().event_mask(EventMask::PROPERTY_CHANGE),
        )
        .unwrap();
        let length = u32::try_from(text.len()).unwrap();
        conn.change_property32(PropMode::REPLACE, requestor, property, incr, &[length])
            .unwrap();
        let notify = SelectionNotifyEvent {
            response_type: SELECTION_NOTIFY_EVENT,
            sequence: 0,
            time: request.time,
            requestor,
            selection: clipboard,
            target: utf8,
            property,
        };
        conn.send_event(false, requestor, EventMask::NO_EVENT, notify)
            .unwrap();
        conn.flush().unwrap();
        let mut parts = text.chunks(part).map(<[u8]>::to_vec).collect::<Vec<_>>();
        parts.push(Vec::new());
        let mut parts = parts.into_iter().peekable();
        while parts.peek().is_some() {
            // The server goes away under a reader that gave up: stop quietly.
            let Ok(event) = conn.wait_for_event() else {
                return;
            };
            if let Event::PropertyNotify(change) = event {
                if change.window == requestor
                    && change.atom == property
                    && change.state == Property::DELETE
                {
                    let chunk = parts.next().unwrap_or_default();
                    // Checked, so the part is on the property before this thread can end.
                    let _ = conn
                        .change_property8(PropMode::REPLACE, requestor, property, utf8, &chunk)
                        .map(|cookie| cookie.check());
                    let _ = conn.flush();
                }
            }
        }
    })
}

#[test]
fn x11_clipboard_round_trips_text_between_clients() {
    use bmuster_desktop::clipboard::x11::X11Clipboard;
    use bmuster_desktop::control::MAX_CLIPBOARD_BYTES;
    let Some(x) = NestedX::start() else { return };
    let mut machine = X11Clipboard::new(x.target.clone());
    assert_eq!(machine.get().unwrap(), "", "nobody owns the clipboard yet");

    // One BMuster clipboard (the session's) owns it; another client reads it.
    let mut session = X11Clipboard::new(x.target.clone());
    for text in [
        "plain ASCII".to_string(),
        "Grüße, 日本語 and an emoji \u{1F600}\nsecond line".to_string(),
        "x".repeat(MAX_CLIPBOARD_BYTES),
    ] {
        session.set(&text).unwrap();
        assert_eq!(machine.get().unwrap().len(), text.len());
        assert_eq!(machine.get().unwrap(), text);
    }

    // The session reads what another program put there, in INCR parts.
    let big: Vec<u8> = (0..300_000u32)
        .map(|i| b'a' + u8::try_from(i % 26).unwrap())
        .collect();
    let owner = incr_owner(&x, big.clone(), 64 * 1024);
    assert_eq!(session.get().unwrap().as_bytes(), big.as_slice());
    owner.join().unwrap();

    // More than the limit, in INCR parts, is refused with the reason.
    let owner = incr_owner(&x, vec![b'y'; MAX_CLIPBOARD_BYTES + 10], 256 * 1024);
    let error = session.get().unwrap_err();
    assert_eq!(
        error.0,
        "The machine's clipboard holds more than 1 MB of text"
    );
    drop(owner);
}

/// SPEC-DESKTOP C31: the X11 clipboard notices another client taking the
/// selection (XFixes), says so once, and the first call only starts
/// watching.
#[test]
fn c31_x11_clipboard_notices_a_new_owner() {
    use bmuster_desktop::clipboard::x11::X11Clipboard;
    let Some(x) = NestedX::start() else { return };
    let mut session = X11Clipboard::new(x.target.clone());
    assert!(
        !session.changed().unwrap(),
        "the first call starts watching"
    );
    let mut other = X11Clipboard::new(x.target.clone());
    other.set("copied by another program").unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    let mut seen = false;
    while !seen && std::time::Instant::now() < deadline {
        seen = session.changed().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(seen, "the new owner was noticed");
    assert!(!session.changed().unwrap(), "once");
    assert_eq!(session.get().unwrap(), "copied by another program");
}

/// SPEC-SESSION-FILES SF21: a file list BMuster puts on the X clipboard is
/// read back by another client, and text owners offer none.
#[test]
fn sf21_x11_file_list_round_trips() {
    use bmuster_desktop::clipboard::files::{parse_list, CopiedItem};
    use bmuster_desktop::clipboard::x11::X11Clipboard;
    let Some(x) = NestedX::start() else { return };
    let mut session = X11Clipboard::new(x.target.clone());
    let mut reader = X11Clipboard::new(x.target.clone());
    assert_eq!(reader.get_files().unwrap(), None, "nobody owns it yet");
    let paths = vec![
        b"/home/kim/Downloads/BMuster/report (2).pdf".to_vec(),
        "/home/kim/Downloads/BMuster/naïve.txt".as_bytes().to_vec(),
    ];
    session.set_files(&paths).unwrap();
    let (mime, text) = reader.get_files().unwrap().unwrap();
    assert_eq!(mime, "text/uri-list");
    assert_eq!(
        parse_list(mime, &text),
        [
            CopiedItem::Local("/home/kim/Downloads/BMuster/report (2).pdf".into()),
            CopiedItem::Local("/home/kim/Downloads/BMuster/naïve.txt".into())
        ]
    );
    assert_eq!(reader.get().unwrap(), "", "a file list is not text");
    session.set("just text").unwrap();
    assert_eq!(reader.get_files().unwrap(), None, "text is not a file list");
}
