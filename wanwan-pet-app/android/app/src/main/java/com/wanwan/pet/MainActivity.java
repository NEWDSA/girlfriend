package com.wanwan.pet;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.view.View;
import android.view.WindowManager;

import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    // 离线语音事件回推目标之一（另一个是悬浮窗 WebView）
    public static volatile android.webkit.WebView mainWebView;
    private static boolean voiceEventsInstalled = false;
    private static volatile MainActivity current;

    /** 供 WanwanNative 桥调用：动态切换状态栏/导航栏图标明暗。
     *  lightIcons=true → 深色图标（适配浅色背景，如白天奶油系）
     *  lightIcons=false → 白色图标（适配深色背景，如夜晚/雨天） */
    public static void setSystemBarAppearance(boolean lightIcons) {
        MainActivity a = current;
        if (a == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return;
        View decor = a.getWindow().getDecorView();
        int ui = decor.getSystemUiVisibility();
        // 先清掉两个 LIGHT flag
        ui &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        ui &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        if (lightIcons) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                ui |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ui |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
        }
        decor.setSystemUiVisibility(ui);
    }

    static void installVoiceEvents() {
        if (voiceEventsInstalled) return;
        voiceEventsInstalled = true;
        ModelManager.setListener(o ->
                WanwanNative.pushToJs("window.__wanwanModelEvent && window.__wanwanModelEvent(" + o + ")"));
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WanwanOverlayPlugin.class);
        super.onCreate(savedInstanceState);

        // Edge-to-edge：系统栏全透明，WebView 内容直接绘制到系统栏区域底下
        // 这样状态栏/导航栏颜色自动跟随页面最顶/最底的颜色，天气/昼夜切换时无需改原生
        Window w = getWindow();
        View decor = w.getDecorView();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            w.setStatusBarColor(Color.TRANSPARENT);
            w.setNavigationBarColor(Color.TRANSPARENT);
            int ui = decor.getSystemUiVisibility();
            ui |= View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
            decor.setSystemUiVisibility(ui);
        }
        // 软键盘弹出时自动 resize WebView（而不是覆盖内容），适配沉浸式全屏
        // IQOO 等自定义 ROM 上未声明时默认 adjustNothing，会导致输入法挡住输入框
        w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
                | WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN);
        // 初始图标：浅色背景默认配深色图标（会被 JS 在天气/昼夜切换时动态覆盖）
        setSystemBarAppearance(true);

        android.webkit.WebView.setWebContentsDebuggingEnabled(true);
        android.webkit.WebView wv = getBridge().getWebView();
        // 必须显式开启 Geolocation —— Android 12+ WebView 默认关闭
        wv.getSettings().setGeolocationEnabled(true);
        // Geolocation 权限回调在 onResume 里装（那时 Capacitor 的 WebChromeClient 已就绪）
        Tts.init(this);
        ModelManager.init(getApplicationContext());
        SherpaTts.init(getApplicationContext());
        SherpaTts.warmup();
        installVoiceEvents();
        mainWebView = getBridge().getWebView();
        getBridge().getWebView().addJavascriptInterface(new WanwanNative(this, null), "WanwanNative");
        java.util.List<String> need = new java.util.ArrayList<>();
        if (Build.VERSION.SDK_INT >= 33
                && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.RECORD_AUDIO);
        }
        // Android 12+ 连接蓝牙耳机做通话音频路由需要此权限（运行时申请，拒绝也不影响外放）
        if (Build.VERSION.SDK_INT >= 31
                && ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.BLUETOOTH_CONNECT);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.ACCESS_FINE_LOCATION);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), 1001);
        // 主界面在前景时服务只跑守护，不弹浮窗盖住主界面；退到后台再放出来
        FloatingPetService.appForeground = true;
        ContextCompat.startForegroundService(this, new Intent(this, FloatingPetService.class));
        handleDebugCmd(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleDebugCmd(intent);
    }

    private String lastDebugCmd = "";
    private long lastDebugCmdAt = 0;

    // 仅 debug 包生效的测试钩子：adb shell am start -n com.wanwan.pet/.MainActivity --es cmd download_models
    private void handleDebugCmd(Intent i) {
        if (i == null) return;
        String cmd = i.getStringExtra("cmd");
        if (cmd == null || cmd.isEmpty()) return;
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0) return;
        if (cmd.equals(lastDebugCmd) && System.currentTimeMillis() - lastDebugCmdAt < 3000) return; // 冷启动双回调去重
        lastDebugCmd = cmd;
        lastDebugCmdAt = System.currentTimeMillis();
        if ("download_models".equals(cmd)) {
            ModelManager.init(getApplicationContext());
            ModelManager.startDownload("", "");
        } else if ("test_tts".equals(cmd)) {
            SherpaTts.init(getApplicationContext());
            android.util.Log.i("WanwanDebug", "ready=" + SherpaTts.ready());
            SherpaTts.synthesize("dbg", "你好呀，我是晚晚。今天也要开开心心的。", o -> {
                android.util.Log.i("WanwanDebug", "tts result: " + o);
                try {
                    if (o.optBoolean("ok")) VoicePlayer.play(getApplicationContext(), "dbg", o.getString("path"),
                            (id, fin) -> android.util.Log.i("WanwanDebug", "play done finished=" + fin));
                } catch (Exception ignored) {}
            });
        } else if ("test_asr".equals(cmd)) {
            new Thread(() -> {
                try {
                    SherpaAsr asr = new SherpaAsr();
                    final String[] finalText = new String[1];
                    SherpaAsr.initOnce(getApplicationContext());
                    asr.startSession(new SherpaAsr.Listener() {
                        @Override public void onPartial(String t) { android.util.Log.i("WanwanDebug", "asr partial: " + t); }
                        @Override public void onFinal(String t) { finalText[0] = t; android.util.Log.i("WanwanDebug", "asr final: " + t); }
                    }, false);
                    // 读 v_dbg.wav（TTS 合成的"你好呀我是晚晚"）跳过 44 字节头，回灌 ASR
                    java.io.File f = new java.io.File(getCacheDir(), "voice/v_dbg.wav");
                    java.io.FileInputStream in = new java.io.FileInputStream(f);
                    byte[] all = new byte[(int) f.length()];
                    in.read(all); in.close();
                    int rate = (all[24] & 0xff) | ((all[25] & 0xff) << 8) | ((all[26] & 0xff) << 16) | ((all[27] & 0xff) << 24);
                    float[] win = new float[SherpaAsr.WINDOW];
                    int pos = 44, idx = 0;
                    while (pos + 1 < all.length) {
                        int s16 = (short) ((all[pos] & 0xff) | (all[pos + 1] << 8));
                        pos += 2;
                        win[idx++] = s16 / 32768f;
                        if (rate == 16000) {
                            if (idx == win.length) { asr.feed(win); idx = 0; }
                        } else {
                            // 24k→16k 简单整数抽样重采样
                            if (idx == win.length) {
                                float[] r16 = new float[win.length * 2 / 3];
                                for (int k = 0; k < r16.length; k++) r16[k] = win[k * 3 / 2];
                                asr.feed(r16); idx = 0;
                            }
                        }
                    }
                    if (rate == 16000 && idx > 0) asr.feed(win, idx);
                    Thread.sleep(300);
                    float[] tailSilence = new float[SherpaAsr.WINDOW];
                    for (int z = 0; z < 5; z++) asr.feed(tailSilence, tailSilence.length);
                    String tail = asr.flush();
                    if (!tail.isEmpty()) finalText[0] = tail;
                    asr.stop();
                    android.util.Log.i("WanwanDebug", "asr loopback done, final=" + finalText[0]);
                } catch (Throwable e) {
                    android.util.Log.w("WanwanDebug", "asr loopback failed", e);
                }
            }, "wwp-asr-test").start();
        } else if ("fire_tick".equals(cmd)) {
            WanwanNative.pushToJs("window.__wanwanTick && window.__wanwanTick()");
        } else if ("model_status".equals(cmd)) {
            android.util.Log.i("WanwanDebug", ModelManager.statusJson());
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        current = this;
        FloatingPetService.appForeground = true;
        FloatingPetService s = FloatingPetService.self();
        if (s != null) s.setOverlayVisible(false);
        // 在 Capacitor 装好 WebChromeClient 后，叠一层 Geolocation wrapper
        try {
            android.webkit.WebView wv = getBridge().getWebView();
            android.webkit.WebChromeClient cap = wv.getWebChromeClient();
            if (cap != null && !GeoWrapped.class.isInstance(cap)) {
                wv.setWebChromeClient(new GeoWrapped(cap));
            }
        } catch (Throwable ignored) {}
    }

    static class GeoWrapped extends android.webkit.WebChromeClient {
        final android.webkit.WebChromeClient inner;
        GeoWrapped(android.webkit.WebChromeClient inner) { this.inner = inner; }
        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, android.webkit.GeolocationPermissions.Callback callback) {
            // app 内 https://localhost 一律允许
            callback.invoke(origin, true, false);
        }
        @Override public boolean onJsAlert(android.webkit.WebView v, String u, String m, android.webkit.JsResult r) { return inner.onJsAlert(v, u, m, r); }
        @Override public boolean onJsConfirm(android.webkit.WebView v, String u, String m, android.webkit.JsResult r) { return inner.onJsConfirm(v, u, m, r); }
        @Override public boolean onJsPrompt(android.webkit.WebView v, String u, String m, String d, android.webkit.JsPromptResult r) { return inner.onJsPrompt(v, u, m, d, r); }
        @Override public boolean onCreateWindow(android.webkit.WebView v, boolean d, boolean u, android.os.Message m) { return inner.onCreateWindow(v, d, u, m); }
        @Override public void onCloseWindow(android.webkit.WebView v) { inner.onCloseWindow(v); }
        @Override public boolean onShowFileChooser(android.webkit.WebView v, android.webkit.ValueCallback<android.net.Uri[]> c, android.webkit.WebChromeClient.FileChooserParams p) { return inner.onShowFileChooser(v, c, p); }
        @Override public void onProgressChanged(android.webkit.WebView v, int p) { inner.onProgressChanged(v, p); }
        @Override public void onReceivedTitle(android.webkit.WebView v, String t) { inner.onReceivedTitle(v, t); }
        @Override public void onReceivedIcon(android.webkit.WebView v, android.graphics.Bitmap i) { inner.onReceivedIcon(v, i); }
    }

    @Override
    public void onPause() {
        super.onPause();
        if (current == this) current = null;
        FloatingPetService.appForeground = false;
        // 离开主 App 回桌面/切后台，把浮窗放回去；通话界面在前台时不放，避免盖住通话
        FloatingPetService s = FloatingPetService.self();
        if (s != null && android.provider.Settings.canDrawOverlays(this) && !CallActivity.active()) s.setOverlayVisible(true);
    }
}