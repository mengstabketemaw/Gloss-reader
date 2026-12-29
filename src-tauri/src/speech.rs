//! Read-aloud for the explanation window. On Android it hands the text to the
//! phone's own text-to-speech engine through the Kotlin side; on a PC it runs a
//! speech program (espeak-ng, espeak or speech-dispatcher's spd-say) and stops
//! it by ending the program.

use serde::Serialize;

#[derive(Serialize, Debug, PartialEq)]
pub struct SpeechState {
    pub speaking: bool,
    /// Why speech stopped early, if it did.
    pub error: String,
}

/// Reads the chunks aloud, one after another, stopping anything already being
/// read. The web view cuts the text into chunks the engine accepts.
#[tauri::command]
pub fn speak(chunks: Vec<String>) -> Result<(), String> {
    let chunks: Vec<String> = chunks
        .into_iter()
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty())
        .collect();
    if chunks.is_empty() {
        return Ok(());
    }
    #[cfg(target_os = "android")]
    {
        for (i, chunk) in chunks.iter().enumerate() {
            crate::android::speak(chunk, i == 0)?;
        }
        return Ok(());
    }
    #[cfg(not(target_os = "android"))]
    desktop::speak(&chunks.join(" "))
}

#[tauri::command]
pub fn stop_speaking() -> Result<(), String> {
    #[cfg(target_os = "android")]
    return crate::android::stop_speaking();
    #[cfg(not(target_os = "android"))]
    desktop::stop()
}

#[tauri::command]
pub fn speech_state() -> Result<SpeechState, String> {
    #[cfg(target_os = "android")]
    return Ok(parse_state(&crate::android::speech_state()?));
    #[cfg(not(target_os = "android"))]
    Ok(desktop::state())
}

/// `speaking|error` from the Kotlin side, as `1|` or `0|why`.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn parse_state(raw: &str) -> SpeechState {
    let (flag, error) = raw.split_once('|').unwrap_or((raw, ""));
    SpeechState {
        speaking: flag == "1",
        error: error.to_string(),
    }
}

/// A speech program on a PC: its name, its arguments, and whether the text
/// goes on standard input (else it follows the arguments).
#[cfg_attr(target_os = "android", allow(dead_code))]
pub(crate) const PROGRAMS: &[(&str, &[&str], bool)] = &[
    ("espeak-ng", &["--stdin"], true),
    ("espeak", &["--stdin"], true),
    ("spd-say", &["--wait", "--"], false),
];

#[cfg(not(target_os = "android"))]
mod desktop {
    use super::{SpeechState, PROGRAMS};
    use std::io::Write;
    use std::path::PathBuf;
    use std::process::{Child, Command, Stdio};
    use std::sync::Mutex;

    struct Running {
        child: Child,
        program: &'static str,
    }

    static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
    static ERROR: Mutex<String> = Mutex::new(String::new());

    pub const MISSING: &str = "Read aloud needs a speech program on this computer. Install espeak-ng (on Arch: sudo pacman -S espeak-ng), then try again.";

    fn find(program: &str) -> Option<PathBuf> {
        let path = std::env::var_os("PATH")?;
        std::env::split_paths(&path)
            .map(|dir| dir.join(program))
            .find(|p| p.is_file())
    }

    pub fn speak(text: &str) -> Result<(), String> {
        stop()?;
        *ERROR.lock().unwrap() = String::new();
        let Some((program, path, args, stdin)) = PROGRAMS
            .iter()
            .find_map(|(name, args, stdin)| find(name).map(|p| (*name, p, *args, *stdin)))
        else {
            return Err(MISSING.into());
        };
        let mut cmd = Command::new(path);
        cmd.args(args);
        if !stdin {
            cmd.arg(text);
        }
        cmd.stdin(if stdin { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        // Inside the AppImage, its bundled libraries would be loaded into the
        // system's speech program too and can break it.
        if std::env::var_os("APPIMAGE").is_some() {
            cmd.env_remove("LD_LIBRARY_PATH").env_remove("LD_PRELOAD");
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Couldn't start {program}: {e}"))?;
        if let Some(mut input) = child.stdin.take() {
            // On its own thread, as the program may read only as fast as it
            // speaks. Closing stdin afterwards tells it the text is over.
            let text = text.to_string();
            std::thread::spawn(move || {
                let _ = input.write_all(text.as_bytes());
            });
        }
        *RUNNING.lock().unwrap() = Some(Running { child, program });
        Ok(())
    }

    pub fn stop() -> Result<(), String> {
        if let Some(mut r) = RUNNING.lock().unwrap().take() {
            let _ = r.child.kill();
            let _ = r.child.wait();
            if r.program == "spd-say" {
                // speech-dispatcher keeps speaking after its client is gone.
                let _ = Command::new("spd-say")
                    .arg("--cancel")
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
        }
        Ok(())
    }

    pub fn state() -> SpeechState {
        let mut running = RUNNING.lock().unwrap();
        let speaking = match running.as_mut() {
            None => false,
            Some(r) => match r.child.try_wait() {
                Ok(None) => true,
                Ok(Some(status)) => {
                    if !status.success() {
                        *ERROR.lock().unwrap() =
                            format!("{} couldn't read the text aloud.", r.program);
                    }
                    *running = None;
                    false
                }
                Err(_) => {
                    *running = None;
                    false
                }
            },
        };
        SpeechState {
            speaking,
            error: if speaking { String::new() } else { ERROR.lock().unwrap().clone() },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_kotlin_state() {
        assert_eq!(parse_state("1|"), SpeechState { speaking: true, error: String::new() });
        assert_eq!(
            parse_state("0|No text-to-speech engine"),
            SpeechState { speaking: false, error: "No text-to-speech engine".into() }
        );
        assert_eq!(parse_state("0"), SpeechState { speaking: false, error: String::new() });
    }

    #[test]
    fn prefers_espeak_ng_and_reads_stdin() {
        assert_eq!(PROGRAMS[0].0, "espeak-ng");
        // spd-say takes the text after "--", so text starting with "-" isn't
        // read as an option.
        assert!(PROGRAMS
            .iter()
            .all(|(_, args, stdin)| *stdin || args.last() == Some(&"--")));
    }

    /// One test, as it changes PATH and the one running program.
    #[cfg(target_os = "linux")]
    #[test]
    fn speaks_through_a_program_and_stops_it() {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(speak(vec!["  ".into(), String::new()]), Ok(()));
        assert!(!speech_state().unwrap().speaking);

        // A stand-in for espeak-ng that keeps what it was given and "speaks"
        // for a while.
        let dir = std::env::temp_dir().join(format!("gloss-speech-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join("heard.txt");
        let fake = dir.join("espeak-ng");
        std::fs::write(&fake, format!("#!/bin/sh\ncat > '{}'\nexec sleep 30\n", out.display())).unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let old = std::env::var_os("PATH");
        std::env::set_var("PATH", format!("{}:/usr/bin:/bin", dir.display()));

        speak(vec!["First part.".into(), "Second part.".into()]).unwrap();
        assert!(speech_state().unwrap().speaking);
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert_eq!(std::fs::read_to_string(&out).unwrap(), "First part. Second part.");
        stop_speaking().unwrap();
        assert_eq!(speech_state().unwrap(), SpeechState { speaking: false, error: String::new() });

        // With no speech program, it says what to install.
        std::env::set_var("PATH", &dir.join("none"));
        let err = speak(vec!["Hello".into()]).unwrap_err();
        assert!(err.contains("espeak-ng"), "{err}");

        if let Some(p) = old {
            std::env::set_var("PATH", p);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
