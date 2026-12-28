//! How long a zoomed view takes to sharpen over a slow link
//! (SPEC-SHARP-PICTURE S12): the real session, a made-up 4K desktop of text,
//! and a link that carries 2 Mbit/s with a 60 ms round trip. The clock is
//! made up, so the machine's own speed changes nothing.

use super::detail::generation_of;
use super::*;
use std::collections::VecDeque;

const BYTES_PER_SECOND: u64 = 250_000;
const ONE_WAY: Duration = Duration::from_millis(30);
/// In letters; makes a view at 3× as big as the measured desktop's.
const LONGEST_LINE: u32 = 100;
const STEP: Duration = Duration::from_millis(5);

/// A phone in portrait: 1080 pixels wide.
const PHONE_HELLO: &str = r#"{"type":"hello","codecs":["jpeg"],"viewport":{"width":412,"height":892,"pixelRatio":2.625},"detailTiles":true}"#;

/// Three windows of made-up letters: thin strokes on a plain page, lines of
/// every length, a gap between words and now and then an empty line.
fn page_of_text() -> Vec<(Rect, [u8; 4])> {
    let mut paint = vec![(Rect::new(0, 0, 3840, 2160), [250, 250, 250, 0])];
    let inks = [[40, 40, 40, 0], [160, 70, 20, 0], [30, 90, 170, 0]];
    let mut seed = 7u32;
    let mut random = move || {
        seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        seed >> 16
    };
    for window in 0..3 {
        for line in 0..80 {
            let (top, length) = (line * 27 + 3, random() % LONGEST_LINE);
            let indent = (random() % 5) as i32 * 24;
            for column in 0..length {
                if random() % 6 == 0 {
                    continue;
                }
                let x = window * 1280 + indent + (column * 9) as i32;
                let (shape, ink) = (random(), inks[(column / 12 % 3) as usize]);
                paint.push((Rect::new(x + (shape % 3) as i32, top, 1, 12), ink));
                paint.push((Rect::new(x, top + (shape / 3 % 11) as i32, 6, 1), ink));
                paint.push((Rect::new(x + 5, top + (shape / 33 % 6) as i32, 1, 6), ink));
            }
        }
    }
    paint
}

/// The session at one end, a browser that acknowledges at the other.
struct Link {
    h: Harness,
    now: Instant,
    /// When the link has carried everything given to it so far.
    free_at: Instant,
    arriving: VecDeque<(Instant, Outgoing)>,
    acks: VecDeque<(Instant, u32)>,
    bytes: u64,
}

impl Link {
    fn open() -> (Link, u64) {
        let mut h = harness_with(Mode::Watch, vec![display("A", 0, 3840, 2160)]);
        h.screen.lock().unwrap().paint = page_of_text();
        let now = h.now;
        let generation = generation_of(&h.session.handle_text(PHONE_HELLO, now));
        let link = Link {
            h,
            now,
            free_at: now,
            arriving: VecDeque::new(),
            acks: VecDeque::new(),
            bytes: 0,
        };
        (link, generation)
    }

    fn say(&mut self, message: &str) {
        let out = self.h.session.handle_text(message, self.now);
        self.carry(out);
    }

    fn carry(&mut self, out: Vec<Outgoing>) {
        for message in out {
            let length = match &message {
                Outgoing::Binary(bytes) => bytes.len() as u64,
                Outgoing::Text(text) => text.len() as u64,
            };
            self.bytes += length;
            self.free_at = self.free_at.max(self.now)
                + Duration::from_micros(length * 1_000_000 / BYTES_PER_SECOND);
            self.arriving.push_back((self.free_at + ONE_WAY, message));
        }
    }

    /// One step of the clock: what reaches the browser in it.
    fn step(&mut self) -> Vec<Outgoing> {
        self.now += STEP;
        while self.acks.front().is_some_and(|(at, _)| *at <= self.now) {
            let (_, seq) = self.acks.pop_front().unwrap();
            self.say(&format!(r#"{{"type":"ack","seq":{seq}}}"#));
        }
        if self.h.session.next_tick(self.now) <= self.now {
            let out = self.h.session.tick(self.now);
            self.carry(out);
        }
        let mut arrived = Vec::new();
        while self.arriving.front().is_some_and(|(at, _)| *at <= self.now) {
            let (_, message) = self.arriving.pop_front().unwrap();
            if let Outgoing::Binary(bytes) = &message {
                if bytes[2] & FLAG_LAST_PART != 0 && matches!(bytes[0], 2 | 5) {
                    self.acks.push_back((self.now + ONE_WAY, seq_of(bytes)));
                }
            }
            arrived.push(message);
        }
        arrived
    }

    /// Runs for `time`. The agent never gives the browser up for silent.
    fn run(&mut self, time: Duration) {
        let until = self.now + time;
        while self.now < until {
            for message in self.step() {
                if let Outgoing::Text(text) = message {
                    assert!(!text.contains("stalled"), "a slow link is not a silent one");
                }
            }
        }
    }

    /// Looks at `left` at 3× and waits until the agent has nothing more to
    /// send. Returns when everything on view was readable, and sharp.
    fn look(&mut self, generation: u64, left: i32) -> (Duration, Duration) {
        self.h.session.take_figures();
        self.say(&format!(
            r#"{{"type":"detail-view","generation":{generation},"region":{{"x":{left},"y":0,"width":1280,"height":2160}},"zoom":3}}"#
        ));
        self.run(Duration::from_secs(20));
        let (figures, _) = self.h.session.take_figures();
        assert_eq!((figures.views.readable, figures.views.sharp), (1, 1));
        (figures.views.readable_time, figures.views.sharp_time)
    }
}

#[test]
fn s12_readable_time_on_a_slow_link() {
    let (mut link, generation) = Link::open();
    link.say(r#"{"type":"settings","quality":"high","scale":"fit","maxFps":15}"#);
    link.run(Duration::from_secs(5));
    let started = link.bytes;
    let new_view = link.look(generation, 400);
    let new_bytes = link.bytes - started;
    let pan = link.look(generation, 1040);
    // The measured desktop took 243 KB to be readable: this page is no lighter.
    assert!(new_view.0 >= Duration::from_millis(243 * 1024 / (BYTES_PER_SECOND / 1000)));
    println!("new view {new_view:?}, {} KB", new_bytes / 1024);
    println!(
        "pan {pan:?}, {} KB",
        (link.bytes - started - new_bytes) / 1024
    );
    assert!(new_view.0 <= Duration::from_millis(1500), "{new_view:?}");
    assert!(pan.0 <= Duration::from_millis(800), "{pan:?}");
    // And then nothing more: 0.6.1 sent the same picture again without end.
    let before = link.bytes;
    link.run(Duration::from_secs(30));
    assert!(link.bytes - before < 1024);
}
