package com.mengstab.glossreader

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Self-update from GitHub Releases: download the APK the app picked, then
 * hand it to Android's installer. Android asks once to allow installs from
 * Gloss, and you confirm every install. (Same approach as timlo.)
 *
 * The download gives up on a connection that goes quiet instead of waiting
 * forever, tries again a few times, and carries on from where it stopped,
 * so a weak mobile connection doesn't leave it stuck on "Downloading".
 */
object Updater {
  private const val CONNECT_TIMEOUT_MS = 20_000
  /** A connection that sends nothing for this long is dropped and retried. */
  private const val READ_TIMEOUT_MS = 30_000
  private const val ATTEMPTS = 4

  /** idle | downloading | permission | installing | failed */
  @Volatile var phase = "idle"
    private set
  @Volatile var percent = 0
    private set
  @Volatile var done = 0L
    private set
  @Volatile var total = 0L
    private set
  @Volatile var error = ""
    private set

  private var downloadedFrom: String? = null
  /** Bumped by every start, so an old download thread stops writing state. */
  @Volatile private var run = 0

  private fun dir(ctx: Context) = File(ctx.cacheDir, "updates").apply { mkdirs() }
  private fun apk(ctx: Context) = File(dir(ctx), "gloss-update.apk")

  fun start(ctx: Context, url: String) {
    if (phase == "downloading") return
    val file = apk(ctx)
    // Back from the "allow installs" screen: no need to download again.
    if (downloadedFrom == url && file.exists()) {
      install(ctx, file)
      return
    }
    val id = ++run
    phase = "downloading"
    percent = 0
    done = 0
    total = 0
    error = ""
    thread(name = "gloss-update") {
      try {
        download(id, url, file)
        if (id != run) return@thread
        downloadedFrom = url
        install(ctx, file)
      } catch (e: Exception) {
        Log.e("Gloss", "update failed", e)
        if (id != run) return@thread
        error = e.message ?: e.toString()
        phase = "failed"
      }
    }
  }

  private fun download(id: Int, url: String, out: File) {
    // The partial file belongs to one address; a newer version starts afresh.
    val tmp = File(out.path + ".part")
    val tag = File(out.path + ".from")
    if (!tag.exists() || tag.readText() != url) {
      tmp.delete()
      tag.writeText(url)
    }
    var last: IOException? = null
    for (attempt in 1..ATTEMPTS) {
      if (id != run) return
      try {
        fetch(id, url, tmp)
        if (id != run) return
        out.delete()
        if (!tmp.renameTo(out)) throw IOException("couldn't save the update")
        tag.delete()
        percent = 100
        return
      } catch (e: IOException) {
        Log.w("Gloss", "update download attempt $attempt failed", e)
        last = e
        if (attempt < ATTEMPTS) Thread.sleep(2_000L * attempt)
      }
    }
    throw IOException(
      "the download kept stopping (${last?.message ?: "no answer"}). Check the connection and try again.",
      last,
    )
  }

  /** Downloads into `tmp`, carrying on after what's already there. */
  private fun fetch(id: Int, url: String, tmp: File) {
    val have = if (tmp.exists()) tmp.length() else 0L
    val conn = open(url, have)
    try {
      val code = conn.responseCode
      // 416: the partial file is already whole, or doesn't fit this file.
      if (code == 416) {
        tmp.delete()
        throw IOException("the saved part didn't match, starting again")
      }
      val resumed = code == HttpURLConnection.HTTP_PARTIAL && have > 0
      if (code != HttpURLConnection.HTTP_OK && !resumed) throw IOException("HTTP $code")
      val length = conn.contentLengthLong
      val start = if (resumed) have else 0L
      total = if (length > 0) start + length else 0L
      done = start
      FileOutputStream(tmp, resumed).use { output ->
        conn.inputStream.use { input ->
          val buf = ByteArray(64 * 1024)
          while (true) {
            if (id != run) return
            val n = input.read(buf)
            if (n < 0) break
            output.write(buf, 0, n)
            done += n
            if (total > 0) percent = (done * 100 / total).toInt().coerceAtMost(99)
          }
        }
      }
      if (total > 0 && done < total) throw IOException("the connection closed early")
    } finally {
      conn.disconnect()
    }
  }

  /** Opens `url`, following GitHub's redirect to its file host by hand. */
  private fun open(url: String, from: Long): HttpURLConnection {
    var target = URL(url)
    repeat(6) {
      val conn = (target.openConnection() as HttpURLConnection).apply {
        connectTimeout = CONNECT_TIMEOUT_MS
        readTimeout = READ_TIMEOUT_MS
        instanceFollowRedirects = false
        setRequestProperty("Accept", "application/octet-stream")
        setRequestProperty("Accept-Encoding", "identity")
        if (from > 0) setRequestProperty("Range", "bytes=$from-")
      }
      val code = conn.responseCode
      if (code !in 300..399) return conn
      val next = conn.getHeaderField("Location")
      conn.disconnect()
      if (next == null) throw IOException("HTTP $code with nowhere to go")
      target = URL(target, next)
      if (target.protocol != "https") throw IOException("refused a download that isn't https")
    }
    throw IOException("too many redirects")
  }

  private fun install(ctx: Context, file: File) {
    if (Build.VERSION.SDK_INT >= 26 && !ctx.packageManager.canRequestPackageInstalls()) {
      phase = "permission"
      ctx.startActivity(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
      return
    }
    val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
    ctx.startActivity(
      Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    )
    phase = "installing"
  }

  /** `phase|percent|done|total|error` for the app. */
  fun state(): String = "$phase|$percent|$done|$total|$error"
}
