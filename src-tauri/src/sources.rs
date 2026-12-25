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

fn client(timeout: u64) -> Result<reqwest::Client, String> {
    // Follow redirects (download links often hop to a mirror), but only to
    // addresses that would be allowed in the first place.
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() > 10 {
            attempt.error("too many redirects")
        } else if check_url(attempt.url().as_str()).is_err() {
            attempt.error("the site redirected to an address that isn't https://")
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

async fn get(url: &str, timeout: u64, max: usize) -> Result<Vec<u8>, String> {
    let url = check_url(url)?;
    let res = client(timeout)?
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
pub async fn fetch_text(url: String) -> Result<String, String> {
    let bytes = get(&url, 30, MAX_TEXT).await?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Fetches a cover image for a search result. Loaded here rather than by the
/// web view, so book pages can't load images from the internet.
#[tauri::command]
pub async fn fetch_image(url: String) -> Result<tauri::ipc::Response, String> {
    let bytes = get(&url, 20, 4 * 1024 * 1024).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Downloads a book and adds it to the library.
#[tauri::command]
pub async fn import_url(
    app: AppHandle,
    lib: State<'_, Library>,
    url: String,
    name: String,
) -> Result<BookEntry, String> {
    let bytes = get(&url, 300, MAX_BOOK).await?;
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
    use super::check_url;

    #[test]
    fn only_https_or_local_test_servers() {
        assert!(check_url("https://gutendex.com/books/?search=x").is_ok());
        assert!(check_url("http://127.0.0.1:8797/opds").is_ok());
        assert!(check_url("http://example.com/feed").is_err());
        assert!(check_url("file:///etc/passwd").is_err());
        assert!(check_url("not a url").is_err());
    }
}
