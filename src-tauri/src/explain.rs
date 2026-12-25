//! The "Explain" feature: sends the selected text with the passage around it
//! to Claude and streams the explanation back to the web view.

use std::{collections::HashMap, sync::Mutex};

use anthropic::{
    types::{
        beta::messages::{
            BetaEffortLevel as EffortLevel, BetaFallbacksParam, BetaMessageParam,
            BetaOutputConfig as OutputConfig, MessageCreateParams,
        },
    },
    Client,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{ipc::Channel, AppHandle, State};

use crate::settings;

/// Cached first answers, keyed by a hash of the request and settings.
#[derive(Default)]
pub struct ExplainCache(pub Mutex<HashMap<String, String>>);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    /// "user" or "assistant".
    pub role: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainRequest {
    pub selection: String,
    pub before: String,
    pub after: String,
    pub book_title: String,
    pub author: String,
    pub chapter: String,
    /// Earlier follow-up turns, after the first explanation.
    #[serde(default)]
    pub follow_ups: Vec<Turn>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ExplainEvent {
    /// More text of the answer.
    Delta { text: String },
    /// Replace everything shown so far (used when another model took over).
    Replace { text: String },
    Done { cached: bool, model: String },
    Error { message: String },
}

pub(crate) fn system_prompt(language: &str) -> String {
    format!(
        "You are a reading companion inside an e-book reader. The reader has selected \
some text and wants to understand what it means here, in this book.

Explain the selected text in the context of the passage around it: what it means at \
this point, and any idiom, allusion, archaic or technical word, or cultural reference \
in it. If the meaning depends on the story or argument so far, say how, using only \
the passage you were given. Do not reveal anything that happens later in the book.

Keep it short and plain: two to four sentences for a word or phrase, and at most two \
short paragraphs for a longer passage. Don't repeat the selection back, don't \
summarize the whole passage, and don't use headings or bullet points. If the meaning \
is uncertain, give the most likely reading and say that it is uncertain.

Write your answer in {language}. Follow-up questions are about the same selection."
    )
}

pub(crate) fn first_message(req: &ExplainRequest) -> String {
    let mut book = req.book_title.trim().to_string();
    if !req.author.trim().is_empty() {
        book.push_str(" by ");
        book.push_str(req.author.trim());
    }
    format!(
        "<book>{book}</book>\n<chapter>{chapter}</chapter>\n\
<text_before>{before}</text_before>\n<selection>{selection}</selection>\n\
<text_after>{after}</text_after>\n\nExplain what the selection means here.",
        chapter = req.chapter.trim(),
        before = req.before,
        selection = req.selection.trim(),
        after = req.after,
    )
}

fn cache_key(req: &ExplainRequest, s: &settings::Settings) -> String {
    let mut h = Sha256::new();
    let model = if s.provider == "gemini" { &s.gemini_model } else { &s.model };
    for part in [
        &s.provider,
        model,
        &s.effort,
        &s.language,
        &req.book_title,
        &req.selection,
        &req.before,
        &req.after,
    ] {
        h.update(part.as_bytes());
        h.update([0u8]);
    }
    hex::encode(h.finalize())
}

fn effort(level: &str) -> EffortLevel {
    match level {
        "medium" => EffortLevel::Medium,
        "high" => EffortLevel::High,
        "xhigh" => EffortLevel::XHigh,
        "max" => EffortLevel::Max,
        _ => EffortLevel::Low,
    }
}

fn client(s: &settings::Settings) -> Result<Client, String> {
    let key = s.api_key.trim();
    let result = if key.is_empty() {
        // Falls back to ANTHROPIC_API_KEY or an `ant auth login` profile.
        Client::from_env()
    } else {
        Client::new(key)
    };
    result.map_err(|_| {
        "No Anthropic API key yet. Add one in Settings, or sign in with `ant auth login` on this computer."
            .to_string()
    })
}

#[tauri::command]
pub async fn explain(
    app: AppHandle,
    cache: State<'_, ExplainCache>,
    request: ExplainRequest,
    on_event: Channel<ExplainEvent>,
) -> Result<(), String> {
    let s = settings::load(&app);
    let send = |event: ExplainEvent| {
        let _ = on_event.send(event);
    };

    if request.selection.trim().is_empty() {
        send(ExplainEvent::Error { message: "Select some text first.".into() });
        return Ok(());
    }

    let key = cache_key(&request, &s);
    if request.follow_ups.is_empty() {
        let hit = cache.0.lock().ok().and_then(|c| c.get(&key).cloned());
        if let Some(text) = hit {
            send(ExplainEvent::Replace { text });
            let model = if s.provider == "gemini" { &s.gemini_model } else { &s.model };
            send(ExplainEvent::Done { cached: true, model: model.clone() });
            return Ok(());
        }
    }

    let result = if s.provider == "gemini" {
        crate::gemini::stream_answer(
            &s,
            &system_prompt(&s.language),
            &first_message(&request),
            &request,
            &send,
        )
        .await
    } else {
        stream_answer(&s, &request, &send).await
    };
    match result {
        Ok((text, model)) => {
            if request.follow_ups.is_empty() && !text.is_empty() {
                if let Ok(mut c) = cache.0.lock() {
                    c.insert(key, text);
                }
            }
            send(ExplainEvent::Done { cached: false, model });
        }
        Err(message) => send(ExplainEvent::Error { message }),
    }
    Ok(())
}

async fn stream_answer(
    s: &settings::Settings,
    req: &ExplainRequest,
    send: &impl Fn(ExplainEvent),
) -> Result<(String, String), String> {
    let client = client(s)?;

    let mut messages = vec![BetaMessageParam::user(first_message(req))];
    for turn in &req.follow_ups {
        if turn.text.trim().is_empty() {
            continue;
        }
        messages.push(if turn.role == "assistant" {
            BetaMessageParam::assistant(turn.text.clone())
        } else {
            BetaMessageParam::user(turn.text.clone())
        });
    }

    let params = MessageCreateParams::new(s.model.clone(), messages, 8000)
        .system(system_prompt(&s.language))
        .output_config(OutputConfig::new().effort(effort(&s.effort)))
        // If the model declines, the API retries on a fallback model itself.
        .add_beta("server-side-fallback-2026-07-01")
        .fallbacks(BetaFallbacksParam::Default);

    let mut stream = client
        .beta()
        .messages()
        .create_stream(params)
        .accumulate()
        .await
        .map_err(|e| friendly_error(&e.to_string()))?;

    while let Some(event) = stream
        .try_next()
        .await
        .map_err(|e| friendly_error(&e.to_string()))?
    {
        if let Some(text) = event.text_delta() {
            send(ExplainEvent::Delta { text: text.to_string() });
        }
    }

    let message = stream
        .final_message()
        .await
        .map_err(|e| friendly_error(&e.to_string()))?;

    if matches!(
        message.stop_reason,
        Some(anthropic::types::beta::messages::BetaStopReason::Refusal)
    ) {
        return Err("Claude declined to explain this passage.".into());
    }

    // Keep only the text written after the last fallback block, if any:
    // text before it came from a model that declined.
    let mut text = String::new();
    let mut had_fallback = false;
    for block in &message.content {
        if block.kind() == "fallback" {
            text.clear();
            had_fallback = true;
        } else if let anthropic::types::beta::messages::BetaContentBlock::Text(t) = block {
            text.push_str(&t.text);
        }
    }
    if had_fallback {
        send(ExplainEvent::Replace { text: text.clone() });
    }
    Ok((text, message.model.to_string()))
}

fn friendly_error(raw: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.contains("401") || lower.contains("authentication") {
        "The API key was not accepted. Check it in Settings.".into()
    } else if lower.contains("429") || lower.contains("rate") {
        "Too many requests right now. Try again in a moment.".into()
    } else if lower.contains("credit") || lower.contains("billing") {
        "Your Anthropic account has no credit left for this request.".into()
    } else if lower.contains("dns") || lower.contains("connect") || lower.contains("timed out") {
        "Couldn't reach the Claude API. Check your internet connection.".into()
    } else {
        format!("The explanation failed: {raw}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req() -> ExplainRequest {
        ExplainRequest {
            selection: " a red herring ".into(),
            before: "The detective said it was".into(),
            after: ", and moved on.".into(),
            book_title: "The Case".into(),
            author: "A. Writer".into(),
            chapter: "One".into(),
            follow_ups: vec![],
        }
    }

    #[test]
    fn first_message_holds_context() {
        let m = first_message(&req());
        assert!(m.contains("<book>The Case by A. Writer</book>"));
        assert!(m.contains("<selection>a red herring</selection>"));
        assert!(m.contains("<text_before>The detective said it was</text_before>"));
    }

    #[test]
    fn cache_key_changes_with_language() {
        let mut s = settings::Settings::default();
        let a = cache_key(&req(), &s);
        s.language = "Amharic".into();
        assert_ne!(a, cache_key(&req(), &s));
    }
}
