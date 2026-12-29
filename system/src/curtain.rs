//! A black curtain in front of everything while the desktop begins. The window of the browser is
//! gray before it has a page, and the page is empty before it has drawn itself. The curtain goes on
//! where the start screen ended, and falls when the page says that it can be seen.

use crate::wayland::Arg::{New, Number, Text};
use crate::wayland::{number, read_text, Wayland, REGISTRY};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::sync::Mutex;
use std::time::Duration;

/// A page that never comes must not hide why.
const PATIENCE: Duration = Duration::from_secs(20);
/// Above all windows and panels. Only the locked screen is in front of it.
const OVERLAY: u32 = 3;
const ALL_EDGES: u32 = 1 | 2 | 4 | 8;

/// The connection that holds it. Without the connection the compositor takes it away.
static CURTAIN: Mutex<Option<UnixStream>> = Mutex::new(None);

struct Cloth {
    surface: u32,
    layer: u32,
    view: u32,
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
    let mut offers: Vec<(u32, String)> = Vec::new();
    let mut cloths: Vec<Cloth> = Vec::new();
    let mut black = 0;
    // Answers when everything that the registry offers was told.
    let done = wayland.send(1, 0, &[New]);
    wayland.listen(|object, opcode, args| {
        if (object, opcode) == (REGISTRY, 0) {
            offers.push((number(args, 0), read_text(args, 4)));
        } else if object == done && black == 0 {
            let find = |name: &str| offers.iter().find(|(_, offer)| offer == name).map(|(id, _)| *id);
            let (Some(compositor), Some(layers), Some(pixels), Some(views)) =
                (find("wl_compositor"), find("zwlr_layer_shell_v1"), find("wp_single_pixel_buffer_manager_v1"), find("wp_viewporter"))
            else {
                return open();
            };
            let compositor = wayland.bind(compositor, "wl_compositor", 4);
            let layers = wayland.bind(layers, "zwlr_layer_shell_v1", 1);
            let pixels = wayland.bind(pixels, "wp_single_pixel_buffer_manager_v1", 1);
            let views = wayland.bind(views, "wp_viewporter", 1);
            black = wayland.send(pixels, 1, &[New, Number(0), Number(0), Number(0), Number(u32::MAX)]);
            for (output, _) in offers.iter().filter(|(_, offer)| offer == "wl_output") {
                let output = wayland.bind(*output, "wl_output", 1);
                let surface = wayland.send(compositor, 0, &[New]);
                let view = wayland.send(views, 1, &[New, Number(surface)]);
                let layer = wayland.send(layers, 0, &[New, Number(surface), Number(output), Number(OVERLAY), Text("curtain")]);
                wayland.send(layer, 1, &[Number(ALL_EDGES)]);
                // It leaves no room for panels, and takes no keys.
                wayland.send(layer, 2, &[Number(-1i32 as u32)]);
                wayland.send(surface, 6, &[]);
                cloths.push(Cloth { surface, layer, view });
            }
        } else if let Some(cloth) = cloths.iter().find(|cloth| cloth.layer == object && opcode == 0) {
            let (serial, width, height) = (number(args, 0), number(args, 4), number(args, 8));
            wayland.send(cloth.layer, 6, &[Number(serial)]);
            wayland.send(cloth.view, 2, &[Number(width.max(1)), Number(height.max(1))]);
            wayland.send(cloth.surface, 1, &[Number(black), Number(0), Number(0)]);
            wayland.send(cloth.surface, 2, &[Number(0), Number(0), Number(i32::MAX as u32), Number(i32::MAX as u32)]);
            wayland.send(cloth.surface, 6, &[]);
        }
    });
}
