//! Syncs reading positions and notes between devices through a Supabase
//! project (the SQL is in `supabase/gloss_sync.sql`).
//!
//! Each device pulls every record for its sync code, keeps whichever copy of
//! each record changed last, then pushes its own records. The server also
//! keeps only the newest copy, so the order of syncs doesn't matter.
//! Books themselves are not uploaded: a position or note applies once the
//! same book file is in the library on that device (books are matched by a
//! hash of their bytes).

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, State};

use crate::{
    library::{self, BookEntry, Library, Note},
    settings,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Record {
    /// "progress" or "note".
    pub kind: String,
    /// The book id, or "book id:note id" for a note.
    pub id: String,
    pub data: Value,
    pub updated_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    /// Records changed on this device.
    pub received: usize,
    /// Records sent to the server.
    pub sent: usize,
    pub at: u64,
}

/// The owner id stored on the server: a hash of the sync code, so the code
/// itself never leaves the device.
pub fn owner_of(code: &str) -> String {
    hex::encode(Sha256::digest(format!("gloss-reader:{}", code.trim()).as_bytes()))
}

#[derive(Deserialize)]
struct ProgressData {
    location: String,
    progress: f64,
}

/// Applies remote records to the local books. Returns how many changed.
pub fn merge(books: &mut [BookEntry], remote: &[Record]) -> usize {
    let mut changed = 0;
    for rec in remote {
        let updated = rec.updated_at.max(0) as u64;
        match rec.kind.as_str() {
            "progress" => {
                let Some(book) = books.iter_mut().find(|b| b.id == rec.id) else { continue };
                if updated <= book.progress_updated_at {
                    continue;
                }
                let Ok(p) = serde_json::from_value::<ProgressData>(rec.data.clone()) else { continue };
                book.location = Some(p.location);
                book.progress = p.progress.clamp(0.0, 1.0);
                book.progress_updated_at = updated;
                changed += 1;
            }
            "note" => {
                let Some((book_id, _)) = rec.id.split_once(':') else { continue };
                let Some(book) = books.iter_mut().find(|b| b.id == book_id) else { continue };
                let Ok(mut note) = serde_json::from_value::<Note>(rec.data.clone()) else { continue };
                note.updated_at = updated;
                match book.notes.iter_mut().find(|n| n.id == note.id) {
                    Some(local) if local.changed_at() >= updated => {}
                    Some(local) => {
                        *local = note;
                        changed += 1;
                    }
                    None => {
                        book.notes.push(note);
                        changed += 1;
                    }
                }
            }
            _ => {}
        }
    }
    changed
}

/// Every record this device knows, to push to the server.
pub fn records(books: &[BookEntry]) -> Vec<Record> {
    let mut out = Vec::new();
    for book in books {
        if let (Some(location), true) = (&book.location, book.progress_updated_at > 0) {
            out.push(Record {
                kind: "progress".into(),
                id: book.id.clone(),
                data: json!({ "location": location, "progress": book.progress }),
                updated_at: book.progress_updated_at as i64,
            });
        }
        for note in &book.notes {
            out.push(Record {
                kind: "note".into(),
                id: format!("{}:{}", book.id, note.id),
                data: serde_json::to_value(note).unwrap_or(Value::Null),
                updated_at: note.changed_at() as i64,
            });
        }
    }
    out
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())
}

async fn rpc(s: &settings::Settings, name: &str, body: Value) -> Result<reqwest::Response, String> {
    let url = format!("{}/rest/v1/rpc/{name}", s.sync_url.trim().trim_end_matches('/'));
    let key = s.sync_key.trim();
    let res = client()?
        .post(url)
        .header("apikey", key)
        .header("Authorization", format!("Bearer {key}"))
        .json(&body)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() || e.is_connect() {
                "Couldn't reach the sync server. Check your internet connection.".to_string()
            } else {
                format!("Sync failed: {e}")
            }
        })?;
    let status = res.status();
    if status.is_success() {
        return Ok(res);
    }
    let text = res.text().await.unwrap_or_default();
    Err(match status.as_u16() {
        401 | 403 => "The Supabase key was not accepted. Check it in Settings.".into(),
        404 => "The sync tables aren't set up in Supabase yet. Run supabase/gloss_sync.sql there first.".into(),
        _ => format!("Sync failed ({status}): {}", text.chars().take(200).collect::<String>()),
    })
}

#[tauri::command]
pub async fn sync_now(app: AppHandle, lib: State<'_, Library>) -> Result<SyncResult, String> {
    let s = settings::load(&app);
    if !s.sync_ready() {
        return Err("Sync isn't set up yet. Add your Supabase details in Settings.".into());
    }
    let owner = owner_of(&s.sync_code);

    let remote: Vec<Record> = rpc(&s, "gloss_pull", json!({ "p_owner": owner }))
        .await?
        .json()
        .await
        .map_err(|e| format!("The sync server sent something unexpected: {e}"))?;

    let (received, mine) = library::update(&app, &lib, |books| {
        let received = merge(books, &remote);
        Ok((received, records(books)))
    })?;

    // Send only what the server doesn't already have in this version.
    let to_send: Vec<&Record> = mine
        .iter()
        .filter(|r| {
            !remote
                .iter()
                .any(|x| x.kind == r.kind && x.id == r.id && x.updated_at >= r.updated_at)
        })
        .collect();
    if !to_send.is_empty() {
        rpc(&s, "gloss_push", json!({ "p_owner": owner, "p_items": to_send })).await?;
    }

    Ok(SyncResult { received, sent: to_send.len(), at: library::now_ms() })
}

#[tauri::command]
pub fn new_sync_code() -> String {
    // 20 characters from an unambiguous alphabet, easy to type on a phone.
    const ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
    let seed = library::new_id("sync-code") + &library::new_id("b") + &library::new_id("c");
    let bytes = hex::decode(seed).unwrap_or_default();
    let code: String = bytes
        .iter()
        .take(20)
        .map(|b| ALPHABET[*b as usize % ALPHABET.len()] as char)
        .collect();
    code.as_bytes()
        .chunks(5)
        .map(|c| std::str::from_utf8(c).unwrap_or(""))
        .collect::<Vec<_>>()
        .join("-")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book(id: &str) -> BookEntry {
        BookEntry {
            id: id.into(),
            file_name: format!("{id}.epub"),
            title: "T".into(),
            author: String::new(),
            added_at: 1,
            last_opened: 1,
            location: None,
            progress: 0.0,
            notes: vec![],
            has_cover: false,
            progress_updated_at: 0,
        }
    }

    fn note(id: &str, at: u64) -> Note {
        Note {
            id: id.into(),
            selection: "s".into(),
            explanation: "e".into(),
            cfi: Some("epubcfi(/6/2!/4/2)".into()),
            chapter: None,
            created_at: at,
            updated_at: at,
            deleted: false,
        }
    }

    #[test]
    fn newer_remote_progress_wins_and_older_is_ignored() {
        let mut books = vec![book("a")];
        books[0].location = Some("old".into());
        books[0].progress_updated_at = 100;
        let newer = Record {
            kind: "progress".into(),
            id: "a".into(),
            data: json!({ "location": "new", "progress": 0.5 }),
            updated_at: 200,
        };
        let older = Record { updated_at: 50, data: json!({ "location": "stale", "progress": 0.1 }), ..newer.clone() };
        assert_eq!(merge(&mut books, &[older]), 0);
        assert_eq!(books[0].location.as_deref(), Some("old"));
        assert_eq!(merge(&mut books, &[newer]), 1);
        assert_eq!(books[0].location.as_deref(), Some("new"));
        assert_eq!(books[0].progress_updated_at, 200);
    }

    #[test]
    fn notes_are_added_updated_and_deleted() {
        let mut books = vec![book("a")];
        let mut remote_note = note("n1", 10);
        let rec = |n: &Note| Record {
            kind: "note".into(),
            id: format!("a:{}", n.id),
            data: serde_json::to_value(n).unwrap(),
            updated_at: n.changed_at() as i64,
        };
        assert_eq!(merge(&mut books, &[rec(&remote_note)]), 1);
        assert_eq!(books[0].notes.len(), 1);

        remote_note.deleted = true;
        remote_note.updated_at = 20;
        assert_eq!(merge(&mut books, &[rec(&remote_note)]), 1);
        assert!(books[0].notes[0].deleted);

        // Records for books that aren't on this device are skipped.
        let other = Record { id: "zzz:n2".into(), ..rec(&note("n2", 5)) };
        assert_eq!(merge(&mut books, &[other]), 0);
    }

    #[test]
    fn records_round_trip_through_merge() {
        let mut a = vec![book("a")];
        a[0].location = Some("here".into());
        a[0].progress = 0.25;
        a[0].progress_updated_at = 7;
        a[0].notes.push(note("n1", 3));
        let recs = records(&a);
        assert_eq!(recs.len(), 2);

        let mut b = vec![book("a")];
        assert_eq!(merge(&mut b, &recs), 2);
        assert_eq!(b[0].location.as_deref(), Some("here"));
        assert_eq!(b[0].notes[0].id, "n1");
        assert_eq!(records(&b), recs);
    }

    #[test]
    fn sync_codes_look_right() {
        let code = new_sync_code();
        assert_eq!(code.len(), 23);
        assert_eq!(code.matches('-').count(), 3);
        assert_ne!(code, new_sync_code());
        assert_eq!(owner_of(" abc "), owner_of("abc"));
    }
}
