package dev.projdeck.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.webkit.ValueCallback
import android.widget.Toast

/**
 * 内嵌 WebView（DeepSeek 原版页面、Ghostty 终端页）里 `<input type=file>` 的系统选择器。
 * 同一时间只有一个待返回的选择；选择器结果从 MainActivity.onActivityResult 转回来。
 * owner 是发起选择的视图：视图销毁时取消它自己的选择（回调 null，网页才能再次打开选择器）。
 */
class WebFileChooser(private val activity: Activity, private val requestCode: Int) {
    private var pendingOwner: Any? = null
    private var pending: ValueCallback<Array<Uri>>? = null

    fun choose(owner: Any, callback: ValueCallback<Array<Uri>>, picker: Intent) {
        pending?.onReceiveValue(null)
        pendingOwner = owner
        pending = callback
        try {
            activity.startActivityForResult(picker, requestCode)
        } catch (_: Exception) {
            cancel(owner)
            Toast.makeText(activity, "无法打开系统文件选择器", Toast.LENGTH_SHORT).show()
        }
    }

    fun cancel(owner: Any) {
        if (pendingOwner !== owner) return
        val callback = pending
        pending = null
        pendingOwner = null
        callback?.onReceiveValue(null)
    }

    fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
        if (requestCode != this.requestCode) return false
        val callback = pending
        pending = null
        pendingOwner = null
        callback?.onReceiveValue(HarnessWebActivity.selectedFiles(resultCode, data))
        return true
    }
}
