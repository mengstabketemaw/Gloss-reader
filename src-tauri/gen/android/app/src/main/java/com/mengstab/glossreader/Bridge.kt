package com.mengstab.glossreader

import android.content.Context

/**
 * What the Rust side (`src-tauri/src/android.rs`) calls into. `register`
 * hands Rust this class, so it can call the static methods below from any
 * thread.
 */
object Bridge {
  init {
    System.loadLibrary("gloss_reader_lib")
  }

  @Volatile private var app: Context? = null

  fun ensureInit(ctx: Context) {
    if (app != null) return
    synchronized(this) {
      if (app == null) {
        app = ctx.applicationContext
        register()
      }
    }
  }

  @JvmStatic external fun register()

  /** Called by Rust: download an update APK and open the installer. */
  @JvmStatic
  fun installUpdate(url: String) {
    app?.let { Updater.start(it, url) }
  }

  /** Called by Rust: `phase|percent|error` of the running update. */
  @JvmStatic
  fun updateState(): String = Updater.state()
}
