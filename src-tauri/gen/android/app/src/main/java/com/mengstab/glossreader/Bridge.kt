package com.mengstab.glossreader

import android.app.Activity
import android.content.Context
import android.view.WindowManager
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.lang.ref.WeakReference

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
  @Volatile private var activity: WeakReference<Activity>? = null

  fun attach(a: Activity) {
    activity = WeakReference(a)
    ensureInit(a)
  }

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

  /**
   * Called by Rust: hide Android's status and navigation bars while reading
   * (they come back for a moment with a swipe from the edge), or show them.
   */
  @JvmStatic
  fun setFullscreen(on: Boolean) {
    val a = activity?.get() ?: return
    a.runOnUiThread {
      val controller = WindowCompat.getInsetsController(a.window, a.window.decorView)
      if (on) {
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
      } else {
        controller.show(WindowInsetsCompat.Type.systemBars())
      }
    }
  }

  /** Called by Rust: keep the screen on while reading, or let it turn off. */
  @JvmStatic
  fun keepScreenOn(on: Boolean) {
    val a = activity?.get() ?: return
    a.runOnUiThread {
      if (on) a.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      else a.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }

  /** Called by Rust: read `text` aloud, in place of what's being read when `flush`. */
  @JvmStatic
  fun speak(text: String, flush: Boolean) {
    app?.let { Speech.speak(it, text, flush) }
  }

  /** Called by Rust: stop reading aloud. */
  @JvmStatic
  fun stopSpeaking() = Speech.stop()

  /** Called by Rust: `1|` while reading aloud, else `0|` and why it stopped. */
  @JvmStatic
  fun speechState(): String = Speech.state()

  /** Called by Rust: `phase|percent|error` of the running update. */
  @JvmStatic
  fun updateState(): String = Updater.state()
}
