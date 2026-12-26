//! Changes to the partition of Windows that happen completely or not at all. The program that makes it
//! smaller moves files for a long time, and Windows does not start when the power goes in between. So
//! it does not work on the partition itself, but on a disk that answers here (nbd):
//!
//! - What it writes where nothing was before goes to the partition at once. For Windows that is free
//!   space, whatever is in it.
//! - Everything else, which is little, is kept in memory. The partition still is as it was.
//!
//! In the end, what was kept is written to free space too. A note before the first partition says where.
//! From this moment on it can be finished after a power cut, by whoever finds the note. Then it is
//! written to its places, and the note goes.

use crate::disks;
use crate::replace::node;
use crate::run::{run, Answer};
use ring::digest::{Context, SHA256};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{Error, Read, Result as Done, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{FileExt, OpenOptionsExt};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread::JoinHandle;
use std::time::Duration;

/// Behind every partition table and before the first partition, see `replace::map`.
const NOTE_AT: u64 = 512 << 10;
const NOTE: usize = 64 << 10;
const MARK: &[u8; 16] = b"UOS-UNFINISHED-1";
/// The mark, a sum, and nine numbers or sums, see `Note`.
const HEAD: usize = 16 + 32 + 8 * 5 + 32;
const SECTOR: usize = 512;
/// A sum of each sector as it was, to see whether somebody else has changed it since.
const SHORT: usize = 8;
/// So much may wait in memory.
const MOST: u64 = 1 << 30;
/// After so many bytes, the disk has to have them. Or the memory of the kernel fills up with what
/// waits for this program, while this program waits for memory.
const AT_ONCE: u64 = 16 << 20;
/// When nobody answers for so many seconds, this program is gone.
const PATIENCE: u64 = if cfg!(test) { 30 } else { 300 };
/// From linux/prctl.h.
const PR_SET_IO_FLUSHER: libc::c_int = 57;

/// One write of the last steps. Tests end the power after any of them.
fn put(disk: &File, bytes: &[u8], at: u64) -> Done<()> {
    disk.write_all_at(bytes, at)?;
    #[cfg(test)]
    crate::undo::tests::power()?;
    Ok(())
}

fn sum(parts: &[&[u8]]) -> [u8; 32] {
    let mut sum = Context::new(&SHA256);
    parts.iter().for_each(|part| sum.update(part));
    sum.finish().as_ref().try_into().expect("32 bytes")
}

/* ---------- Which space is free ---------- */

/// The free space of an NTFS volume, by units of a cluster, or of 4 KB when a cluster is larger.
pub struct Free {
    unit: usize,
    /// Clusters that have no file, one bit each. A bit that is set is in use.
    bits: Vec<u8>,
    clusters: u64,
    per_cluster: u64,
}

impl Free {
    /// `boot` is the first sector of the volume, and `bits` its file $Bitmap.
    fn new(boot: &[u8], bits: Vec<u8>) -> Option<Self> {
        if boot.get(3..11)? != b"NTFS    " {
            return None;
        }
        let sector = u64::from(u16::from_le_bytes([boot[11], boot[12]]));
        let per_cluster = if boot[13] > 0x80 { 1 << (256 - u32::from(boot[13])).min(31) } else { u64::from(boot[13]) };
        let cluster = sector * per_cluster;
        let good = cluster.is_power_of_two() && (512..=2 << 20).contains(&cluster) && sector >= 512;
        let sectors = u64::from_le_bytes(boot.get(40..48)?.try_into().ok()?);
        let clusters = (sectors / per_cluster.max(1)).min(bits.len() as u64 * 8);
        let unit = cluster.min(4096);
        good.then(|| Free { unit: unit as usize, bits, clusters, per_cluster: cluster / unit })
    }

    fn of(part: &str, disk: &File) -> Answer<Self> {
        let unclear = "The free space of Windows could not be read";
        let mut boot = [0; SECTOR];
        disk.read_exact_at(&mut boot, 0).map_err(|error| format!("{unclear} ({error})"))?;
        // The file with the number 6 is $Bitmap. Its words are no text, so it is not read with `run`.
        let output = Command::new("ntfscat").args(["--force", "--inode", "6", part]).stdin(Stdio::null()).stderr(Stdio::null()).output();
        let output = output.map_err(|error| format!("ntfscat did not start: {error}"))?;
        let free = Free::new(&boot, output.stdout).ok_or(unclear)?;
        if output.status.success() && free.clusters > 0 { Ok(free) } else { Err(unclear.into()) }
    }

    fn is_free(&self, unit: u64) -> bool {
        let cluster = unit / self.per_cluster;
        cluster < self.clusters && self.bits[(cluster / 8) as usize] & 1 << (cluster % 8) == 0
    }

    fn units(&self) -> u64 {
        self.clusters * self.per_cluster
    }
}

/* ---------- The disk that answers here ---------- */

/// The partition, and what is not written to it yet.
struct Layer {
    disk: File,
    size: u64,
    free: Free,
    /// By the number of the unit.
    kept: BTreeMap<u64, Box<[u8]>>,
    /// Free units that were written at once, one bit each.
    used: Vec<u8>,
    most: u64,
    /// Bytes that were written since the disk was asked to have them.
    unsure: u64,
}

impl Layer {
    fn new(disk: File, size: u64, free: Free, most: u64) -> Self {
        let used = vec![0; (free.units() / 8 + 1) as usize];
        Layer { disk, size, free, kept: BTreeMap::new(), used, most, unsure: 0 }
    }

    /// The pieces of a range, each inside of one unit: its number, where it begins there, its length.
    fn pieces(&self, at: u64, length: usize) -> impl Iterator<Item = (u64, usize, usize)> {
        let (unit, end) = (self.free.unit as u64, at + length as u64);
        (at / unit..end.div_ceil(unit)).map(move |number| {
            let start = at.max(number * unit);
            (number, (start % unit) as usize, (end.min((number + 1) * unit) - start) as usize)
        })
    }

    fn is_inside(&self, at: u64, length: usize) -> Done<()> {
        let end = at.checked_add(length as u64).filter(|end| *end <= self.size);
        end.map(drop).ok_or_else(|| Error::other("outside of the partition"))
    }

    fn read(&self, at: u64, bytes: &mut [u8]) -> Done<()> {
        self.is_inside(at, bytes.len())?;
        self.disk.read_exact_at(bytes, at)?;
        let mut done = 0;
        for (number, from, length) in self.pieces(at, bytes.len()) {
            if let Some(kept) = self.kept.get(&number) {
                bytes[done..done + length].copy_from_slice(&kept[from..from + length]);
            }
            done += length;
        }
        Ok(())
    }

    fn write(&mut self, at: u64, bytes: &[u8]) -> Done<()> {
        self.is_inside(at, bytes.len())?;
        // Neighbours go to the disk together.
        let mut waiting: Option<(usize, usize)> = None;
        let mut done = 0;
        for (number, from, length) in self.pieces(at, bytes.len()) {
            let piece = done..done + length;
            done += length;
            if self.free.is_free(number) {
                self.used[(number / 8) as usize] |= 1 << (number % 8);
                waiting = Some((waiting.map_or(piece.start, |(start, _)| start), piece.end));
                continue;
            }
            if let Some((start, end)) = waiting.take() {
                self.write_free(&bytes[start..end], at + start as u64)?;
            }
            if !self.kept.contains_key(&number) {
                if (self.kept.len() as u64 + 1) * self.free.unit as u64 > self.most {
                    return Err(Error::other("too much to keep in memory"));
                }
                let before = self.before(number)?;
                self.kept.insert(number, before.into());
            }
            self.kept.get_mut(&number).expect("it was just put there")[from..from + length].copy_from_slice(&bytes[piece]);
        }
        if let Some((start, end)) = waiting {
            self.write_free(&bytes[start..end], at + start as u64)?;
        }
        Ok(())
    }

    fn write_free(&mut self, bytes: &[u8], at: u64) -> Done<()> {
        self.disk.write_all_at(bytes, at)?;
        self.unsure += bytes.len() as u64;
        if self.unsure >= AT_ONCE {
            self.unsure = 0;
            self.disk.sync_data()?;
        }
        Ok(())
    }

    /// A unit as it is on the partition. The last one can be cut off there, and is filled up.
    fn before(&self, number: u64) -> Done<Vec<u8>> {
        let (unit, at) = (self.free.unit, number * self.free.unit as u64);
        let mut bytes = vec![0; unit];
        self.disk.read_exact_at(&mut bytes[..(self.size - at).min(unit as u64) as usize], at)?;
        Ok(bytes)
    }

    /// Places for `length` bytes that are free, and were free before. The largest ones come first.
    fn room(&self, length: u64) -> Option<Vec<(u64, u64)>> {
        let unit = self.free.unit as u64;
        let mut runs: Vec<(u64, u64)> = Vec::new();
        for number in 0..self.free.units() {
            if !self.free.is_free(number) || self.used[(number / 8) as usize] & 1 << (number % 8) != 0 {
                continue;
            }
            match runs.last_mut() {
                Some((at, size)) if *at + *size == number * unit => *size += unit,
                _ => runs.push((number * unit, unit)),
            }
        }
        runs.sort_by_key(|(_, size)| std::cmp::Reverse(*size));
        let mut missing = length;
        let mut taken = Vec::new();
        for (at, size) in runs {
            if missing == 0 {
                break;
            }
            taken.push((at, size.min(missing)));
            missing -= size.min(missing);
        }
        (missing == 0 && taken.len() <= (NOTE - HEAD) / 16).then_some(taken)
    }
}

const READ: u32 = 0;
const WRITE: u32 = 1;
const END: u32 = 2;
const FLUSH: u32 = 3;

/// Answers the kernel until it says that this is the end.
fn serve(mut layer: Layer, mut kernel: UnixStream) -> Done<Layer> {
    // The kernel does not make this thread wait for memory that only it can free.
    unsafe { libc::prctl(PR_SET_IO_FLUSHER, 1, 0, 0, 0) };
    let mut problem = None;
    let mut bytes = Vec::new();
    loop {
        let mut head = [0; 28];
        kernel.read_exact(&mut head)?;
        let number = |at: usize| u32::from_be_bytes(head[at..at + 4].try_into().expect("four bytes"));
        if number(0) != 0x2560_9513 {
            return Err(Error::other("the kernel says something unknown"));
        }
        let at = u64::from_be_bytes(head[16..24].try_into().expect("eight bytes"));
        let (what, length) = (number(4) & 0xffff, number(24) as usize);
        let is_large = matches!(what, READ | WRITE);
        bytes.resize(if is_large { length } else { 0 }, 0);
        let result = match what {
            READ => layer.read(at, &mut bytes),
            WRITE => {
                kernel.read_exact(&mut bytes)?;
                // After one that failed, nothing here counts any more.
                if problem.is_none() { layer.write(at, &bytes) } else { Err(Error::other("stopped")) }
            }
            END => return problem.map_or(Ok(layer), Err),
            FLUSH => Ok(()),
            _ => Err(Error::other("not known here")),
        };
        let mut answer = [&0x6744_6698_u32.to_be_bytes()[..], &(if result.is_ok() { 0_u32 } else { 5 }).to_be_bytes(), &head[8..16]].concat();
        if result.is_ok() && what == READ {
            answer.extend_from_slice(&bytes);
        }
        if let (Err(error), WRITE) = (result, what) {
            problem.get_or_insert(error);
        }
        kernel.write_all(&answer)?;
    }
}

const SET_SOCKET: u64 = 0xab00;
const SET_BLOCK: u64 = 0xab01;
const RUN: u64 = 0xab03;
const CLEAR: u64 = 0xab04;
const SET_BLOCKS: u64 = 0xab07;
const DISCONNECT: u64 = 0xab08;
const SET_TIMEOUT: u64 = 0xab09;
const SET_FLAGS: u64 = 0xab0a;
/// Flags are there, and it can be told to have everything written.
const FLAGS: u64 = 1 | 4;

fn tell(device: &File, what: u64, value: u64) -> Done<()> {
    let answer = unsafe { libc::ioctl(device.as_raw_fd(), what as _, value) };
    if answer < 0 { Err(Error::last_os_error()) } else { Ok(()) }
}

/// A partition that is changed only at `commit`. Without it, nothing has happened.
pub struct Careful {
    /// Where the other programs work, such as /dev/nbd0.
    pub path: String,
    device: File,
    running: Option<(JoinHandle<()>, JoinHandle<Done<Layer>>)>,
    disk: File,
    start: u64,
}

/// Nobody else may have it open, or a file system that is in use would lose its ground.
fn open_alone(part: &str) -> Answer<File> {
    let open = OpenOptions::new().read(true).write(true).custom_flags(libc::O_CLOEXEC | libc::O_EXCL).open(part);
    open.map_err(|error| format!("The partition of Windows is in use ({error})"))
}

fn open(path: &str) -> Answer<File> {
    OpenOptions::new().read(true).write(true).custom_flags(libc::O_CLOEXEC).open(path).map_err(|error| format!("{path} could not be opened ({error})"))
}

fn memory() -> u64 {
    let text = fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let line = text.lines().find_map(|line| line.strip_prefix("MemAvailable:"));
    line.and_then(|line| line.split_whitespace().next()?.parse::<u64>().ok()).unwrap_or(0) * 1024
}

impl Careful {
    /// `start` is the first byte of the partition on the disk.
    pub fn open(disk: &str, part: &str, start: u64) -> Answer<Self> {
        let problem = |error: Error| format!("The partition of Windows could not be prepared ({error})");
        let file = open_alone(part)?;
        let size = File::open(part).and_then(|mut part| std::io::Seek::seek(&mut part, std::io::SeekFrom::End(0))).map_err(problem)?;
        let free = Free::of(part, &file)?;
        let layer = Layer::new(file, size, free, MOST.min(memory() / 2));
        run("modprobe", &["nbd"], 20)?;
        for number in 0..16 {
            // One that is in use has a file with the number of its program.
            if Path::new(&format!("/sys/block/nbd{number}/pid")).exists() {
                continue;
            }
            let path = format!("/dev/nbd{number}");
            let device = open(&path)?;
            let (here, there) = UnixStream::pair().map_err(problem)?;
            if tell(&device, SET_SOCKET, there.as_raw_fd() as u64).is_err() {
                continue;
            }
            tell(&device, SET_BLOCK, SECTOR as u64).and_then(|()| tell(&device, SET_BLOCKS, size / SECTOR as u64)).map_err(problem)?;
            tell(&device, SET_FLAGS, FLAGS).and_then(|()| tell(&device, SET_TIMEOUT, PATIENCE)).map_err(problem)?;
            let server = std::thread::spawn(move || serve(layer, here));
            let waiting = device.try_clone().map_err(problem)?;
            let kernel = std::thread::spawn(move || {
                // Comes back when the disk is taken away.
                let _ = tell(&waiting, RUN, 0);
                let _ = tell(&waiting, CLEAR, 0);
                drop(there);
            });
            let careful = Careful { path, device, running: Some((kernel, server)), disk: open(disk)?, start };
            // The size comes last. The kernel counts it in 512 bytes.
            let ready = format!("/sys/block/nbd{number}/size");
            for _ in 0..100 {
                if fs::read_to_string(&ready).is_ok_and(|now| now.trim() == (size / SECTOR as u64).to_string()) {
                    return Ok(careful);
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            return Err("The partition of Windows could not be prepared".into());
        }
        Err("The partition of Windows could not be prepared (no nbd is free)".into())
    }

    fn end(&mut self) -> Answer<Layer> {
        let (kernel, server) = self.running.take().ok_or("It ended already")?;
        let synced = self.device.sync_all();
        let _ = tell(&self.device, DISCONNECT, 0);
        let _ = kernel.join();
        let layer = server.join().map_err(|_| "The changes were lost")?;
        let layer = layer.and_then(|layer| synced.map(|()| layer));
        layer.map_err(|error| format!("The changes could not be kept ({error}). Nothing was changed"))
    }

    /// From here on it is changed, now or when the computer starts from the stick the next time.
    pub fn commit(mut self) -> Answer<()> {
        let layer = self.end()?;
        let gap = write_down(&self.disk, &layer, self.start).map_err(|error| format!("The changes could not be written ({error})"))?;
        apply_now(&self.disk, &layer.disk, self.start, &gap)
    }
}

impl Drop for Careful {
    fn drop(&mut self) {
        if self.running.is_some() {
            let _ = self.end();
        }
    }
}

/* ---------- The note, and what it speaks of ---------- */

/// Writes or reads one after the other what lies in several places.
struct Row<'a> {
    disk: &'a File,
    places: &'a [(u64, u64)],
    at: usize,
    inside: u64,
    sum: Context,
}

impl<'a> Row<'a> {
    fn new(disk: &'a File, places: &'a [(u64, u64)]) -> Self {
        Row { disk, places, at: 0, inside: 0, sum: Context::new(&SHA256) }
    }

    /// The next piece: where it lies and how long it is.
    fn next(&mut self, most: usize) -> Done<(u64, usize)> {
        while self.places.get(self.at).is_some_and(|(_, size)| *size == self.inside) {
            (self.at, self.inside) = (self.at + 1, 0);
        }
        let (at, size) = *self.places.get(self.at).ok_or_else(|| Error::other("no more room"))?;
        let length = (size - self.inside).min(most as u64);
        self.inside += length;
        Ok((at + self.inside - length, length as usize))
    }

    fn write(&mut self, mut bytes: &[u8]) -> Done<()> {
        self.sum.update(bytes);
        while !bytes.is_empty() {
            let (at, length) = self.next(bytes.len())?;
            put(self.disk, &bytes[..length], at)?;
            bytes = &bytes[length..];
        }
        Ok(())
    }

    fn read(&mut self, bytes: &mut [u8]) -> Done<()> {
        let mut done = 0;
        while done < bytes.len() {
            let (at, length) = self.next(bytes.len() - done)?;
            self.disk.read_exact_at(&mut bytes[done..done + length], at)?;
            done += length;
        }
        self.sum.update(bytes);
        Ok(())
    }

    fn finish(self) -> [u8; 32] {
        self.sum.finish().as_ref().try_into().expect("32 bytes")
    }
}

struct Note {
    /// The partition, in bytes of the disk.
    start: u64,
    size: u64,
    unit: u64,
    count: u64,
    /// Of everything that the places hold.
    sum: [u8; 32],
    places: Vec<(u64, u64)>,
}

impl Note {
    fn bytes(&self) -> Vec<u8> {
        let mut rest = Vec::with_capacity(NOTE);
        for number in [self.start, self.size, self.unit, self.count, self.places.len() as u64] {
            rest.extend(number.to_le_bytes());
        }
        rest.extend(self.sum);
        for (at, size) in &self.places {
            rest.extend(at.to_le_bytes());
            rest.extend(size.to_le_bytes());
        }
        rest.resize(NOTE - 48, 0);
        [&MARK[..], &sum(&[&rest]), &rest].concat()
    }

    fn read(disk: &File) -> Done<Option<Self>> {
        let mut bytes = vec![0; NOTE];
        disk.read_exact_at(&mut bytes, NOTE_AT)?;
        let rest = &bytes[48..];
        if bytes[..16] != MARK[..] || bytes[16..48] != sum(&[rest]) {
            // One that was not written to its end speaks of nothing that has begun.
            return Ok(None);
        }
        let number = |at: usize| u64::from_le_bytes(rest[at * 8..at * 8 + 8].try_into().expect("eight bytes"));
        let places = (0..(number(4) as usize).min((NOTE - HEAD) / 16)).map(|place| (number(9 + place * 2), number(10 + place * 2)));
        Ok(Some(Note { start: number(0), size: number(1), unit: number(2), count: number(3), sum: rest[40..72].try_into().expect("32 bytes"), places: places.collect() }))
    }
}

fn short_sums(bytes: &[u8]) -> Vec<u8> {
    bytes.chunks(SECTOR).flat_map(|sector| sum(&[sector])[..SHORT].to_vec()).collect()
}

/// What is in memory goes to free space. The note is written when all of it is there for sure. Gives
/// the bytes that the note has taken the place of.
fn write_down(disk: &File, layer: &Layer, start: u64) -> Done<Vec<u8>> {
    let unit = layer.free.unit;
    let count = layer.kept.len() as u64;
    let length = NOTE as u64 + count * (8 + unit / SECTOR * SHORT + unit) as u64;
    let places = layer.room(length).ok_or_else(|| Error::other("too little free space"))?;
    let mut gap = vec![0; NOTE];
    disk.read_exact_at(&mut gap, NOTE_AT)?;
    let mut row = Row::new(&layer.disk, &places);
    // The bytes that the note takes the place of come back at the end.
    row.write(&gap)?;
    for (number, bytes) in &layer.kept {
        row.write(&[&(number * unit as u64).to_le_bytes()[..], &short_sums(&layer.before(*number)?), bytes].concat())?;
    }
    let sum = row.finish();
    layer.disk.sync_all()?;
    let note = Note { start, size: layer.size, unit: unit as u64, count, sum, places };
    put(disk, &note.bytes(), NOTE_AT)?;
    disk.sync_all()?;
    Ok(gap)
}

/// Right after the note was written, there is no reason not to do what it says. Whoever goes on after
/// this can rely on the changes.
fn apply_now(disk: &File, part: &File, start: u64, gap: &[u8]) -> Answer<()> {
    if apply(disk, part, start)? {
        return Ok(());
    }
    // A note that cannot be read is of no use to anybody later.
    put(disk, gap, NOTE_AT).and_then(|()| disk.sync_all()).map_err(|error| error.to_string())?;
    Err("The disk did not keep the changes to the partition of Windows as they were written, so nothing was changed. The disk may be damaged".into())
}

/// Does what the note says. False when Windows was used in between, and nothing was done.
fn apply(disk: &File, part: &File, start: u64) -> Answer<bool> {
    let why = |error: Error| format!("The changes to the partition of Windows were not finished ({error}). Start this installer again, and it finishes them");
    let Some(note) = Note::read(disk).map_err(why)?.filter(|note| note.start == start) else { return Ok(false) };
    let unit = note.unit as usize;
    if !unit.is_power_of_two() || !(SECTOR..=4096).contains(&unit) {
        return Ok(false);
    }
    let mut gap = vec![0; NOTE];
    let mut entry = vec![0; 8 + unit / SECTOR * SHORT + unit];
    // Twice: the first time only looks, so that it never stops half way because of a doubt.
    for is_real in [false, true] {
        let mut row = Row::new(part, &note.places);
        row.read(&mut gap).map_err(why)?;
        let (mut is_ours, mut has_begun) = (true, false);
        for _ in 0..note.count {
            row.read(&mut entry).map_err(why)?;
            let (at, rest) = entry.split_at(8);
            let (sums, new) = rest.split_at(unit / SECTOR * SHORT);
            let at = u64::from_le_bytes(at.try_into().expect("eight bytes"));
            // The last one can reach over the end.
            let length = note.size.saturating_sub(at).min(unit as u64) as usize;
            if is_real {
                put(part, &new[..length], at).map_err(why)?;
                continue;
            }
            let mut now = vec![0; unit];
            part.read_exact_at(&mut now[..length], at).map_err(why)?;
            let same = |place: usize| now[place * SECTOR..][..SECTOR] == new[place * SECTOR..][..SECTOR];
            let was = short_sums(&now);
            let is_old = |place: usize| was[place * SHORT..][..SHORT] == sums[place * SHORT..][..SHORT];
            is_ours &= (0..unit / SECTOR).all(|place| same(place) || is_old(place));
            // Free space that was given back reads as zeros, and those say nothing.
            has_begun |= (0..unit / SECTOR).any(|place| same(place) && !is_old(place) && sums[place * SHORT..][..SHORT] != [0; SHORT]);
        }
        if !is_real && row.finish() != note.sum {
            if has_begun {
                return Err(why(Error::other("the note is damaged")));
            }
            // Windows was used, and has written where the changes waited. None of them was made yet, so
            // the partition is whole. The note goes, or nobody could ever go on. What it has taken the
            // place of is not known for sure either, and nobody uses that space.
            put(disk, &[0; NOTE], NOTE_AT).and_then(|()| disk.sync_all()).map_err(why)?;
            return Ok(false);
        }
        if !is_ours {
            put(disk, &gap, NOTE_AT).and_then(|()| disk.sync_all()).map_err(why)?;
            return Ok(false);
        }
    }
    part.sync_all().map_err(why)?;
    put(disk, &gap, NOTE_AT).and_then(|()| disk.sync_all()).map_err(why)?;
    Ok(true)
}

/// Whenever a program has written to a disk and closes it, udev reads its table again, and for a moment
/// its partitions are gone or nobody knows what is on them. While this is there, udev waits.
pub struct Quiet(Option<File>);

impl Quiet {
    pub fn hold(disk: &str) -> Answer<Self> {
        // Only for reading, because closing it must not wake udev again.
        let file = OpenOptions::new().read(true).custom_flags(libc::O_CLOEXEC).open(disk).map_err(|error| format!("{disk} could not be opened ({error})"))?;
        // udev itself holds it for a moment.
        for _ in 0..300 {
            if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
                return Ok(Quiet(Some(file)));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        Err("Another program is using this disk".into())
    }
}

impl Drop for Quiet {
    fn drop(&mut self) {
        self.0.take();
        // Now udev does what it has put off.
        crate::install::settle();
    }
}

/// Finishes what a power cut has stopped on this disk. Does nothing on all others.
pub fn resume(disk: &disks::Disk) -> Answer<bool> {
    if !has_note(disk) {
        return Ok(false);
    }
    let _quiet = Quiet::hold(&disk.path)?;
    resume_quietly(disk)
}

fn has_note(disk: &disks::Disk) -> bool {
    let mut mark = [0; 16];
    let read = File::open(&disk.path).and_then(|file| file.read_exact_at(&mut mark, NOTE_AT));
    disk.size >= 2 << 20 && read.is_ok() && mark == *MARK
}

/// The same for whoever holds the disk already.
pub fn resume_quietly(disk: &disks::Disk) -> Answer<bool> {
    if !has_note(disk) {
        return Ok(false);
    }
    run("blockdev", &["--flushbufs", &disk.path], 60)?;
    let file = open(&disk.path)?;
    let Some(note) = Note::read(&file).map_err(|error| error.to_string())? else { return Ok(false) };
    let table = disks::table_of(&disk.path)?;
    let entries = table["partitiontable"]["partitions"].as_array().into_iter().flatten();
    let part = entries.filter(|entry| entry["start"].as_u64() == Some(note.start / disk.sector)).find_map(|entry| entry["node"].as_str());
    let Some(part) = part.filter(|part| *part != node(&disk.path, 0)) else { return Ok(false) };
    let is_done = apply(&file, &open_alone(part)?, note.start)?;
    if !is_done {
        eprintln!("Windows was used after a power cut, so its partition stays as it is.");
    }
    run("blockdev", &["--flushbufs", &disk.path], 60)?;
    // Until now nobody could tell what is on this partition.
    let _ = run("udevadm", &["trigger", "--action=change", part], 60);
    Ok(is_done)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::undo::tests::WRITES;

    const START: u64 = 1 << 20;
    const CLUSTERS: u64 = 256;
    const SIZE: u64 = CLUSTERS * 4096 + 1536;

    fn boot(sectors: u64, per_cluster: u8) -> Vec<u8> {
        let mut boot = vec![0; SECTOR];
        boot[3..11].copy_from_slice(b"NTFS    ");
        boot[11..13].copy_from_slice(&512_u16.to_le_bytes());
        boot[13] = per_cluster;
        boot[40..48].copy_from_slice(&sectors.to_le_bytes());
        boot
    }

    /// The first half of the clusters is in use.
    fn free() -> Free {
        let bits = (0..CLUSTERS / 8).map(|byte| if byte < CLUSTERS / 16 { 0xff } else { 0 }).collect();
        Free::new(&boot(CLUSTERS * 8, 8), bits).unwrap()
    }

    struct Files(std::path::PathBuf);

    impl Files {
        fn new(name: &str) -> (Self, File, File) {
            let folder = std::env::temp_dir().join(format!("uos-careful-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&folder);
            fs::create_dir_all(&folder).unwrap();
            let make = |name: &str, size: u64| {
                let file = OpenOptions::new().read(true).write(true).create(true).truncate(true).open(folder.join(name)).unwrap();
                file.write_all_at(&(0..size).map(|at| (at / 512 % 251) as u8).collect::<Vec<_>>(), 0).unwrap();
                file
            };
            let (disk, part) = (make("disk", START), make("part", SIZE));
            (Files(folder), disk, part)
        }
    }

    impl Drop for Files {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn all(file: &File) -> Vec<u8> {
        let mut bytes = vec![0; file.metadata().unwrap().len() as usize];
        file.read_exact_at(&mut bytes, 0).unwrap();
        bytes
    }

    fn change(layer: &mut Layer) {
        layer.write(100, &[9; 700]).unwrap();
        layer.write(60 * 4096 - 5, &[8; 10_000]).unwrap();
        // From the part in use into the free one, and behind the last cluster.
        layer.write(127 * 4096, &[7; 3 * 4096]).unwrap();
        layer.write(SIZE - 512, &[6; 512]).unwrap();
    }

    #[test]
    fn the_partition_is_the_same_until_the_end() {
        let (_files, _disk, part) = Files::new("same");
        let before = all(&part);
        let mut layer = Layer::new(part.try_clone().unwrap(), SIZE, free(), MOST);
        change(&mut layer);
        let half = 128 * 4096;
        assert_eq!(all(&part)[..half], before[..half]);
        assert_eq!(all(&part)[SIZE as usize - 1536..], before[SIZE as usize - 1536..]);
        assert_eq!(all(&part)[half..half + 2 * 4096], [7; 2 * 4096], "that was free");
        let mut now = vec![0; SIZE as usize];
        layer.read(0, &mut now).unwrap();
        let mut wanted = before;
        wanted[100..800].fill(9);
        wanted[60 * 4096 - 5..][..10_000].fill(8);
        wanted[127 * 4096..][..3 * 4096].fill(7);
        wanted[SIZE as usize - 512..].fill(6);
        assert!(now == wanted);
        let room = layer.room(100 * 4096).unwrap();
        assert_eq!(room, [(130 * 4096, 100 * 4096)], "not where something new is");
        assert!(layer.room(127 * 4096).is_none());
        assert!(layer.write(SIZE - 1, &[0; 2]).is_err());
    }

    #[test]
    fn memory_has_an_end() {
        let (_files, _disk, part) = Files::new("memory");
        let mut layer = Layer::new(part, SIZE, free(), 2 * 4096);
        assert!(layer.write(0, &[1; 2 * 4096]).is_ok());
        assert!(layer.write(0, &[2; 100]).is_ok());
        assert!(layer.write(3 * 4096, &[1]).is_err());
        assert!(layer.write(200 * 4096, &[1; 4096]).is_ok(), "that goes to the disk");
    }

    /// After every single write, it is as before, or it is finished when the computer starts again.
    #[test]
    fn a_power_cut_at_any_moment_leaves_all_or_nothing() {
        let run = |writes: u64| {
            let (files, disk, part) = Files::new("cut");
            let (gap, before) = (all(&disk), all(&part));
            let mut layer = Layer::new(part.try_clone().unwrap(), SIZE, free(), MOST);
            change(&mut layer);
            let mut wanted = vec![0; SIZE as usize];
            layer.read(0, &mut wanted).unwrap();
            WRITES.set(writes);
            let done = write_down(&disk, &layer, START).is_ok() && apply(&disk, &part, START).is_ok();
            WRITES.set(u64::MAX);
            let has_note = Note::read(&disk).unwrap().is_some();
            apply(&disk, &part, START).unwrap();
            let in_use = |bytes: &[u8]| [&bytes[..128 * 4096], &bytes[SIZE as usize - 1536..]].concat();
            let is_new = in_use(&all(&part)) == in_use(&wanted) && all(&part)[128 * 4096..130 * 4096] == [7; 2 * 4096];
            let is_old = in_use(&all(&part)) == in_use(&before);
            assert!(is_new || is_old, "{writes}");
            assert!(is_new || !has_note && !done, "what the note says was not done: {writes}");
            assert!(all(&disk) == gap, "the space before the first partition is as it was: {writes}");
            drop(files);
            done
        };
        let last = (1..200).find(|writes| run(*writes)).unwrap();
        assert!(last > 10, "{last}");
    }

    #[test]
    fn a_partition_that_was_used_in_between_is_left_alone() {
        let (_files, disk, part) = Files::new("used");
        let gap = all(&disk);
        let mut layer = Layer::new(part.try_clone().unwrap(), SIZE, free(), MOST);
        change(&mut layer);
        write_down(&disk, &layer, START).unwrap();
        // Half of a sector as it was and half of it new is a write that was cut off.
        part.write_all_at(&[9; 512], 512).unwrap();
        let before = all(&part);
        assert!(!apply(&disk, &part, START + 512).unwrap(), "another partition");
        part.write_all_at(&[77; 512], 60 * 4096).unwrap();
        let changed = all(&part);
        assert_ne!(before, changed);
        assert!(!apply(&disk, &part, START).unwrap());
        assert!(all(&part) == changed && all(&disk) == gap);
    }

    #[test]
    fn nobody_goes_on_when_the_changes_were_not_made() {
        let (_files, disk, part) = Files::new("not-made");
        let (gap, before) = (all(&disk), all(&part)[..128 * 4096].to_vec());
        let write = || {
            let mut layer = Layer::new(part.try_clone().unwrap(), SIZE, free(), MOST);
            change(&mut layer);
            write_down(&disk, &layer, START).unwrap()
        };
        // The mark, the sum, a number, and the last place.
        for at in [0, 20, 48, NOTE as u64 - 1] {
            let kept = write();
            assert!(kept == gap[NOTE_AT as usize..][..NOTE]);
            let mut byte = [0];
            disk.read_exact_at(&mut byte, NOTE_AT + at).unwrap();
            disk.write_all_at(&[byte[0] ^ 1], NOTE_AT + at).unwrap();
            assert!(apply_now(&disk, &part, START, &kept).is_err(), "{at}");
            assert!(all(&disk) == gap && all(&part)[..128 * 4096] == before, "{at}");
        }
        // Another program has changed the partition in this moment.
        let kept = write();
        part.write_all_at(&[77; 512], 60 * 4096).unwrap();
        assert!(apply_now(&disk, &part, START, &kept).is_err());
        assert!(all(&disk) == gap);
        part.write_all_at(&before[60 * 4096..][..512], 60 * 4096).unwrap();
        let kept = write();
        apply_now(&disk, &part, START, &kept).unwrap();
        assert!(all(&disk) == gap && all(&part)[..128 * 4096] != before);
    }

    #[test]
    fn a_damaged_note_changes_nothing() {
        let (_files, disk, part) = Files::new("damaged");
        let mut layer = Layer::new(part.try_clone().unwrap(), SIZE, free(), MOST);
        change(&mut layer);
        write_down(&disk, &layer, START).unwrap();
        let place = Note::read(&disk).unwrap().unwrap().places[0].0;
        part.write_all_at(&[1], place + NOTE as u64 + 700).unwrap();
        // One of the changes was made already, so the partition is not whole.
        let mut old = [0; 512];
        part.read_exact_at(&mut old, 0).unwrap();
        let mut new = old;
        new[100..].fill(9);
        part.write_all_at(&new, 0).unwrap();
        let before = all(&part);
        assert!(apply(&disk, &part, START).is_err());
        assert!(all(&part) == before);
        disk.write_all_at(&[1], NOTE_AT + 60).unwrap();
        assert!(!apply(&disk, &part, START).unwrap());
    }

    /// The power went after the note was written, and then Windows was used for a while.
    #[test]
    fn a_note_whose_changes_are_gone_goes_too() {
        for bytes in [&[1; 9000][..], &[0; 100 * 4096]] {
            let (_files, disk, part) = Files::new("gone");
            // Sectors in use that are empty, as there are many.
            part.write_all_at(&[0; 4096], 0).unwrap();
            let mut layer = Layer::new(part.try_clone().unwrap(), SIZE, free(), MOST);
            change(&mut layer);
            write_down(&disk, &layer, START).unwrap();
            let place = Note::read(&disk).unwrap().unwrap().places[0].0;
            part.write_all_at(bytes, place).unwrap();
            let before = all(&part);
            assert!(!apply(&disk, &part, START).unwrap());
            assert!(all(&part) == before && Note::read(&disk).unwrap().is_none());
            // The next try is like the first one.
            let mut layer = Layer::new(part.try_clone().unwrap(), SIZE, free(), MOST);
            change(&mut layer);
            write_down(&disk, &layer, START).unwrap();
            assert!(apply(&disk, &part, START).unwrap());
        }
    }

    #[test]
    fn clusters_of_every_size_are_understood() {
        let small = Free::new(&boot(64, 1), vec![0b10; 8]).unwrap();
        assert_eq!((small.unit, small.units()), (512, 64));
        assert!(small.is_free(0) && !small.is_free(1));
        // 2^7 sectors in one cluster of 64 KB, which is 16 units.
        let large = Free::new(&boot(256, 128), vec![0b01]).unwrap();
        assert_eq!((large.unit, large.units()), (4096, 32));
        assert!(!large.is_free(15) && large.is_free(16) && !large.is_free(32));
        assert_eq!(Free::new(&boot(4096, 0xf8), vec![0]).unwrap().per_cluster, 32);
        assert!(Free::new(&[0; 512], vec![0]).is_none());
        assert!(Free::new(&boot(64, 0), vec![0]).is_none());
    }
}
