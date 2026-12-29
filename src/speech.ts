// Read-aloud for the explanation window. On a phone it uses Android's own
// text-to-speech (the web view there has no voices); on a PC it uses the web
// view's voices when it has any, else a speech program such as espeak-ng
// through the Rust side.

import { invoke } from "@tauri-apps/api/core";
import { speechChunks, speechText } from "./speech-text";
import { isAndroid } from "./update";

type Listener = (speaking: boolean) => void;
const listeners: Listener[] = [];
export const onSpeechChange = (f: Listener) => listeners.push(f);

let speaking = false;
let run = 0;
let poll: number | undefined;

export const isSpeaking = () => speaking;

let failed: ((message: string) => void) | undefined;
/** Where to show a message when speech stops with an error. */
export const onSpeechError = (f: (message: string) => void) => (failed = f);

function set(on: boolean) {
  if (on === speaking) return;
  speaking = on;
  if (!on) {
    clearInterval(poll);
    poll = undefined;
  }
  listeners.forEach((f) => f(on));
}

/** The web view's own voices, when it has any (never on Android). */
function webVoices(): boolean {
  if (isAndroid || !("speechSynthesis" in window)) return false;
  try {
    return speechSynthesis.getVoices().length > 0;
  } catch {
    return false;
  }
}

/**
 * Starts reading `raw` aloud, stopping anything already being read. Rejects
 * with a message to show when there's no way to speak.
 */
export async function readAloud(raw: string): Promise<void> {
  const text = speechText(raw);
  await stopReading();
  if (!text) return;
  const id = ++run;

  if (webVoices()) {
    for (const chunk of speechChunks(text)) {
      const u = new SpeechSynthesisUtterance(chunk);
      u.lang = document.documentElement.lang || navigator.language;
      speechSynthesis.speak(u);
    }
    set(true);
    poll = window.setInterval(() => {
      if (id === run && !speechSynthesis.speaking && !speechSynthesis.pending) set(false);
    }, 400);
    return;
  }

  await invoke("speak", { chunks: speechChunks(text) });
  set(true);
  // The engine starts a moment later, so give it time before asking.
  let grace = 4;
  poll = window.setInterval(async () => {
    try {
      const state = await invoke<{ speaking: boolean; error: string }>("speech_state");
      if (id !== run) return;
      if (state.speaking) grace = 0;
      else if (grace-- <= 0 || state.error) {
        set(false);
        if (state.error) failed?.(state.error);
      }
    } catch {
      if (id === run) set(false);
    }
  }, 500);
}

/** Stops reading aloud, if it is. */
export async function stopReading(): Promise<void> {
  run++;
  const was = speaking;
  set(false);
  if ("speechSynthesis" in window && !isAndroid) {
    try {
      speechSynthesis.cancel();
    } catch {
      /* no voices */
    }
  }
  if (was) await invoke("stop_speaking").catch(() => {});
}
