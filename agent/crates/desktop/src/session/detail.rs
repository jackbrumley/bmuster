//! Sharp detail of the part on view while zoomed in (SPEC-SHARP-PICTURE).
//!
//! The display at one scale is a grid of 128×128 tiles. The browser keeps
//! the tiles it was sent and this keeps the record of them, so a pan sends
//! only what is missing. What to send next is decided here, a little at a
//! time: changed and missing tiles on view first (readable), then the same
//! tiles at full quality once the view is still, then a margin around it.

use super::viewport::{Picture, ViewRequest};
use crate::auto_quality::Level;
use crate::capture::{Damage, Frame, Rect, BYTES_PER_PIXEL};
use crate::encode::scale;
use crate::encode::tiles::{encode_tile, EncodeError};
use crate::frame::{Tile, TileData};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

pub const TILE: u32 = 128;
/// Tiles the browser keeps (about 64 MB of pixels).
const MAX_TILES: usize = 1024;
/// How long the view, and a tile, are still before they are sharpened.
const STILL: Duration = Duration::from_millis(500);
/// The grid stays while the wanted scale is within this of it.
const SCALE_SLACK: f64 = 0.15;
/// The margin around the view, on each side.
const MARGIN: f64 = 0.15;
/// What a tile takes at High, for judging whether a link is fast.
const SHARP_TILE_BYTES: u64 = 8 * 1024;

type Place = (u32, u32);

#[derive(Debug, Clone, Copy, PartialEq)]
struct Grid {
    number: u32,
    /// Grid pixels to a captured pixel, at most 1.
    scale: f64,
    width: u32,
    height: u32,
    source: (u32, u32),
}

impl Grid {
    fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn rect(&self, (column, row): Place) -> Rect {
        let (x, y) = (column * TILE, row * TILE);
        Rect::new(
            x as i32,
            y as i32,
            TILE.min(self.width - x),
            TILE.min(self.height - y),
        )
    }

    /// The tiles touching `area`, which is in captured pixels.
    fn tiles(&self, area: Rect) -> Span {
        let axis = |start: i32, length: u32, from: u32, to: u32| {
            let from = u64::from(from.max(1));
            let start = u64::from(start.max(0) as u32);
            let first = start * u64::from(to) / from;
            // Grown by a pixel: a grid pixel covers several captured ones.
            let end = ((start + u64::from(length)) * u64::from(to) / from + 1).min(u64::from(to));
            let first = first.min(end.saturating_sub(1));
            (
                (first / u64::from(TILE)) as u32,
                end.div_ceil(u64::from(TILE)) as u32,
            )
        };
        let (left, right) = axis(area.x, area.width, self.source.0, self.width);
        let (top, bottom) = axis(area.y, area.height, self.source.1, self.height);
        Span {
            left,
            top,
            right,
            bottom,
        }
    }
}

/// Tiles from `left`, `top` up to but not including `right`, `bottom`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct Span {
    left: u32,
    top: u32,
    right: u32,
    bottom: u32,
}

impl Span {
    fn contains(&self, (column, row): Place) -> bool {
        (self.left..self.right).contains(&column) && (self.top..self.bottom).contains(&row)
    }

    fn len(&self) -> u64 {
        u64::from(self.right - self.left) * u64::from(self.bottom - self.top)
    }

    /// Twice the distance from the middle, squared: enough to sort by.
    fn off_centre(&self, (column, row): Place) -> u64 {
        let x = i64::from(column * 2 + 1) - i64::from(self.left + self.right);
        let y = i64::from(row * 2 + 1) - i64::from(self.top + self.bottom);
        (x * x + y * y) as u64
    }

    /// Every tile, from the centre out.
    fn centre_out(&self) -> Vec<Place> {
        let mut places: Vec<Place> = (self.top..self.bottom)
            .flat_map(|row| (self.left..self.right).map(move |column| (column, row)))
            .collect();
        places.sort_by_key(|&place| (self.off_centre(place), place.1, place.0));
        places
    }
}

/// A tile the browser has.
#[derive(Debug, Clone, Copy)]
struct Kept {
    /// Of the captured pixels it was made from.
    hash: u64,
    quality: u8,
    changed: Option<Instant>,
    /// It no longer looks like the screen, and is on view.
    stale: bool,
}

/// When everything on view reached a state, for the figures.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reached {
    No,
    /// With this frame, once it is acknowledged.
    With(u32),
    Counted,
}

/// What is on view and where, once worked out against the captured frame.
#[derive(Debug, Clone, Copy)]
struct Look {
    grid: Grid,
    view: Span,
    margin: Span,
}

/// Room and quality for one tick.
#[derive(Debug, Clone, Copy)]
pub(super) struct Allowance {
    pub bytes: u64,
    /// The quality level's JPEG quality.
    pub quality: u8,
    /// Bytes a second the link carries, once known.
    pub rate: Option<u64>,
}

/// How long views took, summed (SPEC-DIAGNOSTICS 3).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ViewFigures {
    pub readable: u64,
    pub readable_time: Duration,
    pub sharp: u64,
    pub sharp_time: Duration,
}

#[derive(Default)]
pub(super) struct Detail {
    look: Option<Look>,
    /// What `look` was worked out from.
    seen: Option<(ViewRequest, Rect, f64, (u32, u32))>,
    since: Option<Instant>,
    grids: u32,
    kept: HashMap<Place, Kept>,
    forget: Vec<Place>,
    readable: Option<Reached>,
    sharp: Option<Reached>,
    pixels: Option<Frame>,
    scratch: Vec<u8>,
    figures: ViewFigures,
}

impl Detail {
    /// Forgets every tile: another screen, or a browser that starts again.
    pub fn restart(&mut self) {
        self.look = None;
        self.seen = None;
        self.since = None;
        self.kept.clear();
        self.forget.clear();
        self.readable = None;
        self.sharp = None;
    }

    pub fn active(&self) -> bool {
        self.look.is_some()
    }

    pub fn take_figures(&mut self) -> ViewFigures {
        std::mem::take(&mut self.figures)
    }

    /// Brings the grid and the tiles on view up to date with what the viewer
    /// asked for. True when the browser has to hear of a new grid.
    pub fn look_at(
        &mut self,
        picture: &Picture,
        source: (u32, u32),
        quality: u8,
        now: Instant,
    ) -> bool {
        let fit = picture.factor(source.0, source.1);
        let Some(request) = picture.view else {
            self.restart();
            return false;
        };
        let seen = (request, picture.display, fit, source);
        if self.seen == Some(seen) {
            return false;
        }
        let Some((area, wanted)) = picture.detail(request, source, fit) else {
            self.restart();
            return false;
        };
        let old = self.look.map(|look| look.grid);
        let grid = old.filter(|grid| {
            grid.source == source
                && grid.scale > fit
                && (wanted / grid.scale - 1.0).abs() <= SCALE_SLACK
        });
        let new_grid = grid.is_none();
        let grid = grid.unwrap_or_else(|| {
            self.kept.clear();
            self.forget.clear();
            self.grids = self.grids.wrapping_add(1);
            let (width, height) = scale::scaled_size(source.0, source.1, wanted);
            Grid {
                number: self.grids,
                scale: wanted,
                width,
                height,
                source,
            }
        });
        let view = grid.tiles(area);
        let (dx, dy) = (
            (f64::from(area.width) * MARGIN) as i32,
            (f64::from(area.height) * MARGIN) as i32,
        );
        let whole = Rect::new(0, 0, source.0, source.1);
        let margin = Rect::new(
            area.x - dx,
            area.y - dy,
            area.width + 2 * dx as u32,
            area.height + 2 * dy as u32,
        );
        let margin = grid.tiles(margin.intersect(&whole).unwrap_or(area));
        self.look = Some(Look { grid, view, margin });
        self.seen = Some(seen);
        self.since = Some(now);
        // A view that was all there already took no time worth counting.
        let lacks = |test: &dyn Fn(&Kept) -> bool| {
            view.centre_out()
                .iter()
                .any(|place| self.kept.get(place).is_none_or(test))
        };
        self.readable = lacks(&|kept| kept.stale).then_some(Reached::No);
        self.sharp = lacks(&|kept| kept.stale || kept.quality < quality).then_some(Reached::No);
        new_grid
    }

    /// The grid's number and size, for `detail-grid` and each part.
    pub fn grid(&self) -> Option<(u32, u32, u32)> {
        self.look
            .map(|look| (look.grid.number, look.grid.width, look.grid.height))
    }

    /// The screen changed: tiles on view are due again, and the browser
    /// drops the others.
    pub fn changed(&mut self, damage: &Damage, source: &Frame, now: Instant) {
        let Some(Look { grid, view, .. }) = self.look else {
            return;
        };
        let touched: HashSet<Place> = match damage {
            Damage::None => return,
            Damage::Unknown => self.kept.keys().copied().collect(),
            Damage::Rects(rects) => rects
                .iter()
                .map(|rect| grid.tiles(*rect))
                .collect::<HashSet<_>>()
                .into_iter()
                .flat_map(|span| {
                    (span.top..span.bottom).flat_map(move |row| {
                        (span.left..span.right).map(move |column| (column, row))
                    })
                })
                .collect(),
        };
        for place in touched {
            let Some(kept) = self.kept.get_mut(&place) else {
                continue;
            };
            let same = hash(
                source,
                scale::source_of(source, grid.size(), grid.rect(place)),
            ) == kept.hash;
            if same {
                kept.stale = false;
            } else if view.contains(place) {
                kept.stale = true;
                kept.changed = Some(now);
            } else {
                self.kept.remove(&place);
                self.forget.push(place);
            }
        }
    }

    /// Changed and missing tiles on view, centre out, up to the allowance.
    /// The flag says that nothing on view is left to send.
    pub fn on_view(
        &mut self,
        source: &Frame,
        allowance: Allowance,
    ) -> Result<(Vec<Tile>, bool), EncodeError> {
        let Some(look) = self.look else {
            return Ok((Vec::new(), true));
        };
        let mut tiles: Vec<Tile> = Vec::new();
        for place in std::mem::take(&mut self.forget) {
            tiles.push(tile(look.grid, place, TileData::Forget));
        }
        let places = look.view.centre_out();
        let changed = places
            .iter()
            .filter(|place| self.kept.get(place).is_some_and(|kept| kept.stale));
        let missing = places.iter().filter(|place| !self.kept.contains_key(place));
        let due: Vec<Place> = changed.chain(missing).copied().collect();
        let quality = if allowance
            .rate
            .is_some_and(|rate| look.view.len() * SHARP_TILE_BYTES <= rate / 4)
        {
            allowance.quality
        } else {
            allowance.quality.min(Level::Medium.jpeg())
        };
        let done = self.send(source, look, &due, quality, allowance.bytes, &mut tiles)?;
        Ok((tiles, done))
    }

    /// With nothing left on view: the same tiles at full quality once they
    /// and the view are still, then the margin.
    pub fn idle(
        &mut self,
        source: &Frame,
        allowance: Allowance,
        now: Instant,
    ) -> Result<Vec<Tile>, EncodeError> {
        let still =
            |at: Option<Instant>| at.is_none_or(|at| now.saturating_duration_since(at) >= STILL);
        let mut tiles = Vec::new();
        let Some(look) = self.look.filter(|_| still(self.since)) else {
            return Ok(tiles);
        };
        let soft: Vec<Place> = look
            .view
            .centre_out()
            .into_iter()
            .filter(|place| {
                self.kept
                    .get(place)
                    .is_some_and(|kept| kept.quality < allowance.quality && still(kept.changed))
            })
            .collect();
        let quality = allowance.quality;
        if self.send(source, look, &soft, quality, allowance.bytes, &mut tiles)? {
            let margin: Vec<Place> = look
                .margin
                .centre_out()
                .into_iter()
                .filter(|place| !self.kept.contains_key(place))
                .collect();
            let quality = quality.min(Level::Medium.jpeg());
            self.send(source, look, &margin, quality, allowance.bytes, &mut tiles)?;
        }
        Ok(tiles)
    }

    /// Encodes `places` until `tiles` holds `bytes`. True when all went in.
    fn send(
        &mut self,
        source: &Frame,
        look: Look,
        places: &[Place],
        quality: u8,
        bytes: u64,
        tiles: &mut Vec<Tile>,
    ) -> Result<bool, EncodeError> {
        self.make_room(look, places, tiles);
        let mut size: u64 = tiles.iter().map(|tile| tile.encoded_len() as u64).sum();
        for &place in places {
            if size >= bytes {
                return Ok(false);
            }
            let rect = look.grid.rect(place);
            let pixels = match &mut self.pixels {
                Some(pixels) if (pixels.width, pixels.height) == (rect.width, rect.height) => {
                    pixels
                }
                slot => slot.insert(Frame::new(rect.width, rect.height)),
            };
            scale::sample_part(source, look.grid.size(), rect, pixels);
            let at = Rect::new(0, 0, rect.width, rect.height);
            let data = encode_tile(pixels, at, quality, &mut self.scratch)?;
            // One colour is exact at any quality.
            let quality = match data {
                TileData::Solid(_) => u8::MAX,
                TileData::Jpeg(_) | TileData::Forget => quality,
            };
            let changed = self.kept.get(&place).and_then(|kept| kept.changed);
            self.kept.insert(
                place,
                Kept {
                    hash: hash(source, scale::source_of(source, look.grid.size(), rect)),
                    quality,
                    changed,
                    stale: false,
                },
            );
            let tile = tile(look.grid, place, data);
            size += tile.encoded_len() as u64;
            tiles.push(tile);
        }
        Ok(true)
    }

    /// Makes room for `places` within [`MAX_TILES`], furthest tiles first and
    /// before the new ones, so the browser never holds more. What is on view
    /// and its margin are far fewer than that.
    fn make_room(&mut self, look: Look, places: &[Place], tiles: &mut Vec<Tile>) {
        let new = places
            .iter()
            .filter(|place| !self.kept.contains_key(place))
            .count();
        let over = (self.kept.len() + new).saturating_sub(MAX_TILES);
        if over == 0 {
            return;
        }
        let mut old: Vec<Place> = self
            .kept
            .keys()
            .filter(|&&place| !look.margin.contains(place))
            .copied()
            .collect();
        old.sort_by_key(|&place| std::cmp::Reverse((look.view.off_centre(place), place)));
        for place in old.into_iter().take(over) {
            self.kept.remove(&place);
            tiles.push(tile(look.grid, place, TileData::Forget));
        }
    }

    /// Notes with which frame the view became readable, and sharp.
    pub fn went_out(&mut self, seq: u32, quality: u8) {
        let Some(look) = self.look else { return };
        let all = |test: &dyn Fn(&Kept) -> bool| {
            look.view
                .centre_out()
                .iter()
                .all(|place| self.kept.get(place).is_some_and(test))
        };
        if self.readable == Some(Reached::No) && all(&|kept| !kept.stale) {
            self.readable = Some(Reached::With(seq));
        }
        if self.sharp == Some(Reached::No) && all(&|kept| !kept.stale && kept.quality >= quality) {
            self.sharp = Some(Reached::With(seq));
        }
    }

    pub fn acknowledged(&mut self, ack: u32, now: Instant) {
        let Some(since) = self.since else { return };
        let took = now.saturating_duration_since(since);
        let arrived = |reached: &mut Option<Reached>| match *reached {
            Some(Reached::With(seq)) if crate::pacing::seq_at_or_before(seq, ack) => {
                *reached = Some(Reached::Counted);
                true
            }
            _ => false,
        };
        if arrived(&mut self.readable) {
            self.figures.readable += 1;
            self.figures.readable_time += took;
        }
        if arrived(&mut self.sharp) {
            self.figures.sharp += 1;
            self.figures.sharp_time += took;
        }
    }
}

fn tile(grid: Grid, place: Place, data: TileData) -> Tile {
    let rect = grid.rect(place);
    Tile {
        x: rect.x as u16,
        y: rect.y as u16,
        w: rect.width as u16,
        h: rect.height as u16,
        data,
    }
}

/// A quick fingerprint of the pixels in `rect`, to tell whether they changed.
fn hash(frame: &Frame, rect: Rect) -> u64 {
    let start = rect.x as usize * BYTES_PER_PIXEL;
    let end = start + rect.width as usize * BYTES_PER_PIXEL;
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    let mut add = |word: u64| {
        hash = (hash ^ word).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        hash ^= hash >> 32;
    };
    for y in rect.y as u32..rect.y as u32 + rect.height {
        let mut words = frame.row(y)[start..end].chunks_exact(8);
        for word in &mut words {
            add(word
                .iter()
                .rev()
                .fold(0, |all, &byte| all << 8 | u64::from(byte)));
        }
        add(words
            .remainder()
            .iter()
            .fold(0, |all, &byte| all << 8 | u64::from(byte)));
    }
    hash
}
