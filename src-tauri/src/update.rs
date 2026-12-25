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

#[derive(Serialize)]
pub struct UpdateState {
    /// idle | downloading | permission | installing | failed
    phase: String,
    percent: u8,
    error: String,
}

#[tauri::command]
pub fn update_state() -> Result<UpdateState, String> {
    #[cfg(target_os = "android")]
    let raw = crate::android::update_state()?;
    #[cfg(not(target_os = "android"))]
    let raw = String::from("idle|0|");
    let mut it = raw.splitn(3, '|');
    Ok(UpdateState {
        phase: it.next().unwrap_or("idle").to_string(),
        percent: it.next().and_then(|p| p.parse().ok()).unwrap_or(0),
        error: it.next().unwrap_or("").to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::allowed;

    #[test]
    fn only_this_repos_release_apks() {
        assert!(allowed("https://github.com/mengstabketemaw/Gloss-reader/releases/download/v0.2.0/gloss-reader-0.2.0.apk"));
        assert!(!allowed("https://github.com/someone/else/releases/download/v1/x.apk"));
        assert!(!allowed("https://github.com/mengstabketemaw/Gloss-reader/releases/download/v0.2.0/notes.txt"));
        assert!(!allowed("https://evil.example/https://github.com/mengstabketemaw/gloss-reader/releases/download/a.apk"));
    }
}
