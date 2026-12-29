//! Keeping the screen on while reading, when that's turned on in the text
//! menu. On Android the reader's window asks to keep the screen on. On a
//! Linux PC Gloss holds an idle lock with `systemd-inhibit`, which screen
//! lockers and idle daemons that follow logind respect (hypridle, GNOME, KDE);
//! the lock goes when Gloss lets go of it, or closes.

#[tauri::command]
pub fn keep_screen_on(on: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return crate::android::keep_screen_on(on);
    #[cfg(not(target_os = "android"))]
    desktop::keep_screen_on(on)
}

/// The command that holds the idle lock until its standard input closes.
#[cfg_attr(target_os = "android", allow(dead_code))]
pub(crate) const INHIBIT: &[&str] = &[
    "--what=idle",
    "--who=Gloss Reader",
    "--why=Reading a book",
    "--mode=block",
    "cat",
];

#[cfg(not(target_os = "android"))]
mod desktop {
    use std::process::{Child, Command, Stdio};
    use std::sync::Mutex;

    static LOCK: Mutex<Option<Child>> = Mutex::new(None);

    pub fn keep_screen_on(on: bool) -> Result<(), String> {
        let mut lock = LOCK.lock().unwrap();
        if let Some(child) = lock.as_mut() {
            // Still holding it? (It ends if logind went away.)
            if matches!(child.try_wait(), Ok(None)) {
                if on {
                    return Ok(());
                }
            }
            let mut child = lock.take().unwrap();
            // Closing `cat`'s input ends it, and with it the lock.
            drop(child.stdin.take());
            let _ = child.wait();
        }
        if !on {
            return Ok(());
        }
        if !cfg!(target_os = "linux") {
            return Err("Keeping the screen on works on Android and Linux.".into());
        }
        let mut cmd = Command::new("systemd-inhibit");
        cmd.args(super::INHIBIT)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if std::env::var_os("APPIMAGE").is_some() {
            cmd.env_remove("LD_LIBRARY_PATH").env_remove("LD_PRELOAD");
        }
        let mut child = cmd.spawn().map_err(|_| {
            "Keeping the screen on needs systemd-inhibit, which this computer doesn't have.".to_string()
        })?;
        // It stops at once when logind can't give the lock.
        std::thread::sleep(std::time::Duration::from_millis(150));
        if let Ok(Some(_)) = child.try_wait() {
            return Err("This computer wouldn't let Gloss keep the screen on.".into());
        }
        *lock = Some(child);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holds_only_the_idle_lock_until_input_closes() {
        assert_eq!(INHIBIT[0], "--what=idle");
        assert_eq!(INHIBIT.last(), Some(&"cat"));
    }

    #[test]
    fn letting_go_when_nothing_is_held_is_fine() {
        assert_eq!(keep_screen_on(false), Ok(()));
    }
}
