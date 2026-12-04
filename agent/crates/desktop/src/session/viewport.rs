//! The viewer can ask for detail within its current capture source.

use crate::capture::Rect;
use crate::control::{Scale, Viewport};
use crate::encode::scale::scaled_size;
use std::time::{Duration, Instant};

const MAX_SOURCE_SIDE: u32 = 16_384;
const MAX_SAMPLED_PIXELS: u64 = 33_554_432;
const MAX_CROP_PIXELS: u32 = 8_388_608;
const SWITCH_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Crop {
    region: Rect,
    zoom: f64,
}

#[derive(Default)]
pub(super) struct ViewportCrop {
    supported: bool,
    generation: u32,
    requested: Option<Crop>,
    active: Option<Crop>,
    next_switch: Option<Instant>,
}

impl ViewportCrop {
    pub fn set_supported(&mut self, supported: bool) {
        self.supported = supported;
        self.reset();
    }

    pub fn reset(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.requested = None;
        self.active = None;
        self.next_switch = None;
    }

    pub fn generation(&self) -> Option<u32> {
        self.supported.then_some(self.generation)
    }

    pub fn request(&mut self, generation: u32, region: Option<Rect>, zoom: f64, display: Rect) {
        if self.generation() != Some(generation) {
            return;
        }
        let Some(region) = region else {
            self.requested = None;
            return;
        };
        if !(1.0..=5.0).contains(&zoom)
            || region.x < 0
            || region.y < 0
            || region.right() > i64::from(display.width)
            || region.bottom() > i64::from(display.height)
            || region.width == 0
            || region.height == 0
        {
            return;
        }
        self.requested = Some(Crop { region, zoom });
    }

    /// Changes take effect only on capture ticks, at most ten times a second.
    pub fn active(&mut self, now: Instant) -> Option<Crop> {
        if self.next_switch.is_none_or(|next| now >= next) && self.active != self.requested {
            self.active = self.requested;
            self.next_switch = Some(now + SWITCH_INTERVAL);
        }
        self.active
    }
}

pub(super) struct Picture {
    pub scale: Scale,
    pub viewport: Option<Viewport>,
    pub crop: Option<Crop>,
    pub display: Rect,
}

pub(super) struct CropPlan {
    pub region: Rect,
    pub source: Rect,
    pub factor: f64,
}

impl Picture {
    pub fn factor(&self, width: u32, height: u32) -> f64 {
        scale_factor(self.scale, self.viewport, width, height)
    }

    pub fn detail(&self, width: u32, height: u32, fit: f64) -> Option<CropPlan> {
        let Crop { region, zoom } = self.crop?;
        if self.scale != Scale::Fit
            || fit >= 1.0
            || width > MAX_SOURCE_SIDE
            || height > MAX_SOURCE_SIDE
        {
            return None;
        }
        let edge = |at: i64, desktop: u32, pixels: u32| {
            let position = at as u64 * u64::from(pixels);
            u32::try_from(position / u64::from(desktop.max(1))).unwrap_or(pixels)
        };
        let x = edge(i64::from(region.x), self.display.width, width);
        let y = edge(i64::from(region.y), self.display.height, height);
        let right = edge(region.right(), self.display.width, width);
        let bottom = edge(region.bottom(), self.display.height, height);
        if right <= x || bottom <= y || right > width || bottom > height {
            return None;
        }
        let source = Rect::new(x as i32, y as i32, right - x, bottom - y);
        if u64::from(source.width) * u64::from(source.height) > MAX_SAMPLED_PIXELS {
            return None;
        }
        let budget = (f64::from(MAX_CROP_PIXELS)
            / (f64::from(source.width) * f64::from(source.height)))
        .sqrt();
        let factor = (fit * zoom).min(1.0).min(budget);
        let (w, h) = scaled_size(source.width, source.height, factor);
        if factor <= fit || u64::from(w) * u64::from(h) > u64::from(MAX_CROP_PIXELS) {
            return None;
        }
        Some(CropPlan {
            region,
            source,
            factor,
        })
    }
}

/// The encode factor for a captured image of `width × height`: the `scale`
/// setting, or for `fit` what fits the viewer's viewport (never above 1).
fn scale_factor(scale: Scale, viewport: Option<Viewport>, width: u32, height: u32) -> f64 {
    match (scale, viewport) {
        (Scale::Factor(factor), _) => factor,
        (Scale::Fit, Some(v)) if v.width > 0.0 && v.height > 0.0 && width > 0 && height > 0 => {
            let ratio = if v.pixel_ratio > 0.0 {
                v.pixel_ratio
            } else {
                1.0
            };
            (v.width * ratio / f64::from(width))
                .min(v.height * ratio / f64::from(height))
                .min(1.0)
        }
        (Scale::Fit, _) => 1.0,
    }
}
