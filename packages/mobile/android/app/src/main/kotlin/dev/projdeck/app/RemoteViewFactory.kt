package dev.projdeck.app

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugin.common.StandardMessageCodec
import io.flutter.plugin.platform.PlatformView
import io.flutter.plugin.platform.PlatformViewFactory
import org.json.JSONObject
import java.io.OutputStream

/**
 * 「远程协助」页上半屏的远程画面：WebView 加载部署在 remote-ops 服务器上的网页客户端
 *（RustDesk 浏览器客户端，走自建 hbbs/hbbr 的 WebSocket 中继）。
 *
 * 页面加载完后自动把无人值守密码填进去并点「连接」，不用手输。
 * 只允许 https，并且不允许跳转到别的域名；无人值守密码只存在于这个 WebView 的内存里。
 *
 * 每个视图有自己的方法通道 projdeck/remoteview/<viewId>：
 *   reload  重新加载并重新登录
 *   eval    在页面里执行一段脚本并返回结果（Flutter 用它读连接状态）
 */
class RemoteViewFactory(private val messenger: BinaryMessenger) : PlatformViewFactory(StandardMessageCodec.INSTANCE) {
    override fun create(context: Context, viewId: Int, args: Any?): PlatformView = RemoteView(context, viewId, args as? Map<*, *>)

    private inner class RemoteView(context: Context, viewId: Int, params: Map<*, *>?) : PlatformView {
        private val root = FrameLayout(context)
        private var web: WebView? = null
        private val url = params?.get("url") as? String
        private val password = params?.get("password") as? String ?: ""
        private val channel = MethodChannel(messenger, "projdeck/remoteview/$viewId")

        init {
            val uri = url?.let { runCatching { Uri.parse(it) }.getOrNull() }
            if (uri == null || uri.scheme != "https" || uri.host.isNullOrBlank()) {
                errorView("远程画面地址无效")
            } else {
                try {
                    start(context, uri)
                } catch (_: Exception) {
                    errorView("无法打开远程画面，请检查系统 WebView")
                }
            }
            channel.setMethodCallHandler { call, result ->
                val browser = web
                when {
                    browser == null -> result.error("remoteview", "远程画面没有在运行", null)
                    call.method == "reload" -> {
                        browser.reload()
                        result.success(null)
                    }
                    call.method == "eval" -> {
                        val js = call.argument<String>("js")
                        if (js == null) result.error("remoteview", "缺少脚本", null)
                        else browser.evaluateJavascript(js) { result.success(it) }
                    }
                    else -> result.notImplemented()
                }
            }
        }

        @SuppressLint("SetJavaScriptEnabled")
        private fun start(context: Context, uri: Uri) {
            val host = uri.host!!
            val browser = WebView(context)
            web = browser
            browser.setBackgroundColor(Color.BLACK)
            browser.settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                mediaPlaybackRequiresUserGesture = false
                setSupportZoom(false)
                // 网页客户端自己处理缩放和手势
                builtInZoomControls = false
                allowFileAccess = false
                allowContentAccess = false
            }
            browser.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val u = request.url
                    // 只留在这个站点内；别的一律不跳转
                    return !(u.scheme == "https" && u.host == host)
                }

                override fun onPageStarted(view: WebView, pageUrl: String?, favicon: Bitmap?) {
                    // 脚本自己会重试等待表单出现，不必等 onPageFinished（WASM/脚本加载很慢）
                    view.evaluateJavascript(autofill(password), null)
                }

                // 页面开始加载时注入的脚本有可能落在旧文档里被丢掉；脚本带去重标记，这里再注入一次是安全的
                override fun onPageFinished(view: WebView, pageUrl: String?) {
                    view.evaluateJavascript(autofill(password), null)
                }
            }
            // 网页录屏的 blob 下载在 WebView 里无效：提供一个原生保存桥，写进「下载/远程协助」。
            // 只加载本站点（上面的 shouldOverrideUrlLoading 限制了跳转），桥只暴露给这个页面。
            browser.addJavascriptInterface(SaveBridge(context), "RemoteAssistNative")
            root.addView(browser, FrameLayout.LayoutParams(-1, -1))
            browser.loadUrl(uri.toString())
        }

        /** 等登录表单出现 → 填密码 → 点连接；最多等 30 秒。 */
        private fun autofill(pw: String): String = """
            (function (pw) {
              if (window.__raAutofill) return;
              window.__raAutofill = true;
              // 半屏里高度很宝贵：隐藏网页客户端自带的顶栏（状态、断开、只看这些 App 里都有了）；
              // 隐藏的按钮仍能被脚本点击，「只看」开关靠它。
              // 页面刚开始加载时 head/documentElement 可能还不存在，所以放在重试循环里做。
              function addCss() {
                if (document.getElementById('__ra_css')) return;
                var host = document.head || document.documentElement;
                if (!host) return;
                var css = document.createElement('style');
                css.id = '__ra_css';
                css.textContent = '#rd-toolbar, .rd-brand { display: none !important; }';
                host.appendChild(css);
              }
              var tries = 0;
              (function go() {
                addCss();
                var p = document.querySelector('#rd-password'), b = document.querySelector('#rd-connect');
                if (p && b && p.offsetParent !== null) {
                  var set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                  set.call(p, pw);
                  p.dispatchEvent(new Event('input', { bubbles: true }));
                  p.dispatchEvent(new Event('change', { bubbles: true }));
                  b.click();
                  return;
                }
                if (++tries < 120) setTimeout(go, 250);
              })();
            })(${JSONObject.quote(pw)});
        """.trimIndent()

        private fun errorView(message: String) {
            root.removeAllViews()
            root.addView(TextView(root.context).apply {
                text = message
                setTextColor(Color.WHITE)
                gravity = android.view.Gravity.CENTER
            }, FrameLayout.LayoutParams(-1, -1))
        }

        override fun getView(): View = root

        override fun dispose() {
            channel.setMethodCallHandler(null)
            val browser = web ?: return
            web = null
            root.removeAllViews()
            browser.stopLoading()
            browser.destroy()
        }
    }
}

/**
 * 网页录屏的保存桥：网页把录屏分块（base64）交过来，写进 MediaStore 的 Download/远程协助。
 * 接口只收基本类型。这些方法在 WebView 的 JavaBridge 线程上被调用，界面提示要切到主线程。
 */
private class SaveBridge(private val context: Context) {
    private var out: OutputStream? = null
    private var pending: Uri? = null
    private var shownName = ""
    private val main = Handler(Looper.getMainLooper())

    private fun toast(text: String) = main.post { Toast.makeText(context, text, Toast.LENGTH_LONG).show() }

    @JavascriptInterface
    fun begin(name: String, mime: String): Boolean {
        abort() // 上一次没结束的先清掉
        // 文件名只放行安全字符，避免路径穿越
        val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_").take(120).ifBlank { "recording.webm" }
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, safe)
            put(MediaStore.Downloads.MIME_TYPE, mime.ifBlank { "application/octet-stream" })
            put(MediaStore.Downloads.RELATIVE_PATH, "Download/远程协助")
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        return try {
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return false
            out = resolver.openOutputStream(uri)
            pending = uri
            shownName = safe
            out != null
        } catch (_: Exception) {
            abort()
            false
        }
    }

    @JavascriptInterface
    fun chunk(base64: String): Boolean = try {
        out?.write(Base64.decode(base64, Base64.DEFAULT)) != null
    } catch (_: Exception) {
        false
    }

    @JavascriptInterface
    fun end(): String {
        val uri = pending ?: return ""
        return try {
            out?.close()
            out = null
            val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
            context.contentResolver.update(uri, done, null, null)
            pending = null
            val where = "下载/远程协助/$shownName"
            toast("录屏已保存：$where")
            where
        } catch (_: Exception) {
            abort()
            ""
        }
    }

    @JavascriptInterface
    fun abort() {
        try {
            out?.close()
        } catch (_: Exception) {
        }
        out = null
        pending?.let { runCatching { context.contentResolver.delete(it, null, null) } }
        pending = null
    }
}
