//! Sharp tiles while zoomed in (SPEC-SHARP-PICTURE), through the session.

use super::*;
use std::collections::{BTreeMap, BTreeSet};

/// A 1600×1600 display of noise, seen on a 400-pixel screen at 4×: a grid of
/// 13×13 tiles at full size.
const HELLO: &str = r#"{"type":"hello","codecs":["jpeg"],"viewport":{"width":400,"height":400,"pixelRatio":1},"detailTiles":true}"#;
const SIDE: u32 = 1600;

/// One detail tile as the browser reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Got {
    x: u16,
    y: u16,
    format: u8,
    length: usize,
}

fn tiles_of(message: &[u8]) -> Vec<Got> {
    let count = usize::from(u16::from_le_bytes([message[24], message[25]]));
    let mut at = 26;
    let mut tiles = Vec::new();
    for _ in 0..count {
        let word = |i: usize| u16::from_le_bytes([message[at + i], message[at + i + 1]]);
        let length = u32::from_le_bytes(message[at + 9..at + 13].try_into().unwrap()) as usize;
        tiles.push(Got {
            x: word(0),
            y: word(2),
            format: message[at + 8],
            length,
        });
        at += 13 + length;
    }
    assert_eq!(at, message.len(), "nothing after the last tile");
    tiles
}

fn detail_messages(out: &[Outgoing]) -> Vec<&Vec<u8>> {
    out.iter()
        .filter_map(|message| match message {
            Outgoing::Binary(bytes) if bytes[0] == 5 => Some(bytes),
            _ => None,
        })
        .collect()
}

fn detail(out: &[Outgoing]) -> Vec<Got> {
    detail_messages(out)
        .into_iter()
        .flat_map(|m| tiles_of(m))
        .collect()
}

pub(super) fn generation_of(out: &[Outgoing]) -> u64 {
    texts(out)
        .iter()
        .find_map(|message| message["viewportGeneration"].as_u64())
        .unwrap()
}

fn noise(area: Rect, salt: u32) -> Vec<(Rect, [u8; 4])> {
    let mut paint = Vec::new();
    for y in (area.y..area.y + area.height as i32).step_by(8) {
        for x in (area.x..area.x + area.width as i32).step_by(8) {
            let mixed = (x as u32 * 7919 + y as u32 * 104_729 + salt).wrapping_mul(2_654_435_761);
            // Off the JPEG blocks, so quality shows in the size.
            paint.push((
                Rect::new(x - 3, y - 3, 8, 8),
                (mixed & 0x00ff_ffff).to_le_bytes(),
            ));
        }
    }
    paint
}

/// The session and a browser that keeps the tiles it is sent.
struct Zoomed {
    h: Harness,
    generation: u64,
    kept: BTreeMap<(u16, u16), Got>,
    overview_bytes: usize,
}

impl Zoomed {
    fn new(mode: Mode) -> Zoomed {
        let mut h = harness_with(mode, vec![display("A", 0, SIDE, SIDE)]);
        h.screen.lock().unwrap().paint = noise(Rect::new(0, 0, SIDE, SIDE), 1);
        let generation = generation_of(&h.send(HELLO));
        let mut zoomed = Zoomed {
            h,
            generation,
            kept: BTreeMap::new(),
            overview_bytes: 0,
        };
        zoomed.quality("medium");
        zoomed.tick();
        zoomed
    }

    fn quality(&mut self, quality: &str) {
        self.h.send(&format!(
            r#"{{"type":"settings","quality":"{quality}","scale":"fit","maxFps":30}}"#
        ));
    }

    fn view(&mut self, x: i32, y: i32, zoom: f64) {
        let (generation, side) = (self.generation, (f64::from(SIDE) / zoom) as u32);
        self.h.send(&format!(
            r#"{{"type":"detail-view","generation":{generation},"region":{{"x":{x},"y":{y},"width":{side},"height":{side}}},"zoom":{zoom}}}"#
        ));
    }

    /// A tick whose frames the browser draws and acknowledges `delay` later.
    fn tick_after(&mut self, delay: Duration) -> Vec<Outgoing> {
        let out = self.h.tick();
        self.h.now += delay;
        let mut last = None;
        for message in &out {
            if let Outgoing::Binary(bytes) = message {
                if bytes[0] == 2 {
                    self.overview_bytes += bytes.len();
                }
                if bytes[0] == 2 || bytes[0] == 5 {
                    last = Some(seq_of(bytes));
                }
            }
        }
        for tile in detail(&out) {
            if tile.format == 4 {
                assert!(
                    self.kept.remove(&(tile.x, tile.y)).is_some(),
                    "forgets a kept tile"
                );
            } else {
                self.kept.insert((tile.x, tile.y), tile);
            }
        }
        if let Some(seq) = last {
            self.h.send(&format!(r#"{{"type":"ack","seq":{seq}}}"#));
        }
        out
    }

    fn tick(&mut self) -> Vec<Outgoing> {
        self.tick_after(Duration::from_millis(300))
    }

    /// Ticks for `time`, returning every detail tile that went out.
    fn run(&mut self, time: Duration) -> Vec<Got> {
        let until = self.h.now + time;
        let mut all = Vec::new();
        while self.h.now < until {
            all.extend(detail(&self.tick()));
        }
        all
    }
}

const LONG: Duration = Duration::from_secs(20);

fn places(tiles: &[Got]) -> BTreeSet<(u16, u16)> {
    tiles
        .iter()
        .map(|tile| (tile.x / 128, tile.y / 128))
        .collect()
}

#[test]
fn s1_pan_sends_only_missing_tiles() {
    let mut z = Zoomed::new(Mode::Watch);
    z.view(0, 0, 4.0);
    let first = z.run(LONG);
    // 400 pixels on view and 60 of margin: four tiles each way.
    assert_eq!(places(&first).len(), 16);
    assert_eq!(first.len(), 16, "each tile once at Medium");
    let overview = z.overview_bytes;
    z.view(200, 0, 4.0);
    let panned = z.run(LONG);
    // On view now to 600, and to 660 with the margin: columns 4 and 5.
    assert!(places(&panned)
        .iter()
        .all(|&(column, _)| (4..=5).contains(&column)));
    assert_eq!(panned.len(), 8);
    assert_eq!(
        z.overview_bytes, overview,
        "the whole screen is not sent again"
    );
}

#[test]
fn s2_visible_tiles_first_from_the_centre() {
    let mut z = Zoomed::new(Mode::Watch);
    z.view(640, 640, 4.0);
    let all = z.run(LONG);
    let order: Vec<_> = all
        .iter()
        .map(|tile| (tile.x / 128, tile.y / 128))
        .collect();
    // On view: 640 to 1040, tiles 5 to 8. The middle four come first.
    let middle: BTreeSet<_> = [(6, 6), (6, 7), (7, 6), (7, 7)].into();
    assert_eq!(order[..4].iter().copied().collect::<BTreeSet<_>>(), middle);
    let on_view = |&(x, y): &(u16, u16)| (5..=8).contains(&x) && (5..=8).contains(&y);
    assert!(order[..16].iter().all(on_view));
    assert!(
        order.len() > 16 && !order[16..].iter().any(on_view),
        "then the margin"
    );

    // A changed tile on view goes before missing ones.
    z.view(768, 640, 4.0);
    z.h.screen.lock().unwrap().paint = noise(Rect::new(1030, 1030, 8, 8), 9);
    let next = z.run(LONG);
    assert_eq!((next[0].x / 128, next[0].y / 128), (8, 8));
}

#[test]
fn s3_readable_then_full_quality() {
    let mut z = Zoomed::new(Mode::Watch);
    z.quality("high");
    z.view(0, 0, 4.0);
    let sent = z.run(LONG);
    let mut lengths: BTreeMap<_, Vec<usize>> = BTreeMap::new();
    for tile in &sent {
        lengths
            .entry((tile.x / 128, tile.y / 128))
            .or_default()
            .push(tile.length);
    }
    for ((column, row), sizes) in lengths {
        assert_eq!(sizes.len(), 2, "readable, then sharp: {column},{row}");
        assert!(sizes[1] > sizes[0]);
    }

    // On a link that carries the whole view at once, the first pass is skipped.
    let mut fast = Zoomed::new(Mode::Watch);
    fast.quality("high");
    fast.h.screen.lock().unwrap().paint = noise(Rect::new(0, 0, SIDE, SIDE), 2);
    for _ in 0..3 {
        fast.tick_after(Duration::from_millis(1));
        fast.h.screen.lock().unwrap().paint = noise(Rect::new(0, 0, SIDE, SIDE), 3);
    }
    fast.view(0, 0, 4.0);
    let sent = fast.run(LONG);
    assert_eq!(sent.len(), 16);
}

#[test]
fn s4_parts_fit_the_link_and_new_views_overtake() {
    let mut z = Zoomed::new(Mode::Watch);
    z.quality("extra-high");
    z.view(0, 0, 2.0);
    let mut parts = 0;
    for _ in 0..4 {
        let out = z.tick();
        for message in detail_messages(&out) {
            parts += 1;
            // One tile may run over what was left.
            assert!(message.len() <= 256 * 1024 && message.len() < 100 * 1024);
        }
    }
    assert!(parts >= 3);
    let before = places(&z.kept.values().cloned().collect::<Vec<_>>());
    assert!(before.len() < 49, "the first view is not finished");
    // The person moves on: nothing more of the view they left.
    z.view(1200, 1200, 4.0);
    let sent = places(&z.run(LONG));
    assert!(sent.iter().all(|&(x, y)| x >= 8 && y >= 8), "{sent:?}");
}

#[test]
fn s5_changed_tiles_off_view_are_forgotten() {
    let mut z = Zoomed::new(Mode::Watch);
    z.view(0, 0, 4.0);
    z.run(LONG);
    z.view(1200, 1200, 4.0);
    z.run(LONG);
    assert!(z.kept.contains_key(&(0, 0)));
    z.h.screen.lock().unwrap().paint = noise(Rect::new(0, 0, 40, 40), 5);
    let sent = z.run(Duration::from_secs(2));
    assert_eq!(sent.len(), 1);
    assert_eq!((sent[0].format, sent[0].length), (4, 0));
    assert!(!z.kept.contains_key(&(0, 0)));
    z.view(0, 0, 4.0);
    assert_eq!(places(&z.run(LONG)), [(0, 0)].into());
}

#[test]
fn s5_damage_without_a_change_sends_nothing() {
    let mut z = Zoomed::new(Mode::Watch);
    z.view(0, 0, 4.0);
    z.run(LONG);
    z.h.screen.lock().unwrap().paint = noise(Rect::new(0, 0, SIDE, SIDE), 1);
    assert!(z.run(Duration::from_secs(3)).is_empty());
}

fn grids(out: &[Outgoing]) -> Vec<serde_json::Value> {
    texts(out)
        .into_iter()
        .filter(|m| m["type"] == "detail-grid")
        .collect()
}

#[test]
fn s7_scale_holds_within_15_percent() {
    let mut z = Zoomed::new(Mode::Watch);
    z.view(0, 0, 2.0);
    let first = grids(&z.tick());
    assert_eq!(first[0]["width"], 800);
    assert_eq!(first[0]["generation"], z.generation);
    z.view(0, 0, 2.2);
    assert!(grids(&z.tick()).is_empty());
    z.view(0, 0, 3.0);
    let second = grids(&z.tick());
    assert_eq!(second[0]["width"], 1200);
    assert_ne!(second[0]["grid"], first[0]["grid"]);
}

#[test]
fn s8_tile_limit() {
    // 4 × 1100 tiles of one colour, seen a stretch at a time.
    let mut h = harness_with(
        Mode::Watch,
        vec![display("A", 0, 512, 16_000), display("B", 512, 512, 16_000)],
    );
    h.send(r#"{"type":"hello","codecs":["jpeg"],"viewport":{"width":200,"height":200,"pixelRatio":1},"detailTiles":true}"#);
    let generation = generation_of(&h.send(r#"{"type":"select-display","display":"all"}"#));
    let mut kept = BTreeSet::new();
    for step in 0..20 {
        h.send(&format!(
            r#"{{"type":"detail-view","generation":{generation},"region":{{"x":0,"y":{},"width":1024,"height":800}},"zoom":5}}"#,
            step * 790
        ));
        for _ in 0..30 {
            let out = h.tick();
            for tile in detail(&out) {
                if tile.format == 4 {
                    assert!(kept.remove(&(tile.x, tile.y)));
                } else {
                    kept.insert((tile.x, tile.y));
                }
            }
            if let Some(Outgoing::Binary(bytes)) = out
                .iter()
                .rfind(|m| matches!(m, Outgoing::Binary(b) if b[0] == 2 || b[0] == 5))
            {
                h.send(&format!(r#"{{"type":"ack","seq":{}}}"#, seq_of(bytes)));
            }
            assert!(kept.len() <= 1024, "{}", kept.len());
        }
    }
}

#[test]
fn s9_new_generation_clears_tiles() {
    let mut z = Zoomed::new(Mode::Watch);
    z.view(0, 0, 4.0);
    z.run(LONG);
    z.h.screen.lock().unwrap().layout_changed = true;
    let out = z.tick();
    assert_ne!(generation_of(&out), z.generation);
    assert!(detail(&out).is_empty());
    // A view of the old generation asks for nothing.
    z.view(400, 400, 4.0);
    assert!(z.run(Duration::from_secs(3)).is_empty());
    z.generation = generation_of(&out);
    z.view(0, 0, 4.0);
    let again = z.run(LONG);
    assert_eq!(again.len(), 16, "all of it, nothing kept from before");
}

#[test]
fn s9_a_keyframe_request_starts_the_tiles_again() {
    let mut z = Zoomed::new(Mode::Watch);
    z.view(0, 0, 4.0);
    z.run(LONG);
    z.h.send(r#"{"type":"keyframe"}"#);
    let out = z.tick();
    assert_eq!(frames(&out)[0][2] & FLAG_KEYFRAME, FLAG_KEYFRAME);
    assert_eq!(grids(&out).len(), 1);
    assert_eq!(z.run(LONG).len(), 16);
}

#[test]
fn s9_zooming_out_and_straight_back_in_sends_the_tiles_again() {
    let mut z = Zoomed::new(Mode::Watch);
    z.view(0, 0, 4.0);
    z.run(LONG);
    let generation = z.generation;
    z.h.send(&format!(
        r#"{{"type":"detail-view","generation":{generation},"region":null,"zoom":1}}"#
    ));
    z.view(0, 0, 4.0);
    assert_eq!(z.run(LONG).len(), 16);
}

#[test]
fn s10_detail_view_is_bounded_and_never_input() {
    let mut z = Zoomed::new(Mode::Watch);
    let generation = z.generation;
    for (region, zoom) in [
        (r#"{"x":-1,"y":0,"width":400,"height":400}"#, "4"),
        (r#"{"x":0,"y":0,"width":4294967295,"height":400}"#, "4"),
        (r#"{"x":1500,"y":0,"width":400,"height":400}"#, "4"),
        (r#"{"x":0,"y":0,"width":0,"height":400}"#, "4"),
        (r#"{"x":0,"y":0,"width":400,"height":400}"#, "50"),
        (r#"{"x":0,"y":0,"width":400,"height":400}"#, "0.5"),
    ] {
        z.h.send(&format!(
            r#"{{"type":"detail-view","generation":{generation},"region":{region},"zoom":{zoom}}}"#
        ));
        let out = z.tick();
        assert!(
            grids(&out).is_empty() && detail(&out).is_empty(),
            "{region} {zoom}"
        );
    }
    // Of several at once the last is used, and then none for 100 ms.
    z.view(0, 0, 4.0);
    z.view(400, 400, 4.0);
    let first = z.tick_after(Duration::ZERO);
    assert_eq!(grids(&first).len(), 1);
    z.view(0, 0, 2.0);
    let soon = z.h.session.tick(z.h.now + Duration::from_millis(50));
    assert!(grids(&soon).is_empty());
    let later = z.h.session.tick(z.h.now + Duration::from_millis(200));
    assert_eq!(grids(&later).len(), 1);

    let mut control = Zoomed::new(Mode::Control);
    control.view(0, 0, 4.0);
    control.run(Duration::from_secs(2));
    assert!(control.h.recorder.take().is_empty());
}

#[test]
fn s11_whole_picture_without_detail() {
    let mut h = harness_with(Mode::Watch, vec![display("A", 0, SIDE, SIDE)]);
    let hello = HELLO.replace(r#","detailTiles":true"#, r#","viewportCrop":true"#);
    assert!(texts(&h.send(&hello))
        .iter()
        .all(|message| message["viewportGeneration"].is_null()));
    h.send(r#"{"type":"detail-view","generation":1,"region":{"x":0,"y":0,"width":400,"height":400},"zoom":4}"#);
    let out = h.tick();
    assert!(!frames(&out).is_empty());
    assert!(detail(&out).is_empty() && grids(&out).is_empty());
}

#[test]
fn s13_figures_time_the_view() {
    let mut z = Zoomed::new(Mode::Watch);
    z.quality("high");
    z.view(0, 0, 4.0);
    z.run(LONG);
    let (figures, _) = z.h.session.take_figures();
    assert_eq!((figures.views.readable, figures.views.sharp), (1, 1));
    assert!(figures.views.readable_time < figures.views.sharp_time);
    // Back to a view that is all there: nobody waited for it.
    z.view(0, 0, 3.9);
    z.run(LONG);
    let (figures, _) = z.h.session.take_figures();
    assert_eq!((figures.views.readable, figures.views.sharp), (0, 0));
}

#[test]
fn quality_rising_while_zoomed_waits_for_the_whole_picture() {
    let mut z = Zoomed::new(Mode::Watch);
    z.view(0, 0, 4.0);
    z.run(LONG);
    let overview = z.overview_bytes;
    z.quality("extra-high");
    assert!(!z.run(LONG).is_empty(), "the tiles on view sharpen");
    assert_eq!(z.overview_bytes, overview);
    z.h.send(&format!(
        r#"{{"type":"detail-view","generation":{},"region":null,"zoom":1}}"#,
        z.generation
    ));
    let out = z.tick();
    assert_eq!(frames(&out)[0][2] & FLAG_KEYFRAME, FLAG_KEYFRAME);
}
