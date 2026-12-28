//! One stream's video: captured frames, scaled when asked, diffed into
//! tiles and packed into tile batches (SPEC-DESKTOP 4.2). The session
//! decides when to capture; this decides what goes out.

use super::detail::{Allowance, Detail, ViewFigures};
use super::viewport::Picture;
use super::{text, Outgoing};
use crate::capture::{view_id, Capturer, Damage, DisplayInfo, Frame, View};
use crate::control::{AgentMessage, Codec};
use crate::encode::{scale, tiles::TileEncoder};
use crate::frame::{self, FrameInfo, Tile};
use crate::pacing::Sent;
use std::time::{Duration, Instant};

/// The stream parameters a `stream` message announces.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct StreamKey {
    pub view: View,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

impl StreamKey {
    /// The frame header's display byte: the index, or 255 for all screens.
    pub fn wire_display(&self) -> u8 {
        match self.view {
            View::Display(index) => u8::try_from(index).unwrap_or(u8::MAX - 1),
            View::All => u8::MAX,
        }
    }
}

/// While zoomed in, the whole picture is brought up to date this often at most.
const OVERVIEW_EVERY: Duration = Duration::from_secs(1);
/// And it takes at most one part in this many of what the link carries.
const OVERVIEW_SHARE: u32 = 4;
/// Changed areas remembered for the whole picture before it is all compared.
const MAX_PENDING_RECTS: usize = 256;

/// Where what goes out is put: the messages, and what they amount to.
struct Going<'a> {
    messages: &'a mut Vec<Outgoing>,
    sent: Vec<Sent>,
}

/// What one capture tick asks of the video.
#[derive(Debug, Clone, Copy)]
pub(super) struct Tick {
    pub now: Instant,
    pub pts: u64,
    /// Every tile of the whole picture is wanted.
    pub keyframe: bool,
    /// Only because the quality rose, so it can wait while zoomed in.
    pub only_refresh: bool,
    pub allowance: Allowance,
}

pub(super) struct Video {
    encoder: TileEncoder,
    /// The downscaled frame, when the scale is below 1.
    scaled: Frame,
    stream: Option<StreamKey>,
    detail: Detail,
    /// What changed since the whole picture last went out.
    pending: Damage,
    /// The quality rose while zoomed in: the whole picture shows it next time.
    refresh_owed: bool,
    next_overview: Option<Instant>,
    seq: u32,
    figures: Figures,
}

/// What the video did since the figures were last taken (SPEC-DIAGNOSTICS 3).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Figures {
    pub frames_sent: u64,
    /// Captures made, and the time they took.
    pub captures: u64,
    pub capture_time: Duration,
    /// Encodes made (scaling included), and the time they took.
    pub encodes: u64,
    pub encode_time: Duration,
    pub bytes_sent: u64,
    pub tiles_sent: u64,
    /// Capture ticks skipped because the viewer was behind.
    pub dropped_frames: u64,
    /// How long zoomed views took (SPEC-SHARP-PICTURE).
    pub views: ViewFigures,
}

impl Video {
    pub fn new() -> Self {
        Video {
            encoder: TileEncoder::new(),
            scaled: Frame::new(0, 0),
            stream: None,
            detail: Detail::default(),
            pending: Damage::None,
            refresh_owed: false,
            next_overview: None,
            seq: 0,
            figures: Figures::default(),
        }
    }

    /// The whole picture's stream, which places the cursor too.
    pub fn stream(&self) -> Option<StreamKey> {
        self.stream
    }

    /// The seq of the last frame (0 before the first).
    pub fn seq(&self) -> u32 {
        self.seq
    }

    /// The figures since the last call, which starts them again.
    pub fn take_figures(&mut self) -> Figures {
        let mut figures = std::mem::take(&mut self.figures);
        figures.views = self.detail.take_figures();
        figures
    }

    /// A capture tick skipped because the viewer was behind.
    pub fn dropped(&mut self) {
        self.figures.dropped_frames += 1;
    }

    /// The viewer went back to the whole picture.
    pub fn left_detail(&mut self) {
        self.detail.restart();
    }

    /// The next frame covers every tile.
    pub fn refresh(&mut self) {
        self.encoder.reset();
        self.detail.restart();
    }

    /// A new page (`hello`): every tile, and the `stream` message again.
    pub fn restart(&mut self) {
        self.refresh();
        self.stream = None;
    }

    /// The browser drew everything up to `seq`.
    pub fn acknowledged(&mut self, seq: u32, now: Instant) {
        self.detail.acknowledged(seq, now);
    }

    /// Captures, and encodes what the viewer needs next: the whole picture,
    /// or while zoomed in the sharp tiles on view, the whole picture's
    /// changes, and then what makes the view better still. Returns what went
    /// out; nothing when there is nothing to send.
    pub fn produce(
        &mut self,
        capturer: &mut dyn Capturer,
        picture: &Picture,
        generation: Option<u32>,
        tick: Tick,
        out: &mut Vec<Outgoing>,
    ) -> Result<Vec<Sent>, String> {
        let captured = Instant::now();
        let damage = capturer.capture(tick.keyframe).map_err(|e| e.0)?;
        self.figures.captures += 1;
        self.figures.capture_time += captured.elapsed();
        let encoding = Instant::now();
        let source = capturer.frame();
        let view = capturer.view();
        let fit = picture.factor(source.width, source.height);
        let (width, height) = scale::scaled_size(source.width, source.height, fit);
        let key = StreamKey {
            view,
            width,
            height,
            scale: if (width, height) == (source.width, source.height) {
                1.0
            } else {
                fit
            },
        };
        let mut going = Going {
            messages: out,
            sent: Vec::new(),
        };
        self.detail.changed(&damage, source, tick.now);
        add_damage(&mut self.pending, damage);
        let new_grid = self.detail.look_at(
            picture,
            (source.width, source.height),
            tick.allowance.quality,
            tick.now,
        );
        let zoomed = self.detail.active();
        if zoomed && tick.keyframe && tick.only_refresh {
            self.refresh_owed = true;
        }
        let keyframe = self.stream != Some(key)
            || (tick.keyframe && !(zoomed && tick.only_refresh))
            || (!zoomed && self.refresh_owed);
        if keyframe || !zoomed {
            self.overview(source, key, keyframe, capturer.displays(), tick, &mut going)?;
        }
        if let (true, Some(generation), Some((grid, width, height))) =
            (new_grid, generation, self.detail.grid())
        {
            going.messages.push(text(AgentMessage::DetailGrid {
                generation,
                grid,
                width,
                height,
            }));
        }
        if zoomed && !keyframe {
            let (tiles, done) = self
                .detail
                .on_view(source, tick.allowance)
                .map_err(|e| e.0)?;
            self.detail_parts(key, tiles, tick, &mut going);
            if done {
                if self.next_overview.is_none_or(|next| tick.now >= next) {
                    self.overview(source, key, false, capturer.displays(), tick, &mut going)?;
                }
                if going.sent.is_empty() {
                    let tiles = self
                        .detail
                        .idle(source, tick.allowance, tick.now)
                        .map_err(|e| e.0)?;
                    self.detail_parts(key, tiles, tick, &mut going);
                }
            }
        }
        self.figures.encodes += 1;
        self.figures.encode_time += encoding.elapsed();
        Ok(going.sent)
    }

    fn next_seq(&mut self) -> u32 {
        self.seq = match self.seq.wrapping_add(1) {
            0 => 1,
            seq => seq,
        };
        self.seq
    }

    /// Sharp tiles, in messages the browser draws as each one arrives. They
    /// count as one thing sent, acknowledged with the last.
    fn detail_parts(
        &mut self,
        key: StreamKey,
        tiles: Vec<Tile>,
        tick: Tick,
        going: &mut Going<'_>,
    ) {
        let Some((grid, width, height)) = self.detail.grid().filter(|_| !tiles.is_empty()) else {
            return;
        };
        let mut bytes = 0;
        let mut rest = &tiles[..];
        while !rest.is_empty() {
            let mut size = 0;
            let count = rest
                .iter()
                .take_while(|tile| {
                    size += tile.encoded_len();
                    size <= frame::MAX_BATCH_BYTES
                })
                .count()
                .max(1);
            let (part, after) = rest.split_at(count);
            rest = after;
            let info = FrameInfo {
                display: key.wire_display(),
                seq: self.next_seq(),
                pts: tick.pts,
                width: width as u16,
                height: height as u16,
                keyframe: false,
                size_changed: false,
            };
            let message = frame::detail_part(info, grid, part);
            bytes += message.len() as u64;
            going.messages.push(Outgoing::Binary(message));
        }
        self.detail.went_out(self.seq, tick.allowance.quality);
        self.figures.bytes_sent += bytes;
        self.figures.frames_sent += 1;
        self.figures.tiles_sent += tiles.len() as u64;
        going.sent.push(Sent {
            seq: self.seq,
            bytes,
            keyframe: false,
            fill: true,
        });
    }

    /// The whole picture's changed tiles, or every tile.
    fn overview(
        &mut self,
        source: &Frame,
        key: StreamKey,
        keyframe: bool,
        displays: &[DisplayInfo],
        tick: Tick,
        going: &mut Going<'_>,
    ) -> Result<(), String> {
        let StreamKey { width, height, .. } = key;
        let new_stream = self.stream != Some(key);
        let damage = std::mem::replace(&mut self.pending, Damage::None);
        let resampled = (width, height) != (source.width, source.height);
        let damage = if resampled {
            let new_size = (self.scaled.width, self.scaled.height) != (width, height);
            if new_size {
                self.scaled = Frame::new(width, height);
            }
            if new_stream || new_size || damage != Damage::None {
                scale::downscale(source, &mut self.scaled);
            }
            scale::scale_damage(&damage, (source.width, source.height), (width, height))
        } else {
            damage
        };
        let frame = if resampled { &self.scaled } else { source };
        let size_changed = self
            .stream
            .is_some_and(|old| (old.width, old.height) != (width, height));
        let encoded = self
            .encoder
            .encode(frame, &damage, keyframe, tick.allowance.quality)
            .map_err(|e| e.0)?;
        if encoded.tiles.is_empty() && !encoded.keyframe {
            return Ok(());
        }
        if new_stream {
            going.messages.push(text(AgentMessage::Stream {
                display: view_id(displays, key.view),
                codec: Codec::Jpeg,
                width,
                height,
                scale: key.scale,
            }));
            self.stream = Some(key);
        }
        if encoded.keyframe {
            self.refresh_owed = false;
        }
        let info = FrameInfo {
            display: key.wire_display(),
            seq: self.next_seq(),
            pts: tick.pts,
            width: width as u16,
            height: height as u16,
            keyframe: encoded.keyframe,
            size_changed,
        };
        let mut bytes = 0;
        for batch in frame::tile_batches(info, &encoded.tiles, frame::MAX_BATCH_BYTES) {
            bytes += batch.len() as u64;
            going.messages.push(Outgoing::Binary(batch));
        }
        let carried = tick.allowance.rate.map_or(Duration::ZERO, |rate| {
            Duration::from_micros(bytes * 1_000_000 / rate.max(1))
        });
        self.next_overview = Some(tick.now + OVERVIEW_EVERY.max(carried * OVERVIEW_SHARE));
        self.figures.bytes_sent += bytes;
        self.figures.frames_sent += 1;
        self.figures.tiles_sent += encoded.tiles.len() as u64;
        going.sent.push(Sent {
            seq: self.seq,
            bytes,
            keyframe: encoded.keyframe,
            fill: false,
        });
        Ok(())
    }
}

/// Adds what just changed to what the whole picture has yet to show.
fn add_damage(pending: &mut Damage, damage: Damage) {
    *pending = match (std::mem::replace(pending, Damage::None), damage) {
        (Damage::None, damage) | (damage, Damage::None) => damage,
        (Damage::Rects(mut all), Damage::Rects(more))
            if all.len() + more.len() <= MAX_PENDING_RECTS =>
        {
            all.extend(more);
            Damage::Rects(all)
        }
        _ => Damage::Unknown,
    };
}
