package com.dafeiyu.pet;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.os.Build;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

public class FloatingPetService extends Service {
    public static volatile boolean running = false;
    private static volatile FloatingPetService instance;
    public volatile boolean locked = false;
    // 主 App 处于前台：浮窗必须收起，不能盖在主界面上；退后台（onPause）再放出来
    public static volatile boolean appForeground = false;
    // 聊天/面板打开时置 true：临时禁用窗口拖拽，否则滑动全变成挪窗口，点击被吞
    private volatile boolean uiActive = false;

    public static FloatingPetService self() { return instance; }

    /** 用户是否开启“悬浮桌宠”。与后台提醒服务是否存活分开保存。 */
    public static boolean overlayEnabled(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, MODE_PRIVATE)
                .getBoolean(KEY_OVERLAY_ENABLED, false);
    }

    public static void setOverlayEnabled(Context ctx, boolean on) {
        ctx.getApplicationContext().getSharedPreferences(PREFS, MODE_PRIVATE)
                .edit().putBoolean(KEY_OVERLAY_ENABLED, on)
                .putBoolean(KEY_OVERLAY_MIGRATED, true).apply();
    }

    /** 旧版开关在主 WebView localStorage；由前端首次启动同步一次，避免原生猜测用户意图。 */
    public static boolean overlayStateMigrated(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, MODE_PRIVATE)
                .getBoolean(KEY_OVERLAY_MIGRATED, false);
    }

    public boolean hasOverlayView() { return web != null; }

    /** 显式后台运行模式：关闭界面/划掉任务后仍保持前台服务与隐藏渲染层。 */
    public static boolean backgroundModeEnabled(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, MODE_PRIVATE)
                .getBoolean(KEY_BACKGROUND_MODE, false);
    }

    public static void setBackgroundMode(Context ctx, boolean on) {
        Context app = ctx.getApplicationContext();
        app.getSharedPreferences(PREFS, MODE_PRIVATE)
                .edit().putBoolean(KEY_BACKGROUND_MODE, on).apply();
        if (on) {
            if (instance != null) instance.ensureBackgroundWeb();
            try {
                Intent i = new Intent(app, FloatingPetService.class);
                // 只为后台模式拉起时不要顺手弹出悬浮窗（用户开没开悬浮桌宠由 ov_enabled 决定）。
                i.putExtra("guard_only", !overlayEnabled(app));
                startServiceCompat(app, i);
            } catch (Throwable t) {
                Log.w("WanwanUsage", "bg start: " + t);
            }
        } else {
            if (instance != null) {
                instance.releaseBackgroundWeb();
                instance.refreshPresenceNotification();
            }
            stopIfNoUsageGuard(app);
        }
    }

    /** 启动前台服务；调用方已在前台或开机广播等允许场景。 */
    public static void startServiceCompat(Context ctx, Intent i) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i);
        else ctx.startService(i);
    }

    /** 没有使用时长守护、没有悬浮桌宠、也没有开启后台模式时，才按旧行为停掉前台服务。 */
    public static void stopIfNoUsageGuard(Context ctx) {
        boolean keep = backgroundModeEnabled(ctx) || overlayEnabled(ctx)
                || (UsageGuard.isOn(ctx) && UsageGuard.hasPermission(ctx));
        if (!keep) {
            ctx.stopService(new Intent(ctx, FloatingPetService.class));
        }
    }

    private WindowManager wm;
    private volatile WebView web;
    // 后台运行模式的隐藏渲染层：不挂到 WindowManager，只负责承载前端主动引擎与事件处理。
    private volatile WebView bgWeb;
    private WindowManager.LayoutParams params;
    private final android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());

    // 使用时长守护：前台服务常驻期间每分钟采样一次，累计到阈值由 UsageGuard 发提醒
    private boolean guardRunning = false;
    private final Runnable guardTick = new Runnable() {
        @Override public void run() {
            try { UsageGuard.tick(FloatingPetService.this); } catch (Throwable ignored) {}
            ui.postDelayed(this, UsageGuard.SAMPLE_MS);
        }
    };

    // 页面画布固定 320×480dp；窗口裁剪到内容矩形（clip*）后按 origin+clip 定位，
    // 矩形之外加了 FLAG_NOT_TOUCH_MODAL，桌面图标不再被整块 320×480 挡住点不到
    private static final int CANVAS_W = 320, CANVAS_H = 480;
    private static final String PREFS = "wwp";
    private static final String KEY_OVERLAY_ENABLED = "ov_enabled";
    private static final String KEY_OVERLAY_MIGRATED = "ov_enabled_migrated";
    private static final String KEY_BACKGROUND_MODE = "bg_mode_on";
    private volatile float originX, originY;
    private int clipX = 0, clipY = 0, clipW = CANVAS_W, clipH = CANVAS_H;
    // 浮窗整体缩放（0.6~1.6）：只放大 WebView 渲染，页面画布仍是 320×480，
    // 因此内部所有内容（含 3D canvas）都等比例变化，不需要前端各自缩放
    private float ovScale = 1f;
    // 前端正在拖缩放手柄：此时原生拖动必须旁路，否则手势会被当成移动窗口
    public volatile boolean resizeGesture = false;
    // 前端正在拖 3D 模型（JS 已 setPointerCapture）：同样必须旁路，
    // 否则窗口跟着手指走，WebView 里的 clientY 不动，模型反而往窗口下方掉
    public volatile boolean petDragging = false;

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        Tts.init(this);
        Notifier.channels(this);
        ModelManager.init(getApplicationContext());
        MainActivity.installVoiceEvents();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(1, Notifier.presence(this));
        running = true;
        boolean bgOn = backgroundModeEnabled(this);
        if (bgOn) ensureBackgroundWeb(); else releaseBackgroundWeb();
        // 开机/升级后只为跑使用时长守护而启动时，不弹出悬浮桌宠打扰用户；
        // 主 App 在前台时同样不弹，等 onPause 回桌面再显示。
        // 即使用户开过悬浮窗后临时进主 App，也必须等 onPause 且开关仍为开启才恢复。
        boolean guardOnly = intent != null && intent.getBooleanExtra("guard_only", false);
        if (!guardOnly && overlayEnabled(this)
                && !appForeground && !CallActivity.active() && Settings.canDrawOverlays(this)) {
            setOverlayVisible(true);
        }
        ReminderScheduler.scheduleNext(this);
        if (bgOn) ReminderScheduler.scheduleHeartbeat(this);
        if (!guardRunning) {
            guardRunning = true;
            ui.postDelayed(guardTick, UsageGuard.SAMPLE_MS);
        }
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        super.onTaskRemoved(rootIntent);
        // 后台模式：划掉最近任务后不 stopSelf，保持 START_STICKY 前台服务与隐藏渲染层。
        if (backgroundModeEnabled(this)) ensureBackgroundWeb();
    }

    /** 刷新常驻通知文案（后台模式开关变化时调用）。 */
    public void refreshPresenceNotification() {
        ui.post(() -> {
            try { startForeground(1, Notifier.presence(this)); } catch (Throwable ignored) {}
        });
    }

    /** 电信/待机等场景：确保后台模式隐藏渲染层存在，不依赖悬浮窗权限。 */
    public void ensureBackgroundWeb() {
        if (Looper.myLooper() != Looper.getMainLooper()) { ui.post(this::ensureBackgroundWeb); return; }
        if (!backgroundModeEnabled(this) || bgWeb != null) return;
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0)
            WebView.setWebContentsDebuggingEnabled(true);
        WebView v = buildPetWebView(false, false);
        bgWeb = v;
        v.loadUrl("https://localhost/assets/public/index.html?mode=pet&bg=1");
    }

    public void releaseBackgroundWeb() {
        if (Looper.myLooper() != Looper.getMainLooper()) { ui.post(this::releaseBackgroundWeb); return; }
        WebView w = bgWeb;
        bgWeb = null;
        if (w != null) {
            try { w.stopLoading(); } catch (Throwable ignored) {}
            try { w.destroy(); } catch (Throwable ignored) {}
        }
    }

    /** 创建挂载本地资源的 WebView：overlay=悬浮桌宠，false=后台隐藏渲染层。 */
    private WebView buildPetWebView(boolean overlay, boolean withTouch) {
        WebView v = new WebView(this);
        WebSettings s = v.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        if (overlay) {
            // 浮窗页需要 meta viewport 生效（width=320, initial-scale=1），页面才能锁死在 320×480 画布上供窗口裁剪
            s.setUseWideViewPort(true);
            s.setLoadWithOverviewMode(false);
            s.setTextZoom(100);
            // 禁用 WebView 自带的页面捏合缩放，否则“锁定位置”拦不住两指缩放
            s.setSupportZoom(false);
            s.setBuiltInZoomControls(false);
        }
        // file:// 下 WebView 禁止 fetch/XHR，GLB 模型会加载失败；
        // 改用与主应用相同的 https://localhost 本地资源域，localStorage 也互通
        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .setDomain("localhost")
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();
        v.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }
        });
        v.setBackgroundColor(overlay ? Color.TRANSPARENT : Color.BLACK);
        v.addJavascriptInterface(new WanwanNative(this, this), "WanwanNative");
        if (withTouch) v.setOnTouchListener(dragListener);
        return v;
    }

    public static void fireReminder(String key, String body) {
        FloatingPetService s = instance;
        if (s != null) {
            s.postReminder(key, body);
        } else {
            Tts.speak(body);
        }
    }

    /** 提醒可能来自广播、UsageGuard 的采样线程或 JavaBridge，WebView 只能在主线程碰。 */
    private void postReminder(final String key, final String body) {
        final String text = JSONObject.quote(body == null ? "" : body);
        final String k = JSONObject.quote(key == null ? "" : key);
        ui.post(() -> {
            WebView target = web != null ? web : bgWeb;
            if (target == null) {
                Tts.speak(body);
                return;
            }
            try {
                target.evaluateJavascript(
                        "window.__wanwanFire && window.__wanwanFire(" + k + ", " + text + ")", null);
            } catch (Throwable t) {
                Log.w("WanwanUsage", "pet js: " + t);
                Tts.speak(body);
            }
        });
    }

    public void setOverlayVisible(boolean on) {
        // JS 桥在 binder 线程调用时，View/WindowManager 操作必须切回主线程，否则直接崩
        if (Looper.myLooper() != Looper.getMainLooper()) { ui.post(() -> setOverlayVisible(on)); return; }
        if (on && !overlayEnabled(this)) return;
        if (on) {
            if (web != null || !Settings.canDrawOverlays(this)) return;
            if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0)
                WebView.setWebContentsDebuggingEnabled(true);
            web = buildPetWebView(true, true);
            web.loadUrl("https://localhost/assets/public/index.html?mode=pet");

            int type = Build.VERSION.SDK_INT >= 26
                    ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                    : WindowManager.LayoutParams.TYPE_PHONE;
            params = new WindowManager.LayoutParams(
                    dp(CANVAS_W), dp(CANVAS_H), type,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                            | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                            | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
                            | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
                    PixelFormat.TRANSLUCENT);
            params.gravity = Gravity.TOP | Gravity.START;
            android.content.SharedPreferences p = getSharedPreferences("wwp", MODE_PRIVATE);
            params.alpha = Math.max(0.3f, Math.min(1f, p.getFloat("ov_alpha", 1f)));
            locked = p.getBoolean("ov_locked", false);
            ovScale = Math.max(0.6f, Math.min(1.6f, p.getFloat("ov_scale", 1f)));
            clipX = 0; clipY = 0; clipW = CANVAS_W; clipH = CANVAS_H;
            float[] screen = screenSizeDp();
            originX = p.getFloat("ov_x", Float.NaN);
            originY = p.getFloat("ov_y", Float.NaN);
            if (Float.isNaN(originX) || Float.isNaN(originY)) {
                originX = screen[0] - CANVAS_W - 8;
                originY = screen[1] - CANVAS_H - 8;
            }
            clampOrigin();
            applyBounds();
            wm.addView(web, params);
        } else if (web != null) {
            WebView w = web;
            web = null;
            params = null;
            wm.removeView(w);
            w.destroy();
        }
    }

    public void setOverlayAlpha(float a) {
        ui.post(() -> {
            if (web == null || params == null) return;
            params.alpha = Math.max(0.3f, Math.min(1f, a));
            wm.updateViewLayout(web, params);
        });
    }

    public void setFocusable(boolean on) {
        uiActive = on;
        ui.post(() -> {
            if (web == null || params == null) return;
            if (on) params.flags &= ~WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
            else params.flags |= WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
            wm.updateViewLayout(web, params);
        });
    }

    private final View.OnTouchListener dragListener = new View.OnTouchListener() {
        float downX, downY;
        float startOX, startOY;
        boolean dragging;

        @Override
        public boolean onTouch(View v, MotionEvent e) {
            // 锁定或面板打开时必须整体旁路：残留坐标会把窗口弹走并吞掉点击（聊天关不掉）
            if (locked || uiActive || resizeGesture || petDragging) { dragging = false; return false; }
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    downX = e.getRawX(); downY = e.getRawY();
                    startOX = originX; startOY = originY;
                    dragging = false;
                    return false;
                case MotionEvent.ACTION_MOVE:
                    float dx = e.getRawX() - downX, dy = e.getRawY() - downY;
                    if (!dragging && Math.abs(dx) + Math.abs(dy) > dp(14)) dragging = true;
                    if (dragging) {
                        float den = getResources().getDisplayMetrics().density;
                        originX = startOX + dx / den;
                        originY = startOY + dy / den;
                        clampOrigin();
                        applyBounds();
                        return true;
                    }
                    return false;
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    boolean was = dragging;
                    dragging = false;
                    if (was) getSharedPreferences("wwp", MODE_PRIVATE).edit()
                            .putFloat("ov_x", originX).putFloat("ov_y", originY).apply();
                    return was;
            }
            return false;
        }
    };

    // 离线语音等原生事件回推浮窗页面
    public void pushJs(String script) {
        ui.post(() -> {
            WebView w = web;
            if (w != null) { try { w.evaluateJavascript(script, null); } catch (Throwable ignored) {} }
            WebView bg = bgWeb;
            if (bg != null && bg != w) { try { bg.evaluateJavascript(script, null); } catch (Throwable ignored) {} }
        });
    }

    // 锁状态回推给浮窗页面：页面自己那份 dockLock 变量不会感知 SharedPreferences 变化
    public void syncLockToPage() {
        ui.post(() -> {
            WebView w = web;
            if (w != null) w.evaluateJavascript("window.__wanwanLock && window.__wanwanLock(" + locked + ")", null);
        });
    }

    // JS 上报内容矩形（画布 dp 坐标），窗口收缩到这块区域
    public void setOverlayBounds(double x, double y, double w, double h) {
        ui.post(() -> {
            if (params == null || web == null) return;
            int cx = (int) Math.max(0, Math.min(CANVAS_W - 40, x));
            int cy = (int) Math.max(0, Math.min(CANVAS_H - 40, y));
            int cw = (int) Math.max(40, Math.min(CANVAS_W - cx, w));
            int ch = (int) Math.max(40, Math.min(CANVAS_H - cy, h));
            if (cx == clipX && cy == clipY && cw == clipW && ch == clipH) return;
            clipX = cx; clipY = cy; clipW = cw; clipH = ch;
            applyBounds();
        });
    }

    private float[] screenSizeDp() {
        android.util.DisplayMetrics dm = getResources().getDisplayMetrics();
        return new float[]{dm.widthPixels / dm.density, dm.heightPixels / dm.density};
    }

    // 至少留 60dp 在屏幕内，防止把窗口拖丢
    private void clampOrigin() {
        float[] screen = screenSizeDp();
        originX = Math.max(-CANVAS_W + 60f, Math.min(screen[0] - 60f, originX));
        originY = Math.max(-CANVAS_H + 60f, Math.min(screen[1] - 60f, originY));
    }

    private void applyBounds() {
        if (params == null) return;
        int w = Math.max(40, (int) Math.round(clipW * ovScale));
        int h = Math.max(40, (int) Math.round(clipH * ovScale));
        // 缩放时让内容中心保持在原来的位置，避免放大后整块跳到右下角
        float cx = originX + clipX + clipW / 2f;
        float cy = originY + clipY + clipH / 2f;
        int px = Math.round((cx - w / 2f / getResources().getDisplayMetrics().density) * getResources().getDisplayMetrics().density);
        int py = Math.round((cy - h / 2f / getResources().getDisplayMetrics().density) * getResources().getDisplayMetrics().density);
        params.width = dp(w);
        params.height = dp(h);
        params.x = px;
        params.y = py;
        if (web != null && web.isAttachedToWindow()) {
            try { wm.updateViewLayout(web, params); } catch (Exception ignored) {}
        }
    }

    // 前端缩放手柄调用：只改放大系数并即时生效，位置由内容中心锚定
    public void setOverlayScale(double s) {
        float v = (float) Math.max(0.6, Math.min(1.6, s));
        ui.post(() -> {
            ovScale = v;
            getSharedPreferences("wwp", MODE_PRIVATE).edit().putFloat("ov_scale", v).apply();
            applyBounds();
        });
    }

    public float getOverlayScale() { return ovScale; }

    // 前端拖模型移动窗口：JS 用 screenX/Y 算位移（不受窗口移动污染），按绝对坐标回写
    public String getOverlayOriginStr() { return originX + "," + originY; }

    public void setOverlayOrigin(double x, double y) {
        ui.post(() -> {
            if (params == null || web == null) return;
            originX = (float) x;
            originY = (float) y;
            clampOrigin();
            applyBounds();
            getSharedPreferences("wwp", MODE_PRIVATE).edit()
                    .putFloat("ov_x", originX).putFloat("ov_y", originY).apply();
        });
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    @Override
    public void onDestroy() {
        running = false;
        guardRunning = false;
        instance = null;
        ui.removeCallbacksAndMessages(null);
        setOverlayVisible(false);
        releaseBackgroundWeb();
        Tts.stop();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}