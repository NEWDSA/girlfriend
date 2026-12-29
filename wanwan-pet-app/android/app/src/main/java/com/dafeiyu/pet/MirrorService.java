package com.dafeiyu.pet;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.WindowManager;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/**
 * 把屏幕持续编码成 JPEG 并 POST 到电脑端的投屏会话。
 * 只在用户通过系统弹窗授权后运行；连接断开或电脑停止时立即结束采集。
 */
public class MirrorService extends Service {
    private static final String TAG = "WanwanMirror";
    private static final int NOTIFICATION_ID = 79;
    private static final int NOTIFICATION_REQUEST_ID = 80;
    private static final MediaType JPEG = MediaType.get("image/jpeg");

    private static volatile MirrorService instance;
    private static volatile PendingStart pending;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private HandlerThread captureThread;
    private Handler captureHandler;
    private final ExecutorService uploadExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean sending = new AtomicBoolean(false);
    private final AtomicBoolean stopped = new AtomicBoolean(false);

    private MediaProjection projection;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private OkHttpClient http;

    private volatile String uploadUrl = "";
    private volatile String uploadToken = "";
    private volatile int fps = 15;
    private volatile int maxWidth = 1280;
    private volatile int quality = 68;
    private volatile int baseFps = 15;
    private volatile int baseQuality = 68;
    private volatile String transport = "auto";
    private volatile boolean rtcActive;
    private boolean fallbackUsed;
    private Intent projectionData;
    private int projectionResultCode;
    private RtcScreenPublisher rtcPublisher;
    private volatile long lastSuccessAt;
    private volatile long statsStartedAt;
    private volatile int statsFrames;
    private volatile long statsBytes;

    private int width;
    private int height;
    private int density;
    private int lastSrcW;
    private int lastSrcH;
    private DisplayManager displayManager;
    private DisplayManager.DisplayListener displayListener;
    private volatile long lastEncodeAt;
    private volatile int consecutiveFailures;
    private boolean projectionCallbackRegistered;
    private volatile boolean announcedStreaming;
    private volatile int announcedWidth;
    private volatile int announcedHeight;
    private Bitmap reusableBitmap;

    private static final class PendingStart {
        final String url;
        final String token;
        final int fps;
        final int maxWidth;
        final int quality;
        final String transport;

        PendingStart(String url, String token, int fps, int maxWidth, int quality, String transport) {
            this.url = url;
            this.token = token;
            this.fps = fps;
            this.maxWidth = maxWidth;
            this.quality = quality;
            this.transport = transport;
        }
    }

    /** 电脑发起投屏：已在运行则只更新推流地址；否则先弹系统授权。 */
    public static JSONObject startFromLink(Context ctx, String url, String token,
                                           int fps, int maxWidth, int quality, String transport) {
        JSONObject out = new JSONObject();
        try {
            if (!validUrl(url)) {
                out.put("ok", false);
                out.put("message", "投屏上报地址无效");
                return out;
            }
            MirrorService running = instance;
            if (running != null && !running.stopped.get()) {
                running.updateEndpoint(url, token, fps, maxWidth, quality, transport);
                out.put("ok", true);
                out.put("message", "投屏已在运行");
                return out;
            }
            String mode = "rtc".equals(transport) || "jpeg".equals(transport) ? transport : "auto";
            pending = new PendingStart(url, token, fps, maxWidth, quality, mode);
            // 后台等待用户点通知期间进程可能被回收，持久化以便授权页返回后继续。
            ctx.getSharedPreferences("wwp_link", Context.MODE_PRIVATE).edit()
                    .putString("mirror_upload_url", url)
                    .putString("mirror_upload_token", token)
                    .putInt("mirror_fps", fps)
                    .putInt("mirror_max_width", maxWidth)
                    .putInt("mirror_quality", quality)
                    .putString("mirror_transport", mode)
                    .apply();
            if (FloatingPetService.appForeground) {
                Intent intent = new Intent(ctx, MirrorActivity.class);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            } else {
                // Android 10+ 后台不能直接拉起授权页，改为高优先级通知，由用户点击继续。
                Notifier.showMirrorConsent(ctx);
            }
            out.put("ok", true);
            out.put("message", FloatingPetService.appForeground
                    ? "等待手机屏幕录制授权" : "已在手机上发出投屏授权通知");
            return out;
        } catch (Exception e) {
            pending = null;
            try {
                out.put("ok", false);
                out.put("message", "无法打开投屏授权");
            } catch (Exception ignored) {}
            return out;
        }
    }

    public static void stopFromLink(Context ctx) {
        pending = null;
        RemoteControlService.cancelPending();
        MirrorService running = instance;
        if (running != null) {
            running.stopped.set(true);
            DeviceLinkService.sendMirrorStatus("stopped", "手机已停止投屏");
            running.handler.post(running::stopSelf);
        }
    }

    public static void stopOnDisconnect() {
        pending = null;
        RemoteControlService.cancelPending();
        MirrorService running = instance;
        if (running != null) {
            running.handler.post(() -> {
                running.stopped.set(true);
                running.stopSelf();
            });
        }
    }

    public static boolean isActive() {
        MirrorService running = instance;
        return running != null && !running.stopped.get();
    }

    public static void finishStart(Context ctx, boolean ok, String error) {
        if (!ok) {
            pending = null;
            if (ctx != null) {
                try {
                    ctx.getSharedPreferences("wwp_link", Context.MODE_PRIVATE).edit()
                            .remove("mirror_upload_url").remove("mirror_upload_token")
                            .remove("mirror_fps").remove("mirror_max_width").remove("mirror_quality")
                            .remove("mirror_transport")
                            .apply();
                } catch (Exception ignored) {}
            }
            DeviceLinkService.sendMirrorStatus("error", error == null ? "授权失败" : error);
        }
    }

    private static boolean validUrl(String raw) {
        try {
            android.net.Uri u = android.net.Uri.parse(raw == null ? "" : raw);
            String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(java.util.Locale.ROOT);
            return (scheme.equals("http") || scheme.equals("https")) && u.getHost() != null;
        } catch (Exception e) {
            return false;
        }
    }

    private void updateEndpoint(String url, String token, int fps, int maxWidth, int quality, String transport) {
        this.uploadUrl = url;
        this.uploadToken = token == null ? "" : token;
        this.baseFps = Math.max(4, Math.min(30, fps));
        this.baseQuality = Math.max(35, Math.min(90, quality));
        this.fps = baseFps;
        this.quality = baseQuality;
        this.maxWidth = Math.max(360, Math.min(1920, maxWidth));
        this.transport = "rtc".equals(transport) || "jpeg".equals(transport) ? transport : "auto";
        this.consecutiveFailures = 0;
        this.announcedStreaming = false;
        this.statsStartedAt = SystemClock.elapsedRealtime();
        this.statsFrames = 0;
        this.statsBytes = 0;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        captureThread = new HandlerThread("wanwan-mirror-capture");
        captureThread.start();
        captureHandler = new Handler(captureThread.getLooper());
        http = new OkHttpClient.Builder()
                .connectTimeout(8, java.util.concurrent.TimeUnit.SECONDS)
                .writeTimeout(20, java.util.concurrent.TimeUnit.SECONDS)
                .readTimeout(10, java.util.concurrent.TimeUnit.SECONDS)
                .retryOnConnectionFailure(true)
                .build();
        displayManager = (DisplayManager) getSystemService(DISPLAY_SERVICE);
        displayListener = new DisplayManager.DisplayListener() {
            @Override public void onDisplayAdded(int displayId) {}
            @Override public void onDisplayRemoved(int displayId) {}
            @Override public void onDisplayChanged(int displayId) {
                if (displayId != android.view.Display.DEFAULT_DISPLAY || captureHandler == null) return;
                captureHandler.post(() -> {
                    if (stopped.get()) return;
                    try {
                        DisplayMetrics dm = new DisplayMetrics();
                        WindowManager wm = (WindowManager) getSystemService(WINDOW_SERVICE);
                        if (wm == null) return;
                        wm.getDefaultDisplay().getRealMetrics(dm);
                        if (dm.widthPixels != lastSrcW || dm.heightPixels != lastSrcH) {
                            setupCapture();
                        }
                    } catch (Exception ignored) {}
                });
            }
        };
        if (displayManager != null) displayManager.registerDisplayListener(displayListener, captureHandler);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIFICATION_ID, Notifier.linkStatus(this, "正在把手机画面投射到电脑"),
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            } else {
                startForeground(NOTIFICATION_ID, Notifier.linkStatus(this, "正在把手机画面投射到电脑"));
            }
        } catch (Throwable t) {
            Log.w(TAG, "startForeground failed", t);
            stopSelf();
            return START_NOT_STICKY;
        }

        PendingStart p = pending;
        if (p == null) {
            android.content.SharedPreferences sp = getSharedPreferences("wwp_link", MODE_PRIVATE);
            String savedUrl = sp.getString("mirror_upload_url", "");
            if (!savedUrl.isEmpty()) {
                p = new PendingStart(savedUrl, sp.getString("mirror_upload_token", ""),
                        sp.getInt("mirror_fps", 10), sp.getInt("mirror_max_width", 960),
                        sp.getInt("mirror_quality", 60),
                        sp.getString("mirror_transport", "auto"));
                pending = p;
            }
        }
        if (p != null) {
            updateEndpoint(p.url, p.token, p.fps, p.maxWidth, p.quality, p.transport);
        }
        int resultCode = intent == null ? 0 : intent.getIntExtra("code", 0);
        Intent data = intent == null ? null : (Intent) intent.getParcelableExtra("data");
        try {
            android.app.NotificationManager nm = (android.app.NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(NOTIFICATION_REQUEST_ID);
        } catch (Exception ignored) {}
        if (data == null || uploadUrl.isEmpty()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if ("rtc".equals(transport) || "auto".equals(transport)) {
            // ScreenCapturerAndroid 自己创建并持有 projection；不要在这里再 getMediaProjection。
            startRtcPublisher(data);
            return START_NOT_STICKY;
        }
        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            projection = mpm.getMediaProjection(resultCode, data);
            if (projection == null) {
                fail("无法启动屏幕采集");
                return START_NOT_STICKY;
            }
            projection.registerCallback(projectionCallback, handler);
            projectionCallbackRegistered = true;
            setupCapture();
        } catch (Exception e) {
            Log.w(TAG, "projection failed", e);
            fail("屏幕采集启动失败");
            return START_NOT_STICKY;
        }
        return START_NOT_STICKY;
    }

    private final MediaProjection.Callback projectionCallback = new MediaProjection.Callback() {
        @Override
        public void onStop() {
            handler.post(() -> {
                if (!stopped.get()) {
                    stopped.set(true);
                    DeviceLinkService.sendMirrorStatus("stopped", "屏幕录制已结束");
                }
                stopSelf();
            });
        }
    };

    private void startRtcPublisher(Intent data) {
        releaseRtcPublisher();
        rtcActive = true;
        announcedStreaming = false;
        RtcScreenPublisher publisher = new RtcScreenPublisher(this, new RtcScreenPublisher.Listener() {
            @Override public void onSignal(JSONObject signal) {
                DeviceLinkService.sendRawFromContext(MirrorService.this, signal.toString());
            }

            @Override public void onState(String state, String message) {
                handler.post(() -> {
                    if (stopped.get()) return;
                    if ("ready".equals(state)) {
                        DeviceLinkService.sendRtcReady("phone-screen");
                        DeviceLinkService.sendMirrorStatus("waiting", "等待电脑观看端连接");
                    } else if ("answering".equals(state)) {
                        DeviceLinkService.sendMirrorStatus("waiting", "正在建立 RTC 连接");
                    } else if ("streaming".equals(state)) {
                        rtcActive = true;
                        if (!announcedStreaming) {
                            announcedStreaming = true;
                            DeviceLinkService.sendMirrorStatus("streaming", "RTC 实时画面",
                                    rtcPublisher == null ? 0 : rtcPublisher.videoWidth(),
                                    rtcPublisher == null ? 0 : rtcPublisher.videoHeight());
                        }
                    } else if ("error".equals(state)) {
                        handleRtcFailure(message);
                    } else if ("network-lost".equals(state)) {
                        DeviceLinkService.sendMirrorStatus("waiting", "RTC 网络中断，请重新打开画面");
                    } else if ("stopped".equals(state)) {
                        stopped.set(true);
                        DeviceLinkService.sendMirrorStatus("stopped", message);
                        stopSelf();
                    }
                });
            }
        });
        rtcPublisher = publisher;
        publisher.prepare(data, maxWidth, baseFps);
    }

    private void handleRtcFailure(String message) {
        if (stopped.get()) return;
        releaseRtcPublisher();
        if ("auto".equals(transport) && !fallbackUsed) {
            fallbackUsed = true;
            rtcActive = false;
            DeviceLinkService.sendMirrorStatus("waiting", "RTC 不可用，已切换兼容画面");
            try {
                MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
                projection = mpm.getMediaProjection(projectionResultCode, projectionData);
                if (projection == null) throw new IllegalStateException("projection=null");
                projection.registerCallback(projectionCallback, handler);
                projectionCallbackRegistered = true;
                setupCapture();
            } catch (Exception e) {
                fail("RTC 与兼容采集均无法启动");
            }
        } else {
            fail(message == null || message.isEmpty() ? "RTC 连接失败" : message);
        }
    }

    private void releaseRtcPublisher() {
        RtcScreenPublisher old = rtcPublisher;
        rtcPublisher = null;
        if (old != null) old.release();
    }

    /** 仅接受与当前 publisher 匹配的 RTC 信令。 */
    public static void onRtcSignal(JSONObject msg) {
        MirrorService service = instance;
        if (service == null || service.stopped.get()) return;
        RtcScreenPublisher publisher = service.rtcPublisher;
        if (publisher != null) publisher.onSignal(msg);
    }

    public static void onRtcPeerClosed() {
        MirrorService service = instance;
        if (service != null) service.handler.post(() -> {
            if (service.stopped.get()) return;
            service.releaseRtcPublisher();
            service.stopped.set(true);
            service.stopSelf();
        });
    }

    private void setupCapture() {
        DisplayMetrics dm = new DisplayMetrics();
        WindowManager wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        if (wm != null) wm.getDefaultDisplay().getRealMetrics(dm);
        int srcW = Math.max(320, dm.widthPixels);
        int srcH = Math.max(320, dm.heightPixels);
        lastSrcW = srcW;
        lastSrcH = srcH;
        density = dm.densityDpi;
        float scale = Math.min(1f, (float) maxWidth / srcW);
        width = Math.max(320, Math.round(srcW * scale));
        height = Math.max(320, Math.round(srcH * scale));
        // 分辨率缩小后同步降低密度，保持与手机一致的 dp 布局，避免镜像里的界面重排。
        density = Math.max(120, Math.round(dm.densityDpi * scale));
        // 对齐到偶数，部分编码器/渲染路径对奇数尺寸更友好。
        width = width - (width & 1);
        height = height - (height & 1);

        releaseCapture();
        imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2);
        imageReader.setOnImageAvailableListener(this::onImage, captureHandler);
        virtualDisplay = projection.createVirtualDisplay("wanwan-mirror", width, height, density,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, imageReader.getSurface(), null, captureHandler);
    }

    private void onImage(ImageReader reader) {
        if (stopped.get() || rtcActive) {
            try { Image stale = reader.acquireLatestImage(); if (stale != null) stale.close(); } catch (Exception ignored) {}
            return;
        }
        Image image = null;
        try {
            image = reader.acquireLatestImage();
            if (image == null) return;
            long now = SystemClock.elapsedRealtime();
            long interval = 1000L / Math.max(4, Math.min(30, fps));
            if (now - lastEncodeAt < interval) return;
            if (!sending.compareAndSet(false, true)) return;
            lastEncodeAt = now;

            byte[] jpeg = encodeJpeg(image);
            if (jpeg == null) {
                sending.set(false);
                return;
            }
            final int frameW = image.getWidth();
            final int frameH = image.getHeight();
            uploadExecutor.execute(() -> uploadFrame(jpeg, frameW, frameH));
        } catch (Exception e) {
            sending.set(false);
            Log.w(TAG, "encode failed", e);
        } finally {
            if (image != null) {
                try { image.close(); } catch (Exception ignored) {}
            }
        }
    }

    private byte[] encodeJpeg(Image image) {
        Image.Plane[] planes = image.getPlanes();
        if (planes == null || planes.length == 0) return null;
        ByteBuffer buffer = planes[0].getBuffer();
        int pixelStride = Math.max(1, planes[0].getPixelStride());
        int rowStride = planes[0].getRowStride();
        int rowWidth = rowStride / pixelStride;
        if (rowWidth <= 0) return null;

        Bitmap padded = null;
        Bitmap cropped = null;
        try {
            if (rowWidth == width) {
                if (reusableBitmap == null || reusableBitmap.getWidth() != width
                        || reusableBitmap.getHeight() != height) {
                    reusableBitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
                }
                buffer.rewind();
                reusableBitmap.copyPixelsFromBuffer(buffer);
                cropped = reusableBitmap;
            } else {
                padded = Bitmap.createBitmap(rowWidth, height, Bitmap.Config.ARGB_8888);
                buffer.rewind();
                padded.copyPixelsFromBuffer(buffer);
                cropped = Bitmap.createBitmap(padded, 0, 0, width, height);
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream(128 * 1024);
            cropped.compress(Bitmap.CompressFormat.JPEG, quality, out);
            return out.toByteArray();
        } finally {
            // reusableBitmap 随服务复用；padded/cropped（裁剪分支）每帧回收。
            if (cropped != null && cropped != reusableBitmap) {
                try { cropped.recycle(); } catch (Exception ignored) {}
            }
            if (padded != null) {
                try { padded.recycle(); } catch (Exception ignored) {}
            }
        }
    }

    private void uploadFrame(byte[] jpeg, int w, int h) {
        boolean fatal = false;
        try {
            String url = uploadUrl;
            RequestBody body = RequestBody.create(jpeg, JPEG);
            Request request = new Request.Builder()
                    .url(url)
                    .header("X-WW-Mirror-Token", uploadToken)
                    .header("Content-Type", "image/jpeg")
                    .post(body)
                    .build();
            try (Response response = http.newCall(request).execute()) {
                long now = SystemClock.elapsedRealtime();
                if (response.isSuccessful()) {
                    if (consecutiveFailures >= 3) {
                        fps = Math.min(baseFps, fps + 1);
                        quality = Math.min(baseQuality, quality + 3);
                    }
                    consecutiveFailures = 0;
                    lastSuccessAt = now;
                    statsFrames++;
                    statsBytes += jpeg.length;
                    if (now - statsStartedAt >= 1000) {
                        double actualFps = Math.round(statsFrames * 10000.0 / (now - statsStartedAt)) / 10.0;
                        DeviceLinkService.sendMirrorStats(actualFps, statsFrames, statsBytes, jpeg.length);
                        statsFrames = 0;
                        statsBytes = 0;
                        statsStartedAt = now;
                    }
                    if (!announcedStreaming || w != announcedWidth || h != announcedHeight) {
                        announcedStreaming = true;
                        announcedWidth = w;
                        announcedHeight = h;
                        DeviceLinkService.sendMirrorStatus("streaming", "", w, h);
                    }
                } else {
                    consecutiveFailures++;
                    if (response.code() == 403 || response.code() == 404 || response.code() == 410) fatal = true;
                }
            }
        } catch (Exception e) {
            consecutiveFailures++;
        }
        if (!fatal && consecutiveFailures > 0 && consecutiveFailures % 3 == 0) {
            fps = Math.max(4, fps / 2);
            quality = Math.max(35, quality - 8);
        }
        sending.set(false);
        final boolean stopNow = fatal || consecutiveFailures >= 30;
        final String stopReason = fatal ? "电脑已结束投屏" : "连续上报失败，投屏已停止";
        if (stopNow) {
            handler.post(() -> {
                if (!stopped.get()) {
                    stopped.set(true);
                    DeviceLinkService.sendMirrorStatus("error", stopReason);
                }
                stopSelf();
            });
        }
    }

    private void clearSavedEndpoint() {
        try {
            getSharedPreferences("wwp_link", MODE_PRIVATE).edit()
                    .remove("mirror_upload_url")
                    .remove("mirror_upload_token")
                    .remove("mirror_fps")
                    .remove("mirror_max_width")
                    .remove("mirror_quality")
                    .apply();
        } catch (Exception ignored) {}
    }

    private void fail(String message) {
        DeviceLinkService.sendMirrorStatus("error", message);
        stopSelf();
    }

    private void releaseCapture() {
        try { if (virtualDisplay != null) virtualDisplay.release(); } catch (Exception ignored) {}
        try { if (imageReader != null) imageReader.close(); } catch (Exception ignored) {}
        virtualDisplay = null;
        imageReader = null;
    }

    @Override
    public void onDestroy() {
        stopped.set(true);
        pending = null;
        releaseRtcPublisher();
        if (displayManager != null && displayListener != null) {
            try { displayManager.unregisterDisplayListener(displayListener); } catch (Exception ignored) {}
        }
        displayListener = null;
        clearSavedEndpoint();
        releaseCapture();
        if (projection != null) {
            try {
                if (projectionCallbackRegistered) projection.unregisterCallback(projectionCallback);
            } catch (Exception ignored) {}
            try { projection.stop(); } catch (Exception ignored) {}
            projection = null;
        }
        // RTC 路径的 projection 由 ScreenCapturerAndroid 持有，只能通过 capturer.dispose 停止；
        // releaseRtcPublisher 已在上方执行，避免遗漏系统录屏会话。
        projectionData = null;
        uploadExecutor.shutdownNow();
        if (captureThread != null) {
            try { captureThread.quitSafely(); } catch (Exception ignored) {}
            captureThread = null;
            captureHandler = null;
        }
        // reusableBitmap 留给 GC；此时采集线程可能还有最后一帧在压缩，主动 recycle 可能导致崩溃。
        if (instance == this) instance = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
