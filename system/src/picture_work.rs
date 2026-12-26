//! Quick work on pictures from the menu of a file: turning them, another format, and one PDF of
//! several. ffmpeg does what needs the points of a picture.

use crate::files::{existing, item, why};
use crate::fresh;
use crate::properties::{self, Notes};
use crate::run::{run, Answer};
use crate::{text, thumbs};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

const LARGEST: u64 = 200 << 20;
const MOST: usize = 100;
/// How a picture has to be turned so that it stands upright. Cameras count these ways from 1.
const WAY: u16 = 0x0112;
/// The size of a sheet of A4 in the points of a PDF.
const SHEET: (f64, f64) = (595.0, 842.0);

/// What ffmpeg calls the format of a picture. The first bytes count, not the name.
fn format_of(picture: &[u8]) -> Option<&'static str> {
    Some(match picture {
        [0xFF, 0xD8, 0xFF, ..] => "jpeg_pipe",
        [0x89, b'P', b'N', b'G', ..] => "png_pipe",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "webp_pipe",
        [b'B', b'M', ..] => "bmp_pipe",
        [b'I', b'I', 0x2A, 0, ..] | [b'M', b'M', 0, 0x2A, ..] => "tiff_pipe",
        [b'G', b'I', b'F', b'8', ..] => "gif",
        _ => return None,
    })
}

fn read(path: &Path) -> Answer<(Vec<u8>, &'static str)> {
    let about = path.metadata().map_err(why)?;
    if !about.is_file() || about.len() > LARGEST {
        return Err("This is not a picture, or it is larger than 200 MB".into());
    }
    let picture = fs::read(path).map_err(why)?;
    let format = format_of(&picture).ok_or("This type of picture cannot be changed here")?;
    Ok((picture, format))
}

/// Lets ffmpeg write a new picture, and returns it. `exact` keeps every point as it is.
fn draw(from: &Path, format: &str, filter: &str, end: &str, exact: bool) -> Answer<Vec<u8>> {
    static LAST: AtomicU32 = AtomicU32::new(0);
    let number = LAST.fetch_add(1, Ordering::Relaxed);
    // In memory and only for this user: the picture can come from a folder with a password.
    let folder = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from).filter(|path| path.is_dir()).unwrap_or_else(std::env::temp_dir);
    let to = folder.join(format!("universal-os-picture-{}-{number}.{end}", std::process::id()));
    let (input, output) = (format!("file:{}", from.display()), format!("file:{}", to.display()));
    let quality: &[&str] = match end {
        "jpg" => &["-q:v", "2"],
        "webp" if exact => &["-lossless", "1"],
        "webp" => &["-quality", "90"],
        _ => &[],
    };
    let mut args = vec!["-v", "error", "-nostdin", "-protocol_whitelist", "file", "-noautorotate", "-f", format, "-i", &input];
    args.extend(["-frames:v", "1", "-filter_complex", filter]);
    args.extend(quality);
    args.extend(["-update", "1", "-f", "image2", &output]);
    let drawn = run("ffmpeg", &args, 60).and_then(|_| fs::read(&to).map_err(why));
    let _ = fs::remove_file(&to);
    drawn.ok().filter(|picture| !picture.is_empty()).ok_or_else(|| "This picture could not be read".into())
}

/* ---------- Turning ---------- */

/// The way that a picture has after another quarter to the right. The second row is mirrored.
fn quarter(way: u16) -> u16 {
    match way {
        6 => 3,
        3 => 8,
        8 => 1,
        2 => 7,
        7 => 4,
        4 => 5,
        5 => 2,
        _ => 6,
    }
}

fn upright(way: u16) -> &'static str {
    match way {
        2 => "hflip",
        3 => "hflip,vflip",
        4 => "vflip",
        5 => "transpose=0",
        6 => "transpose=1",
        7 => "transpose=3",
        8 => "transpose=2",
        _ => "null",
    }
}

/// Where a picture of any format says how it was taken.
fn notes_of(picture: &[u8]) -> Option<&[u8]> {
    match format_of(picture)? {
        "png_pipe" => png_parts(picture).into_iter().find(|part| &part[4..8] == b"eXIf").map(|part| &part[8..part.len() - 4]),
        "webp_pipe" => {
            let (_, notes) = webp_parts(picture).into_iter().find(|(name, _)| *name == b"EXIF")?;
            Some(notes.strip_prefix(b"Exif\0\0").unwrap_or(notes))
        }
        _ => properties::camera_notes(picture).map(|place| &picture[place]),
    }
}

/// The filter that turns the points of a picture that also says how it stands. It is still mirrored
/// after that when it was before, and in a mirror right is left.
fn turning(way: u16, is_right: bool) -> &'static str {
    if is_right != [2, 4, 5, 7].contains(&way) { "transpose=1" } else { "transpose=2" }
}

fn way_of(picture: &[u8]) -> u16 {
    let way = notes_of(picture).and_then(|notes| {
        let notes = Notes::new(notes);
        let first = notes.table(notes.long(4)? as usize);
        first.iter().find(|entry| entry.tag == WAY).and_then(|entry| notes.small(entry.at))
    });
    way.filter(|way| (1..=8).contains(way)).unwrap_or(1)
}

/// Writes into a JPEG how it stands. No point of the picture changes, so nothing is lost.
fn stand(picture: &[u8], way: u16) -> Option<Vec<u8>> {
    let segment = |notes: &[u8]| {
        let size = u16::try_from(notes.len() + 8).ok()?;
        Some([&[0xFF, 0xE1][..], &size.to_be_bytes(), b"Exif\0\0", notes].concat())
    };
    let mut new = picture.to_vec();
    let Some(place) = properties::camera_notes(picture) else {
        // Behind the first part of a JFIF file, which has to stay the first one.
        let at = match picture.get(2..6)? {
            [0xFF, 0xE0, high, low] => 4 + (usize::from(*high) << 8 | usize::from(*low)),
            _ => 2,
        };
        let [high, low] = way.to_be_bytes();
        let notes = [&b"MM\0\x2A\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01"[..], &[high, low, 0, 0, 0, 0, 0, 0]].concat();
        new.get(at)?;
        new.splice(at..at, segment(&notes)?);
        return Some(new);
    };
    let notes = Notes::new(&picture[place.clone()]);
    let short = |value: u16| if notes.big { value.to_be_bytes() } else { value.to_le_bytes() };
    let long = |value: u32| if notes.big { value.to_be_bytes() } else { value.to_le_bytes() };
    let first = notes.long(4)? as usize;
    if let Some(entry) = notes.table(first).iter().find(|entry| entry.tag == WAY) {
        let at = place.start + entry.at;
        match entry.kind {
            3 => new.get_mut(at..at + 2)?.copy_from_slice(&short(way)),
            4 => new.get_mut(at..at + 4)?.copy_from_slice(&long(way.into())),
            _ => return None,
        }
        return Some(new);
    }
    // The table has no room for one more, so a new one goes to the end of the notes.
    let bytes = &picture[place.clone()];
    let count = notes.small(first)?;
    let end = first + 2 + usize::from(count) * 12;
    let mut entries: Vec<Vec<u8>> = bytes.get(first + 2..end)?.chunks(12).map(<[u8]>::to_vec).collect();
    entries.push([&short(WAY)[..], &short(3), &long(1), &short(way), &[0, 0]].concat());
    entries.sort_by_key(|entry| if notes.big { [entry[0], entry[1]] } else { [entry[1], entry[0]] });
    let mut grown = bytes.to_vec();
    grown.resize(bytes.len().next_multiple_of(2), 0);
    let at = u32::try_from(grown.len()).ok()?;
    grown.extend(short(count + 1));
    grown.extend(entries.concat());
    grown.extend(bytes.get(end..end + 4)?);
    grown.get_mut(4..8)?.copy_from_slice(&long(at));
    // The mark, the size and the word Exif stand before the notes.
    new.splice(place.start - 10..place.end, segment(&grown)?);
    Some(new)
}

/// Turns a picture a quarter to the left or to the right. Turned back, it is what it was.
pub fn turn(path: &str, way: &str) -> Answer<Value> {
    let quarters = match way {
        "right" => 1,
        "left" => 3,
        _ => return Err("Unknown request".into()),
    };
    item(path)?;
    let full = existing(path)?;
    properties::refuse_read_only(&full)?;
    let (picture, format) = read(&full)?;
    let moves = |picture: &[u8]| picture.windows(4).take(1 << 16).any(|part| part == b"acTL" || part == b"ANIM");
    let turned = match format {
        "jpeg_pipe" => {
            let next = (0..quarters).fold(way_of(&picture), |way, _| quarter(way));
            stand(&picture, next).ok_or("The information in this picture is damaged, so it was not turned")?
        }
        "png_pipe" | "webp_pipe" | "bmp_pipe" if !moves(&picture) => {
            draw(&full, format, turning(way_of(&picture), quarters == 1), format.trim_end_matches("_pipe"), true)?
        }
        _ => return Err("This type of picture cannot be turned here. First convert it to PNG".into()),
    };
    let turned = with_notes(&picture, turned).ok_or("The information in this picture is damaged, so it was not turned")?;
    text::renew(&full, &turned)?;
    thumbs::forget(&full);
    Ok(Value::Null)
}

/// What a PNG says about its colours. It says it in one way only, so these go together.
const COLOURS: [&[u8]; 5] = [b"iCCP", b"sRGB", b"gAMA", b"cHRM", b"cICP"];
/// And about itself: when and where it was taken, and texts.
const ABOUT: [&[u8]; 5] = [b"eXIf", b"tEXt", b"zTXt", b"iTXt", b"tIME"];

/// ffmpeg draws the points and leaves out the rest, so what the old picture said goes into the new one.
fn with_notes(old: &[u8], new: Vec<u8>) -> Option<Vec<u8>> {
    match format_of(old) {
        Some("png_pipe") => png_with_notes(old, &new),
        Some("webp_pipe") => webp_with_notes(old, new),
        _ => Some(new),
    }
}

/// The parts of a PNG, each with its size and its sum. A picture that ends too early has fewer.
fn png_parts(picture: &[u8]) -> Vec<&[u8]> {
    let mut parts = Vec::new();
    let mut rest = picture.get(8..).unwrap_or_default();
    while let Some(size) = rest.get(..4).map(|size| u32::from_be_bytes([size[0], size[1], size[2], size[3]]) as usize) {
        let Some((part, next)) = size.checked_add(12).and_then(|size| rest.split_at_checked(size)) else { break };
        parts.push(part);
        rest = next;
    }
    parts
}

fn png_with_notes(old: &[u8], new: &[u8]) -> Option<Vec<u8>> {
    let is = |part: &[u8], names: &[&[u8]]| names.contains(&&part[4..8]);
    let kept: Vec<&[u8]> = png_parts(old).into_iter().filter(|part| is(part, &COLOURS) || is(part, &ABOUT)).collect();
    let parts = png_parts(new);
    let (head, rest) = parts.split_first().filter(|(head, _)| is(head, &[b"IHDR"]))?;
    let own = rest.iter().copied().filter(|part| !is(part, &COLOURS) && !is(part, &ABOUT));
    Some([&new[..8], head].into_iter().chain(kept).chain(own).collect::<Vec<_>>().concat())
}

/// The parts of a WebP: name and bytes.
fn webp_parts(picture: &[u8]) -> Vec<(&[u8], &[u8])> {
    let mut parts = Vec::new();
    let mut rest = picture.get(12..).unwrap_or_default();
    while let Some(head) = rest.get(..8) {
        let size = u32::from_le_bytes([head[4], head[5], head[6], head[7]]) as usize;
        let Some(bytes) = size.checked_add(8).and_then(|end| rest.get(8..end)) else { break };
        parts.push((&head[..4], bytes));
        rest = rest.get(8 + size.next_multiple_of(2)..).unwrap_or_default();
    }
    parts
}

fn webp_with_notes(old: &[u8], new: Vec<u8>) -> Option<Vec<u8>> {
    let find = |parts: &[(&[u8], &'_ [u8])], name: &[u8]| parts.iter().position(|(other, _)| *other == name);
    let old = webp_parts(old);
    let kept: Vec<(u8, (&[u8], &[u8]))> = [(0x20, b"ICCP"), (0x08, b"EXIF"), (0x04, b"XMP ")].iter().filter_map(|(flag, name)| Some((*flag, old[find(&old, *name)?]))).collect();
    if kept.is_empty() {
        return Some(new);
    }
    let parts = webp_parts(&new);
    // Only a picture with a head can say more. It has the size and whether something can be seen through.
    let mut head = match (find(&parts, b"VP8X"), find(&parts, b"VP8L")) {
        (Some(at), _) => parts[at].1.get(..10)?.to_vec(),
        (None, Some(at)) => {
            let bits = parts[at].1.get(1..5)?;
            let bits = u32::from_le_bytes([bits[0], bits[1], bits[2], bits[3]]);
            let (width, height) = (bits & 0x3FFF, bits >> 14 & 0x3FFF);
            let alpha = if bits >> 28 & 1 == 1 { 0x10 } else { 0 };
            [&[alpha, 0, 0, 0][..], &width.to_le_bytes()[..3], &height.to_le_bytes()[..3]].concat()
        }
        _ => return None,
    };
    head[0] = kept.iter().fold(head[0] & !0x2C, |all, (flag, _)| all | flag);
    let own = parts.iter().copied().filter(|(name, _)| ![b"VP8X", b"ICCP", b"EXIF", b"XMP "].iter().any(|other| *name == *other));
    let (colours, about): (Vec<_>, Vec<_>) = kept.iter().map(|(_, part)| *part).partition(|(name, _)| *name == b"ICCP");
    let mut body = b"WEBP".to_vec();
    for (name, bytes) in std::iter::once((&b"VP8X"[..], &head[..])).chain(colours).chain(own).chain(about) {
        body.extend(name);
        body.extend(u32::try_from(bytes.len()).ok()?.to_le_bytes());
        body.extend(bytes);
        body.resize(body.len().next_multiple_of(2), 0);
    }
    Some([&b"RIFF"[..], &u32::try_from(body.len()).ok()?.to_le_bytes(), &body].concat())
}

/* ---------- Another format ---------- */

/// A JPEG and a page of a PDF have nothing to see through, so white lies behind the picture.
const ON_WHITE: &str = "format=rgba,split[under][over];[under]drawbox=c=white:t=fill:replace=1[white];[white][over]overlay=format=auto";

fn stem(path: &Path) -> String {
    path.file_stem().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| "Picture".into())
}

/// Saves a picture once more in another format, beside the first one, and returns the new name.
pub fn convert(path: &str, folder: &str, end: &str) -> Answer<Value> {
    if !["jpg", "png", "webp"].contains(&end) {
        return Err("Unknown request".into());
    }
    let full = existing(path)?;
    let (picture, format) = read(&full)?;
    let mut filter = upright(way_of(&picture)).to_owned();
    if end == "jpg" {
        filter = format!("{filter},{ON_WHITE}");
    }
    fresh::put(folder, &format!("{}.{end}", stem(&full)), &draw(&full, format, &filter, end, false)?)
}

/* ---------- PDF ---------- */

/// Width, height and the number of colours of a JPEG.
fn shape(picture: &[u8]) -> Option<(u32, u32, u8)> {
    let mut at = 2;
    loop {
        let [0xFF, mark, high, low] = *picture.get(at..at + 4)? else { return None };
        if matches!(mark, 0xC0..=0xCF) && ![0xC4, 0xC8, 0xCC].contains(&mark) {
            let part = picture.get(at + 4..at + 10)?;
            let two = |at: usize| u32::from(part[at]) << 8 | u32::from(part[at + 1]);
            return Some((two(3), two(1), part[5])).filter(|(width, height, _)| part[0] == 8 && *width > 0 && *height > 0);
        }
        at += 2 + (usize::from(high) << 8 | usize::from(low));
    }
}

/// One page for every JPEG, as large as fits on a sheet of A4.
fn pdf(pictures: &[Vec<u8>]) -> Option<Vec<u8>> {
    let mut file = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec();
    let mut places = Vec::new();
    let mut add = |file: &mut Vec<u8>, head: String, stream: Option<&[u8]>| {
        places.push(file.len());
        file.extend(format!("{} 0 obj\n{head}\n", places.len()).bytes());
        if let Some(stream) = stream {
            file.extend(b"stream\n");
            file.extend(stream);
            file.extend(b"\nendstream\n");
        }
        file.extend(b"endobj\n");
    };
    let pages: Vec<String> = (0..pictures.len()).map(|page| format!("{} 0 R", 3 + page * 3)).collect();
    add(&mut file, "<< /Type /Catalog /Pages 2 0 R >>".into(), None);
    add(&mut file, format!("<< /Type /Pages /Count {} /Kids [{}] >>", pages.len(), pages.join(" ")), None);
    for (index, picture) in pictures.iter().enumerate() {
        let (width, height, colors) = shape(picture)?;
        let (wide, high) = if width > height { (SHEET.1, SHEET.0) } else { SHEET };
        let scale = (wide / f64::from(width)).min(high / f64::from(height));
        let (wide, high) = (f64::from(width) * scale, f64::from(height) * scale);
        let (content, image) = (4 + index * 3, 5 + index * 3);
        let page = format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {wide:.2} {high:.2}] /Contents {content} 0 R /Resources << /XObject << /P {image} 0 R >> >> >>"
        );
        add(&mut file, page, None);
        let words = format!("q {wide:.2} 0 0 {high:.2} 0 0 cm /P Do Q");
        add(&mut file, format!("<< /Length {} >>", words.len()), Some(words.as_bytes()));
        let space = if colors == 1 { "DeviceGray" } else { "DeviceRGB" };
        let about = format!(
            "<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /{space} /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>",
            picture.len()
        );
        add(&mut file, about, Some(picture));
    }
    let start = file.len();
    file.extend(format!("xref\n0 {}\n0000000000 65535 f \n", places.len() + 1).bytes());
    for place in &places {
        file.extend(format!("{place:010} 00000 n \n").bytes());
    }
    file.extend(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n", places.len() + 1).bytes());
    Some(file)
}

/// Makes one PDF of all pictures, in their order, and returns its name.
pub fn make_pdf(paths: &Value, folder: &str) -> Answer<Value> {
    let paths = paths.as_array().ok_or("Unknown request")?;
    if paths.is_empty() || paths.len() > MOST {
        return Err(format!("A PDF can have up to {MOST} pictures"));
    }
    let full: Vec<PathBuf> = paths.iter().map(|path| existing(path.as_str().unwrap_or_default())).collect::<Answer<_>>()?;
    let mut pictures = Vec::new();
    for path in &full {
        let (picture, format) = read(path)?;
        let way = way_of(&picture);
        // Most photos can go in as they are, and lose nothing.
        let fits = format == "jpeg_pipe" && way == 1 && shape(&picture).is_some_and(|(_, _, colors)| [1, 3].contains(&colors));
        let page = if fits { picture } else { draw(path, format, &format!("{},{ON_WHITE}", upright(way)), "jpg", false)? };
        pictures.push(page);
    }
    let name = if full.len() == 1 { stem(&full[0]) } else { "Pictures".into() };
    fresh::put(folder, &format!("{name}.pdf"), &pdf(&pictures).ok_or("A picture could not be read")?)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A JPEG without a picture: the first part, the size, and the end.
    fn small_jpeg(notes: &[u8]) -> Vec<u8> {
        let mut picture = vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 1, 2];
        if !notes.is_empty() {
            picture.extend([0xFF, 0xE1]);
            picture.extend((notes.len() as u16 + 8).to_be_bytes());
            picture.extend(b"Exif\0\0");
            picture.extend(notes);
        }
        picture.extend([0xFF, 0xC0, 0, 17, 8, 0, 20, 0, 40, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, 0xFF, 0xDA, 0, 2, 0xFF, 0xD9]);
        picture
    }

    #[test]
    fn four_quarters_are_a_whole_turn() {
        for way in 1..=8 {
            let after: Vec<u16> = std::iter::successors(Some(way), |way| Some(quarter(*way))).take(5).collect();
            assert_eq!(after[4], way);
            assert!(after[1..4].iter().all(|other| *other != way));
        }
    }

    #[test]
    fn a_photo_is_turned_without_a_change_of_its_points() {
        let little = b"II\x2A\0\x08\0\0\0\x01\0\x0F\x01\x02\0\x04\0\0\0Box\0\0\0\0\0".to_vec();
        for notes in [vec![], little] {
            let first = small_jpeg(&notes);
            assert_eq!(way_of(&first), 1);
            let turned = stand(&first, 6).unwrap();
            assert_eq!((way_of(&turned), shape(&turned)), (6, Some((40, 20, 3))));
            // The second time there is room for it already, and nothing grows.
            let again = stand(&turned, 3).unwrap();
            assert_eq!((way_of(&again), again.len()), (3, turned.len()));
            if !notes.is_empty() {
                let place = properties::camera_notes(&again).unwrap();
                let notes = Notes::new(&again[place]);
                let tags: Vec<u16> = notes.table(notes.long(4).unwrap() as usize).iter().map(|entry| entry.tag).collect();
                assert_eq!(tags, [0x010F, WAY]);
            }
        }
    }

    #[test]
    fn broken_pictures_are_no_reason_to_fall_over() {
        let whole = stand(&small_jpeg(b""), 6).unwrap();
        for end in 0..whole.len() {
            let _ = (stand(&whole[..end], 3), shape(&whole[..end]), way_of(&whole[..end]));
        }
        for at in 0..whole.len() {
            let mut broken = whole.clone();
            broken[at] = 0xFF;
            let _ = (stand(&broken, 3), shape(&broken), way_of(&broken));
        }
        assert_eq!((format_of(b"#EXTM3U"), format_of(b"")), (None, None));
    }

    #[test]
    fn a_pdf_knows_where_its_parts_are() {
        let file = pdf(&[small_jpeg(b""), small_jpeg(b"")]).unwrap();
        let text = String::from_utf8_lossy(&file);
        assert!(text.contains("/Count 2 /Kids [3 0 R 6 0 R]") && text.contains("/MediaBox [0 0 842.00 421.00]"));
        let find = |what: &[u8]| file.windows(what.len()).rposition(|part| part == what).unwrap();
        let start: usize = text.lines().rev().nth(1).unwrap().parse().unwrap();
        assert_eq!(start, find(b"xref\n0 9"));
        for (index, line) in text[text.rfind("xref\n0 9").unwrap()..].lines().skip(3).take(8).enumerate() {
            let place: usize = line[..10].parse().unwrap();
            assert!(file[place..].starts_with(format!("{} 0 obj", index + 1).as_bytes()), "{line}");
        }
        assert!(pdf(&[b"no picture".to_vec()]).is_none());
    }

    fn png(parts: &[(&[u8], &[u8])]) -> Vec<u8> {
        let part = |(name, bytes): &(&[u8], &[u8])| [&(bytes.len() as u32).to_be_bytes()[..], name, bytes, b"sums"].concat();
        [b"\x89PNG\r\n\x1a\n".to_vec()].into_iter().chain(parts.iter().map(part)).collect::<Vec<_>>().concat()
    }

    fn webp(parts: &[(&[u8], &[u8])]) -> Vec<u8> {
        let part = |(name, bytes): &(&[u8], &[u8])| [name, &(bytes.len() as u32).to_le_bytes()[..], bytes, &[0][..bytes.len() % 2]].concat();
        let body: Vec<u8> = parts.iter().flat_map(part).collect();
        [b"RIFF", &(body.len() as u32 + 4).to_le_bytes()[..], b"WEBP", &body].concat()
    }

    #[test]
    fn a_mirrored_picture_turns_to_the_side_that_was_wanted() {
        // Three points wide and two high, each with its own number, turned like ffmpeg does it.
        type Points = Vec<Vec<u8>>;
        let flip = |points: &Points| -> Points { points.iter().map(|row| row.iter().rev().copied().collect()).collect() };
        let swap = |points: &Points| -> Points { (0..points[0].len()).map(|at| points.iter().map(|row| row[at]).collect()).collect() };
        let vflip = |points: &Points| -> Points { points.iter().rev().cloned().collect() };
        let draw = |filter: &str, points: &Points| {
            filter.split(',').fold(points.clone(), |points, step| match step {
                "hflip" => flip(&points),
                "vflip" => vflip(&points),
                "transpose=0" => swap(&points),
                "transpose=1" => flip(&swap(&points)),
                "transpose=2" => vflip(&swap(&points)),
                "transpose=3" => flip(&vflip(&swap(&points))),
                _ => points,
            })
        };
        let points: Points = vec![vec![1, 2, 3], vec![4, 5, 6]];
        for way in 1..=8 {
            for (is_right, wanted) in [(true, "transpose=1"), (false, "transpose=2")] {
                let seen = draw(upright(way), &draw(turning(way, is_right), &points));
                assert_eq!(seen, draw(wanted, &draw(upright(way), &points)), "{way} {is_right}");
            }
        }
        let notes = b"MM\0\x2A\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x05\0\0\0\0\0\0";
        assert_eq!(way_of(&png(&[(b"IHDR", b"x"), (b"eXIf", notes), (b"IEND", b"")])), 5);
        assert_eq!(way_of(&webp(&[(b"VP8L", b"x"), (b"EXIF", &[b"Exif\0\0", &notes[..]].concat())])), 5);
        assert_eq!(way_of(&webp(&[(b"EXIF", notes)])), 5);
    }

    #[test]
    fn a_turned_picture_still_says_when_it_was_taken() {
        let old = png(&[(b"IHDR", b"old"), (b"iCCP", b"colours"), (b"pHYs", b"1"), (b"eXIf", b"2015"), (b"IDAT", b"a"), (b"tEXt", b"hello"), (b"IEND", b"")]);
        let new = png(&[(b"IHDR", b"new"), (b"sRGB", b"0"), (b"pHYs", b"2"), (b"tEXt", b"Lavc"), (b"IDAT", b"b"), (b"IEND", b"")]);
        let wanted = png(&[(b"IHDR", b"new"), (b"iCCP", b"colours"), (b"eXIf", b"2015"), (b"tEXt", b"hello"), (b"pHYs", b"2"), (b"IDAT", b"b"), (b"IEND", b"")]);
        assert_eq!(with_notes(&old, new.clone()).unwrap(), wanted);
        assert!(with_notes(&old, b"half".to_vec()).is_none());
        for end in 0..old.len() {
            let _ = png_with_notes(&old[..end], &new);
        }

        // 4 by 6 points, and nothing to see through.
        let points = [&[0x2F][..], &(3u32 | 5 << 14).to_le_bytes(), b"rest"].concat();
        let new = webp(&[(b"VP8L", &points)]);
        let old = webp(&[(b"VP8X", &[0x2C, 0, 0, 0, 5, 0, 0, 3, 0, 0]), (b"ICCP", b"colours"), (b"VP8 ", b"a"), (b"EXIF", b"2015"), (b"XMP ", b"<x/>")]);
        let wanted = webp(&[(b"VP8X", &[0x2C, 0, 0, 0, 3, 0, 0, 5, 0, 0]), (b"ICCP", b"colours"), (b"VP8L", &points), (b"EXIF", b"2015"), (b"XMP ", b"<x/>")]);
        assert_eq!(with_notes(&old, new.clone()).unwrap(), wanted);
        assert_eq!(with_notes(&wanted, wanted.clone()).unwrap(), wanted);
        assert_eq!(with_notes(&new, new.clone()).unwrap(), new, "a picture that says nothing stays a small one");
        for end in 0..old.len() {
            let _ = (webp_with_notes(&old[..end], new.clone()), webp_with_notes(&old, new[..end.min(new.len())].to_vec()));
        }
    }

    /// With the real ffmpeg, where there is one.
    #[test]
    fn a_turned_picture_stays_on_its_day() {
        if !Path::new("/usr/bin/ffmpeg").exists() {
            return;
        }
        let folder = std::env::temp_dir().join(format!("uos-turn-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let day = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_430_000_000);
        for (end, kind) in [("png", "png_pipe"), ("webp", "webp_pipe")] {
            let file = folder.join(format!("a.{end}"));
            let made = std::process::Command::new("ffmpeg").args(["-v", "error", "-f", "lavfi", "-i", "testsrc=size=60x40", "-frames:v", "1", "-lossless", "1"]).arg(&file).status();
            assert!(made.unwrap().success());
            let said = if end == "png" { png(&[(b"IHDR", b""), (b"eXIf", b"MM\0*2015")]) } else { webp(&[(b"EXIF", b"MM\0*2015")]) };
            let first = with_notes(&said, fs::read(&file).unwrap()).unwrap();
            fs::write(&file, &first).unwrap();
            fs::File::open(&file).unwrap().set_modified(day).unwrap();
            for filter in ["transpose=1", "transpose=2"] {
                let old = fs::read(&file).unwrap();
                text::renew(&file, &with_notes(&old, draw(&file, kind, filter, end, true).unwrap()).unwrap()).unwrap();
                assert!(fs::read(&file).unwrap().windows(8).any(|part| part == b"MM\0*2015"), "{end}");
                assert_eq!(file.metadata().unwrap().modified().unwrap(), day);
            }
            // Turned back, every point is what it was.
            let points = |picture: &[u8]| {
                fs::write(&file, picture).unwrap();
                draw(&file, kind, "null", "bmp", true).unwrap()
            };
            let back = fs::read(&file).unwrap();
            assert!(points(&back) == points(&first), "{end}");
        }
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_known_work_is_done() {
        assert!(turn("Pictures/a.jpg", "around").is_err());
        assert!(convert("Pictures/a.jpg", "Pictures", "exe").is_err());
        assert!(make_pdf(&Value::Null, "Pictures").is_err());
    }
}
