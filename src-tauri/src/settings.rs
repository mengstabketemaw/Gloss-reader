//! App settings, kept in the app's config folder. The API key stays on the
//! Rust side: the web view only learns whether one is set.

use std::{fs, path::PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub const DEFAULT_MODEL: &str = "claude-opus-5-6";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub api_key: String,
    pub model: String,
    /// low, medium, high, xhigh or max.
    pub effort: String,
    /// The language explanations are written in.
    pub language: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            api_key: String::new(),
            model: DEFAULT_MODEL.into(),
            effort: "low".into(),
            language: "English".into(),
        }
    }
}

/// What the web view sees.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicSettings {
    pub has_api_key: bool,
    pub api_key_hint: String,
    pub model: String,
    pub effort: String,
    pub language: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsUpdate {
    /// `None` keeps the stored key, an empty string removes it.
    pub api_key: Option<String>,
    pub model: String,
    pub effort: String,
    pub language: String,
}

fn path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
    path(app)
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn store(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let path = path(app)?;
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn public(s: &Settings) -> PublicSettings {
    let key = s.api_key.trim();
    let chars: Vec<char> = key.chars().collect();
    let hint = if chars.len() > 4 {
        format!("…{}", chars[chars.len() - 4..].iter().collect::<String>())
    } else {
        String::new()
    };
    PublicSettings {
        has_api_key: !key.is_empty(),
        api_key_hint: hint,
        model: s.model.clone(),
        effort: s.effort.clone(),
        language: s.language.clone(),
    }
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> PublicSettings {
    public(&load(&app))
}

#[tauri::command]
pub fn save_settings(app: AppHandle, update: SettingsUpdate) -> Result<PublicSettings, String> {
    let mut s = load(&app);
    if let Some(key) = update.api_key {
        s.api_key = key.trim().to_string();
    }
    s.model = if update.model.trim().is_empty() {
        DEFAULT_MODEL.into()
    } else {
        update.model.trim().to_string()
    };
    s.effort = match update.effort.as_str() {
        "low" | "medium" | "high" | "xhigh" | "max" => update.effort,
        _ => "low".into(),
    };
    s.language = if update.language.trim().is_empty() {
        "English".into()
    } else {
        update.language.trim().to_string()
    };
    store(&app, &s)?;
    Ok(public(&s))
}
