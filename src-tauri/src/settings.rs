//! App settings, kept in the app's config folder. The API key stays on the
//! Rust side: the web view only learns whether one is set.

use std::{fs, path::PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub const DEFAULT_MODEL: &str = "claude-opus-5-6";
pub const DEFAULT_GEMINI_MODEL: &str = "gemini-2.5-flash-lite";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// Which AI explains: "claude" or "gemini".
    pub provider: String,
    pub api_key: String,
    pub gemini_key: String,
    pub gemini_model: String,
    pub model: String,
    /// low, medium, high, xhigh or max.
    pub effort: String,
    /// The language explanations are written in.
    pub language: String,
    /// Sync: the Supabase project's URL and anon (public) key.
    pub sync_url: String,
    pub sync_key: String,
    /// Sync: a secret code shared by your devices. Only its hash is sent.
    pub sync_code: String,
}

impl Settings {
    pub fn sync_ready(&self) -> bool {
        !self.sync_url.trim().is_empty()
            && !self.sync_key.trim().is_empty()
            && self.sync_code.trim().len() >= 12
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            provider: "claude".into(),
            api_key: String::new(),
            gemini_key: String::new(),
            gemini_model: DEFAULT_GEMINI_MODEL.into(),
            model: DEFAULT_MODEL.into(),
            effort: "low".into(),
            language: "English".into(),
            sync_url: String::new(),
            sync_key: String::new(),
            sync_code: String::new(),
        }
    }
}

/// What the web view sees.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicSettings {
    pub provider: String,
    pub has_gemini_key: bool,
    pub gemini_model: String,
    pub has_api_key: bool,
    pub api_key_hint: String,
    pub model: String,
    pub effort: String,
    pub language: String,
    pub sync_url: String,
    pub has_sync_key: bool,
    pub sync_code: String,
    pub sync_ready: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsUpdate {
    #[serde(default)]
    pub provider: Option<String>,
    /// `None` keeps the stored key, an empty string removes it.
    pub api_key: Option<String>,
    #[serde(default)]
    pub gemini_key: Option<String>,
    #[serde(default)]
    pub gemini_model: Option<String>,
    pub model: String,
    pub effort: String,
    pub language: String,
    /// For each sync field, `None` keeps the stored value.
    #[serde(default)]
    pub sync_url: Option<String>,
    #[serde(default)]
    pub sync_key: Option<String>,
    #[serde(default)]
    pub sync_code: Option<String>,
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
        provider: s.provider.clone(),
        has_gemini_key: !s.gemini_key.trim().is_empty(),
        gemini_model: s.gemini_model.clone(),
        has_api_key: !key.is_empty(),
        api_key_hint: hint,
        model: s.model.clone(),
        effort: s.effort.clone(),
        language: s.language.clone(),
        sync_url: s.sync_url.clone(),
        has_sync_key: !s.sync_key.trim().is_empty(),
        sync_code: s.sync_code.clone(),
        sync_ready: s.sync_ready(),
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
    if let Some(provider) = update.provider {
        s.provider = if provider == "gemini" { "gemini".into() } else { "claude".into() };
    }
    if let Some(key) = update.gemini_key {
        s.gemini_key = key.trim().to_string();
    }
    if let Some(model) = update.gemini_model {
        let model = model.trim();
        s.gemini_model = if model.is_empty() { DEFAULT_GEMINI_MODEL.into() } else { model.to_string() };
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
    if let Some(url) = update.sync_url {
        let url = url.trim().trim_end_matches('/').to_string();
        if !url.is_empty() && !url.starts_with("https://") && !url.starts_with("http://127.0.0.1") {
            return Err("The Supabase URL should start with https://".into());
        }
        s.sync_url = url;
    }
    if let Some(key) = update.sync_key {
        s.sync_key = key.trim().to_string();
    }
    if let Some(code) = update.sync_code {
        let code = code.trim().to_string();
        if !code.is_empty() && code.len() < 12 {
            return Err("The sync code should be at least 12 characters".into());
        }
        s.sync_code = code;
    }
    store(&app, &s)?;
    Ok(public(&s))
}
