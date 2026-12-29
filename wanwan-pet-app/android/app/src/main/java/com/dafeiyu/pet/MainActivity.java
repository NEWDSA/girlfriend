package com.dafeiyu.pet;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.view.WindowInsets;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;

import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    // 离线语音事件回推目标之一（另一个是悬浮窗 WebView）
    public static volatile android.webkit.WebView mainWebView;
    private static boolean voiceEventsInstalled = false;
    static volatile MainActivity current;
    private static int orientationBeforeRemoteFullscreen = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;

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

    /** 远程桌面全屏时临时隐藏系统栏；退出查看器必须恢复，不改变普通页面的 edge-to-edge 配置。 */
    public static void setRemoteFullscreen(boolean on, boolean landscape) {
        final MainActivity a = current;
        if (a == null) return;
        a.runOnUiThread(() -> {
            try {
                if (landscape) {
                    if (on) {
                        orientationBeforeRemoteFullscreen = a.getRequestedOrientation();
                        a.setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                    } else {
                        a.setRequestedOrientation(orientationBeforeRemoteFullscreen);
                    }
                }
                Window w = a.getWindow();
                View decor = w.getDecorView();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    android.view.WindowInsetsController controller = w.getInsetsController();
                    if (controller == null) return;
                    int bars = WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars();
                    if (on) {
                        controller.hide(bars);
                        controller.setSystemBarsBehavior(
                                android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    } else {
                        controller.show(bars);
                    }
                } else {
                    int ui = decor.getSystemUiVisibility();
                    int immersive = View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
                    if (on) ui |= immersive;
                    else ui &= ~immersive;
                    decor.setSystemUiVisibility(ui);
                }
            } catch (Throwable ignored) {}
        });
    }

    /** 状态栏（含刘海）实际高度，单位 px。
     *  应用是 edge-to-edge，状态栏悬浮在 WebView 之上并独占顶部触摸区域，
     *  前端需要这个高度把顶部按钮（如小游戏的「退出游戏」）垫到状态栏下方。 */
    public static int statusBarInsetPx() {
        MainActivity a = current;
        if (a == null) return 0;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsets wi = a.getWindow().getDecorView().getRootWindowInsets();
                if (wi != null) {
                    Insets in = wi.getInsets(WindowInsets.Type.statusBars() | WindowInsets.Type.displayCutout());
                    if (in.top > 0) return in.top;
                }
            }
            int id = a.getResources().getIdentifier("status_bar_height", "dimen", "android");
            if (id > 0) return a.getResources().getDimensionPixelSize(id);
        } catch (Throwable ignored) {}
        return 0;
    }

    /** 游戏 WebView/iframe 销毁后重置输入法连接；不强制弹出键盘，避免一退出游戏就遮挡聊天。 */
    public static void restoreWebInputConnection() {
        final MainActivity a = current;
        if (a == null) return;
        a.runOnUiThread(() -> {
            try {
                android.webkit.WebView wv = a.getBridge() != null ? a.getBridge().getWebView() : mainWebView;
                if (wv == null) return;
                wv.clearFocus();
                InputMethodManager imm = (InputMethodManager) a.getSystemService(INPUT_METHOD_SERVICE);
                if (imm != null) imm.restartInput(wv);
            } catch (Throwable ignored) {}
        });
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

        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0)
            android.webkit.WebView.setWebContentsDebuggingEnabled(true);
        android.webkit.WebView wv = getBridge().getWebView();
        // 必须显式开启 Geolocation —— Android 12+ WebView 默认关闭
        wv.getSettings().setGeolocationEnabled(true);
        // 设备互联的电脑画面是局域网 HTTP MJPEG；主页面由 https://localhost 加载。
        // 某些 ROM/WebView 不会应用 Capacitor 的 mixedContent 配置，必须在 Bridge 初始化后再显式设置一次。
        wv.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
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
        DeviceLinkService.ensure(this);
    }

    private static final int REQ_PHONE_FEATURES = 1002;

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_PHONE_FEATURES) {
            WanwanNative.pushToJs("window.__wanwanPhonePermissions && window.__wanwanPhonePermissions()");
        }
    }

    /** 由 JS 按需调用；只申请 SIM 来电监听/接听所需权限。 */
    public void requestPhoneFeatures() {
        runOnUiThread(() -> {
            java.util.List<String> need = new java.util.ArrayList<>();
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_PHONE_STATE)
                    != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.READ_PHONE_STATE);
            if (Build.VERSION.SDK_INT >= 26
                    && ContextCompat.checkSelfPermission(this, Manifest.permission.ANSWER_PHONE_CALLS)
                    != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.ANSWER_PHONE_CALLS);
            if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), REQ_PHONE_FEATURES);
            else WanwanNative.pushToJs("window.__wanwanPhonePermissions && window.__wanwanPhonePermissions()");
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        current = this;
        FloatingPetService.appForeground = true;
        FloatingPetService s = FloatingPetService.self();
        if (s != null) s.setOverlayVisible(false);
        // 安装电脑画面的同源代理客户端；只包装一次，避免 onResume 重复设置。
        try {
            android.webkit.WebView wv = getBridge().getWebView();
            if (!(wv.getWebViewClient() instanceof LinkWebViewClient)) {
                wv.setWebViewClient(new LinkWebViewClient(this, getBridge()));
            }
        } catch (Throwable ignored) {}
        // 在 Capacitor 装好 WebChromeClient 后，叠一层 Geolocation wrapper
        try {
            android.webkit.WebView wv = getBridge().getWebView();
            android.webkit.WebChromeClient cap = wv.getWebChromeClient();
            if (cap != null && !GeoWrapped.class.isInstance(cap)) {
                wv.setWebChromeClient(new GeoWrapped(cap));
            }
        } catch (Throwable ignored) {}
        // 从“电脑发来的文字”通知回到 App 时，取走待处理内容并交给 WebView。
        WanwanNative.pushToJs("window.__wanwanLinkResume && window.__wanwanLinkResume()");
        // 仅处理开机广播留下的待恢复标记；平时打开 App 不主动占用麦克风。
        android.content.SharedPreferences bootPrefs = getSharedPreferences("wwp", MODE_PRIVATE);
        if (bootPrefs.getBoolean("boot_voice_pending", false)
                && bootPrefs.getBoolean("bg_voice_on", false)
                && BackgroundVoiceService.instance == null) {
            try {
                if (WanwanNative.backgroundVoicePrecondition(this) == null) {
                    WanwanNative.startBackgroundVoiceService(this);
                    bootPrefs.edit().putBoolean("boot_voice_pending", false).apply();
                }
            } catch (Throwable ignored) {}
        } else if (!bootPrefs.getBoolean("bg_voice_on", false)
                || BackgroundVoiceService.instance != null) {
            bootPrefs.edit().putBoolean("boot_voice_pending", false).apply();
        }
    }

    /** 在 Capacitor 本地资源拦截器之前处理同源电脑画面代理。 */
    static class LinkWebViewClient extends com.getcapacitor.BridgeWebViewClient {
        private final MainActivity activity;

        LinkWebViewClient(MainActivity activity, com.getcapacitor.Bridge bridge) {
            super(bridge);
            this.activity = activity;
        }

        @Override
        public android.webkit.WebResourceResponse shouldInterceptRequest(
                android.webkit.WebView view, android.webkit.WebResourceRequest request) {
            android.webkit.WebResourceResponse proxied = PcFrameProxy.intercept(activity, request.getUrl());
            if (proxied != null) return proxied;
            return super.shouldInterceptRequest(view, request);
        }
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
        // 离开主 App 回桌面/切后台，仅在用户仍开启悬浮桌宠时恢复；
        // 通话界面在前台时不放，避免盖住通话。
        FloatingPetService s = FloatingPetService.self();
        if (s != null && FloatingPetService.overlayEnabled(this)
                && android.provider.Settings.canDrawOverlays(this) && !CallActivity.active()) {
            s.setOverlayVisible(true);
        }
    }
}