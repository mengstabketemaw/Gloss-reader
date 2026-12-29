// What the update banner and Settings > About say, worked out from the update
// state alone so it can be tested without the app around it.

export interface UpdateState {
  current: string;
  latest: string;
  /** The APK's download address, when the latest release is newer and has one. */
  url: string;
  /** The latest release is newer but its APK isn't attached yet. */
  pending: boolean;
  checkedAt: number;
  checking: boolean;
  /** idle | downloading | permission | installing | failed */
  phase: string;
  percent: number;
  error: string;
}

export interface UpdateView {
  /** The version line in Settings > About. */
  version: string;
  /** Whether to offer the update (banner and About button). */
  offer: boolean;
  /** What the offer says. */
  text: string;
  /** The offer's button. */
  button: string;
  busy: boolean;
}

export function updateView(u: UpdateState, android: boolean): UpdateView {
  let text: string;
  let button = "Download and install";
  let busy = false;
  if (u.error && u.phase === "failed") {
    text = u.error;
    button = "Try again";
  } else if (u.phase === "downloading") {
    text = `Downloading Gloss ${u.latest}… ${u.percent}%`;
    button = "Downloading…";
    busy = true;
  } else if (u.phase === "permission") {
    text = "Allow installs from Gloss in the screen that opened, then tap Install again.";
    button = "Install";
  } else if (u.phase === "installing") {
    text = `Confirm the install of Gloss ${u.latest} in Android's installer.`;
    button = "Install again";
  } else {
    text = `Gloss ${u.latest} is ready to download and install.`;
  }

  let version = u.current ? `Gloss ${u.current}` : "";
  if (android && u.checkedAt && !u.checking) {
    if (u.error && u.phase !== "failed") version += ` · ${u.error}`;
    else if (u.url) version += ` · ${u.latest} is available`;
    else if (u.pending) version += ` · ${u.latest} is still being built, check again in a few minutes`;
    else version += " · up to date";
  }
  return { version, offer: android && !!u.url, text, button, busy };
}
