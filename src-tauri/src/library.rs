//! The book library: imported books are copied into the app's data folder,
//! so they can be reopened later on any platform (Android content URIs
//! stop working after the app closes).

use std::{
    fs,
    path::PathBuf,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_fs::{FilePath, FsExt};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub selection: String,
    pub explanation: String,
    pub cfi: Option<String>,
    pub chapter: Option<String>,
    pub created_at: u64,
    /// When the note last changed, for syncing. 0 in older libraries.
    #[serde(default)]
    pub updated_at: u64,
    /// A deleted note is kept as a tombstone so the deletion can sync.
    #[serde(default)]
    pub deleted: bool,
}

impl Note {
    pub fn changed_at(&self) -> u64 {
        self.updated_at.max(self.created_at)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookEntry {
    pub id: String,
    pub file_name: String,
    pub title: String,
    pub author: String,
    pub added_at: u64,
    pub last_opened: u64,
    pub location: Option<String>,
    pub progress: f64,
    #[serde(default)]
    pub notes: Vec<Note>,
    #[serde(default)]
    pub has_cover: bool,
    /// When the reading position last changed, for syncing.
    #[serde(default)]
    pub progress_updated_at: u64,
}

#[derive(Default)]
pub struct Library(pub Mutex<()>);

/// A short random id, unique enough for notes made on different devices.
pub fn new_id(seed: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut h = Sha256::new();
    h.update(nanos.to_le_bytes());
    h.update(std::process::id().to_le_bytes());
    h.update(seed.as_bytes());
    hex::encode(&h.finalize()[..8])
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(dir.join("books")).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn index_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("library.json"))
}

fn load(app: &AppHandle) -> Result<Vec<BookEntry>, String> {
    let path = index_path(app)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

fn save(app: &AppHandle, books: &[BookEntry]) -> Result<(), String> {
    let path = index_path(app)?;
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(books).map_err(|e| e.to_string())?;
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(tmp, path).map_err(|e| e.to_string())
}

/// Runs `f` on the library under the lock and saves the result.
pub(crate) fn update<T>(
    app: &AppHandle,
    lib: &Library,
    f: impl FnOnce(&mut Vec<BookEntry>) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = lib.0.lock().map_err(|e| e.to_string())?;
    let mut books = load(app)?;
    let out = f(&mut books)?;
    save(app, &books)?;
    Ok(out)
}

fn book_file(app: &AppHandle, entry: &BookEntry) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("books").join(&entry.file_name))
}

/// Decodes the percent-encoding that `encodeURIComponent` produces.
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(b) = u8::from_str_radix(hex, 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn extension(name: &str) -> String {
    let lower = name.to_lowercase();
    for ext in [".fb2.zip", ".epub", ".mobi", ".azw3", ".azw", ".fb2", ".fbz", ".cbz", ".pdf"] {
        if lower.ends_with(ext) {
            return ext.trim_start_matches('.').to_string();
        }
    }
    "epub".to_string()
}

/// Copies a book into the library and returns its entry. Books are keyed by
/// a hash of their bytes, so adding the same file twice reopens it.
pub(crate) fn import_bytes(
    app: &AppHandle,
    lib: &Library,
    bytes: &[u8],
    name: &str,
) -> Result<BookEntry, String> {
    if bytes.is_empty() {
        return Err("The file is empty".into());
    }
    let id = hex::encode(&Sha256::digest(bytes)[..8]);
    let file_name = format!("{id}.{}", extension(name));
    let path = data_dir(app)?.join("books").join(&file_name);
    if !path.exists() {
        fs::write(&path, bytes).map_err(|e| e.to_string())?;
    }

    let base = name.rsplit(['/', '\\', ':']).next().unwrap_or(name);
    let title = base.split('.').next().filter(|t| !t.is_empty()).unwrap_or("Untitled");

    update(app, lib, |books| {
        if let Some(existing) = books.iter_mut().find(|b| b.id == id) {
            existing.last_opened = now_ms();
            return Ok(existing.clone());
        }
        let entry = BookEntry {
            id: id.clone(),
            file_name,
            title: title.to_string(),
            author: String::new(),
            added_at: now_ms(),
            last_opened: now_ms(),
            location: None,
            progress: 0.0,
            notes: Vec::new(),
            has_cover: false,
            progress_updated_at: 0,
        };
        books.push(entry.clone());
        Ok(entry)
    })
}

/// Imports a book from a path the file picker or a drag and drop gave. On
/// Android that is a `content://` URI, which the fs plugin knows how to read.
/// (Reading here keeps the book's bytes out of the web view's IPC, which on
/// Android can't carry binary data.)
#[tauri::command]
pub fn import_path(
    app: AppHandle,
    lib: State<'_, Library>,
    path: String,
) -> Result<BookEntry, String> {
    let file_path: FilePath = path.parse().map_err(|_| format!("Not a file: {path}"))?;
    let bytes = app
        .fs()
        .read(file_path)
        .map_err(|e| format!("Couldn't read that file: {e}"))?;
    import_bytes(&app, &lib, &bytes, &percent_decode(&path))
}

#[tauri::command]
pub fn list_books(app: AppHandle, lib: State<'_, Library>) -> Result<Vec<BookEntry>, String> {
    let _guard = lib.0.lock().map_err(|e| e.to_string())?;
    let mut books = load(&app)?;
    books.sort_by(|a, b| b.last_opened.cmp(&a.last_opened));
    Ok(books)
}

#[tauri::command]
pub fn get_book(app: AppHandle, lib: State<'_, Library>, id: String) -> Result<BookEntry, String> {
    let _guard = lib.0.lock().map_err(|e| e.to_string())?;
    load(&app)?
        .into_iter()
        .find(|b| b.id == id)
        .ok_or_else(|| "Book not found".into())
}

/// Returns the book's bytes as a raw (binary) IPC response.
#[tauri::command]
pub fn read_book(
    app: AppHandle,
    lib: State<'_, Library>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    let entry = update(&app, &lib, |books| {
        let entry = books
            .iter_mut()
            .find(|b| b.id == id)
            .ok_or("Book not found")?;
        entry.last_opened = now_ms();
        Ok(entry.clone())
    })?;
    let bytes = fs::read(book_file(&app, &entry)?).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn set_book_info(
    app: AppHandle,
    lib: State<'_, Library>,
    id: String,
    title: String,
    author: String,
) -> Result<(), String> {
    update(&app, &lib, |books| {
        if let Some(b) = books.iter_mut().find(|b| b.id == id) {
            if !title.trim().is_empty() {
                b.title = title;
            }
            b.author = author;
        }
        Ok(())
    })
}

#[tauri::command]
pub fn save_progress(
    app: AppHandle,
    lib: State<'_, Library>,
    id: String,
    location: String,
    progress: f64,
) -> Result<(), String> {
    update(&app, &lib, |books| {
        if let Some(b) = books.iter_mut().find(|b| b.id == id) {
            if b.location.as_deref() != Some(location.as_str()) {
                b.progress_updated_at = now_ms();
            }
            b.location = Some(location);
            b.progress = progress.clamp(0.0, 1.0);
        }
        Ok(())
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewNote {
    pub selection: String,
    pub explanation: String,
    pub cfi: Option<String>,
    pub chapter: Option<String>,
}

#[tauri::command]
pub fn add_note(
    app: AppHandle,
    lib: State<'_, Library>,
    id: String,
    note: NewNote,
) -> Result<Note, String> {
    update(&app, &lib, |books| {
        let book = books
            .iter_mut()
            .find(|b| b.id == id)
            .ok_or("Book not found")?;
        let created_at = now_ms();
        let note = Note {
            id: new_id(&note.selection),
            selection: note.selection,
            explanation: note.explanation,
            cfi: note.cfi,
            chapter: note.chapter,
            created_at,
            updated_at: created_at,
            deleted: false,
        };
        book.notes.push(note.clone());
        Ok(note)
    })
}

#[tauri::command]
pub fn delete_note(
    app: AppHandle,
    lib: State<'_, Library>,
    id: String,
    note_id: String,
) -> Result<(), String> {
    update(&app, &lib, |books| {
        if let Some(b) = books.iter_mut().find(|b| b.id == id) {
            if let Some(n) = b.notes.iter_mut().find(|n| n.id == note_id) {
                n.deleted = true;
                n.updated_at = now_ms();
                n.explanation.clear();
                n.selection.clear();
            }
        }
        Ok(())
    })
}

#[tauri::command]
pub fn remove_book(app: AppHandle, lib: State<'_, Library>, id: String) -> Result<(), String> {
    let removed = update(&app, &lib, |books| {
        let pos = books.iter().position(|b| b.id == id);
        Ok(pos.map(|p| books.remove(p)))
    })?;
    if let Some(entry) = removed {
        let _ = fs::remove_file(book_file(&app, &entry)?);
        let _ = fs::remove_file(cover_file(&app, &entry.id)?);
    }
    Ok(())
}

fn cover_file(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Bad book id".into());
    }
    Ok(data_dir(app)?.join("books").join(format!("{id}.cover.jpg")))
}

/// Saves a small cover image (a JPEG) for the library.
#[tauri::command]
pub fn save_cover(
    app: AppHandle,
    lib: State<'_, Library>,
    id: String,
    jpeg: Vec<u8>,
) -> Result<(), String> {
    if jpeg.is_empty() || jpeg.len() > 2_000_000 {
        return Err("Cover image has the wrong size".into());
    }
    fs::write(cover_file(&app, &id)?, &jpeg).map_err(|e| e.to_string())?;
    update(&app, &lib, |books| {
        if let Some(b) = books.iter_mut().find(|b| b.id == id) {
            b.has_cover = true;
        }
        Ok(())
    })
}

#[derive(Serialize)]
pub struct BookPaths {
    pub book: String,
    pub cover: Option<String>,
}

/// Where a book and its cover are on disk, so the web view can load them
/// through the asset protocol instead of copying them over IPC.
#[tauri::command]
pub fn book_paths(app: AppHandle, lib: State<'_, Library>, id: String) -> Result<BookPaths, String> {
    let entry = {
        let _guard = lib.0.lock().map_err(|e| e.to_string())?;
        load(&app)?.into_iter().find(|b| b.id == id).ok_or("Book not found")?
    };
    let cover = cover_file(&app, &id)?;
    Ok(BookPaths {
        book: book_file(&app, &entry)?.to_string_lossy().into_owned(),
        cover: cover.exists().then(|| cover.to_string_lossy().into_owned()),
    })
}

#[tauri::command]
pub fn read_cover(app: AppHandle, id: String) -> Result<tauri::ipc::Response, String> {
    let bytes = fs::read(cover_file(&app, &id)?).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_uri_components() {
        assert_eq!(percent_decode("My%20Book.epub"), "My Book.epub");
        assert_eq!(percent_decode("%E1%8A%A0.epub"), "አ.epub");
        assert_eq!(percent_decode("100%"), "100%");
    }

    #[test]
    fn picks_extensions() {
        assert_eq!(extension("A.EPUB"), "epub");
        assert_eq!(extension("b.azw3"), "azw3");
        assert_eq!(extension("c.fb2.zip"), "fb2.zip");
        assert_eq!(extension("noext"), "epub");
        assert_eq!(extension("paper.PDF"), "pdf");
    }
}
