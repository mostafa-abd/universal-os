//! Picture themes in Brave and in Player: stronger colors, clearer edges and smoother motion. The page
//! sends numbers, see shell/src/data/picture-themes.js, and nothing it sends is written as text.
//!
//! Brave gets an extension of a few small files that changes nothing but the look. Its start script
//! names it only while the folder is there, so without a theme nothing of it is in the memory.

use crate::files::home;
use crate::player;
use crate::run::Answer;
use crate::traces::{erase, replace};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq)]
struct Colors {
    contrast: i64,
    saturation: i64,
    warm: i64,
}

#[derive(Debug, PartialEq)]
struct Look {
    /// For whole pages, and for videos alone.
    page: Option<Colors>,
    video: Option<Colors>,
    /// How much the edges of videos stand out, in percent.
    sharp: i64,
    /// What Player reads, by name.
    player: Map<String, Value>,
}

fn number(value: &Value, least: i64, most: i64) -> Option<i64> {
    value.as_i64().filter(|number| (least..=most).contains(number))
}

impl Colors {
    fn read(value: &Value) -> Option<Self> {
        Some(Self {
            contrast: number(&value["contrast"], 50, 150)?,
            saturation: number(&value["saturation"], 0, 200)?,
            warm: number(&value["warm"], -100, 100)?,
        })
    }

    fn filter(self) -> String {
        // More contrast alone makes every light gray white. With this before it, light gray stays gray.
        let contrast = self.contrast as f64;
        let mut text = if contrast > 100.0 { format!("brightness({:.3}) ", (100.0 + contrast) / (2.0 * contrast)) } else { String::new() };
        text += &format!("contrast({}) saturate({})", contrast / 100.0, self.saturation as f64 / 100.0);
        if self.warm > 0 {
            text += &format!(" sepia({})", self.warm as f64 / 200.0);
        }
        text
    }
}

impl Look {
    fn read(value: &Value) -> Option<Self> {
        let colors = |value: &Value| if value.is_null() { Some(None) } else { Colors::read(value).map(Some) };
        let limits = [("contrast", 50, 150), ("saturation", 0, 200), ("warm", -100, 100), ("bright", 0, 100), ("sharp", 0, 100), ("motion", 0, 2)];
        let player = limits.iter().map(|(name, least, most)| {
            number(&value["player"][name], *least, *most).map(|number| ((*name).to_owned(), number.into()))
        });
        Some(Self {
            page: colors(&value["page"])?,
            video: colors(&value["video"])?,
            sharp: number(&value["sharp"], 0, 100)?,
            player: player.collect::<Option<_>>()?,
        })
    }

    /// The files of the extension, or none when pages and videos stay as they are.
    fn files(&self) -> Vec<(&'static str, String)> {
        let mut files = Vec::new();
        let mut parts = Vec::new();
        let part = |frames: bool, css: &str| {
            json!({ "matches": ["<all_urls>"], "css": [css], "all_frames": frames, "match_about_blank": frames, "run_at": "document_start" })
        };
        if let Some(colors) = self.page {
            // The filter of a page covers the pages inside it too.
            files.push(("page.css", format!("html {{ filter: {} !important; }}\n", colors.filter())));
            parts.push(part(false, "page.css"));
        }
        let edges = (self.sharp > 0).then(|| "url(#universal-os-edges)".to_owned());
        let video: Vec<String> = self.video.map(Colors::filter).into_iter().chain(edges).collect();
        if !video.is_empty() {
            let style = format!("video {{ filter: {} !important; }}\n#universal-os-picture {{ position: absolute !important; }}\n", video.join(" "));
            files.push(("video.css", style));
            let mut about = part(true, "video.css");
            if self.sharp > 0 {
                files.push(("edges.js", edges_script(self.sharp)));
                about["js"] = json!(["edges.js"]);
            }
            parts.push(about);
        }
        if !parts.is_empty() {
            let about = json!({
                "manifest_version": 3, "name": "Universal OS Picture", "version": "1.0",
                "description": "The picture theme of System Settings", "content_scripts": parts,
            });
            files.push(("manifest.json", about.to_string()));
        }
        files
    }
}

/// Many sites forbid pictures from elsewhere, so the filter for edges is put into the page itself, and
/// only into one that plays a video.
fn edges_script(sharp: i64) -> String {
    let side = sharp as f64 / 300.0;
    let middle = 1.0 + 4.0 * side;
    format!(
        "document.addEventListener('loadstart', () => {{
  const make = (name, about) => {{
    const one = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(about)) one.setAttribute(key, value);
    return one;
  }};
  const picture = make('svg', {{ id: 'universal-os-picture', width: 0, height: 0, 'aria-hidden': 'true' }});
  const filter = make('filter', {{ id: 'universal-os-edges', 'color-interpolation-filters': 'sRGB', x: 0, y: 0, width: '100%', height: '100%' }});
  filter.append(make('feConvolveMatrix', {{ order: 3, preserveAlpha: 'true', edgeMode: 'duplicate', kernelMatrix: '0 -{side:.3} 0 -{side:.3} {middle:.3} -{side:.3} 0 -{side:.3} 0' }}));
  picture.append(filter);
  (document.body ?? document.documentElement).append(picture);
}}, {{ capture: true, once: true }});
"
    )
}

/// The folder holds these files and no others, or it is gone.
fn put(files: &[(&str, String)], folder: &Path) -> std::io::Result<()> {
    if files.is_empty() {
        return erase(folder).map_err(std::io::Error::other);
    }
    let is_same = |(name, text): &(&str, String)| fs::read_to_string(folder.join(name)).is_ok_and(|now| now == *text);
    let count = fs::read_dir(folder).map_or(0, Iterator::count);
    if count == files.len() && files.iter().all(is_same) {
        return Ok(());
    }
    erase(folder).map_err(std::io::Error::other)?;
    fs::create_dir_all(folder)?;
    files.iter().try_for_each(|(name, text)| replace(&folder.join(name), text))
}

pub fn set(value: &Value) -> Answer<Value> {
    let look = Look::read(value).ok_or("Unknown request")?;
    let why = |error: std::io::Error| error.to_string();
    // The start script of Brave looks for this folder.
    put(&look.files(), &home().join(".local/share/universal-os/picture")).map_err(why)?;
    let folder = home().join(".config/universal-os/player");
    let (file, text) = (folder.join("theme.json"), Value::Object(look.player).to_string());
    if fs::read_to_string(&file).unwrap_or_default() != text {
        fs::create_dir_all(&folder).map_err(why)?;
        replace(&file, &text).map_err(why)?;
        player::change_theme(&text);
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(page: Value, video: Value, sharp: i64) -> Value {
        let player = json!({ "contrast": 108, "saturation": 125, "warm": 0, "bright": 0, "sharp": sharp, "motion": 1 });
        json!({ "page": page, "video": video, "player": player, "sharp": sharp })
    }

    #[test]
    fn only_numbers_are_taken() {
        let good = json!({ "contrast": 108, "saturation": 125, "warm": 20 });
        assert_eq!(Colors::read(&good).unwrap().filter(), "brightness(0.963) contrast(1.08) saturate(1.25) sepia(0.1)");
        let gentle = json!({ "contrast": 94, "saturation": 94, "warm": 0 });
        assert_eq!(Colors::read(&gentle).unwrap().filter(), "contrast(0.94) saturate(0.94)");
        for (key, bad) in [("contrast", json!("1); } body {")), ("contrast", json!(151)), ("saturation", json!(-1)), ("warm", Value::Null)] {
            let mut colors = good.clone();
            colors[key] = bad;
            assert!(Look::read(&asked(colors, Value::Null, 0)).is_none(), "{key}");
        }
        let mut wrong = asked(Value::Null, Value::Null, 0);
        wrong["player"]["motion"] = json!(3);
        assert!(Look::read(&wrong).is_none());
        let mut more = asked(Value::Null, Value::Null, 0);
        more["player"]["path"] = json!("/etc/passwd");
        assert_eq!(Look::read(&more).unwrap().player.len(), 6);
    }

    #[test]
    fn the_extension_is_there_only_while_it_has_work() {
        let folder = std::env::temp_dir().join(format!("uos-look-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let use_look = |page: Value, video: Value, sharp| put(&Look::read(&asked(page, video, sharp)).unwrap().files(), &folder).unwrap();
        let names = || {
            let mut names: Vec<String> = fs::read_dir(&folder).into_iter().flatten().flatten().map(|entry| entry.file_name().into_string().unwrap()).collect();
            names.sort();
            names.join(" ")
        };
        let read = |name: &str| fs::read_to_string(folder.join(name)).unwrap();
        let colors = json!({ "contrast": 108, "saturation": 125, "warm": 0 });

        use_look(Value::Null, Value::Null, 0);
        assert!(!folder.exists());
        use_look(Value::Null, colors.clone(), 90);
        assert_eq!(names(), "edges.js manifest.json video.css");
        assert!(read("video.css").starts_with("video { filter: brightness(0.963) contrast(1.08) saturate(1.25) url(#universal-os-edges) !important; }"));
        assert!(read("edges.js").contains("'0 -0.300 0 -0.300 2.200 -0.300 0 -0.300 0'"));

        use_look(colors, Value::Null, 0);
        assert_eq!(names(), "manifest.json page.css");
        let about: Value = serde_json::from_str(&read("manifest.json")).unwrap();
        assert_eq!(about["content_scripts"][0]["all_frames"], false, "a page inside a page is not changed twice");
        use_look(Value::Null, Value::Null, 0);
        assert!(!folder.exists());
    }
}
