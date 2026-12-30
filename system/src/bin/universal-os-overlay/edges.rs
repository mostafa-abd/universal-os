//! The edges of the display while a real app covers all of it. The app gets everything the pointer
//! does then, so the page cannot know that somebody asks for the menu bar or the dock. A thin line,
//! which nobody can see, waits at the edge and tells it. It is gone after that, because the page is
//! in front then, and comes back with the next request.

use crate::memory::{Buffer, Link, Output, Sheet};
use std::time::{Duration, Instant};

/// The place of the line on a display of this size. At the top the title bars of the apps begin, and
/// their buttons need every point.
fn line(side: &str, [width, height]: [i32; 2], deep: i32) -> Option<[i32; 4]> {
    let (y, deep) = match side {
        "top" => (0, 1),
        "bottom" => (height - deep, deep),
        _ => return None,
    };
    (width > 0 && height > deep).then_some([0, y, width, deep])
}

pub struct Edges {
    lines: Vec<(String, Sheet)>,
    paper: Buffer,
    /// How long the pointer has to stay there.
    wait: Duration,
    /// The line under the pointer, and since when.
    under: Option<(usize, Instant)>,
}

impl Edges {
    pub fn new(link: &Link, output: &Output, sides: &[String], wait: Duration, deep: i32) -> std::io::Result<Self> {
        let lines = sides.iter().filter_map(|side| {
            let place = line(side, output.size, deep)?;
            Some((side.clone(), Sheet::new(link, output, place, false)))
        });
        Ok(Edges { lines: lines.collect(), paper: Buffer::plain(link, 0)?, wait, under: None })
    }

    /// True when the message was for one of the lines.
    pub fn configured(&mut self, link: &Link, layer: u32, serial: u32) -> bool {
        let Some((_, sheet)) = self.lines.iter_mut().find(|(_, sheet)| sheet.layer == layer) else { return false };
        sheet.configured(link, serial);
        link.send(sheet.view, 2, &sheet.size.map(|side| side as u32));
        link.send(sheet.surface, 1, &[self.paper.id, 0, 0]);
        link.send(sheet.surface, 6, &[]);
        true
    }

    pub fn has(&self, layer: u32) -> bool {
        self.lines.iter().any(|(_, sheet)| sheet.layer == layer)
    }

    /// The pointer is on this surface now, or on none.
    pub fn point(&mut self, surface: u32, now: Instant) {
        let at = self.lines.iter().position(|(_, sheet)| surface != 0 && sheet.surface == surface);
        if at != self.under.map(|(at, _)| at) {
            self.under = at.map(|at| (at, now));
        }
    }

    /// Nobody clicks there by accident, and the app below did not get the click.
    pub fn click(&mut self) {
        if self.under.is_some() {
            self.wait = Duration::ZERO;
        }
    }

    /// How long until somebody has to be told.
    pub fn left(&self, now: Instant) -> Option<Duration> {
        self.under.map(|(_, since)| self.wait.saturating_sub(now.duration_since(since)))
    }

    /// The side that is asked for.
    pub fn asked(&self, now: Instant) -> Option<&str> {
        let (at, _) = self.under?;
        self.left(now)?.is_zero().then(|| self.lines[at].0.as_str())
    }

    pub fn end(self, link: &Link) {
        self.lines.iter().for_each(|(_, sheet)| sheet.end(link));
        self.paper.end(link);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_lie_at_the_edges() {
        assert_eq!(line("top", [1280, 800], 4), Some([0, 0, 1280, 1]));
        assert_eq!(line("bottom", [1280, 800], 1), Some([0, 799, 1280, 1]));
        assert_eq!(line("bottom", [1280, 800], 4), Some([0, 796, 1280, 4]));
        assert_eq!(line("left", [1280, 800], 1), None);
        assert_eq!(line("top", [0, 0], 1), None);
    }
}
