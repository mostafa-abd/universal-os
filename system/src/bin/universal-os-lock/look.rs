//! What the locked screen shows: the clock above, and below it who has to type the password. The
//! sizes are those of #lock in shell/styles/overlays.css.

use crate::crowd::Face;
use crate::letters::{Fonts, Line, Style};
use crate::paint::{white, Canvas, Color, Mask};

/// Width and height of the two parts, with room for the shadow of the letters.
pub const CLOCK: [i32; 2] = [480, 214];
pub const FORM: [i32; 2] = [360, 206];
/// The empty space above the first line of each part.
const ABOVE_CLOCK: f32 = 24.0;
const ABOVE_FORM: f32 = 16.0;
const FORM_HEIGHT: f32 = 144.0;
const FIELD: [f32; 4] = [85.0, 105.0, 190.0, 30.0];
/// The line of the link. It stands below the layout of the keyboard.
const LINK: [f32; 4] = [80.0, 179.0, 200.0, 21.0];
/// The eye at the end of the field, which shows what was typed. The other one is for languages that are
/// written from right to left.
const EYES: [[f32; 3]; 2] = [[248.0, 110.0, 20.0], [92.0, 110.0, 20.0]];
const MOST_DOTS: usize = 11;
/// How wide the letters may be. The middle of the field stays the middle.
const LETTERS: f32 = 126.0;
const SHADOW: Color = [0.0, 0.0, 0.0, 0.32];

/// Where the parts stand on a screen of this size.
pub fn place_clock(width: i32, height: i32) -> [i32; 2] {
    [(width - CLOCK[0]) / 2, (height as f32 * 0.09 - ABOVE_CLOCK) as i32]
}

pub fn place_form(width: i32, height: i32) -> [i32; 2] {
    [(width - FORM[0]) / 2, ((height as f32 * 0.94 - FORM_HEIGHT - ABOVE_FORM) as i32).min(height - FORM[1])]
}

/// Whether this place on the form is the link.
pub fn is_on_link([x, y]: [f32; 2]) -> bool {
    let [left, top, width, height] = LINK;
    (left..left + width).contains(&x) && (top - 3.0..top + height + 3.0).contains(&y)
}

/// Whether this place on the form is the eye.
pub fn is_on_eye([x, y]: [f32; 2], from_right: bool) -> bool {
    let [left, top, size] = EYES[usize::from(from_right)];
    (left - 6.0..left + size + 6.0).contains(&x) && (top - 5.0..top + size + 5.0).contains(&y)
}

pub struct Form<'a> {
    pub face: &'a Face,
    /// What stands in the empty field.
    pub placeholder: &'a str,
    pub letters: usize,
    /// The letters themselves, while the eye is open.
    pub shown: Option<&'a str>,
    pub from_right: bool,
    /// The keeper is looking at the password.
    pub busy: bool,
    pub message: &'a str,
    /// The keyboard layout, when there are several.
    pub layout: &'a str,
    /// Words that can be pressed, and whether Enter presses them.
    pub link: &'a str,
    pub is_on_link: bool,
}

/// Writes lines into the middle of a part.
struct Writer<'a> {
    fonts: &'a mut Fonts,
    scale: f32,
    /// In dots of the screen.
    width: f32,
}

impl Writer<'_> {
    /// Text that is too long gets smaller. Nothing when a letter is in no font.
    fn line(&mut self, text: &str, style: Style, size: f32, spacing: f32) -> Option<Line> {
        let size = size * self.scale;
        let line = self.fonts.line(text, style, size, spacing)?;
        let most = self.width * 0.9;
        if line.width <= most { Some(line) } else { self.fonts.line(text, style, size * most / line.width, spacing) }
    }

    fn write(&self, mask: &mut Mask, line: &Line, baseline: f32) {
        self.fonts.draw(line, mask, (self.width - line.width) / 2.0, baseline * self.scale);
    }
}

/// Cut from glass: bright at the upper edge of the numbers and less at the lower one.
fn glass(part: f32) -> Color {
    let light = if part < 0.55 { 0.88 - part / 0.55 * 0.8 } else { 0.08 + (part - 0.55) / 0.45 * 0.37 };
    white(1.0 - (1.0 - light.clamp(0.0, 1.0)) * (1.0 - 0.56))
}

pub fn draw_clock(canvas: &mut Canvas, fonts: &mut Fonts, scale: f32, screen_width: i32, [time, date, news, note]: [&str; 4]) {
    let mut writer = Writer { fonts, scale, width: canvas.width as f32 };
    let size = (screen_width as f32 * 0.084).clamp(76.0, 112.0);
    let top = ABOVE_CLOCK + 28.0;
    let (width, height) = (canvas.width, canvas.height);
    let empty = || Mask::new(width, height);
    let (mut days, mut numbers, mut shadow) = (empty(), empty(), empty());
    if let Some(line) = writer.line(date, Style::Bold, 21.0, 0.0) {
        writer.write(&mut days, &line, ABOVE_CLOCK + 22.0);
    }
    if let Some(line) = writer.line(time, Style::Digits, size, -0.035) {
        writer.write(&mut numbers, &line, top + size * 0.889);
    }
    if let Some(line) = writer.line(news, Style::Regular, 14.0, 0.0).filter(|_| !news.is_empty()) {
        writer.write(&mut days, &line, top + size * 0.889 + 28.0);
    }
    // Without news it moves up to their line.
    let below = if news.is_empty() { 28.0 } else { 52.0 };
    if let Some(line) = writer.line(note, Style::Regular, 14.0, 0.0).filter(|_| !note.is_empty()) {
        writer.write(&mut days, &line, top + size * 0.889 + below);
    }
    for mask in [&days, &numbers] {
        shadow.lay(mask, (2.0 * scale) as usize);
    }
    shadow.blur((7.0 * scale) as usize);
    canvas.fill(&shadow, |_| SHADOW);
    canvas.fill(&days, |_| white(1.0));
    canvas.fill(&numbers, |row| glass((row as f32 / scale - top) / (size * 1.05)));
}

pub fn draw_form(canvas: &mut Canvas, fonts: &mut Fonts, scale: f32, form: &Form) {
    let mut writer = Writer { fonts, scale, width: canvas.width as f32 };
    let (width, height) = (canvas.width, canvas.height);
    let empty = || Mask::new(width, height);
    let (mut bright, mut soft, mut placeholder) = (empty(), empty(), empty());
    let mut write = |mask: &mut Mask, text: &str, style, size, baseline| {
        if let Some(line) = writer.line(text, style, size, 0.0) {
            writer.write(mask, &line, baseline);
        }
    };
    write(&mut bright, &form.face.name, Style::Bold, 15.0, 90.5);
    write(&mut bright, form.message, Style::Regular, 12.0, 154.0);
    write(&mut soft, form.layout, Style::Regular, 12.0, 173.0);
    write(&mut bright, form.link, Style::Bold, 12.0, LINK[1] + 14.5);
    if form.letters == 0 && !form.busy {
        write(&mut placeholder, form.placeholder, Style::Regular, 14.0, FIELD[1] + 20.0);
    }
    if !form.link.is_empty() {
        let pill = LINK.map(|side| side * scale);
        canvas.round(pill, pill[3] / 2.0, None, |_| white(if form.is_on_link { 0.3 } else { 0.1 }));
        if form.is_on_link {
            canvas.round(pill, pill[3] / 2.0, Some(1.5 * scale), |_| white(0.95));
        }
    }

    let mut shadow = empty();
    for mask in [&bright, &soft] {
        shadow.lay(mask, (2.0 * scale) as usize);
    }
    shadow.blur((5.0 * scale) as usize);
    canvas.fill(&shadow, |_| [0.0, 0.0, 0.0, 0.5]);
    canvas.fill(&bright, |_| white(1.0));
    canvas.fill(&soft, |_| white(0.75));

    form.face.draw(canvas, fonts, [154.0, ABOVE_FORM, 52.0].map(|side| side * scale));

    let field = FIELD.map(|side| side * scale);
    canvas.round(field, field[3] / 2.0, None, |_| white(0.28));
    canvas.round(field, field[3] / 2.0, Some(scale.max(1.0) / 2.0), |_| white(0.4));
    canvas.fill(&placeholder, |_| white(0.7));
    let mut eye = empty();
    draw_eye(&mut eye, EYES[usize::from(form.from_right)].map(|side| side * scale), form.shown.is_some());
    canvas.fill(&eye, |_| white(if form.shown.is_some() { 1.0 } else { 0.75 }));
    if let Some(shown) = form.shown {
        let mut letters = empty();
        // The end is what somebody is typing.
        let ends = shown.char_indices().map(|(at, _)| &shown[at..]);
        let fits = |line: &Line| line.width <= LETTERS * scale;
        if let Some(line) = ends.filter_map(|end| fonts.line(end, Style::Regular, 15.0 * scale, 0.04)).find(fits) {
            fonts.draw(&line, &mut letters, field[0] + (field[2] - line.width) / 2.0, field[1] + 20.5 * scale);
        }
        return canvas.fill(&letters, |_| white(if form.busy { 0.5 } else { 1.0 }));
    }
    let dots = form.letters.min(MOST_DOTS);
    let (size, step) = (7.0 * scale, 11.0 * scale);
    let left = field[0] + field[2] / 2.0 - (dots as f32 * step - step + size) / 2.0;
    for dot in 0..dots {
        let place = [left + dot as f32 * step, field[1] + (field[3] - size) / 2.0, size, size];
        canvas.round(place, size / 2.0, None, |_| white(if form.busy { 0.5 } else { 1.0 }));
    }
}

/// The same eye as in the shell, see art/symbols.js. An open one is crossed out: that hides the letters.
fn draw_eye(mask: &mut Mask, [left, top, size]: [f32; 3], is_open: bool) {
    const FINE: i32 = 4;
    let length = |x: f32, y: f32| (x * x + y * y).sqrt();
    let is_drawn = |x: f32, y: f32| {
        // The lids are two circles, and where they meet are the corners.
        let lids = (length(x, y - 3.7) - 10.2).max(length(x, y + 3.7) - 10.2);
        let along = ((x * 7.0 + y * 8.0) / 113.0).clamp(-1.0, 1.0);
        let line = length(x - along * 7.0, y - along * 8.0);
        let is_eye = lids.abs() < 0.85 || (length(x, y) - 2.6).abs() < 0.85;
        if is_open { line < 0.85 || (is_eye && line > 2.0) } else { is_eye }
    };
    let dots = |from: f32| from.floor() as i32..(from + size).ceil() as i32;
    for y in dots(top) {
        for x in dots(left) {
            let part = |at: i32, fine: i32, from: f32| (at as f32 + (fine as f32 + 0.5) / FINE as f32 - from) / size * 24.0 - 12.0;
            let hits = (0..FINE * FINE).filter(|fine| is_drawn(part(x, fine % FINE, left), part(y, fine / FINE, top))).count();
            mask.add(x, y, hits as f32 / (FINE * FINE) as f32);
        }
    }
}

/* ---------- Behind it ---------- */

/// Each side of the picture, and all of its dots.
const SIDES: std::ops::RangeInclusive<usize> = 16..=4000;
const MOST_DOTS_BEHIND: usize = 1_000_000;

/// The picture as the shell has written it: width and height with two bytes each, then red, green
/// and blue of each dot. The wallpaper is small and blurred, an own picture is sharp. The compositor
/// makes it as large as the screen, which costs little memory.
pub fn read_picture(bytes: &[u8]) -> Option<(usize, usize, Vec<u32>)> {
    let side = |at: usize| Some(usize::from(u16::from_le_bytes([*bytes.get(at)?, *bytes.get(at + 1)?])));
    let (width, height) = (side(0)?, side(2)?);
    let dots = &bytes[4..];
    if !SIDES.contains(&width) || !SIDES.contains(&height) || width * height > MOST_DOTS_BEHIND || dots.len() != width * height * 3 {
        return None;
    }
    let dot = |dot: &[u8]| 0xff00_0000 | u32::from(dot[0]) << 16 | u32::from(dot[1]) << 8 | u32::from(dot[2]);
    Some((width, height, dots.chunks_exact(3).map(dot).collect()))
}

/// Before the shell has written one: from a warm evening sky down to the dark.
pub fn plain_picture() -> (usize, usize, Vec<u32>) {
    let (width, height) = (16, 90);
    let row = |y: usize| {
        let mix = |top: usize, bottom: usize| ((top * (height - 1 - y) + bottom * y) / (height - 1)) as u32;
        0xff00_0000 | mix(0x5b, 0x1d) << 16 | mix(0x6f, 0x1f) << 8 | mix(0x9c, 0x38)
    };
    (width, height, (0..height).flat_map(|y| [row(y); 16]).collect())
}

/// The part of the picture that has the shape of the screen: left, top, width and height. Two
/// points stay out on each side, because the compositor mixes black into the ones at the edge.
pub fn cut([width, height]: [f64; 2], screen: [f64; 2]) -> [f64; 4] {
    let scale = ((width - 4.0) / screen[0]).min((height - 4.0) / screen[1]);
    let (wide, high) = (screen[0] * scale, screen[1] * scale);
    [(width - wide) / 2.0, (height - high) / 2.0, wide, high]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_with_a_wrong_size_are_refused() {
        let picture = |width: u16, height: u16, dots: usize| {
            let mut bytes = [width.to_le_bytes(), height.to_le_bytes()].concat();
            bytes.extend(std::iter::repeat_n([255, 128, 0], dots).flatten());
            read_picture(&bytes)
        };
        let (width, height, dots) = picture(20, 16, 320).unwrap();
        assert_eq!((width, height, dots.len(), dots[0]), (20, 16, 320, 0xffff_8000));
        for (width, height, dots) in [(20, 16, 319), (20, 16, 321), (0, 0, 0), (65535, 65535, 4), (15, 16, 240), (1001, 1000, 1_001_000)] {
            assert!(picture(width, height, dots).is_none());
        }
        assert!(picture(1333, 750, 999_750).is_some());
        assert!(read_picture(b"").is_none() && read_picture(b"abc").is_none());
        let (width, height, dots) = plain_picture();
        assert_eq!(width * height, dots.len());
    }

    #[test]
    fn the_wallpaper_is_cut_and_never_stretched() {
        assert_eq!(cut([244.0, 139.0], [1920.0, 1080.0]), [2.0, 2.0, 240.0, 135.0]);
        assert_eq!(cut([244.0, 124.0], [1000.0, 1000.0]), [62.0, 2.0, 120.0, 120.0]);
        assert_eq!(cut([104.0, 104.0], [2000.0, 1000.0]), [2.0, 27.0, 100.0, 50.0]);
    }

    #[test]
    fn the_eye_is_at_the_end_of_the_field() {
        assert!(is_on_eye([258.0, 120.0], false) && !is_on_eye([258.0, 120.0], true) && is_on_eye([102.0, 120.0], true));
        for ([left, top, size], from_right) in EYES.into_iter().zip([false, true]) {
            assert!(left > FIELD[0] && left + size < FIELD[0] + FIELD[2] && top > FIELD[1] && top + size < FIELD[1] + FIELD[3]);
            assert!(!is_on_link([left, top + size]) && !is_on_eye([180.0, 120.0], from_right));
            // Neither the letters nor the dots reach it.
            assert!((left + size / 2.0 - 180.0).abs() - size / 2.0 > LETTERS.max(MOST_DOTS as f32 * 11.0) / 2.0);
        }
        let count = |is_open| {
            let mut mask = Mask::new(20, 20);
            draw_eye(&mut mask, [0.0, 0.0, 20.0], is_open);
            [(10, 10), (10, 5), (1, 10), (0, 0), (4, 3)].map(|(x, y)| mask.at(x, y) > 60)
        };
        assert_eq!((count(false)[1], count(false)[3], count(false)[4]), (true, false, false));
        assert!(count(true)[0] && count(true)[4]);
    }

    #[test]
    fn every_state_can_be_drawn_in_every_size() {
        let mut fonts = Fonts::new();
        for scale in [1.0, 1.25, 2.0] {
            let [width, height] = FORM.map(|side| (side as f32 * scale).ceil() as usize);
            let mut pixels = vec![0; width * height];
            let mut canvas = Canvas { width, height, pixels: &mut pixels };
            let long = "A very long name that does not fit into the middle of the screen";
            for (letters, busy, shown) in [(0, false, None), (3, false, None), (128, true, None), (0, false, Some("")), (63, false, Some(long))] {
                let face = Face::new("a", long.into(), "AV".into(), 1000);
                let form = Form {
                    face: &face, placeholder: "Enter Password", letters, shown, from_right: busy, busy, message: long, layout: "Arabic", link: long, is_on_link: busy,
                };
                draw_form(&mut canvas, &mut fonts, scale, &form);
            }
            // The first and the last column stay empty, so nothing was cut off.
            assert!((0..height).all(|row| canvas.pixels[row * width] == 0 && canvas.pixels[(row + 1) * width - 1] == 0));
            let [width, height] = CLOCK.map(|side| (side as f32 * scale).ceil() as usize);
            let mut pixels = vec![0; width * height];
            draw_clock(&mut Canvas { width, height, pixels: &mut pixels }, &mut fonts, scale, 1920, ["12:44", "Wed Dec 23", "3 new messages", "Found it? Call 01234"]);
            assert!(pixels.iter().any(|dot| *dot > 0xf000_0000) && pixels[width * height - 1] == 0);
        }
    }
}
