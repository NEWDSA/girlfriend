package com.dafeiyu.pet;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.app.AppOpsManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStats;
import android.app.usage.UsageStatsManager;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.media.AudioManager;
import android.media.MediaRecorder;
import android.net.Uri;
import android.util.Log;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Environment;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.AlarmClock;
import android.provider.MediaStore;
import android.provider.Settings;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

public class WanwanNative {
    private final Context ctx;
    private final FloatingPetService svc;

    // 内部浏览器状态：WebBrowserActivity 在 onResume/onPause 时维护，主界面 AI 层可查询
    public static volatile String sBrowserUrl = null;
    public static volatile String sBrowserTitle = null;

    public WanwanNative(Context ctx, FloatingPetService svc) {
        this.ctx = ctx.getApplicationContext();
        this.svc = svc;
    }

    /** 查询内部浏览器当前状态（null 表示浏览器没开/已关）。主界面 AI 层调用。 */
    @JavascriptInterface
    public String browserState() {
        try {
            String url = sBrowserUrl;
            if (url == null || url.isEmpty()) return "null";
            String title = sBrowserTitle == null ? "" : sBrowserTitle;
            return "{\"ok\":true,\"url\":" + quote(url) + ",\"title\":" + quote(title) + "}";
        } catch (Throwable t) { return "null"; }
    }

    private static String quote(String s) {
        if (s == null) return "\"\"";
        return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }

    // ---------- 原有能力 ----------
    @JavascriptInterface
    public String speak(String text) { return Tts.speak(text); }

    /** 动态切换状态栏/导航栏图标明暗（edge-to-edge 透明系统栏配合天气/昼夜场景用）。
     *  style="dark" → 深色图标（浅色背景，如白天）
     *  style="light" → 白色图标（深色背景，如夜晚/雨天） */
    @JavascriptInterface
    public void setSystemBarIconStyle(String style) {
        MainActivity.setSystemBarAppearance("dark".equals(style));
    }

    /** 电脑实时画面的 CSS 全屏开关；只控制系统栏可见性，不停止远控会话。 */
    @JavascriptInterface
    public void setRemoteFullscreen(boolean on, boolean landscape) {
        MainActivity.setRemoteFullscreen(on, landscape);
    }

    /** 状态栏高度（dp，WebView 里 1 CSS px = 1 dp）。前端顶部悬浮 UI 用它避开状态栏触摸区域。 */
    @JavascriptInterface
    public int statusBarHeightDp() {
        try {
            float density = ctx.getResources().getDisplayMetrics().density;
            if (density <= 0) return 0;
            return Math.round(MainActivity.statusBarInsetPx() / density);
        } catch (Throwable e) {
            return 0;
        }
    }

    /**
     * 全屏 HTML 游戏（尤其包含输入框）关闭后，部分 MIUI WebView 不会主动重建
     * InputConnection：页面里 textarea 能 focusin，但系统 mServedInputConnection=null，
     * 软键盘不弹、物理输入也进不去。让 MainActivity 在主线程上清焦点并 restartInput。
     */
    @JavascriptInterface
    public void restoreWebInput() {
        MainActivity.restoreWebInputConnection();
    }

    // ---------- 通话时保持安静 ----------
    /** 通话进行中且开关打开：除通话语音外，本应用其它播报一律静音。 */
    public static boolean mutedForCall(Context ctx) {
        if (!CallActivity.active()) return false;
        return ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).getBoolean("quiet_call", true);
    }

    @JavascriptInterface
    public String setQuietInCall(boolean on) {
        try {
            ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit().putBoolean("quiet_call", on).apply();
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String getQuietInCall() {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("on", ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).getBoolean("quiet_call", true));
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // ---------- 通话录音与文字记录 ----------
    @JavascriptInterface
    public String callRecordPref() {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("on", ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE)
                    .getBoolean("call_record", true));
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String setCallRecordPref(boolean on) {
        try {
            ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit()
                    .putBoolean("call_record", on).apply();
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String callRecordOp(String op, String id, String arg) {
        try {
            String action = op == null ? "" : op;
            switch (action) {
                case "list": return CallRecordings.listJson(ctx);
                case "get": return CallRecordings.getJson(ctx, id);
                case "delete": return CallRecordings.delete(ctx, id);
                case "shareText": return CallRecordings.share(ctx, id, "text");
                case "shareAudio": return CallRecordings.share(ctx, id, "audio");
                case "play": return CallRecordings.play(ctx, id);
                case "stop": return CallRecordings.stop();
                default: return err("unknown-op");
            }
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // ---------- 系统电话 / SIM 实验性代接 ----------
    @JavascriptInterface
    public String phoneSystemStatus() {
        try {
            JSONObject o = SimPhoneController.status(ctx);
            o.put("ok", true);
            o.put("telecomSupported", Build.VERSION.SDK_INT >= 26);
            o.put("telecomOn", ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE)
                    .getBoolean("telecom_integration", false));
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public void requestPhonePermissions() {
        try {
            if (MainActivity.current != null) MainActivity.current.requestPhoneFeatures();
            else start(new Intent(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception ignored) {}
    }

    @JavascriptInterface
    public String setSimAutoAnswer(boolean on) {
        try {
            SimPhoneController.setEnabled(ctx, on);
            return phoneSystemStatus();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String setTelecomIntegration(boolean on) {
        try {
            ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit()
                    .putBoolean("telecom_integration", on).apply();
            if (on && Build.VERSION.SDK_INT >= 26) WanwanConnectionService.register(ctx);
            if (!on && Build.VERSION.SDK_INT >= 26) WanwanConnectionService.end();
            return phoneSystemStatus();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public void stopSpeak() { Tts.stop(); }

    @JavascriptInterface
    public void notify(String title, String body) { Notifier.show(ctx, title, body); }

    // Web 侧每天预置的提醒文案（{"morning":"...","lunch":"..."}），熄屏通知优先用它
    @JavascriptInterface
    public void setReminderLines(String json) {
        try {
            JSONObject o = new JSONObject(json);
            SharedPreferences.Editor ed = ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit();
            JSONArray keys = o.names();
            if (keys != null) {
                for (int i = 0; i < keys.length(); i++) {
                    String k = keys.getString(i);
                    ed.putString("rem_line_" + k, o.getString(k));
                }
            }
            ed.apply();
        } catch (Exception ignored) {}
    }

    // Web 侧推送的完整提醒列表（{"on":bool,"list":[...]}）：存下并立即重排闹钟
    @JavascriptInterface
    public String setReminders(String json) {
        try {
            ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit()
                    .putString("rem_list", json).apply();
            ReminderScheduler.scheduleNext(ctx);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String notificationStatus() {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("granted", androidx.core.app.NotificationManagerCompat.from(ctx).areNotificationsEnabled());
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public void setOverlayAlpha(double v) {
        float a = (float) Math.max(0.3, Math.min(1.0, v));
        ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit().putFloat("ov_alpha", a).apply();
        FloatingPetService s = FloatingPetService.self();
        if (s != null) s.setOverlayAlpha(a);
    }

    @JavascriptInterface
    public void setOverlayLocked(boolean on) {
        ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit().putBoolean("ov_locked", on).apply();
        FloatingPetService s = FloatingPetService.self();
        if (s != null) { s.locked = on; s.syncLockToPage(); }
    }

    @JavascriptInterface
    public void setOverlayBounds(double x, double y, double w, double h) {
        FloatingPetService s = FloatingPetService.self();
        if (s != null) s.setOverlayBounds(x, y, w, h);
    }

    @JavascriptInterface
    public void setOverlayScale(double v) {
        FloatingPetService s = FloatingPetService.self();
        if (s != null) s.setOverlayScale(v);
    }

    @JavascriptInterface
    public double getOverlayScale() {
        FloatingPetService s = FloatingPetService.self();
        return s == null ? 1 : s.getOverlayScale();
    }

    // 拖缩放手柄期间让原生窗口拖动旁路，避免手势被当成移动窗口
    @JavascriptInterface
    public void setResizeGesture(boolean on) {
        FloatingPetService s = FloatingPetService.self();
        if (s != null) s.resizeGesture = on;
    }

    // 拖 3D 模型期间同样让原生窗口拖动旁路，模型移动完全交给页面处理
    @JavascriptInterface
    public void setPetDragging(boolean on) {
        FloatingPetService s = FloatingPetService.self();
        if (s != null) s.petDragging = on;
    }

    @JavascriptInterface
    public String getOverlayOrigin() {
        FloatingPetService s = FloatingPetService.self();
        return s == null ? "0,0" : s.getOverlayOriginStr();
    }

    @JavascriptInterface
    public void setOverlayOrigin(double x, double y) {
        FloatingPetService s = FloatingPetService.self();
        if (s != null) s.setOverlayOrigin(x, y);
    }

    @JavascriptInterface
    public String openNotificationSettings() {
        try {
            Intent i;
            if (Build.VERSION.SDK_INT >= 26) {
                i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                i.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            } else {
                i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()));
            }
            start(i);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public void setFocusable(boolean on) { if (svc != null) svc.setFocusable(on); }

    // 浮窗 WebView 里没有 Capacitor bridge，关闭悬浮层必须走这个原生桥
    @JavascriptInterface
    public void stopOverlay() {
        // 悬浮窗自己的“关闭悬浮层”只关宠物，不影响提醒/使用时长守护。
        FloatingPetService.setOverlayEnabled(ctx, false);
        FloatingPetService s = FloatingPetService.self();
        if (s != null) s.setOverlayVisible(false);
        FloatingPetService.stopIfNoUsageGuard(ctx);
    }

    @JavascriptInterface
    public void openApp() {
        Intent i = new Intent(ctx, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        ctx.startActivity(i);
    }

    @JavascriptInterface
    public void hidePet() { if (svc != null) svc.setOverlayVisible(false); }

    // 跳主 App 聊天用：只临时隐藏，不改“用户已开启悬浮桌宠”的持久状态。
    // 主界面 onPause 时仍按 ov_enabled 决定是否恢复。
    @JavascriptInterface
    public void hidePetTemp() {
        FloatingPetService s = FloatingPetService.self();
        if (s != null) s.setOverlayVisible(false);
    }

    // ---------- 主屏钉选 ----------
    @JavascriptInterface
    public String pinToHome() {
        try {
            if (Build.VERSION.SDK_INT < 26) return err("needs-android-8");
            android.content.pm.ShortcutManager sm = (android.content.pm.ShortcutManager)
                    ctx.getSystemService(Context.SHORTCUT_SERVICE);
            Intent i = new Intent(ctx, MainActivity.class);
            i.setAction(Intent.ACTION_MAIN);
            i.addCategory(Intent.CATEGORY_LAUNCHER);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            android.content.pm.ShortcutInfo si = new android.content.pm.ShortcutInfo.Builder(ctx, "wanwan-pin-home")
                    .setShortLabel("大肥鱼")
                    .setIcon(android.graphics.drawable.Icon.createWithResource(ctx, R.mipmap.ic_launcher))
                    .setIntent(i)
                    .build();
            boolean shown = sm.requestPinShortcut(si, null);
            JSONObject o = new JSONObject();
            o.put("ok", shown);
            if (!shown) o.put("error", "dialog-not-shown");
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // ---------- 端侧神经 TTS ----------
    @JavascriptInterface
    public String ttsVoices() { return Tts.voicesJson(); }

    @JavascriptInterface
    public String ttsSetVoice(String name) { return Tts.setVoice(name); }

    // ---------- 离线语音（sherpa-onnx） ----------
    @JavascriptInterface
    public String nativeVoiceStatus() {
        try {
            SherpaTts.init(ctx);
            JSONObject o = new JSONObject(ModelManager.statusJson());
            o.put("sid", SherpaTts.defaultSid());
            o.put("ttsEngine", SherpaTts.ready() ? "matcha" : "none");
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String startModelDownload(String group, String mirror) {
        try {
            SherpaTts.init(ctx);
            ModelManager.startDownload(group, mirror);
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("downloading", true);
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String cancelModelDownload() {
        ModelManager.cancel();
        return ok();
    }

    @JavascriptInterface
    public String setTtsSid(int sid) {
        try {
            SherpaTts.init(ctx);
            SherpaTts.setSid(sid);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // 异步合成，结果推 window.__wanwanTtsDone
    @JavascriptInterface
    public String synthesize(String id, String text) {
        try {
            SherpaTts.init(ctx);
            if (!SherpaTts.ready()) return err("model-not-ready");
            SherpaTts.synthesize(id, text, o -> pushToJs("window.__wanwanTtsDone && window.__wanwanTtsDone(" + o + ")"));
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String playWav(String id, String path) {
        try {
            VoicePlayer.play(ctx, id, path, (vid, finished) ->
                    pushToJs("window.__wanwanWavDone && window.__wanwanWavDone(" + JSONObject.quote(vid) + "," + finished + ")"));
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public void stopWav() { VoicePlayer.stop(); }

    // ---------- 按住说话（聊天输入条语音输入） ----------
    @JavascriptInterface
    public String voiceInputStatus() {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("ready", ModelManager.groupReady("asr"));
            o.put("recording", VoiceInput.active());
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    /**
     * 预热 ASR 模型：后台线程加载一次 SherpaAsr 并立即释放，
     * 让 Android page cache 把 ~190MB 模型文件缓存住，
     * 真正按住说话时 asr.start() 就不需要从磁盘慢读了。
     * 前端进入聊天页时调用，异步不阻塞。
     */
    private static volatile boolean asrWarmed = false;
    @JavascriptInterface
    public void warmupAsr() {
        if (!ModelManager.groupReady("asr") || asrWarmed) return;
        new Thread(() -> {
            try {
                // 只加载 recognizer 到 page cache，不创建/释放识别 stream，避免与正式说话抢状态
                SherpaAsr.initOnce(ctx);
                asrWarmed = true;
                Log.i("WanwanNative", "ASR warmup done (page cache hot)");
            } catch (Throwable t) { Log.w("WanwanNative", "ASR warmup failed", t); }
        }, "wwp-asr-warmup").start();
    }

    @JavascriptInterface
    public String startVoiceInput() {
        try {
            if (CallActivity.active()) return err("in-call");
            if (!ModelManager.groupReady("asr")) return err("model-not-ready");
            if (androidx.core.content.ContextCompat.checkSelfPermission(ctx, android.Manifest.permission.RECORD_AUDIO)
                    != PackageManager.PERMISSION_GRANTED) {
                return err("need-record-audio-permission");
            }
            Tts.stop();
            VoicePlayer.stop();
            VoiceInput.start(ctx, text -> pushToJs("window.__wanwanVoicePartial && window.__wanwanVoicePartial(" + JSONObject.quote(text) + ")"));
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String stopVoiceInput() {
        try {
            String text = VoiceInput.stop();
            pushToJs("window.__wanwanVoiceResult && window.__wanwanVoiceResult(" + JSONObject.quote(text) + ")");
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public void cancelVoiceInput() { VoiceInput.cancel(); }

    // ---------- 双向通话 ----------
    @JavascriptInterface
    public String startCall(String configJson) {
        try {
            SherpaTts.init(ctx);
            JSONObject cfg = new JSONObject(configJson == null ? "{}" : configJson);
            if (cfg.optString("base").isEmpty()
                    || (cfg.optString("key").isEmpty() && !cfg.optBoolean("local", false))) return err("no-llm-config");
            if (!ModelManager.groupReady("asr") || !ModelManager.groupReady("tts")) return err("model-not-ready");
            if (androidx.core.content.ContextCompat.checkSelfPermission(ctx, android.Manifest.permission.RECORD_AUDIO)
                    != PackageManager.PERMISSION_GRANTED) {
                return err("need-record-audio-permission");
            }
            Intent i = new Intent(ctx, CallActivity.class);
            i.putExtra("call_cfg", cfg.toString());
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String callStatus() {
        try { return CallActivity.statusJson(); } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // 主动引擎：她在后台/锁屏时"打来"电话（FullScreenIntent）
    @JavascriptInterface
    public String incomingCall(String configJson) {
        try {
            SherpaTts.init(ctx);
            Notifier.incomingCall(ctx, configJson == null ? "{}" : configJson);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // ---------- 通知带媒体 ----------
    @JavascriptInterface
    public String notifyPicture(String title, String body, String path) {
        try {
            Notifier.showPicture(ctx, title, body, path);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String notifyVoice(String title, String body, String path, int durationMs) {
        try {
            Notifier.showVoice(ctx, title, body, path, durationMs);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // 3D 自拍：Web 端 canvas toDataURL → 原生存文件（FileProvider 才能共享给通知）
    @JavascriptInterface
    public String savePhoto(String dataUrl) {
        try {
            String b64 = dataUrl;
            int comma = dataUrl.indexOf(',');
            if (dataUrl.startsWith("data:") && comma > 0) b64 = dataUrl.substring(comma + 1);
            byte[] raw = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
            File dir = new File(ctx.getCacheDir(), "photos");
            if (!dir.exists()) dir.mkdirs();
            File f = new File(dir, "selfie_" + System.currentTimeMillis() + ".jpg");
            java.io.FileOutputStream fo = new java.io.FileOutputStream(f);
            fo.write(raw);
            fo.flush();
            fo.close();
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("path", f.getAbsolutePath());
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // 保存文本到手机本地 Downloads 目录（大肥鱼生成的文件，点击 att-chip 时触发）
    @JavascriptInterface
    public String saveTextFile(String filename, String text) {
        try {
            if (filename == null || filename.isEmpty()) filename = "wanwan_" + System.currentTimeMillis() + ".txt";
            if (text == null) text = "";
            JSONObject o = new JSONObject();
            if (Build.VERSION.SDK_INT >= 29) {
                // Android 10+: MediaStore 写入 Downloads，不需要外部存储权限
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
                values.put(MediaStore.Downloads.MIME_TYPE, "text/plain");
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return err("insert-failed");
                try (OutputStream os = ctx.getContentResolver().openOutputStream(uri)) {
                    if (os != null) os.write(text.getBytes("UTF-8"));
                }
                o.put("ok", true);
                o.put("path", Environment.DIRECTORY_DOWNLOADS + "/" + filename);
            } else {
                // Android 9-: App 专属外部 Downloads（不需要外部存储权限）
                File dir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (dir == null) dir = new File(ctx.getFilesDir(), "Downloads");
                if (!dir.exists()) dir.mkdirs();
                File f = new File(dir, filename);
                try (FileOutputStream fo = new FileOutputStream(f)) {
                    fo.write(text.getBytes("UTF-8"));
                }
                o.put("ok", true);
                o.put("path", f.getAbsolutePath());
            }
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // 保存二进制文件到手机本地 Downloads 目录（图片、音频等，base64 输入）
    @JavascriptInterface
    public String saveBinaryFile(String filename, String mimeType, String base64) {
        try {
            if (filename == null || filename.isEmpty()) filename = "wanwan_" + System.currentTimeMillis() + ".bin";
            if (mimeType == null || mimeType.isEmpty()) mimeType = "application/octet-stream";
            byte[] data = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
            JSONObject o = new JSONObject();
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
                values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return err("insert-failed");
                try (OutputStream os = ctx.getContentResolver().openOutputStream(uri)) {
                    if (os != null) os.write(data);
                }
                o.put("ok", true);
                o.put("path", Environment.DIRECTORY_DOWNLOADS + "/" + filename);
            } else {
                File dir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (dir == null) dir = new File(ctx.getFilesDir(), "Downloads");
                if (!dir.exists()) dir.mkdirs();
                File f = new File(dir, filename);
                try (FileOutputStream fo = new FileOutputStream(f)) {
                    fo.write(data);
                }
                o.put("ok", true);
                o.put("path", f.getAbsolutePath());
            }
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // ---------- 主动引擎心跳 ----------
    @JavascriptInterface
    public String setHeartbeat(boolean on) {
        try {
            ReminderScheduler.setHeartbeat(ctx, on);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // ---------- Telegram 私聊同步 ----------
    @JavascriptInterface
    public String telegramOp(String op, String argsJson) {
        try {
            String action = op == null ? "" : op;
            JSONObject args = new JSONObject(argsJson == null || argsJson.isEmpty() ? "{}" : argsJson);
            switch (action) {
                case "snapshot":
                    return TelegramService.snapshot(ctx).toString();
                case "saveToken":
                    return TelegramService.saveToken(ctx, args.optString("token", "")).toString();
                case "setEnabled":
                    return TelegramService.setEnabled(ctx, args.optBoolean("enabled", false)).toString();
                case "startPair":
                    return TelegramService.startPair(ctx).toString();
                case "test":
                    return TelegramService.testConnection(ctx,
                            args.has("token") ? args.optString("token", "") : null).toString();
                case "syncContext": {
                    JSONArray history = args.optJSONArray("history");
                    Boolean chatOpen = args.has("chatOpen") ? args.optBoolean("chatOpen", false) : null;
                    TelegramService.syncContext(ctx, history, chatOpen,
                            args.has("ai") && !args.isNull("ai") ? args.optJSONObject("ai") : null);
                    return ok();
                }
                case "setChatVisible":
                    TelegramService.setChatVisible(ctx, args.optBoolean("visible", false));
                    return ok();
                case "clearContext":
                    TelegramService.clearContext(ctx);
                    return ok();
                default:
                    return err("unknown-op");
            }
        } catch (Exception e) {
            // 不回显原始异常消息：其中可能夹带请求 URL、Token 或私聊正文。
            return err("telegram-op-failed:" + e.getClass().getSimpleName());
        }
    }

    // ---------- 系统操作 ----------
    private static String ok() { return "{\"ok\":true}"; }

    /** 把事件同时推给主界面 WebView 和悬浮窗 WebView（谁活着推谁）。 */
    public static void pushToJs(String script) {
        android.webkit.WebView mw = MainActivity.mainWebView;
        if (mw != null) {
            final String s = script;
            mw.post(() -> { try { mw.evaluateJavascript(s, null); } catch (Throwable ignored) {} });
        }
        FloatingPetService sv = FloatingPetService.self();
        if (sv != null) sv.pushJs(script);
    }

    private static String err(String msg) {
        JSONObject o = new JSONObject();
        try { o.put("ok", false); o.put("error", msg); } catch (Exception ignored) {}
        return o.toString();
    }

    private static JSONObject jsonErr(String msg) {
        JSONObject o = new JSONObject();
        try { o.put("ok", false); o.put("error", msg); } catch (Exception ignored) {}
        return o;
    }

    /**
     * 异步桥通用执行器：把阻塞操作丢到后台线程，完成后把 {requestId, result} 回推给页面。
     * 这样 JS 调 @JavascriptInterface 时能立刻返回，不会占住 WebView 渲染主线程导致页面卡住。
     */
    private void asyncLinkOp(String requestId, String callback, java.util.concurrent.Callable<JSONObject> op) {
        final String rid = requestId == null ? "" : requestId;
        final String cb = callback == null ? "" : callback;
        new Thread(() -> {
            JSONObject env = new JSONObject();
            try { env.put("requestId", rid); } catch (Exception ignored) {}
            JSONObject result;
            try {
                result = op.call();
                if (result == null) result = new JSONObject();
            } catch (Throwable t) {
                result = jsonErr("async-failed");
            }
            try { env.put("result", result); } catch (Exception ignored) {}
            pushToJs("window." + cb + " && window." + cb + "(" + env.toString() + ")");
        }, "wwp-link-async").start();
    }

    private void start(Intent i) {
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(i);
    }

    @JavascriptInterface
    public String deviceInfo() {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("device", "android");
            o.put("brand", Build.BRAND);
            o.put("model", Build.MODEL);
            o.put("android", Build.VERSION.RELEASE);
            o.put("sdk", Build.VERSION.SDK_INT);
            Intent bat = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (bat != null) {
                int level = bat.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = bat.getIntExtra(BatteryManager.EXTRA_SCALE, -1);
                if (level >= 0 && scale > 0) o.put("battery", Math.round(level * 100f / scale));
                o.put("charging", bat.getIntExtra(BatteryManager.EXTRA_STATUS, -1) == BatteryManager.BATTERY_STATUS_CHARGING);
            }
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String listApps() {
        try {
            PackageManager pm = ctx.getPackageManager();
            Intent i = new Intent(Intent.ACTION_MAIN);
            i.addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> list = pm.queryIntentActivities(i, 0);
            JSONArray arr = new JSONArray();
            Set<String> seen = new HashSet<>();
            for (ResolveInfo r : list) {
                String pkg = r.activityInfo.packageName;
                if (!seen.add(pkg)) continue;
                JSONObject o = new JSONObject();
                o.put("pkg", pkg);
                o.put("name", String.valueOf(r.loadLabel(pm)));
                arr.put(o);
                if (arr.length() >= 300) break;
            }
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("apps", arr);
            return out.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String launchApp(String pkg) {
        try {
            Intent i = ctx.getPackageManager().getLaunchIntentForPackage(pkg);
            if (i == null) return err("app-not-found:" + pkg);
            start(i);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String openUrl(String url) {
        try {
            Uri u = Uri.parse(url);
            String s = u.getScheme();
            if (s == null || !(s.equals("http") || s.equals("https"))) return err("only-http-https");
            start(new Intent(Intent.ACTION_VIEW, u));
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    /** 聊天链接与 AI 的网页打开操作：统一进入应用内浏览器；系统浏览器仅由网页工具栏手动切换。 */
    @JavascriptInterface
    public String openWebPage(String url, String title) {
        try {
            Uri u = Uri.parse(url == null ? "" : url.trim());
            String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
            if ((!scheme.equals("http") && !scheme.equals("https")) || u.getHost() == null) {
                return err("only-http-https");
            }
            Intent i = new Intent(ctx, WebBrowserActivity.class);
            i.putExtra(WebBrowserActivity.EXTRA_URL, u.toString());
            i.putExtra(WebBrowserActivity.EXTRA_TITLE, title == null ? "" : title);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // ---------- 设备互联：配对、后台长连接、双向任务 ----------
    @JavascriptInterface
    public String linkStatus() {
        return DeviceLinkService.stateJson(ctx).toString();
    }

    /** 只返回 Authorization 头，不暴露 token 本身；用于手机端访问桌面 MCP 接口。 */
    @JavascriptInterface
    public String linkAuthHeader() {
        try {
            return DeviceLinkService.authHeader(ctx);
        } catch (Throwable ignored) {
            return "";
        }
    }

    @JavascriptInterface
    public String linkPair(String host, int port, String code) {
        String h = host == null ? "" : host.trim();
        if (!h.matches("[A-Za-z0-9.\\-]{1,253}")) {
            return "{\"ok\":false,\"error\":\"bad-host\"}";
        }
        if (port < 1 || port > 65535) port = 47820;
        String c = code == null ? "" : code.trim();
        if (!c.matches("[0-9]{6}")) return "{\"ok\":false,\"error\":\"bad-code\"}";
        return DeviceLinkService.pair(ctx, h, port, c, Build.BRAND + " " + Build.MODEL).toString();
    }

    /** 免码连接第一步：向电脑取一次性挑战值。 */
    @JavascriptInterface
    public String linkTrustChallenge(String host, int port, String deviceId) {
        String h = host == null ? "" : host.trim();
        if (!h.matches("[A-Za-z0-9.\\-]{1,253}")) return "{\"ok\":false,\"error\":\"bad-host\"}";
        if (port < 1 || port > 65535) port = 47820;
        String id = deviceId == null ? "" : deviceId.trim();
        if (id.isEmpty()) return "{\"ok\":false,\"error\":\"need-device-id\"}";
        return DeviceLinkService.trustedChallenge(ctx, h, port, id).toString();
    }

    /** 免码连接第二步：本地用设备私钥签挑战，换 24 小时短时 token。 */
    @JavascriptInterface
    public String linkTrustedConnect(String host, int port, String deviceId, String nonce) {
        String h = host == null ? "" : host.trim();
        if (!h.matches("[A-Za-z0-9.\\-]{1,253}")) return "{\"ok\":false,\"error\":\"bad-host\"}";
        if (port < 1 || port > 65535) port = 47820;
        String id = deviceId == null ? "" : deviceId.trim();
        if (id.isEmpty()) return "{\"ok\":false,\"error\":\"need-device-id\"}";
        String n = nonce == null ? "" : nonce.trim();
        if (n.isEmpty()) return "{\"ok\":false,\"error\":\"need-nonce\"}";
        return DeviceLinkService.trustedConnect(ctx, h, port, id, n).toString();
    }

    /** 局域网发现：广播探测同网段的电脑，返回地址与已配对设备名，不含 token。 */
    @JavascriptInterface
    public String linkDiscover() {
        return DeviceLinkService.discover(ctx, 2200).toString();
    }

    // ---------- 异步版设备互联桥：阻塞操作放后台线程，结果回推页面，避免卡住 WebView 主线程 ----------
    /** 异步发现：结果回推 window.__wanwanDiscoverResult({requestId, result})。 */
    @JavascriptInterface
    public void linkDiscoverAsync(String requestId) {
        asyncLinkOp(requestId, "__wanwanDiscoverResult", () -> DeviceLinkService.discover(ctx, 2200));
    }

    /** 局域网发现（含 announce 监听 + /24 扫描兜底）：结果回推 window.__wanwanDiscoverWideResult。 */
    @JavascriptInterface
    public String linkDiscoverWide() {
        return DeviceLinkService.discoverWide(ctx, 3200).toString();
    }

    /** 异步版广域发现：等 announce 优先，没有再扫 /24 网段。 */
    @JavascriptInterface
    public void linkDiscoverWideAsync(String requestId) {
        asyncLinkOp(requestId, "__wanwanDiscoverWideResult", () -> DeviceLinkService.discoverWide(ctx, 3200));
    }

    /** 只做 /24 网段扫描兜底：结果回推 window.__wanwanScanResult。 */
    @JavascriptInterface
    public void linkScanAsync(String requestId) {
        asyncLinkOp(requestId, "__wanwanScanResult", () -> DeviceLinkService.scanSubnet(ctx, 2500));
    }

    /** 异步取挑战值：结果回推 window.__wanwanTrustChallengeResult({requestId, result})。 */
    @JavascriptInterface
    public void linkTrustChallengeAsync(String requestId, String host, int port, String deviceId) {
        final String h = host == null ? "" : host.trim();
        final int p = (port < 1 || port > 65535) ? 47820 : port;
        final String id = deviceId == null ? "" : deviceId.trim();
        asyncLinkOp(requestId, "__wanwanTrustChallengeResult", () -> {
            if (!h.matches("[A-Za-z0-9.\\-]{1,253}")) return jsonErr("bad-host");
            if (id.isEmpty()) return jsonErr("need-device-id");
            return DeviceLinkService.trustedChallenge(ctx, h, p, id);
        });
    }

    /** 异步签名换 token：结果回推 window.__wanwanTrustedConnectResult({requestId, result})。 */
    @JavascriptInterface
    public void linkTrustedConnectAsync(String requestId, String host, int port, String deviceId, String nonce) {
        final String h = host == null ? "" : host.trim();
        final int p = (port < 1 || port > 65535) ? 47820 : port;
        final String id = deviceId == null ? "" : deviceId.trim();
        final String n = nonce == null ? "" : nonce.trim();
        asyncLinkOp(requestId, "__wanwanTrustedConnectResult", () -> {
            if (!h.matches("[A-Za-z0-9.\\-]{1,253}")) return jsonErr("bad-host");
            if (id.isEmpty()) return jsonErr("need-device-id");
            if (n.isEmpty()) return jsonErr("need-nonce");
            return DeviceLinkService.trustedConnect(ctx, h, p, id, n);
        });
    }

    @JavascriptInterface
    public String linkSetEnabled(boolean on) {
        DeviceLinkService.setEnabled(ctx, on);
        return DeviceLinkService.stateJson(ctx).toString();
    }

    @JavascriptInterface
    public String linkUnpair() {
        try { ctx.stopService(new Intent(ctx, DeviceLinkService.class)); } catch (Throwable ignored) {}
        DeviceLinkService.unpair(ctx, true);
        return DeviceLinkService.stateJson(ctx).toString();
    }

    @JavascriptInterface
    public boolean linkSend(String requestId, String action, String argsJson) {
        return DeviceLinkService.sendTaskFromContext(ctx, requestId, action, argsJson);
    }

    @JavascriptInterface
    public boolean linkSendPcControl(String requestId, String action, String argsJson) {
        return DeviceLinkService.sendPcControlFromContext(ctx, requestId, action, argsJson);
    }

    /** WebView 只发送 pc-screen 方向的 RTC 信封；手机屏幕发布端不经过此桥。 */
    @JavascriptInterface
    public boolean linkSendRtcSignal(String json) {
        try {
            JSONObject msg = new JSONObject(json == null ? "{}" : json);
            if (!"rtc-signal".equals(msg.optString("type"))
                    || !"pc-screen".equals(msg.optString("direction"))) return false;
            return DeviceLinkService.sendRawFromContext(ctx, msg.toString());
        } catch (Exception e) {
            return false;
        }
    }

    /** 手机 WebView 通过同源 https://localhost 路径读取电脑 JPEG，绕过混合内容限制。 */
    @JavascriptInterface
    public String linkPcFrameUrl(String deviceId, String grant) {
        try {
            if (deviceId == null || !deviceId.matches("dev_[a-f0-9]{8,32}")
                    || grant == null || grant.length() < 20 || grant.length() > 200) return "";
            return "https://localhost/__ww_pc_frame?action=snapshot&device=" + Uri.encode(deviceId)
                    + "&grant=" + Uri.encode(grant) + "&t=" + System.currentTimeMillis();
        } catch (Exception e) {
            return "";
        }
    }

    @JavascriptInterface
    public String linkMedia(String action, long position) {
        return DeviceLinkService.mediaControl(ctx, action, position).toString();
    }

    @JavascriptInterface
    public String linkTakePendingOffers() {
        return DeviceLinkService.takePendingOffers();
    }

    @JavascriptInterface
    public boolean linkRaw(String json) {
        return DeviceLinkService.sendRawFromContext(ctx, json);
    }

    @JavascriptInterface
    public void linkDownload(String requestId, String url, String name, long size) {
        DeviceLinkService.downloadFile(ctx, requestId, url, name, size);
    }

    @JavascriptInterface
    public String linkOpenFile(String path, String name) {
        try {
            LinkTransfer.open(ctx, path, name);
            return ok();
        } catch (Exception e) { return err("open-failed"); }
    }

    @JavascriptInterface
    public String linkExportDownloads(String path, String name) {
        try {
            Uri uri = LinkTransfer.exportToDownloads(ctx, new File(path), name);
            JSONObject o = new JSONObject();
            o.put("ok", uri != null);
            if (uri != null) o.put("uri", uri.toString());
            return o.toString();
        } catch (Exception e) { return err("export-failed"); }
    }

    @JavascriptInterface
    public String linkTakePendingPrompt() {
        return DeviceLinkService.takePendingPrompt(ctx);
    }

    @JavascriptInterface
    public String linkMirrorActive() {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("active", MirrorService.isActive());
            return o.toString();
        } catch (Exception e) { return err("mirror-status-failed"); }
    }

    @JavascriptInterface
    public String linkMirrorStop() {
        MirrorService.stopFromLink(ctx);
        return ok();
    }

    @JavascriptInterface
    public String linkControlStatus() {
        try {
            JSONObject o = RemoteControlService.statusJson(ctx);
            o.put("ok", true);
            return o.toString();
        } catch (Exception e) { return err("control-status-failed"); }
    }

    @JavascriptInterface
    public boolean linkOpenAccessibilitySettings() {
        return openAccessibilitySettings(ctx);
    }

    static boolean openAccessibilitySettings(Context context) {
        try {
            Intent intent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            return true;
        } catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public void linkClearPrompt(String id) {
        DeviceLinkService.clearPendingPrompt(ctx, id);
    }

    // ---------- 后台运行模式 ----------
    @JavascriptInterface
    public boolean getBackgroundMode() {
        return FloatingPetService.backgroundModeEnabled(ctx);
    }

    @JavascriptInterface
    public String setBackgroundMode(boolean on) {
        try {
            FloatingPetService.setBackgroundMode(ctx, on);
            return backgroundModeStatus();
        } catch (Exception e) {
            return err(String.valueOf(e));
        }
    }

    @JavascriptInterface
    public String backgroundModeStatus() {
        try {
            JSONObject o = new JSONObject();
            boolean on = FloatingPetService.backgroundModeEnabled(ctx);
            o.put("ok", true);
            o.put("enabled", on);
            o.put("running", FloatingPetService.running);
            o.put("overlay", FloatingPetService.overlayEnabled(ctx));
            boolean ignoring = true;
            if (Build.VERSION.SDK_INT >= 23) {
                android.os.PowerManager pm = (android.os.PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                ignoring = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
            }
            o.put("batteryIgnoring", ignoring);
            return o.toString();
        } catch (Exception e) {
            return err(String.valueOf(e));
        }
    }

    @JavascriptInterface
    public boolean openBatteryOptimizationSettings() {
        try {
            return openSettings("battery-optimization").contains("\"ok\":true");
        } catch (Exception e) {
            return false;
        }
    }

    @JavascriptInterface
    public boolean bootRestoreEnabled() {
        return ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE)
                .getBoolean("boot_restore_on", true);
    }

    @JavascriptInterface
    public boolean setBootRestoreEnabled(boolean on) {
        return ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE)
                .edit().putBoolean("boot_restore_on", on).commit();
    }

    /** 国产 ROM 的“允许自启动”没有统一 API，也查询不到授权状态；只能尽量直达厂商页面。 */
    @JavascriptInterface
    public boolean openAutoStartSettings() {
        String manufacturer = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.toLowerCase(Locale.ROOT);
        String[][] components;
        if (manufacturer.contains("xiaomi") || manufacturer.contains("redmi") || manufacturer.contains("poco")) {
            components = new String[][]{
                    {"com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"},
                    {"com.miui.securitycenter", "com.miui.permcenter.permissions.PermissionsEditorActivity"},
            };
        } else if (manufacturer.contains("huawei") || manufacturer.contains("honor")) {
            components = new String[][]{
                    {"com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"},
                    {"com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"},
            };
        } else if (manufacturer.contains("oppo") || manufacturer.contains("realme") || manufacturer.contains("oneplus")) {
            components = new String[][]{
                    {"com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"},
                    {"com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"},
                    {"com.oplus.safecenter", "com.oplus.safecenter.startupapp.StartupAppListActivity"},
            };
        } else if (manufacturer.contains("vivo") || manufacturer.contains("iqoo")) {
            components = new String[][]{
                    {"com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"},
                    {"com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"},
            };
        } else if (manufacturer.contains("meizu")) {
            components = new String[][]{
                    {"com.meizu.safe", "com.meizu.safe.security.SHOW_APPSEC"},
            };
        } else if (manufacturer.contains("samsung")) {
            components = new String[][]{
                    {"com.samsung.android.lool", "com.samsung.android.sm.ui.battery.BatteryActivity"},
            };
        } else {
            components = new String[0][];
        }
        for (String[] c : components) {
            try {
                Intent intent = new Intent();
                intent.setClassName(c[0], c[1]);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                return true;
            } catch (Exception ignored) {}
        }
        // 找不到厂商专属页面时退回应用详情，让用户手动进入电池/权限设置。
        return openSettings("app-details").contains("\"ok\":true");
    }

    @JavascriptInterface
    public String openSettings(String panel) {
        String a;
        switch (panel == null ? "" : panel.toLowerCase(Locale.ROOT)) {
            case "wifi": a = Settings.ACTION_WIFI_SETTINGS; break;
            case "bluetooth": a = Settings.ACTION_BLUETOOTH_SETTINGS; break;
            case "display": a = Settings.ACTION_DISPLAY_SETTINGS; break;
            case "sound": a = Settings.ACTION_SOUND_SETTINGS; break;
            case "battery": a = Settings.ACTION_BATTERY_SAVER_SETTINGS; break;
            case "battery-optimization": a = Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS; break;
            case "app-details":
                try {
                    a = Settings.ACTION_APPLICATION_DETAILS_SETTINGS;
                    Intent detail = new Intent(a, Uri.parse("package:" + ctx.getPackageName()));
                    start(detail);
                    return ok();
                } catch (Exception ignored) { a = Settings.ACTION_APPLICATION_SETTINGS; }
                break;
            case "apps": a = Settings.ACTION_APPLICATION_SETTINGS; break;
            case "location": a = Settings.ACTION_LOCATION_SOURCE_SETTINGS; break;
            case "date": a = Settings.ACTION_DATE_SETTINGS; break;
            case "language": a = Settings.ACTION_LOCALE_SETTINGS; break;
            case "security": a = Settings.ACTION_SECURITY_SETTINGS; break;
            case "nfc": a = Settings.ACTION_NFC_SETTINGS; break;
            case "airplane": a = Settings.ACTION_WIRELESS_SETTINGS; break;
            case "storage": a = Settings.ACTION_INTERNAL_STORAGE_SETTINGS; break;
            case "write-settings": a = Settings.ACTION_MANAGE_WRITE_SETTINGS; break;
            case "usage": a = Settings.ACTION_USAGE_ACCESS_SETTINGS; break;
            case "accessibility": a = Settings.ACTION_ACCESSIBILITY_SETTINGS; break;
            case "manage-default-dialer":
                // 自管理通话不需要默认拨号角色；这里仅给用户查看系统电话应用设置。
                try {
                    Intent dialerSetting = new Intent("android.telecom.action.CHANGE_DEFAULT_DIALER");
                    start(dialerSetting);
                    return ok();
                } catch (Exception ignored) {
                    a = Settings.ACTION_SETTINGS;
                }
                break;
            default: a = Settings.ACTION_SETTINGS;
        }
        try {
            start(new Intent(a));
            return ok();
        } catch (Exception e) {
            try { start(new Intent(Settings.ACTION_SETTINGS)); return ok(); }
            catch (Exception e2) { return err(String.valueOf(e2)); }
        }
    }

    @JavascriptInterface
    public String setVolume(String stream, int percent) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            int s;
            switch (stream == null ? "music" : stream.toLowerCase(Locale.ROOT)) {
                case "ring": s = AudioManager.STREAM_RING; break;
                case "alarm": s = AudioManager.STREAM_ALARM; break;
                case "notification": s = AudioManager.STREAM_NOTIFICATION; break;
                case "call": s = AudioManager.STREAM_VOICE_CALL; break;
                default: s = AudioManager.STREAM_MUSIC;
            }
            int max = am.getStreamMaxVolume(s);
            int idx = Math.max(0, Math.min(max, Math.round(max * percent / 100f)));
            am.setStreamVolume(s, idx, 0);
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("percent", Math.round(idx * 100f / max));
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String setBrightness(int percent) {
        try {
            if (Build.VERSION.SDK_INT >= 23 && !Settings.System.canWrite(ctx)) {
                start(new Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, Uri.parse("package:" + ctx.getPackageName())));
                return err("need-write-settings-permission");
            }
            int v = Math.max(1, Math.min(255, Math.round(255 * percent / 100f)));
            Settings.System.putInt(ctx.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS_MODE, Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL);
            Settings.System.putInt(ctx.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, v);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String setTorch(boolean on) {
        try {
            if (Build.VERSION.SDK_INT < 23) return err("torch-needs-android-6");
            CameraManager cm = (CameraManager) ctx.getSystemService(Context.CAMERA_SERVICE);
            for (String id : cm.getCameraIdList()) {
                Boolean flash = cm.getCameraCharacteristics(id).get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
                if (Boolean.TRUE.equals(flash)) {
                    cm.setTorchMode(id, on);
                    return ok();
                }
            }
            return err("no-flash");
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String clipboardRead() {
        try {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            ClipData clip = cm.getPrimaryClip();
            JSONObject o = new JSONObject();
            o.put("ok", true);
            if (clip != null && clip.getItemCount() > 0) {
                CharSequence t = clip.getItemAt(0).coerceToText(ctx);
                String s = t == null ? "" : t.toString();
                o.put("text", s.length() > 4000 ? s.substring(0, 4000) : s);
            } else {
                o.put("text", "");
                o.put("note", "empty-or-blocked");
            }
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String clipboardWrite(String text) {
        try {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("wanwan", text));
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String dial(String number) {
        try {
            String n = number == null ? "" : number.replaceAll("[^0-9+*#]", "");
            if (n.isEmpty()) return err("bad-number");
            start(new Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + n)));
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String sms(String number, String text) {
        try {
            String n = number == null ? "" : number.replaceAll("[^0-9+*#]", "");
            if (n.isEmpty()) return err("bad-number");
            Intent i = new Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:" + n));
            i.putExtra("sms_body", text == null ? "" : text);
            start(i);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String vibrate(int ms) {
        try {
            Vibrator v;
            if (Build.VERSION.SDK_INT >= 31) {
                android.os.VibratorManager vm = (android.os.VibratorManager) ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                v = vm != null ? vm.getDefaultVibrator() : null;
            } else {
                v = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (v == null || !v.hasVibrator()) return err("no-vibrator");
            int dur = Math.max(20, Math.min(2000, ms));
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(dur, 255));
            else v.vibrate(dur);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // ---------- 应用管理（卸载/安装/详情/结束后台） ----------
    @JavascriptInterface
    public String uninstallApp(String pkg) {
        try {
            if (pkg == null || pkg.isEmpty()) return err("bad-package");
            Intent i = new Intent(Intent.ACTION_DELETE, Uri.parse("package:" + pkg));
            start(i);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String installApp(String path) {
        try {
            File f = new File(path);
            if (!f.exists()) return err("file-not-found:" + path);
            Uri u = androidx.core.content.FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", f);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(u, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            start(i);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String appInfo(String pkg) {
        try {
            if (pkg == null || pkg.isEmpty()) return err("bad-package");
            start(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + pkg)));
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String forceStop(String pkg) {
        try {
            if (pkg == null || pkg.isEmpty()) return err("bad-package");
            android.app.ActivityManager am = (android.app.ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
            am.killBackgroundProcesses(pkg);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // ---------- 闹钟 / 计时器 ----------
    @JavascriptInterface
    public String setAlarm(int hour, int minute, String message, boolean skipUi) {
        try {
            Intent i = new Intent(AlarmClock.ACTION_SET_ALARM);
            i.putExtra(AlarmClock.EXTRA_HOUR, Math.max(0, Math.min(23, hour)));
            i.putExtra(AlarmClock.EXTRA_MINUTES, Math.max(0, Math.min(59, minute)));
            if (message != null && !message.isEmpty()) i.putExtra(AlarmClock.EXTRA_MESSAGE, message);
            i.putExtra(AlarmClock.EXTRA_SKIP_UI, skipUi);
            start(i);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String setTimer(int seconds, String message) {
        try {
            Intent i = new Intent(AlarmClock.ACTION_SET_TIMER);
            i.putExtra(AlarmClock.EXTRA_LENGTH, Math.max(1, Math.min(86400, seconds)));
            if (message != null && !message.isEmpty()) i.putExtra(AlarmClock.EXTRA_MESSAGE, message);
            i.putExtra(AlarmClock.EXTRA_SKIP_UI, true);
            start(i);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // ---------- 应用使用 / 当前活动 ----------
    private boolean usageGranted() {
        try {
            AppOpsManager ao = (AppOpsManager) ctx.getSystemService(Context.APP_OPS_SERVICE);
            int mode = ao.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, android.os.Process.myUid(), ctx.getPackageName());
            return mode == AppOpsManager.MODE_ALLOWED;
        } catch (Exception e) { return false; }
    }

    private String appLabel(String pkg) {
        try {
            PackageManager pm = ctx.getPackageManager();
            return String.valueOf(pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)));
        } catch (Exception e) { return pkg; }
    }

    @JavascriptInterface
    public String currentActivity() {
        try {
            if (!usageGranted()) {
                start(new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS));
                return err("need-usage-access-permission");
            }
            UsageStatsManager usm = (UsageStatsManager) ctx.getSystemService(Context.USAGE_STATS_SERVICE);
            long now = System.currentTimeMillis();
            Calendar cal = Calendar.getInstance();
            cal.set(Calendar.HOUR_OF_DAY, 0); cal.set(Calendar.MINUTE, 0); cal.set(Calendar.SECOND, 0); cal.set(Calendar.MILLISECOND, 0);
            long start = cal.getTimeInMillis();
            String fg = null;
            UsageEvents events = usm.queryEvents(start, now);
            UsageEvents.Event ev = new UsageEvents.Event();
            while (events.hasNextEvent()) {
                events.getNextEvent(ev);
                if (ev.getEventType() == UsageEvents.Event.MOVE_TO_FOREGROUND) fg = ev.getPackageName();
            }
            JSONObject o = new JSONObject();
            o.put("ok", true);
            if (fg != null) {
                o.put("currentApp", fg);
                o.put("currentAppName", appLabel(fg));
            }
            List<UsageStats> stats = usm.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, start, now);
            JSONArray arr = new JSONArray();
            if (stats != null) {
                stats.sort((a, b) -> Long.compare(b.getLastTimeUsed(), a.getLastTimeUsed()));
                for (UsageStats s : stats) {
                    if (s.getTotalTimeInForeground() <= 0) continue;
                    JSONObject it = new JSONObject();
                    it.put("pkg", s.getPackageName());
                    it.put("name", appLabel(s.getPackageName()));
                    it.put("minutes", Math.round(s.getTotalTimeInForeground() / 60000f));
                    arr.put(it);
                    if (arr.length() >= 15) break;
                }
            }
            o.put("todayTop", arr);
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    // ---------- 截图（MediaProjection） ----------
    @JavascriptInterface
    public String screenshot() {
        try {
            ScreenCaptureService.reset();
            Intent i = new Intent(ctx, CaptureActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("started", true);
            return o.toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String screenshotResult() {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", true);
            o.put("done", ScreenCaptureService.done);
            if (ScreenCaptureService.lastPath != null) o.put("path", ScreenCaptureService.lastPath);
            if (ScreenCaptureService.lastError != null) o.put("error", ScreenCaptureService.lastError);
        } catch (Exception e) { return err(String.valueOf(e)); }
        return o.toString();
    }

    // ---------- 录音 ----------
    private static MediaRecorder recorder;
    private static String recPath;
    private static long recStart;

    @JavascriptInterface
    public String startRecord() {
        try {
            if (androidx.core.content.ContextCompat.checkSelfPermission(ctx, android.Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                return err("need-record-audio-permission");
            }
            if (recorder != null) return err("already-recording");
            File f = new File(ctx.getFilesDir(), "wanwan-rec-" + System.currentTimeMillis() + ".m4a");
            recorder = new MediaRecorder();
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC);
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
            recorder.setAudioEncodingBitRate(128000);
            recorder.setAudioSamplingRate(44100);
            recorder.setOutputFile(f.getAbsolutePath());
            recorder.prepare();
            recorder.start();
            recPath = f.getAbsolutePath();
            recStart = System.currentTimeMillis();
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("recording", true);
            return o.toString();
        } catch (Exception e) {
            if (recorder != null) { try { recorder.release(); } catch (Exception ignored) {} recorder = null; }
            return err(String.valueOf(e));
        }
    }

    @JavascriptInterface
    public String stopRecord() {
        try {
            if (recorder == null) return err("not-recording");
            long dur = System.currentTimeMillis() - recStart;
            try { recorder.stop(); } catch (Exception ignored) {}
            recorder.release();
            recorder = null;
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("path", recPath);
            o.put("durationMs", dur);
            return o.toString();
        } catch (Exception e) {
            if (recorder != null) { try { recorder.release(); } catch (Exception ignored) {} recorder = null; }
            return err(String.valueOf(e));
        }
    }

    // ---------- 媒体监听陪伴（听歌/看剧感知） ----------
    /** 查询通知使用权授权状态与当前播放媒体快照 */
    @JavascriptInterface
    public String mediaWatchStatus() {
        try {
            return MediaWatchService.snapshot(ctx).toString();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    /** 跳系统"通知使用权"设置页，由用户手动授权（特殊权限无法静默授予） */
    @JavascriptInterface
    public String openMediaAuthSettings() {
        try {
            Intent i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            start(i);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    /** 前端同步"媒体陪伴开关"到 SharedPreferences，供 MediaWatchService 后台读取 */
    @JavascriptInterface
    public void setMediaWatchEnabled(boolean on) {
        ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit()
                .putBoolean("media_watch_on", on).apply();
    }

    /** Service 侧查询开关状态（静态，Service 随时可调用） */
    public static boolean mediaWatchEnabled(Context ctx) {
        return ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE)
                .getBoolean("media_watch_on", false);
    }

    /** 前端把当前启用的 LLM API 配置同步到 SharedPreferences，供后台 Service 直调 */
    @JavascriptInterface
    public void setAiConfig(String base, String model, String key) {
        String cleanBase = base == null ? "" : base.replaceAll("/+$", "");
        ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit()
                .putString("ai_base", cleanBase)
                .putString("ai_model", model == null ? "" : model)
                .putString("ai_key", key == null ? "" : key)
                // 旧三参数接口没有 local 标记；若此前已标记本地，必须保留，否则空 Key 会失效。
                .putLong("ai_config_at", System.currentTimeMillis())
                .apply();
    }

    /** 前端同步聊天同款完整人设、当天生活、记忆与近期话语，供后台 Service 使用 */
    @JavascriptInterface
    public void setNativePersona(String json) {
        try {
            PersonaPrompt.saveSnapshot(ctx, json);
        } catch (Exception e) {
            Log.w("WanwanNative", "setNativePersona failed", e);
        }
    }

    /** 一次同步主模型与故障备用模型；local=true 时允许空 Key。 */
    @JavascriptInterface
    public void setAiConfigJson(String json) {
        try {
            JSONObject root = new JSONObject(json);
            JSONObject primary = root.optJSONObject("primary");
            JSONObject fallback = root.optJSONObject("fallback");
            SharedPreferences.Editor ed = ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit();
            saveAiProfile(ed, "ai_", primary);
            saveAiProfile(ed, "ai_fb_", fallback);
            // 配置被取消或删除时必须清掉旧值，否则原生后台仍会继续请求旧地址。
            if (primary == null) {
                clearAiProfile(ed, "ai_");
            }
            if (fallback == null) {
                clearAiProfile(ed, "ai_fb_");
            }
            ed.putInt("ai_paid_limit", root.optInt("paidLimit", 0));
            ed.putLong("ai_config_at", System.currentTimeMillis()).apply();
        } catch (Exception e) {
            Log.w("WanwanNative", "setAiConfigJson failed", e);
        }
    }

    private static void saveAiProfile(SharedPreferences.Editor ed, String prefix, JSONObject p) {
        if (p == null) return;
        String base = p.optString("base", "").replaceAll("/+$", "");
        String model = p.optString("model", "");
        String key = p.optString("key", "");
        boolean local = p.optBoolean("local", false);
        boolean compact = p.optBoolean("compact", local);
        boolean disableThinking = p.optBoolean("disableThinking", local);
        int historyLimit = p.optInt("historyLimit", local ? 6 : 0);
        int maxTokens = p.optInt("maxTokens", local ? 512 : 0);
        ed.putString(prefix + "base", base)
          .putString(prefix + "model", model)
          .putString(prefix + "key", key)
          .putBoolean(prefix + "local", local)
          .putBoolean(prefix + "compact", compact)
          .putBoolean(prefix + "disableThinking", disableThinking)
          .putInt(prefix + "historyLimit", historyLimit)
          .putInt(prefix + "maxTokens", maxTokens);
    }

    private static void clearAiProfile(SharedPreferences.Editor ed, String prefix) {
        ed.remove(prefix + "base").remove(prefix + "model").remove(prefix + "key")
          .remove(prefix + "local").remove(prefix + "compact")
          .remove(prefix + "disableThinking").remove(prefix + "historyLimit")
          .remove(prefix + "maxTokens");
    }

    /** Service 侧读取主 LLM API 配置；返回 null 表示未配置 */
    public static String[] aiConfig(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE);
        return readAiProfile(sp, "ai_");
    }

    /** Service 侧读取故障备用配置；没有备用时返回 null。 */
    public static String[] fallbackAiConfig(Context ctx) {
        return readAiProfile(ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE), "ai_fb_");
    }

    private static String[] readAiProfile(SharedPreferences sp, String prefix) {
        AiProfile p = AiProfile.fromPrefs(sp, prefix);
        return p == null ? null : new String[]{p.base, p.model, p.key, Boolean.toString(p.local)};
    }

    /** 原生通话/语音使用完整模型选项；旧四字符串接口继续保留给其他调用方。 */
    public static AiProfile aiProfile(Context ctx) {
        return AiProfile.fromPrefs(ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE), "ai_");
    }

    public static AiProfile fallbackAiProfile(Context ctx) {
        return AiProfile.fromPrefs(ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE), "ai_fb_");
    }

    private static String usageMonth() {
        Calendar c = Calendar.getInstance();
        return c.get(Calendar.YEAR) + "-" + String.format(Locale.US, "%02d", c.get(Calendar.MONTH) + 1);
    }

    /** JS 读取本月付费对话轮次；仅用于预算，不是实际费用。 */
    @JavascriptInterface
    public String getAiUsageJson() {
        SharedPreferences sp = ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE);
        String month = usageMonth();
        int count = month.equals(sp.getString("ai_paid_month", "")) ? sp.getInt("ai_paid_count", 0) : 0;
        try {
            return new JSONObject().put("month", month).put("count", count)
                .put("limit", sp.getInt("ai_paid_limit", 0)).toString();
        } catch (Exception e) {
            return "{\"month\":\"" + month + "\",\"count\":" + count + "}";
        }
    }

    /** 云端对话首轮前原子扣一次；limit=0 表示不限。返回 false 表示预算已用完。 */
    @JavascriptInterface
    public boolean consumeAiRequest(boolean force) {
        return consumePaidRequest(ctx);
    }

    public static boolean consumePaidRequest(Context context) {
        SharedPreferences sp = context.getSharedPreferences("wwp", Context.MODE_PRIVATE);
        synchronized (WanwanNative.class) {
            String month = usageMonth();
            SharedPreferences.Editor ed = sp.edit();
            int count = month.equals(sp.getString("ai_paid_month", "")) ? sp.getInt("ai_paid_count", 0) : 0;
            int limit = sp.getInt("ai_paid_limit", 0);
            if (limit > 0 && count >= limit) return false;
            ed.putString("ai_paid_month", month).putInt("ai_paid_count", count + 1).apply();
            return true;
        }
    }

    public static boolean paidRequestAllowed(Context context) {
        SharedPreferences sp = context.getSharedPreferences("wwp", Context.MODE_PRIVATE);
        int limit = sp.getInt("ai_paid_limit", 0);
        if (limit <= 0) return true;
        String month = usageMonth();
        int count = month.equals(sp.getString("ai_paid_month", "")) ? sp.getInt("ai_paid_count", 0) : 0;
        return count < limit;
    }

    // ---------- 后台语音陪伴 ----------
    /** 主 WebView 把已有 localStorage 选择迁移/同步给开机广播；不直接启动服务。 */
    @JavascriptInterface
    public void setBackgroundVoicePreference(boolean on) {
        ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit()
                .putBoolean("bg_voice_on", on).apply();
    }

    @JavascriptInterface
    public String startBackgroundVoice() {
        try {
            String precondition = backgroundVoicePrecondition(ctx);
            if (precondition != null) return err(precondition);
            ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit()
                    .putBoolean("bg_voice_on", true).apply();
            startBackgroundVoiceService(ctx);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public String stopBackgroundVoice() {
        try {
            ctx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit()
                    .putBoolean("bg_voice_on", false).apply();
            Intent i = new Intent(ctx, BackgroundVoiceService.class);
            ctx.stopService(i);
            return ok();
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    @JavascriptInterface
    public boolean backgroundVoiceRunning() {
        return BackgroundVoiceService.instance != null;
    }

    static String backgroundVoicePrecondition(Context context) {
        if (CallActivity.active()) return "通话中无法启动后台语音";
        if (androidx.core.content.ContextCompat.checkSelfPermission(context, android.Manifest.permission.RECORD_AUDIO)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) return "请先在设置里授权麦克风";
        if (aiConfig(context) == null) return "请先在设置页配置 AI 模型";
        if (!SherpaAsr.ready(context)) return "ASR 模型未就绪";
        SherpaTts.init(context);
        if (!SherpaTts.ready()) return "TTS 模型未就绪";
        return null;
    }

    static void startBackgroundVoiceService(Context context) {
        context.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit()
                .putBoolean("boot_voice_pending", false).apply();
        try {
            android.app.NotificationManager nm = (android.app.NotificationManager)
                    context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(20260402);
        } catch (Throwable ignored) {}
        Intent i = new Intent(context, BackgroundVoiceService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(i);
        else context.startService(i);
    }

    // ---------- 使用时长守护：连着玩满阈值就提醒 ----------
    @JavascriptInterface
    public String usageGuardStatus() { return UsageGuard.status(ctx); }

    @JavascriptInterface
    public String usageGuardSet(boolean on, int minutes) { return UsageGuard.set(ctx, on, minutes); }

    @JavascriptInterface
    public String usageGuardReset() { return UsageGuard.reset(ctx); }

    @JavascriptInterface
    public String usageGuardTest() { return UsageGuard.test(ctx); }
}