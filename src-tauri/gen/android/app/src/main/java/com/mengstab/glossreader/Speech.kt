package com.mengstab.glossreader

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener

/**
 * Read-aloud with the phone's own text-to-speech engine (the web view has no
 * voices on Android). The engine starts the first time something is read and
 * stays ready after that.
 */
object Speech {
  private const val NO_ENGINE =
    "This phone has no text-to-speech engine. Install Speech Services by Google from the Play Store, then try again."

  private val main = Handler(Looper.getMainLooper())
  private val lock = Any()
  private var tts: TextToSpeech? = null
  private var ready = false
  /** Chunks waiting for the engine to start, as (id, text). */
  private val waiting = ArrayList<Pair<String, String>>()
  /** The last chunk queued: reading is over once it ends. */
  private var lastId: String? = null
  private var counter = 0
  private var error = ""
  /** Moves on with every flush and stop, so older queued chunks are dropped. */
  private var generation = 0

  /** Reads `text` after what's queued, or in place of it when `flush`. */
  fun speak(ctx: Context, text: String, flush: Boolean) {
    val id: String
    val gen: Int
    synchronized(lock) {
      error = ""
      id = "gloss-${++counter}"
      if (flush) {
        waiting.clear()
        generation++
      }
      gen = generation
      lastId = id
    }
    main.post {
      synchronized(lock) {
        if (gen != generation) return@post
        val engine = tts
        when {
          engine == null -> {
            waiting.add(id to text)
            start(ctx)
          }
          !ready -> waiting.add(id to text)
          else -> say(engine, id, text, flush)
        }
      }
    }
  }

  fun stop() {
    synchronized(lock) {
      waiting.clear()
      generation++
      lastId = null
    }
    main.post { tts?.stop() }
  }

  /** `1|` while reading, else `0|` and why it stopped early, if it did. */
  fun state(): String = synchronized(lock) { if (lastId != null) "1|" else "0|$error" }

  private fun say(engine: TextToSpeech, id: String, text: String, flush: Boolean) {
    val mode = if (flush) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
    if (engine.speak(text, mode, null, id) == TextToSpeech.ERROR) {
      finished(id, "The phone's text-to-speech engine couldn't read the text.")
    }
  }

  private fun finished(id: String?, why: String = "") {
    synchronized(lock) {
      if (id == lastId) {
        lastId = null
        error = why
      }
    }
  }

  // Runs on the main thread, with the lock held. With no engine at all,
  // Android may call back before the constructor returns.
  private fun start(ctx: Context) {
    ready = false
    var engine: TextToSpeech? = null
    var failed = false
    engine = TextToSpeech(ctx.applicationContext) { status ->
      synchronized(lock) {
        if (status != TextToSpeech.SUCCESS) {
          failed = true
          if (engine != null && tts === engine) tts = null
          engine?.shutdown()
          waiting.clear()
          lastId = null
          error = NO_ENGINE
          return@TextToSpeech
        }
        if (tts !== engine) return@TextToSpeech
        ready = true
        engine!!.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
          override fun onStart(utteranceId: String?) {}
          override fun onDone(utteranceId: String?) = finished(utteranceId)
          @Deprecated("Deprecated in Java")
          override fun onError(utteranceId: String?) =
            finished(utteranceId, "The phone's text-to-speech engine stopped with an error.")
          override fun onError(utteranceId: String?, errorCode: Int) =
            finished(utteranceId, "The phone's text-to-speech engine stopped with an error.")
        })
        waiting.forEachIndexed { i, (id, text) -> say(engine!!, id, text, i == 0) }
        waiting.clear()
      }
    }
    if (failed) engine?.shutdown() else tts = engine
  }
}
