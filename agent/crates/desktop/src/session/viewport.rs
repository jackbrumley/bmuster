//! What the viewer looks at: the size the picture is made for, and while
//! zoomed in the part on view (SPEC-SHARP-PICTURE).

use crate::capture::Rect;
use crate::control::{Scale, Viewport};
use std::time::{Duration, Instant};

const MAX_SOURCE_SIDE: u32 = 16_384;
const MAX_SAMPLED_PIXELS: u64 = 33_554_432;
const MAX_VIEW_PIXELS: f64 = 8_388_608.0;
const SWITCH_INTERVAL: Duration = Duration::from_millis(100);

/// The part of the display on view, in the display's coordinates.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct ViewRequest {
    region: Rect,
    zoom: f64,
}

/// The view the browser asks for, checked and held to ten changes a second.
#[derive(Default)]
pub(super) struct DetailView {
    supported: bool,
    generation: u32,
    requested: Option<ViewRequest>,
    active: Option<ViewRequest>,
    next_switch: Option<Instant>,
}

impl DetailView {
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
        self.requested = Some(ViewRequest { region, zoom });
    }

    /// Changes take effect only on capture ticks, at most ten times a second.
    pub fn active(&mut self, now: Instant) -> Option<ViewRequest> {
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
    pub view: Option<ViewRequest>,
    pub display: Rect,
}

impl Picture {
    pub fn factor(&self, width: u32, height: u32) -> f64 {
        scale_factor(self.scale, self.viewport, width, height)
    }

    /// The captured pixels on view and the scale that fills the viewer's
    /// screen with them, when that shows more than the whole picture does.
    pub fn detail(&self, view: ViewRequest, source: (u32, u32), fit: f64) -> Option<(Rect, f64)> {
        let ViewRequest { region, zoom } = view;
        let (width, height) = source;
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
        let area = Rect::new(x as i32, y as i32, right - x, bottom - y);
        if u64::from(area.width) * u64::from(area.height) > MAX_SAMPLED_PIXELS {
            return None;
        }
        let budget = (MAX_VIEW_PIXELS / (f64::from(area.width) * f64::from(area.height))).sqrt();
        let factor = (fit * zoom).min(1.0).min(budget);
        (factor > fit).then_some((area, factor))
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
