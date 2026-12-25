package chat.agentes.pushfaces

import android.app.Activity
import android.app.ActivityOptions
import android.content.Intent
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.Lifecycle
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import com.facebook.react.interfaces.fabric.ReactSurface
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.common.UIManagerType
import java.lang.ref.WeakReference

/**
 * A call answered on a locked phone (ADR 0298, "An Android phone rings by itself"): the call alone, over the lock
 * screen. The ring's sky, face and name go on where they were (`RingScene`), and the app's code draws the call under
 * them as a root of its own (`LockedCall`, src/features/calls/LockedCall.tsx). Only this activity and the ring's go
 * over the lock screen: the app's own, with every other screen, never does, so Android itself keeps it behind the lock.
 * Left by Back or Home, the call goes on in its ongoing notification.
 *
 * React Native is never told of it, as `ReactActivity` would: the app behind the lock stays in the background, where it
 * reads nothing, keeps no socket and draws none of its dialogs on this one, and it isn't closed as this one goes. What
 * React Native then stops, drawing and timers, this keeps going for itself (`goOn`).
 */
class LockedCallActivity : AppCompatActivity() {
  private val host: ReactHost? get() = (application as ReactApplication).reactHost
  private var surface: ReactSurface? = null
  private var task: Int? = null
  private lateinit var page: FrameLayout
  private val data by lazy { CallRings.dataOf(intent.extras) }
  private val from by lazy { CallRings.callerOf(data) }
  private val started = object : ReactInstanceEventListener {
    override fun onReactContextInitialized(context: ReactContext) = goOn(context)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
    val host = host
    // Android brought it back after closing the app: the call was left with it.
    if (savedInstanceState != null || host == null) return finishAndRemoveTask()
    @Suppress("DEPRECATION")
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O_MR1) window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
    edgeToEdge()
    current = WeakReference(this)
    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          moveTaskToBack(true)
        }
      },
    )
    host.addReactInstanceEventListener(started)
    page = FrameLayout(this)
    val said = Bundle().apply {
      putString("push", data["body"])
      putString("name", from.name)
    }
    surface = host.createSurface(this, ROOT, said).also {
      page.addView(it.view, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
      it.start()
    }
    drawCaller()
    setContentView(page)
  }

  /** The ring's own ground, face and name, still there while the app's code starts, which then draws the call under them. */
  private fun drawCaller() {
    if (page.childCount > 1) page.removeViewAt(0)
    val scene = RingScene(this, from, RingColors(CallRings.night(this)), answered = true)
    scene.onWords = { top ->
      val room = surface?.view?.layoutParams as? FrameLayout.LayoutParams
      if (room != null && room.topMargin != top) {
        room.topMargin = top
        page.post { page.requestLayout() }
      }
    }
    page.addView(scene, 0, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    if (surface == null) return
    edgeToEdge()
    drawCaller()
  }

  override fun onResume() {
    super.onResume()
    CallRings.cover(this, true)
    host?.currentReactContext?.let(::goOn)
  }

  override fun onPause() {
    CallRings.cover(this, false)
    host?.currentReactContext?.let { if (it.lifecycleState != LifecycleState.RESUMED) drawingOf(it)?.onHostPause() }
    super.onPause()
  }

  override fun onDestroy() {
    host?.removeReactInstanceEventListener(started)
    surface?.stop()
    host?.currentReactContext?.let { context -> task?.let { HeadlessJsTaskContext.getInstance(context).finishTask(it) } }
    super.onDestroy()
  }

  /** Timers run while a task of the app's code does (`LockedCall` in lock-screen.ts), and what is drawn while in view. */
  private fun goOn(context: ReactContext) {
    if (surface == null) return
    if (task == null) {
      task = HeadlessJsTaskContext.getInstance(context)
        .startTask(HeadlessJsTaskConfig(ROOT, Arguments.createMap(), 0, true))
    }
    if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) drawingOf(context)?.onHostResume()
  }

  /** What puts the app's views on screen, frame by frame. */
  private fun drawingOf(context: ReactContext) =
    UIManagerHelper.getUIManager(context, UIManagerType.FABRIC) as? LifecycleEventListener

  companion object {
    private const val ROOT = "LockedCall"
    private var current = WeakReference<LockedCallActivity>(null)

    internal fun open(from: Activity, data: Map<String, String>) {
      from.startActivity(
        Intent(from, LockedCallActivity::class.java)
          .putExtras(CallRings.bundleOf(data))
          // One call at a time: another one answered takes this one's place, on a root of its own.
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
        // The same place goes on: nothing slides or fades.
        ActivityOptions.makeCustomAnimation(from, 0, 0).toBundle(),
      )
    }

    /** The call is over: the lock screen comes back. */
    internal fun leave() = on { finishAndRemoveTask() }

    /** The app, on this call, once the person unlocks the phone. */
    internal fun unlock() = on { CallRings.openUnlocked(this, data) }

    private fun on(act: LockedCallActivity.() -> Unit) {
      val activity = current.get() ?: return
      activity.runOnUiThread { activity.act() }
    }
  }
}
