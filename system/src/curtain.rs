//! A curtain in front of everything while the desktop begins. The window of the browser is gray before
//! it has a page, and the page is empty before it has drawn itself. The curtain goes on where the start
//! screen ended: the name of the system on black, at the same place. It falls when the page says that it
//! can be seen.

use crate::wayland::Arg::{New, Number, Text};
use crate::wayland::{number, read_text, Wayland, REGISTRY};
use std::fs::File;
use std::io::Write;
use std::net::Shutdown;
use std::os::fd::FromRawFd;
use std::os::unix::fs::FileExt;
use std::os::unix::net::UnixStream;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// A page that never comes must not hide why.
const PATIENCE: Duration = Duration::from_secs(30);
/// Above all windows and panels. Only the locked screen is in front of it.
const OVERLAY: u32 = 3;
const ALL_EDGES: u32 = 1 | 2 | 4 | 8;
const HAS_MOUSE: u32 = 1;
/// Four bytes for each dot, and the last one says how much of what is behind can be seen: here nothing.
/// It must be this kind. Behind a picture that has no such byte the compositor asks nobody for new
/// pictures, so the browser would never draw, and the curtain would wait for it until its patience ends.
const COLOURS_WITH_ALPHA: u32 = 0;
/// The name as the start screen shows it, one byte for each dot: scripts/boot-theme.mjs.
const NAME: &[u8] = include_bytes!("start-name.gray");
const NAME_WIDTH: usize = 343;
/// Where it is on the start screen: from the middle to the left, and from the middle up.
const NAME_LEFT: f64 = 171.5;
const NAME_ABOVE: usize = 62;
/// The line below the name, from its middle to both sides, and its place below the middle.
const LINE_HALF: usize = 100;
const LINE_BELOW: usize = 64;
const LINE_HEIGHT: usize = 4;
const LINE_GRAY: u8 = 0x38;
/// The light that goes along the line, how long it takes, and how often it is drawn again.
const LIGHT: f64 = 60.0;
const ROUND: Duration = Duration::from_millis(1600);
const PAUSE: Duration = Duration::from_millis(40);

/// The connection that holds it. Without the connection the compositor takes it away.
static CURTAIN: Mutex<Option<UnixStream>> = Mutex::new(None);

struct Cloth {
    surface: u32,
    layer: u32,
    paper: Option<Paper>,
    /// Answers when the last picture was shown.
    shown: u32,
}

/// The picture of one display.
struct Paper {
    file: File,
    buffer: u32,
    width: usize,
    height: usize,
}

/// Closes it on every display that is there now.
pub fn close() {
    let wayland = match Wayland::connect() {
        Ok(wayland) => wayland,
        Err(error) => return eprintln!("The start stays without a curtain: {error}"),
    };
    *CURTAIN.lock().unwrap() = wayland.socket().ok();
    std::thread::spawn(move || hold(&wayland));
    std::thread::spawn(|| {
        std::thread::sleep(PATIENCE);
        open();
    });
}

/// Takes it away. Once is enough, and more does no harm.
pub fn open() {
    if let Some(socket) = CURTAIN.lock().unwrap().take() {
        let _ = socket.shutdown(Shutdown::Both);
    }
}

fn hold(wayland: &Wayland) {
    let begin = Instant::now();
    let mut offers: Vec<(u32, String)> = Vec::new();
    let mut cloths: Vec<Cloth> = Vec::new();
    let mut memory = 0;
    let (mut seat, mut mouse) = (0, 0);
    // Answers when everything that the registry offers was told.
    let done = wayland.send(1, 0, &[New]);
    wayland.listen(|object, opcode, args| {
        if (object, opcode) == (REGISTRY, 0) {
            offers.push((number(args, 0), read_text(args, 4)));
        } else if object == done && memory == 0 {
            let find = |name: &str| offers.iter().find(|(_, offer)| offer == name).map(|(id, _)| *id);
            let (Some(compositor), Some(layers), Some(shared)) = (find("wl_compositor"), find("zwlr_layer_shell_v1"), find("wl_shm")) else {
                return open();
            };
            let compositor = wayland.bind(compositor, "wl_compositor", 4);
            let layers = wayland.bind(layers, "zwlr_layer_shell_v1", 1);
            memory = wayland.bind(shared, "wl_shm", 1);
            seat = find("wl_seat").map_or(0, |found| wayland.bind(found, "wl_seat", 1));
            for (output, _) in offers.iter().filter(|(_, offer)| offer == "wl_output") {
                let output = wayland.bind(*output, "wl_output", 1);
                let surface = wayland.send(compositor, 0, &[New]);
                let layer = wayland.send(layers, 0, &[New, Number(surface), Number(output), Number(OVERLAY), Text("curtain")]);
                wayland.send(layer, 1, &[Number(ALL_EDGES)]);
                // It leaves no room for panels, and takes no keys.
                wayland.send(layer, 2, &[Number(-1i32 as u32)]);
                wayland.send(surface, 6, &[]);
                cloths.push(Cloth { surface, layer, paper: None, shown: 0 });
            }
        } else if seat != 0 && (object, opcode) == (seat, 0) {
            // Asking for a mouse that is not there would end the connection.
            if mouse == 0 && number(args, 0) & HAS_MOUSE != 0 {
                mouse = wayland.send(seat, 0, &[New]);
            }
        } else if mouse != 0 && (object, opcode) == (mouse, 0) {
            // The start screen has no arrow, so it gets the picture "none" as soon as it comes here.
            wayland.send(mouse, 0, &[Number(number(args, 0)), Number(0), Number(0), Number(0)]);
        } else if let Some(cloth) = cloths.iter_mut().find(|cloth| cloth.layer == object && opcode == 0) {
            wayland.send(cloth.layer, 6, &[Number(number(args, 0))]);
            let size = [number(args, 4).max(1), number(args, 8).max(1)];
            if let Some(old) = cloth.paper.take() {
                wayland.send(old.buffer, 0, &[]);
            }
            cloth.paper = Paper::new(wayland, memory, size).map_err(|error| eprintln!("The curtain has no picture: {error}")).ok();
            let Some(paper) = &cloth.paper else { return open() };
            wayland.send(cloth.surface, 2, &[Number(0), Number(0), Number(size[0]), Number(size[1])]);
            cloth.shown = show(wayland, cloth.surface, paper);
        } else if let Some(cloth) = cloths.iter_mut().find(|cloth| cloth.shown == object && opcode == 0) {
            let Some(paper) = &cloth.paper else { return };
            std::thread::sleep(PAUSE);
            let line = paper.line_place();
            paper.draw_line(begin.elapsed());
            wayland.send(cloth.surface, 2, &line.map(|value| Number(value as u32)));
            cloth.shown = show(wayland, cloth.surface, paper);
        }
    });
}

/// Returns the number that answers when the picture was shown.
fn show(wayland: &Wayland, surface: u32, paper: &Paper) -> u32 {
    wayland.send(surface, 1, &[Number(paper.buffer), Number(0), Number(0)]);
    let shown = wayland.send(surface, 3, &[New]);
    wayland.send(surface, 6, &[]);
    shown
}

impl Paper {
    fn new(wayland: &Wayland, memory: u32, [width, height]: [u32; 2]) -> std::io::Result<Self> {
        let id = unsafe { libc::memfd_create(c"curtain".as_ptr(), libc::MFD_CLOEXEC) };
        if id < 0 {
            return Err(std::io::Error::last_os_error());
        }
        let mut file = unsafe { File::from_raw_fd(id) };
        file.write_all(&picture(width as usize, height as usize))?;
        let pool = wayland.send_file(memory, 0, &[New, Number(width * height * 4)], &file);
        let lines = width * 4;
        let buffer = wayland.send(pool, 0, &[New, Number(0), Number(width), Number(height), Number(lines), Number(COLOURS_WITH_ALPHA)]);
        wayland.send(pool, 1, &[]);
        Ok(Paper { file, buffer, width: width as usize, height: height as usize })
    }

    /// From the left, from above, how wide and how high.
    fn line_place(&self) -> [usize; 4] {
        line_place(self.width, self.height)
    }

    fn draw_line(&self, time: Duration) {
        let [left, top, width, height] = self.line_place();
        let dots: Vec<u8> = line(time)[..width].iter().flat_map(|gray| dot(*gray)).collect();
        for y in top..top + height {
            // A line that was not drawn is no reason to end.
            let _ = self.file.write_all_at(&dots, ((y * self.width + left) * 4) as u64);
        }
    }
}

fn dot(gray: u8) -> [u8; 4] {
    [gray, gray, gray, u8::MAX]
}

/// Black with the name in it. A display that is too small for the name stays black.
fn picture(width: usize, height: usize) -> Vec<u8> {
    let mut dots = dot(0).repeat(width * height);
    let left = width as f64 / 2.0 - NAME_LEFT;
    if left < 0.0 || height < NAME_ABOVE * 2 {
        return dots;
    }
    let (left, top) = (left as usize, height / 2 - NAME_ABOVE);
    for (y, row) in NAME.chunks_exact(NAME_WIDTH).enumerate() {
        for (x, gray) in row.iter().enumerate() {
            let at = ((top + y) * width + left + x) * 4;
            dots[at..at + 4].copy_from_slice(&dot(*gray));
        }
    }
    dots
}

fn line_place(width: usize, height: usize) -> [usize; 4] {
    let left = (width / 2).saturating_sub(LINE_HALF);
    let top = (height / 2 + LINE_BELOW).min(height);
    [left, top, (LINE_HALF * 2).min(width), LINE_HEIGHT.min(height - top)]
}

/// The line at this time: gray, with a light that goes from the left to the right.
fn line(time: Duration) -> [u8; LINE_HALF * 2] {
    let round = time.as_secs_f64() / ROUND.as_secs_f64();
    // It comes in from outside and leaves completely, soft at both ends.
    let part = round.fract();
    let eased = part * part * (3.0 - 2.0 * part);
    let middle = eased * (LINE_HALF as f64 * 2.0 + LIGHT * 2.0) - LIGHT;
    std::array::from_fn(|x| {
        let near = (1.0 - (x as f64 - middle).abs() / LIGHT).max(0.0);
        LINE_GRAY + (f64::from(255 - LINE_GRAY) * near) as u8
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_name_is_where_the_start_screen_had_it() {
        let theme = include_str!("../../image/config/includes.chroot/usr/share/plymouth/themes/universal-os/universal-os.script");
        for line in [
            "WORD_WIDTH = 335;",
            "WORD_HEIGHT = 60;",
            "word_x = Math.Int(middle_x - WORD_WIDTH / 2);",
            "word_y = Math.Int(Window.GetHeight() / 2 - WORD_HEIGHT);",
            "bar_y = word_y + WORD_HEIGHT + 64;",
            "track.SetPosition(Math.Int(middle_x - 100), bar_y, 1);",
        ] {
            assert!(theme.contains(line), "{line}");
        }
        assert_eq!(NAME.len() % NAME_WIDTH, 0);
        let (width, height) = (1366, 768);
        let dots = picture(width, height);
        let lit = |x: usize, y: usize| dots[(y * width + x) * 4] > 128;
        let columns: Vec<usize> = (0..width).filter(|x| (0..height).any(|y| lit(*x, y))).collect();
        // The word begins at 683 - 167.5, and the U of it one dot before.
        assert!((513..=518).contains(&columns[0]), "{}", columns[0]);
        assert!((846..=852).contains(columns.last().unwrap()), "{:?}", columns.last());
        assert_eq!(line_place(width, height), [583, 448, 200, 4]);
    }

    #[test]
    fn every_size_of_a_display_works() {
        for [width, height] in [[1, 1], [150, 90], [342, 200], [343, 124], [800, 480], [3840, 2160]] {
            let dots = picture(width, height);
            assert_eq!(dots.len(), width * height * 4);
            assert!(dots.iter().skip(3).step_by(4).all(|alpha| *alpha == u8::MAX), "nothing shines through");
            let [left, top, wide, high] = line_place(width, height);
            assert!(left + wide <= width && top + high <= height, "{width} {height}");
        }
    }

    #[test]
    fn the_light_goes_along_the_line() {
        let brightest = |part: f64| {
            let line = line(ROUND.mul_f64(part));
            (0..line.len()).max_by_key(|x| line[*x]).unwrap()
        };
        assert!(brightest(0.35) < brightest(0.5) && brightest(0.5) < brightest(0.65));
        assert_eq!(line(Duration::ZERO)[100], LINE_GRAY);
    }
}
