//! Calls into the Kotlin side (`gen/android/.../Bridge.kt`) for in-app
//! updates. Kotlin calls `register` once at start-up and hands over its class,
//! so these calls work from any thread.

use std::sync::OnceLock;

use jni::objects::{GlobalRef, JClass, JString};
use jni::{JNIEnv, JavaVM};

static BRIDGE: OnceLock<(JavaVM, GlobalRef)> = OnceLock::new();

#[no_mangle]
pub extern "system" fn Java_com_mengstab_glossreader_Bridge_register<'l>(env: JNIEnv<'l>, class: JClass<'l>) {
    if BRIDGE.get().is_some() {
        return;
    }
    if let (Ok(vm), Ok(global)) = (env.get_java_vm(), env.new_global_ref(&class)) {
        let _ = BRIDGE.set((vm, global));
    }
}

fn bridge() -> Result<&'static (JavaVM, GlobalRef), String> {
    BRIDGE.get().ok_or_else(|| "The Android side isn't ready yet.".to_string())
}

/// Downloads the update APK at `url` and opens Android's installer.
pub fn install_update(url: &str) -> Result<(), String> {
    let (vm, class) = bridge()?;
    let mut env = vm.attach_current_thread().map_err(|e| e.to_string())?;
    let class: &JClass = class.as_obj().into();
    let s = env.new_string(url).map_err(|e| e.to_string())?;
    if env
        .call_static_method(class, "installUpdate", "(Ljava/lang/String;)V", &[(&s).into()])
        .is_err()
    {
        let _ = env.exception_clear();
        return Err("Couldn't start the update.".into());
    }
    Ok(())
}

/// Hides or shows Android's system bars.
pub fn set_fullscreen(on: bool) -> Result<(), String> {
    let (vm, class) = bridge()?;
    let mut env = vm.attach_current_thread().map_err(|e| e.to_string())?;
    let class: &JClass = class.as_obj().into();
    if env
        .call_static_method(class, "setFullscreen", "(Z)V", &[on.into()])
        .is_err()
    {
        let _ = env.exception_clear();
        return Err("Couldn't change full screen.".into());
    }
    Ok(())
}

/// `phase|percent|error` of the running update.
pub fn update_state() -> Result<String, String> {
    let (vm, class) = bridge()?;
    let mut env = vm.attach_current_thread().map_err(|e| e.to_string())?;
    let class: &JClass = class.as_obj().into();
    let value = match env.call_static_method(class, "updateState", "()Ljava/lang/String;", &[]) {
        Ok(v) => v.l().map_err(|e| e.to_string())?,
        Err(_) => {
            let _ = env.exception_clear();
            return Err("Couldn't read the update's progress.".into());
        }
    };
    let s: String = env
        .get_string(&JString::from(value))
        .map_err(|e| e.to_string())?
        .into();
    Ok(s)
}
