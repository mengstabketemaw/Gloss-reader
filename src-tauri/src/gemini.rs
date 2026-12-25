//! Explanations from Google's Gemini, as an alternative to Claude. Uses the
//! Gemini API's streaming endpoint directly (server-sent events).

use futures_util::StreamExt;
use serde_json::{json, Value};

use crate::explain::{ExplainEvent, ExplainRequest};
use crate::settings::Settings;

fn base_url() -> String {
    // Tests point this at a local stand-in.
    std::env::var("GLOSS_GEMINI_BASE_URL")
        .unwrap_or_else(|_| "https://generativelanguage.googleapis.com".into())
}

/// The request body: the system prompt, then the conversation.
pub fn body(system: &str, first: &str, req: &ExplainRequest) -> Value {
    let mut contents = vec![json!({ "role": "user", "parts": [{ "text": first }] })];
    for turn in &req.follow_ups {
        if turn.text.trim().is_empty() {
            continue;
        }
        let role = if turn.role == "assistant" { "model" } else { "user" };
        contents.push(json!({ "role": role, "parts": [{ "text": turn.text }] }));
    }
    json!({
        "systemInstruction": { "parts": [{ "text": system }] },
        "contents": contents,
        "generationConfig": { "maxOutputTokens": 4096 },
    })
}

/// Text from one streamed chunk, and whether the model declined.
pub fn chunk_text(v: &Value) -> (String, Option<String>) {
    if let Some(reason) = v.pointer("/promptFeedback/blockReason").and_then(Value::as_str) {
        return (String::new(), Some(reason.to_string()));
    }
    let mut text = String::new();
    if let Some(parts) = v.pointer("/candidates/0/content/parts").and_then(Value::as_array) {
        for p in parts {
            // Skip thought summaries if a thinking model sends them.
            if p.get("thought").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            if let Some(t) = p.get("text").and_then(Value::as_str) {
                text.push_str(t);
            }
        }
    }
    let blocked = v
        .pointer("/candidates/0/finishReason")
        .and_then(Value::as_str)
        .filter(|r| matches!(*r, "SAFETY" | "PROHIBITED_CONTENT" | "BLOCKLIST" | "RECITATION"))
        .map(str::to_string);
    (text, blocked)
}

pub async fn stream_answer(
    s: &Settings,
    system: &str,
    first: &str,
    req: &ExplainRequest,
    send: &impl Fn(ExplainEvent),
) -> Result<(String, String), String> {
    let key = s.gemini_key.trim();
    if key.is_empty() {
        return Err("No Gemini API key yet. Add one in Settings → AI.".into());
    }
    let model = s.gemini_model.trim();
    let url = format!("{}/v1beta/models/{model}:streamGenerateContent?alt=sse", base_url());
    let res = reqwest::Client::new()
        .post(url)
        .header("x-goog-api-key", key)
        .json(&body(system, first, req))
        .send()
        .await
        .map_err(|e| {
            if e.is_connect() || e.is_timeout() {
                "Couldn't reach Gemini. Check your internet connection.".to_string()
            } else {
                format!("The explanation failed: {e}")
            }
        })?;
    let status = res.status();
    if !status.is_success() {
        let text = res.text().await.unwrap_or_default();
        let message = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.pointer("/error/message").and_then(Value::as_str).map(str::to_string))
            .unwrap_or(text);
        return Err(match status.as_u16() {
            400 if message.to_lowercase().contains("api key") => {
                "The Gemini API key was not accepted. Check it in Settings → AI.".into()
            }
            401 | 403 => "The Gemini API key was not accepted. Check it in Settings → AI.".into(),
            404 => format!("Gemini doesn't know the model \"{model}\". Check it in Settings → AI."),
            429 => "Gemini says you've hit your quota or rate limit. Try again in a moment.".into(),
            _ => format!("Gemini answered {status}: {}", message.chars().take(200).collect::<String>()),
        });
    }

    let mut answer = String::new();
    // Bytes, not text: a chunk can end in the middle of a character.
    let mut buf: Vec<u8> = Vec::new();
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("The connection to Gemini broke: {e}"))?;
        buf.extend_from_slice(&chunk);
        while let Some(end) = buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buf.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            let line = line.trim_end_matches(['\n', '\r']);
            let Some(data) = line.strip_prefix("data:") else { continue };
            let Ok(v) = serde_json::from_str::<Value>(data.trim()) else { continue };
            let (text, blocked) = chunk_text(&v);
            if !text.is_empty() {
                answer.push_str(&text);
                send(ExplainEvent::Delta { text });
            }
            if blocked.is_some() && answer.is_empty() {
                return Err("Gemini declined to explain this passage.".into());
            }
        }
    }
    Ok((answer, model.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::explain::Turn;

    #[test]
    fn builds_the_conversation() {
        let req = ExplainRequest {
            selection: "x".into(),
            before: String::new(),
            after: String::new(),
            book_title: "B".into(),
            author: String::new(),
            chapter: String::new(),
            follow_ups: vec![
                Turn { role: "assistant".into(), text: "first answer".into() },
                Turn { role: "user".into(), text: "why?".into() },
            ],
        };
        let b = body("sys", "explain x", &req);
        assert_eq!(b["systemInstruction"]["parts"][0]["text"], "sys");
        let roles: Vec<_> = b["contents"].as_array().unwrap().iter().map(|c| c["role"].as_str().unwrap()).collect();
        assert_eq!(roles, ["user", "model", "user"]);
    }

    #[test]
    fn reads_chunks_and_blocks() {
        let v = json!({ "candidates": [{ "content": { "parts": [{ "text": "Hi " }, { "text": "there" }] } }] });
        assert_eq!(chunk_text(&v), ("Hi there".into(), None));
        let thought = json!({ "candidates": [{ "content": { "parts": [{ "text": "plan", "thought": true }, { "text": "ok" }] } }] });
        assert_eq!(chunk_text(&thought).0, "ok");
        let blocked = json!({ "promptFeedback": { "blockReason": "SAFETY" } });
        assert_eq!(chunk_text(&blocked).1.as_deref(), Some("SAFETY"));
    }
}
