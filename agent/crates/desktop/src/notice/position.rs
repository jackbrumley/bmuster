//! Where the notice bar sits: the bottom right of the primary display,
//! above its panel or taskbar (SPEC-PHONE-SESSIONS, part E). Platform-free:
//! the platform bars read the display and its panels and ask [`corner`].
//!
//! The bar tells people someone is connected, so whatever the panels claim,
//! the answer is always on the primary display.

use crate::capture::Rect;

/// The space between the bar and the edges of the area above the panel, at
/// 96 dpi.
pub const MARGIN: i32 = 12;
/// How far up the bar sits when no panel was found, at 96 dpi: clear of a
/// panel the desktop did not tell us about.
pub const NO_PANEL_GAP: i32 = 100;

/// The side of the display a panel is on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Edge {
    Left,
    Right,
    Top,
    Bottom,
}

/// Space a panel or taskbar keeps for itself, in desktop coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Panel {
    pub edge: Edge,
    pub area: Rect,
}

/// The primary display and the panels found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub display: Rect,
    pub panels: Vec<Panel>,
}

/// The top left corner of a bar of `width` by `height` at `place`. `scale`
/// is the desktop's (1.0 at 96 dpi). The right and bottom edges do not
/// depend on the bar's size, so it opens to the left and up.
pub fn corner(place: &Place, (width, height): (u32, u32), scale: f64) -> (i32, i32) {
    let display = place.display;
    let gap = |pixels: i32| (f64::from(pixels) * scale).round() as i64;
    let (mut right, mut bottom) = (display.right(), display.bottom());
    let mut found = false;
    for panel in &place.panels {
        let Some(area) = panel.area.intersect(&display) else {
            continue;
        };
        found = true;
        match panel.edge {
            Edge::Right => right = right.min(i64::from(area.x)),
            Edge::Bottom => bottom = bottom.min(i64::from(area.y)),
            Edge::Left | Edge::Top => {}
        }
    }
    let up = if found { MARGIN } else { NO_PANEL_GAP };
    let x = right - gap(MARGIN) - i64::from(width);
    let y = bottom - gap(up) - i64::from(height);
    // Too little room: over a panel rather than off the display.
    (
        x.max(i64::from(display.x)) as i32,
        y.max(i64::from(display.y)) as i32,
    )
}

/// The panels on `display` that an EWMH strut declares. `strut` is
/// `_NET_WM_STRUT_PARTIAL`: left, right, top and bottom widths, then the
/// start and end of each along its edge.
///
/// The widths count from the edges of the whole X screen (`screen`), so a
/// panel on a monitor away from that edge declares everything in between
/// too. The panel itself is at the inner end of its strut, and belongs to
/// the display that end is on.
pub fn strut_panels(display: Rect, screen: (u32, u32), strut: [u32; 12]) -> Vec<Panel> {
    let [left, right, top, bottom, ranges @ ..] = strut.map(i64::from);
    let [left_from, left_to, right_from, right_to, top_from, top_to, bottom_from, bottom_to] =
        ranges;
    let (screen_width, screen_height) = (i64::from(screen.0), i64::from(screen.1));
    let columns = i64::from(display.x)..display.right();
    let rows = i64::from(display.y)..display.bottom();
    let mut panels = Vec::new();
    if left > 0 && columns.contains(&(left - 1)) {
        let sides = (columns.start, left_from, left, left_to + 1);
        panels.extend(clipped(display, Edge::Left, sides));
    }
    if right > 0 && columns.contains(&(screen_width - right)) {
        let sides = (screen_width - right, right_from, columns.end, right_to + 1);
        panels.extend(clipped(display, Edge::Right, sides));
    }
    if top > 0 && rows.contains(&(top - 1)) {
        let sides = (top_from, rows.start, top_to + 1, top);
        panels.extend(clipped(display, Edge::Top, sides));
    }
    if bottom > 0 && rows.contains(&(screen_height - bottom)) {
        let sides = (bottom_from, screen_height - bottom, bottom_to + 1, rows.end);
        panels.extend(clipped(display, Edge::Bottom, sides));
    }
    panels
}

/// A panel from its left, top, right and bottom sides, cut to `display`;
/// `None` when nothing of it is there.
fn clipped(
    display: Rect,
    edge: Edge,
    (left, top, right, bottom): (i64, i64, i64, i64),
) -> Option<Panel> {
    let left = left.max(i64::from(display.x));
    let top = top.max(i64::from(display.y));
    let right = right.min(display.right());
    let bottom = bottom.min(display.bottom());
    (left < right && top < bottom).then(|| Panel {
        edge,
        area: Rect::new(
            left as i32,
            top as i32,
            (right - left) as u32,
            (bottom - top) as u32,
        ),
    })
}

/// The panels a work area leaves room for on `display`; none when the area
/// is not one of this display's.
pub fn work_area_panels(display: Rect, area: Rect) -> Vec<Panel> {
    if area.intersect(&display) != Some(area) {
        return Vec::new();
    }
    let (left, top) = (i64::from(display.x), i64::from(display.y));
    let (right, bottom) = (display.right(), display.bottom());
    [
        (Edge::Left, (left, top, i64::from(area.x), bottom)),
        (Edge::Right, (area.right(), top, right, bottom)),
        (Edge::Top, (left, top, right, i64::from(area.y))),
        (Edge::Bottom, (left, area.bottom(), right, bottom)),
    ]
    .into_iter()
    .filter_map(|(edge, sides)| clipped(display, edge, sides))
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const BAR: (u32, u32) = (300, 25);
    const DISPLAY: Rect = Rect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    };
    /// A real desktop: the primary under one monitor and left of another.
    const PRIMARY: Rect = Rect {
        x: 0,
        y: 1080,
        width: 3440,
        height: 1440,
    };
    const SCREEN: (u32, u32) = (5360, 2520);

    fn at(display: Rect, panels: Vec<Panel>) -> (i32, i32) {
        corner(&Place { display, panels }, BAR, 1.0)
    }

    fn panel(edge: Edge, x: i32, y: i32, width: u32, height: u32) -> Panel {
        Panel {
            edge,
            area: Rect::new(x, y, width, height),
        }
    }

    fn bottom_strut(width: u32, start: u32, end: u32) -> [u32; 12] {
        [0, 0, 0, width, 0, 0, 0, 0, 0, 0, start, end]
    }

    #[test]
    fn ps16_sits_above_a_bottom_panel() {
        let panels = vec![panel(Edge::Bottom, 0, 1040, 1920, 40)];
        assert_eq!(at(DISPLAY, panels), (1920 - 12 - 300, 1040 - 12 - 25));
    }

    #[test]
    fn ps16_sits_beside_a_right_panel() {
        let panels = vec![panel(Edge::Right, 1860, 0, 60, 1080)];
        assert_eq!(at(DISPLAY, panels), (1860 - 12 - 300, 1080 - 12 - 25));
    }

    #[test]
    fn ps16_top_and_left_panels_leave_the_corner_free() {
        for found in [
            panel(Edge::Top, 0, 0, 1920, 30),
            panel(Edge::Left, 0, 0, 60, 1080),
        ] {
            assert_eq!(
                at(DISPLAY, vec![found]),
                (1920 - 12 - 300, 1080 - 12 - 25),
                "{found:?}"
            );
        }
    }

    #[test]
    fn ps16_no_panel_sits_100_px_up() {
        assert_eq!(at(DISPLAY, Vec::new()), (1920 - 12 - 300, 1080 - 100 - 25));
    }

    #[test]
    fn ps16_gaps_follow_the_desktop_scale() {
        let place = Place {
            display: DISPLAY,
            panels: Vec::new(),
        };
        assert_eq!(corner(&place, BAR, 1.5), (1920 - 18 - 300, 1080 - 150 - 25));
    }

    #[test]
    fn ps16_a_primary_display_away_from_the_origin() {
        assert_eq!(at(PRIMARY, Vec::new()), (3440 - 12 - 300, 2520 - 100 - 25));
        let panels = vec![panel(Edge::Bottom, 0, 2482, 3440, 38)];
        assert_eq!(at(PRIMARY, panels), (3440 - 12 - 300, 2482 - 12 - 25));
    }

    #[test]
    fn ps16_a_panel_on_another_monitor_is_ignored() {
        let panels = vec![panel(Edge::Bottom, 3440, 2308, 1920, 40)];
        assert_eq!(at(PRIMARY, panels), at(PRIMARY, Vec::new()));
    }

    #[test]
    fn ps16_opening_keeps_the_right_and_bottom_edges() {
        let place = Place {
            display: PRIMARY,
            panels: vec![panel(Edge::Bottom, 0, 2482, 3440, 38)],
        };
        let edges = |(width, height): (u32, u32)| {
            let (x, y) = corner(&place, (width, height), 1.0);
            (x + width as i32, y + height as i32)
        };
        assert_eq!(edges((140, 17)), edges((420, 25)));
    }

    #[test]
    fn ps16_a_bar_larger_than_the_space_stays_on_the_display() {
        // Panels leave less room than the bar needs.
        let display = Rect::new(500, 300, 320, 200);
        let panels = vec![
            panel(Edge::Right, 700, 300, 120, 200),
            panel(Edge::Bottom, 500, 310, 320, 190),
        ];
        assert_eq!(at(display, panels), (500, 300));
        // Larger than the display itself: its names stay readable.
        let small = Rect::new(500, 300, 200, 20);
        assert_eq!(at(small, Vec::new()), (500, 300));
    }

    #[test]
    fn ps16_struts_count_from_the_edges_of_the_whole_screen() {
        // At the bottom of the X screen: the strut is the panel.
        assert_eq!(
            strut_panels(PRIMARY, SCREEN, bottom_strut(38, 0, 3439)),
            vec![panel(Edge::Bottom, 0, 2482, 3440, 38)]
        );
        // A 40 px panel on a monitor that ends 172 px above it.
        let right_monitor = Rect::new(3440, 1268, 1920, 1080);
        assert_eq!(
            strut_panels(right_monitor, SCREEN, bottom_strut(172 + 40, 3440, 5359)),
            vec![panel(Edge::Bottom, 3440, 2308, 1920, 40)]
        );
        // A 30 px top panel on a primary with a monitor above it, and side
        // panels: the right one is 1920 px from the X screen's edge.
        let strut = [
            50,
            1920 + 60,
            1080 + 30,
            0,
            1080,
            2519,
            1080,
            2519,
            0,
            3439,
            0,
            0,
        ];
        assert_eq!(
            strut_panels(PRIMARY, SCREEN, strut),
            vec![
                panel(Edge::Left, 0, 1080, 50, 1440),
                panel(Edge::Right, 3380, 1080, 60, 1440),
                panel(Edge::Top, 0, 1080, 3440, 30),
            ]
        );
    }

    #[test]
    fn ps16_struts_of_other_monitors_are_not_on_the_primary() {
        // The monitor to the right, and the one above: its bottom panel's
        // strut runs through the whole primary to the X screen's edge.
        for strut in [
            bottom_strut(172 + 40, 3440, 5359),
            bottom_strut(1440 + 40, 730, 2649),
        ] {
            assert_eq!(strut_panels(PRIMARY, SCREEN, strut), Vec::new());
        }
        // A top panel on the monitor above.
        let top = [0, 0, 30, 0, 0, 0, 0, 0, 730, 2649, 0, 0];
        assert_eq!(strut_panels(PRIMARY, SCREEN, top), Vec::new());
    }

    #[test]
    fn ps16_a_nonsense_strut_is_harmless() {
        assert_eq!(strut_panels(PRIMARY, SCREEN, [0; 12]), Vec::new());
        let panels = strut_panels(PRIMARY, SCREEN, [u32::MAX; 12]);
        let (x, y) = at(PRIMARY, panels);
        assert!(x >= PRIMARY.x && y >= PRIMARY.y);
    }

    #[test]
    fn ps16_a_work_area_tells_the_panels() {
        assert_eq!(
            work_area_panels(PRIMARY, Rect::new(0, 1080, 3440, 1402)),
            vec![panel(Edge::Bottom, 0, 2482, 3440, 38)]
        );
        assert_eq!(
            work_area_panels(DISPLAY, Rect::new(60, 30, 1800, 1010)),
            vec![
                panel(Edge::Left, 0, 0, 60, 1080),
                panel(Edge::Right, 1860, 0, 60, 1080),
                panel(Edge::Top, 0, 0, 1920, 30),
                panel(Edge::Bottom, 0, 1040, 1920, 40),
            ]
        );
        assert_eq!(work_area_panels(DISPLAY, DISPLAY), Vec::new());
    }

    #[test]
    fn ps16_a_work_area_of_other_monitors_says_nothing() {
        // Another monitor's, one across all monitors, and an empty one.
        for area in [
            Rect::new(3440, 1268, 1920, 1040),
            Rect::new(0, 0, 5360, 2308),
            Rect::new(0, 1080, 0, 0),
        ] {
            assert_eq!(work_area_panels(PRIMARY, area), Vec::new(), "{area:?}");
        }
    }
}
