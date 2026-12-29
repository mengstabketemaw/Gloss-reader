//! In-app updates on Android, from the repo's GitHub Releases. The web view
//! finds the newest release; these commands download its APK and open the
//! installer. On the desktop you pull and rebuild, or use the AppImage.

use serde::Serialize;

const RELEASES: &str = "https://github.com/mengstabketemaw/gloss-reader/releases/download/";

/// Only APKs from this repo's releases are ever installed.
pub fn allowed(url: &str) -> bool {
    url.to_ascii_lowercase().starts_with(RELEASES) && url.to_ascii_lowercase().ends_with(".apk")
}

#[tauri::command]
pub fn install_update(url: String) -> Result<(), String> {
    if !allowed(&url) {
        return Err("Updates only come from Gloss Reader's GitHub releases.".into());
    }
    #[cfg(target_os = "android")]
    return crate::android::install_update(&url);
    #[cfg(not(target_os = "android"))]
    Err("In-app updates are for the phone. On a PC, download the new AppImage.".into())
}

/// Full screen while reading on a phone; does nothing on a PC.
#[tauri::command]
pub fn set_fullscreen(on: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return crate::android::set_fullscreen(on);
    #[cfg(not(target_os = "android"))]
    {
        let _ = on;
        Ok(())
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub struct UpdateState {
    /// idle | downloading | permission | installing | failed
    phase: String,
    percent: u8,
    /// Bytes downloaded so far, and the APK's size when known.
    done: u64,
    total: u64,
    error: String,
}

/// Reads the Android side's `phase|percent|done|total|error`.
fn parse_state(raw: &str) -> UpdateState {
    let mut it = raw.splitn(5, '|');
    UpdateState {
        phase: it.next().filter(|p| !p.is_empty()).unwrap_or("idle").to_string(),
        percent: it.next().and_then(|p| p.parse().ok()).unwrap_or(0),
        done: it.next().and_then(|p| p.parse().ok()).unwrap_or(0),
        total: it.next().and_then(|p| p.parse().ok()).unwrap_or(0),
        error: it.next().unwrap_or("").to_string(),
    }
}

#[tauri::command]
pub fn update_state() -> Result<UpdateState, String> {
    #[cfg(target_os = "android")]
    let raw = crate::android::update_state()?;
    #[cfg(not(target_os = "android"))]
    let raw = String::from("idle|0|0|0|");
    Ok(parse_state(&raw))
}

#[cfg(test)]
mod tests {
    use super::{allowed, parse_state};

    #[test]
    fn reads_the_download_progress() {
        let s = parse_state("downloading|42|15000000|36354831|");
        assert_eq!((s.phase.as_str(), s.percent, s.done, s.total), ("downloading", 42, 15000000, 36354831));
        let f = parse_state("failed|12|0|0|the download kept stopping (timeout). Check|it");
        assert_eq!(f.error, "the download kept stopping (timeout). Check|it");
        assert_eq!(parse_state("").phase, "idle");
    }

    #[test]
    fn only_this_repos_release_apks() {
        assert!(allowed("https://github.com/mengstabketemaw/Gloss-reader/releases/download/v0.2.0/gloss-reader-0.2.0.apk"));
        assert!(!allowed("https://github.com/someone/else/releases/download/v1/x.apk"));
        assert!(!allowed("https://github.com/mengstabketemaw/Gloss-reader/releases/download/v0.2.0/notes.txt"));
        assert!(!allowed("https://evil.example/https://github.com/mengstabketemaw/gloss-reader/releases/download/a.apk"));
    }
}
