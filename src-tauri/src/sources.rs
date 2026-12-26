//! Network access for book sources (see `src/sources/` in the front end):
//! catalogs and book files are fetched here, because the sites don't allow
//! cross-origin requests from a web view.

use std::time::Duration;

use futures_util::StreamExt;
use tauri::{AppHandle, State};

use crate::library::{self, BookEntry, Library};

const MAX_TEXT: usize = 8 * 1024 * 1024;
const MAX_BOOK: usize = 300 * 1024 * 1024;

fn check_url(url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| format!("Not a web address: {url}"))?;
    let local = parsed.scheme() == "http" && parsed.host_str() == Some("127.0.0.1");
    if parsed.scheme() != "https" && !local {
        return Err("Book sources must use https:// addresses.".into());
    }
    Ok(parsed)
}

/// Whether a plugin that lists `hosts` may reach this address. Entries are
/// "example.org" (that host only) or "*.example.org" (it and its subdomains).
fn host_allowed(url: &reqwest::Url, hosts: &[String]) -> bool {
    let Some(host) = url.host_str() else { return false };
    hosts.iter().any(|h| match h.strip_prefix("*.") {
        Some(base) => host == base || host.strip_suffix(base).is_some_and(|rest| rest.ends_with('.')),
        None => host == h,
    })
}

/// Like `check_url`, and for plugins (`hosts` is set) also the host.
fn check_plugin_url(url: &str, hosts: Option<&[String]>) -> Result<reqwest::Url, String> {
    let parsed = check_url(url)?;
    if hosts.is_some_and(|h| !host_allowed(&parsed, h)) {
        return Err(format!(
            "The plugin tried to reach {}, which isn't in its list of sites.",
            parsed.host_str().unwrap_or("another site")
        ));
    }
    Ok(parsed)
}

fn client(timeout: u64, hosts: Option<Vec<String>>) -> Result<reqwest::Client, String> {
    // Follow redirects (download links often hop to a mirror), but only to
    // addresses that would be allowed in the first place.
    let policy = reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() > 10 {
            attempt.error("too many redirects")
        } else if check_url(attempt.url().as_str()).is_err() {
            attempt.error("the site redirected to an address that isn't https://")
        } else if let Err(e) = check_plugin_url(attempt.url().as_str(), hosts.as_deref()) {
            attempt.error(e)
        } else {
            attempt.follow()
        }
    });
    reqwest::Client::builder()
        .user_agent(concat!("GlossReader/", env!("CARGO_PKG_VERSION")))
        .redirect(policy)
        .timeout(Duration::from_secs(timeout))
        .build()
        .map_err(|e| e.to_string())
}

/// `redirect_hosts` limits where redirects may lead; the caller checks `url`.
async fn get(
    url: reqwest::Url,
    timeout: u64,
    max: usize,
    redirect_hosts: Option<Vec<String>>,
) -> Result<Vec<u8>, String> {
    let res = client(timeout, redirect_hosts)?
        .get(url.clone())
        .send()
        .await
        .map_err(|e| {
            if e.is_connect() || e.is_timeout() {
                format!("Couldn't reach {}. Check your internet connection.", url.host_str().unwrap_or("the site"))
            } else {
                e.to_string()
            }
        })?;
    if !res.status().is_success() {
        return Err(format!("{} answered {}", url.host_str().unwrap_or("The site"), res.status()));
    }
    let mut out = Vec::new();
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("The download broke off: {e}"))?;
        if out.len() + chunk.len() > max {
            return Err("That file is too large.".into());
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

/// Fetches a catalog page or API answer as text.
#[tauri::command]
pub async fn fetch_text(url: String, hosts: Option<Vec<String>>) -> Result<String, String> {
    let bytes = get(check_plugin_url(&url, hosts.as_deref())?, 30, MAX_TEXT, hosts).await?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Fetches a cover image for a search result. Loaded here rather than by the
/// web view, so book pages can't load images from the internet.
#[tauri::command]
pub async fn fetch_image(url: String, hosts: Option<Vec<String>>) -> Result<tauri::ipc::Response, String> {
    let bytes = get(check_plugin_url(&url, hosts.as_deref())?, 20, 4 * 1024 * 1024, hosts).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Downloads a book and adds it to the library. A plugin's download must start
/// at one of its `hosts`, but may be redirected to a mirror elsewhere: the
/// plugin never sees the file.
#[tauri::command]
pub async fn import_url(
    app: AppHandle,
    lib: State<'_, Library>,
    url: String,
    name: String,
    hosts: Option<Vec<String>>,
) -> Result<BookEntry, String> {
    let bytes = get(check_plugin_url(&url, hosts.as_deref())?, 300, MAX_BOOK, None).await?;
    let looks_like_html = bytes.iter().take(512).collect::<Vec<_>>().windows(5).any(|w| {
        let s: Vec<u8> = w.iter().map(|b| b.to_ascii_lowercase()).collect();
        s == b"<html" || s == b"<!doc"
    });
    if looks_like_html {
        return Err("The source sent a web page instead of a book file.".into());
    }
    library::import_bytes(&app, &lib, &bytes, &name)
}

#[cfg(test)]
mod tests {
    use super::{check_plugin_url, check_url};

    #[test]
    fn only_https_or_local_test_servers() {
        assert!(check_url("https://gutendex.com/books/?search=x").is_ok());
        assert!(check_url("http://127.0.0.1:8797/opds").is_ok());
        assert!(check_url("http://example.com/feed").is_err());
        assert!(check_url("file:///etc/passwd").is_err());
        assert!(check_url("not a url").is_err());
    }

    #[test]
    fn plugins_reach_only_their_own_hosts() {
        let hosts = ["example.org".to_string(), "*.wikimedia.org".to_string()];
        let ok = |url| check_plugin_url(url, Some(&hosts)).is_ok();
        assert!(ok("https://example.org/a"));
        assert!(ok("https://EXAMPLE.org/a"));
        assert!(ok("https://wikimedia.org/a"));
        assert!(ok("https://upload.wikimedia.org/a"));
        assert!(!ok("https://sub.example.org/a"));
        assert!(!ok("https://evilwikimedia.org/a"));
        assert!(!ok("https://example.org.evil.com/a"));
        assert!(!ok("https://example.org@evil.com/a"));
        assert!(!ok("http://example.org/a"));
        assert!(!check_plugin_url("https://example.org/", Some(&[])).is_ok());
        assert!(check_plugin_url("https://anything.com/", None).is_ok());
    }
}
