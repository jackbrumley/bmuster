//! Reads where the notice bar goes on X11: the primary RandR monitor and
//! the panels on it (SPEC-PHONE-SESSIONS, part E). Two sources, used
//! together, because neither covers every desktop:
//!
//! - the struts of the windows in `_NET_CLIENT_LIST` (MATE, Xfce, KDE);
//! - the window manager's work areas, for desktops that draw their panel
//!   inside the compositor, where no window has a strut (Cinnamon, GNOME).
//!   `_GTK_WORKAREAS_D<desktop>` has one per monitor. `_NET_WORKAREA` is one
//!   rectangle for all monitors together, so it only counts when the primary
//!   monitor is the only one.

use super::position::{strut_panels, work_area_panels, Place};
use crate::capture::x11::{has_randr_monitors, read_displays};
use crate::capture::Rect;
use x11rb::connection::Connection;
use x11rb::cookie::Cookie;
use x11rb::errors::{ConnectionError, ReplyError};
use x11rb::protocol::xproto::{Atom, AtomEnum, ConnectionExt as _, GetPropertyReply, Window};
use x11rb::rust_connection::RustConnection;

/// More windows, or work area numbers, than any desktop has.
const MOST_VALUES: u32 = 4096;

fn failed<E: std::fmt::Display>(what: &'static str) -> impl FnOnce(E) -> String {
    move |error| format!("{what}: {error}")
}

pub struct PlaceReader {
    root: Window,
    randr_monitors: bool,
    client_list: Atom,
    strut: Atom,
    strut_partial: Atom,
    work_area: Atom,
    current_desktop: Atom,
}

impl PlaceReader {
    pub fn new(connection: &RustConnection, screen: usize) -> Result<PlaceReader, String> {
        let atom = |name: &str| -> Result<Atom, String> {
            Ok(connection
                .intern_atom(false, name.as_bytes())
                .map_err(failed("InternAtom"))?
                .reply()
                .map_err(failed("InternAtom"))?
                .atom)
        };
        Ok(PlaceReader {
            root: connection.setup().roots[screen].root,
            randr_monitors: has_randr_monitors(connection),
            client_list: atom("_NET_CLIENT_LIST")?,
            strut: atom("_NET_WM_STRUT")?,
            strut_partial: atom("_NET_WM_STRUT_PARTIAL")?,
            work_area: atom("_NET_WORKAREA")?,
            current_desktop: atom("_NET_CURRENT_DESKTOP")?,
        })
    }

    /// The primary monitor and its panels now.
    pub fn read(&self, connection: &RustConnection) -> Result<Place, String> {
        let monitors =
            read_displays(connection, self.root, self.randr_monitors).map_err(|e| e.0)?;
        let primary = monitors
            .iter()
            .find(|monitor| monitor.primary)
            .ok_or("no monitor is marked primary")?;
        let display = Rect::new(primary.x, primary.y, primary.width, primary.height);
        // The root's size now: the connection only knows it from when it
        // opened.
        let root = connection
            .get_geometry(self.root)
            .map_err(failed("GetGeometry"))?
            .reply()
            .map_err(failed("GetGeometry"))?;
        let screen = (root.width.into(), root.height.into());
        let mut panels = Vec::new();
        for strut in self.struts(connection).map_err(failed("panel struts"))? {
            panels.extend(strut_panels(display, screen, strut));
        }
        let areas = self
            .work_areas(connection, monitors.len() == 1)
            .map_err(failed("work areas"))?;
        for area in areas {
            panels.extend(work_area_panels(display, area));
        }
        Ok(Place { display, panels })
    }

    /// The strut of every window that has one, in `_NET_WM_STRUT_PARTIAL`'s
    /// form.
    fn struts(&self, connection: &RustConnection) -> Result<Vec<[u32; 12]>, ConnectionError> {
        let windows = values(property(
            connection,
            self.root,
            self.client_list,
            AtomEnum::WINDOW,
        )?)?;
        // Every request goes out before the first reply is read, so this is
        // one round trip however many windows there are.
        let mut requests = Vec::with_capacity(windows.len());
        for window in windows {
            let read = |atom| property(connection, window, atom, AtomEnum::CARDINAL);
            requests.push((read(self.strut_partial)?, read(self.strut)?));
        }
        let mut struts = Vec::new();
        for (partial, plain) in requests {
            let (partial, plain) = (values(partial)?, values(plain)?);
            if let Some(strut) = partial.first_chunk::<12>() {
                struts.push(*strut);
            } else if let Some(&[left, right, top, bottom]) = plain.first_chunk::<4>() {
                // The older form runs along the whole of each edge.
                let end = u32::from(u16::MAX);
                struts.push([left, right, top, bottom, 0, end, 0, end, 0, end, 0, end]);
            }
        }
        struts.retain(|strut| strut[..4].iter().any(|width| *width > 0));
        Ok(struts)
    }

    /// The work areas of the current desktop: one per monitor, and the one
    /// for the whole screen when there is a single monitor.
    fn work_areas(
        &self,
        connection: &RustConnection,
        single_monitor: bool,
    ) -> Result<Vec<Rect>, ConnectionError> {
        let root = |atom| property(connection, self.root, atom, AtomEnum::CARDINAL);
        let desktop = values(root(self.current_desktop)?)?
            .first()
            .copied()
            .unwrap_or(0);
        let name = format!("_GTK_WORKAREAS_D{desktop}");
        let per_monitor = connection.intern_atom(true, name.as_bytes())?.reply();
        let mut areas = match per_monitor {
            // No such atom: this window manager does not set them.
            Ok(reply) if reply.atom == x11rb::NONE => Vec::new(),
            Ok(reply) => rectangles(&values(root(reply.atom)?)?),
            Err(ReplyError::X11Error(_)) => Vec::new(),
            Err(ReplyError::ConnectionError(error)) => return Err(error),
        };
        if single_monitor {
            let every_desktop = rectangles(&values(root(self.work_area)?)?);
            areas.extend(every_desktop.get(desktop as usize));
        }
        Ok(areas)
    }
}

fn property(
    connection: &RustConnection,
    window: Window,
    name: Atom,
    kind: AtomEnum,
) -> Result<Cookie<'_, RustConnection, GetPropertyReply>, ConnectionError> {
    connection.get_property(false, window, name, kind, 0, MOST_VALUES)
}

/// A property's numbers; none when it is not set, or when its window went
/// away since the list was read, which is normal.
fn values(
    cookie: Cookie<'_, RustConnection, GetPropertyReply>,
) -> Result<Vec<u32>, ConnectionError> {
    match cookie.reply() {
        Ok(reply) => Ok(reply.value32().map(Iterator::collect).unwrap_or_default()),
        Err(ReplyError::X11Error(_)) => Ok(Vec::new()),
        Err(ReplyError::ConnectionError(error)) => Err(error),
    }
}

/// Work areas from their numbers: x, y, width and height of each.
fn rectangles(numbers: &[u32]) -> Vec<Rect> {
    numbers
        .chunks_exact(4)
        .map(|area| Rect::new(area[0] as i32, area[1] as i32, area[2], area[3]))
        .collect()
}
