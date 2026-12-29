package com.dafeiyu.pet;

import android.content.ComponentName;
import android.content.Context;
import android.graphics.Bitmap;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 媒体监听陪伴：系统级后台进程，不依赖前端 WebView 是否存活。
 * 两路输出：
 *   1) 活跃时推给前端 WebView（evaluateJavascript），让前端做完整的 LLM 陪伴（前台体验）；
 *   2) App 在后台时，自己直调 LLM API 发系统通知（周期性续聊 + 事件触发）。
 */
public class MediaWatchService extends NotificationListenerService {

    private static final String TAG = "MediaWatch";

    private static volatile MediaWatchService instance;

    /** 已知视频类 App 包名，命中则 kind=video，其余按 music 处理 */
    private static final Set<String> VIDEO_PKGS = new HashSet<>();
    static {
        VIDEO_PKGS.add("com.youku.phone");              // 优酷
        VIDEO_PKGS.add("com.tencent.qqlive");           // 腾讯视频
        VIDEO_PKGS.add("com.qiyi.video");               // 爱奇艺
        VIDEO_PKGS.add("tv.danmaku.bili");              // 哔哩哔哩
        VIDEO_PKGS.add("com.ss.android.ugc.aweme");     // 抖音
        VIDEO_PKGS.add("com.smile.gifmaker");           // 快手
        VIDEO_PKGS.add("com.hunantv.imgo.activity");    // 芒果TV
        VIDEO_PKGS.add("com.hunantv.imgo");
        VIDEO_PKGS.add("com.sohu.sohuvideo");           // 搜狐视频
        VIDEO_PKGS.add("com.baidu.video");              // 好看视频
        VIDEO_PKGS.add("com.letv.android.client");      // 乐视视频
        VIDEO_PKGS.add("com.pptv.android");             // PPTV
        VIDEO_PKGS.add("com.netflix.mediaclient");      // Netflix
        VIDEO_PKGS.add("com.google.android.youtube");   // YouTube
    }

    // ---------- 会话管理 ----------
    private MediaSessionManager msm;
    private ComponentName listenerComponent;
    private MediaSessionManager.OnActiveSessionsChangedListener sessionsListener;
    private final Map<MediaController, MediaController.Callback> callbacks = new HashMap<>();
    private String lastPushKey = "";
    private String prevState = "inactive";
    private String prevTitle = "";

    // ---------- 后台 LLM 周期续聊 ----------
    private final Handler periodicHandler = new Handler(Looper.getMainLooper());
    private long lastLlmNotifyAt = 0;
    private static final long LLM_MIN_GAP_MS = 5 * 60 * 1000L;     // 5 分钟
    private static final long LLM_MAX_GAP_MS = 8 * 60 * 1000L;     // 8 分钟
    private long nextPeriodicAt = 0;
    private boolean periodicScheduled = false;

    public static boolean isConnected() { return instance != null; }

    @Override
    public void onListenerConnected() {
        instance = this;
        listenerComponent = new ComponentName(this, MediaWatchService.class);
        msm = (MediaSessionManager) getSystemService(Context.MEDIA_SESSION_SERVICE);
        sessionsListener = this::onSessionsChanged;
        try {
            msm.addOnActiveSessionsChangedListener(sessionsListener, listenerComponent);
            onSessionsChanged(msm.getActiveSessions(listenerComponent));
        } catch (Exception ignored) {}
        // Service 连上了 → 启动后台周期续聊循环
        scheduleNextPeriodic();
        startPeriodicLoop();
    }

    @Override
    public void onListenerDisconnected() {
        cleanup();
        instance = null;
        periodicHandler.removeCallbacksAndMessages(null);
        periodicScheduled = false;
    }

    @Override
    public void onDestroy() {
        cleanup();
        instance = null;
        periodicHandler.removeCallbacksAndMessages(null);
        periodicScheduled = false;
        super.onDestroy();
    }

    private void cleanup() {
        if (msm != null && sessionsListener != null) {
            try { msm.removeOnActiveSessionsChangedListener(sessionsListener); } catch (Exception ignored) {}
        }
        synchronized (callbacks) {
            for (Map.Entry<MediaController, MediaController.Callback> e : callbacks.entrySet()) {
                try { e.getKey().unregisterCallback(e.getValue()); } catch (Exception ignored) {}
            }
            callbacks.clear();
        }
        lastPushKey = "";
    }

    private void onSessionsChanged(List<MediaController> controllers) {
        synchronized (callbacks) {
            for (Map.Entry<MediaController, MediaController.Callback> e : callbacks.entrySet()) {
                try { e.getKey().unregisterCallback(e.getValue()); } catch (Exception ignored) {}
            }
            callbacks.clear();
            if (controllers != null) {
                for (MediaController c : controllers) {
                    MediaController.Callback cb = new MediaController.Callback() {
                        @Override public void onMetadataChanged(MediaMetadata metadata) { evaluate(); }
                        @Override public void onPlaybackStateChanged(PlaybackState state) { evaluate(); }
                        @Override public void onSessionDestroyed() {
                            try { c.unregisterCallback(this); } catch (Exception ignored) {}
                            callbacks.remove(c);
                            evaluate();
                        }
                    };
                    try { c.registerCallback(cb); } catch (Exception ignored) {}
                    callbacks.put(c, cb);
                }
            }
        }
        evaluate();
    }

    /** 核心：重新计算当前会话，推前端 + 后台 LLM 事件触发 + relay 给电脑 */
    private void evaluate() {
        List<MediaController> list;
        try { list = msm.getActiveSessions(listenerComponent); } catch (Exception e) { return; }

        if (list == null || list.isEmpty()) {
            if (!"__none__".equals(lastPushKey)) {
                lastPushKey = "__none__";
                WanwanNative.pushToJs("window.__wanwanMediaUpdate && window.__wanwanMediaUpdate({active:false})");
                // 告诉电脑端手机这边现在没在放任何东西
                try {
                    JSONObject wrap = new JSONObject();
                    wrap.put("active", false);
                    DeviceLinkService.sendRelay("media-sync", wrap);
                } catch (Exception ignored) {}
            }
            prevState = "inactive";
            prevTitle = "";
            return;
        }

        JSONObject media = buildMediaJson(this, list.get(0));
        if (media == null) return;
        String key = media.optString("appPkg") + "|" + media.optString("title") + "|" + media.optString("state");
        String curTitle = media.optString("title", "");
        String curState = media.optString("state", "unknown");

        // 1) 推前端 WebView
        boolean changed = !key.equals(lastPushKey);
        if (changed) {
            lastPushKey = key;
            JSONObject wrap = new JSONObject();
            try {
                wrap.put("active", true);
                wrap.put("media", media);
            } catch (Exception ignored) {}
            WanwanNative.pushToJs("window.__wanwanMediaUpdate && window.__wanwanMediaUpdate(" + wrap + ")");
            // 同步给电脑端：手机在看/听什么，让电脑端的大肥鱼也能知道。
            DeviceLinkService.sendRelay("media-sync", wrap);
        }

        // 2) 后台 LLM 事件：App 在后台 + 陪伴开关开着 + 有变化
        boolean bgReady = !FloatingPetService.appForeground
                && WanwanNative.mediaWatchEnabled(this);
        if (bgReady) {
            String event = null;
            if (!curState.equals(prevState)) {
                if ("playing".equals(curState)) {
                    event = "playing";   // 刚开场 / 从暂停恢复
                } else if ("paused".equals(curState)) {
                    event = "paused";
                } else if ("stopped".equals(curState)) {
                    event = "stopped";
                }
            } else if ("playing".equals(curState)
                    && curTitle != null && !curTitle.equals(prevTitle)) {
                event = "switch";
            }
            if (event != null) {
                scheduleNextPeriodic();
                fireBackgroundMediaChat(event, media);
            }
        }

        prevState = curState;
        prevTitle = curTitle;
    }

    // ============================================================
    // 后台 LLM 直调
    // ============================================================

    /** 周期续聊循环：每 5-8 分钟检查一次，条件满足就 fireBackgroundMediaChat("periodic", ...) */
    private void startPeriodicLoop() {
        if (periodicScheduled) return;
        periodicScheduled = true;
        periodicHandler.post(new Runnable() {
            @Override public void run() {
                if (!WanwanNative.mediaWatchEnabled(MediaWatchService.this)) {
                    scheduleNextPeriodic();
                    periodicHandler.postDelayed(this, Math.max(30_000L, nextPeriodicAt - System.currentTimeMillis()));
                    return;
                }
                JSONObject cur = currentMedia();
                if (cur == null || !"playing".equals(cur.optString("state"))) {
                    scheduleNextPeriodic();
                    periodicHandler.postDelayed(this, Math.max(30_000L, nextPeriodicAt - System.currentTimeMillis()));
                    return;
                }
                long now = System.currentTimeMillis();
                if (now >= nextPeriodicAt && !FloatingPetService.appForeground) {
                    scheduleNextPeriodic();
                    fireBackgroundMediaChat("periodic", cur);
                }
                periodicHandler.postDelayed(this, Math.max(30_000L, nextPeriodicAt - System.currentTimeMillis()));
            }
        });
    }

    private void scheduleNextPeriodic() {
        nextPeriodicAt = System.currentTimeMillis()
                + LLM_MIN_GAP_MS + (long)(Math.random() * (LLM_MAX_GAP_MS - LLM_MIN_GAP_MS));
    }

    private JSONObject currentMedia() {
        List<MediaController> list;
        try {
            list = msm.getActiveSessions(listenerComponent);
        } catch (Exception e) { return null; }
        if (list == null || list.isEmpty()) return null;
        return buildMediaJson(this, list.get(0));
    }

    /** 后台线程调 LLM API（OkHttp/任何依赖都不用，纯 HttpURLConnection） */
    private void fireBackgroundMediaChat(final String trigger, final JSONObject media) {
        if (System.currentTimeMillis() - lastLlmNotifyAt < 2 * 60 * 1000L) return;
        new Thread(() -> {
            try {
                AiProfile cfg = WanwanNative.aiProfile(MediaWatchService.this);
                if (cfg == null) {
                    Log.w(TAG, "fireBackgroundMediaChat: no AI config, skip");
                    return;
                }
                LlmResult first = callLlm(cfg, trigger, media);
                String reply = first.text;
                if ((reply == null || reply.isEmpty()) && (first.retriable || first.budgetBlocked)) {
                    AiProfile fb = WanwanNative.fallbackAiProfile(MediaWatchService.this);
                    if (fb != null) reply = callLlm(fb, trigger, media).text;
                }
                if (reply == null || reply.isEmpty()) return;
                lastLlmNotifyAt = System.currentTimeMillis();
                Notifier.show(MediaWatchService.this, "大肥鱼", reply);
            } catch (Exception e) {
                Log.w(TAG, "fireBackgroundMediaChat error", e);
            }
        }, "MediaWatch-LLM").start();
    }

    private static final class LlmResult {
        String text;
        boolean retriable;
        boolean budgetBlocked;
    }

    /** 原生层 /chat/completions 调用（minimal：model + messages + temperature + max_tokens） */
    private LlmResult callLlm(AiProfile profile, String trigger, JSONObject media) {
        LlmResult out = new LlmResult();
        try {
            String title = media.optString("title", "");
            String artist = media.optString("artist", "");
            String appName = media.optString("appName", "");
            String kind = media.optString("kind", "music");
            boolean isVideo = "video".equals(kind);

            // 精简模式只保留身份与通知场景；完整模式使用已同步的完整人设。
            String sys = profile.compact
                ? PersonaPrompt.forLocal(MediaWatchService.this, "notification",
                    "你是大肥鱼（蓝色鲸鱼娘），正在陪主人听歌或看视频。只自然地说一句不超过60字的中文口语，"
                    + "不要列表、markdown、表情或解释，不要假装执行操作。")
                : PersonaPrompt.forNotification(MediaWatchService.this);

            // 精简的 user prompt：带媒体上下文 + 事件类型
            StringBuilder user = new StringBuilder();
            user.append("他正在").append(isVideo ? "看" : "听");
            if (isVideo) {
                user.append(title).append("（").append(appName).append("）");
            } else {
                user.append("《").append(title).append("》");
                if (!artist.isEmpty()) user.append(" - ").append(artist);
            }
            user.append("。事件类型：");
            switch (trigger) {
                case "playing":   user.append("刚开始播放"); break;
                case "switch":    user.append("切了/换了");   break;
                case "paused":    user.append("暂停了");      break;
                case "stopped":   user.append("播放完了");    break;
                case "periodic":  user.append("一直在听/看"); break;
                default:          user.append("状态变化");
            }
            user.append("。你想说什么？直接输出这句话本身。");

            JSONArray msgs = new JSONArray();
            msgs.put(new JSONObject().put("role", "system").put("content", sys));
            msgs.put(new JSONObject().put("role", "user").put("content", user.toString()));

            if (!profile.local && !WanwanNative.consumePaidRequest(this)) {
                Log.w(TAG, "paid request budget reached, skip cloud LLM");
                out.budgetBlocked = true;
                return out;
            }
            JSONObject body = new JSONObject();
            body.put("model", profile.model);
            body.put("messages", msgs);
            body.put("temperature", 1.0);
            profile.applyRequestOptions(body, profile.local ? 140 : 80);

            URL url = new URL(profile.base + "/chat/completions");
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(profile.local ? 15000 : 8000);
            conn.setReadTimeout(profile.readTimeoutMs(profile.local ? 60000 : 15000));
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            if (!profile.key.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + profile.key);

            try (OutputStream os = conn.getOutputStream()) {
                byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
                os.write(data);
            }

            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                Log.w(TAG, "LLM HTTP " + code);
                out.retriable = code == 408 || code == 429 || code >= 500;
                return out;
            }

            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
            conn.disconnect();

            JSONObject resp = new JSONObject(sb.toString());
            JSONArray choices = resp.optJSONArray("choices");
            if (choices == null || choices.length() == 0) return null;
            JSONObject msg = choices.getJSONObject(0).optJSONObject("message");
            if (msg == null) return null;
            String text = ModelText.clean(msg.optString("content", ""));
            // 清理可能的引号/markdown 包裹
            text = text.replaceAll("^[\"「『]", "").replaceAll("[\"」』\\n\\r]+$", "").trim();
            if (text.length() > 80) text = text.substring(0, 80) + "…";
            out.text = text.isEmpty() ? null : text;
            return out;
        } catch (Exception e) {
            Log.w(TAG, "callLlm failed", e);
            out.retriable = true; // 连接失败/超时允许尝试备用
            return out;
        }
    }

    // ============================================================
    // 媒体元数据组装（同之前，保持不变）
    // ============================================================

    /** 前端主动查询的快照（WanwanNative.mediaWatchStatus 调用） */
    public static JSONObject snapshot(Context ctx) {
        JSONObject out = new JSONObject();
        try {
            out.put("ok", true);
            boolean g = granted(ctx);
            out.put("granted", g);
            out.put("connected", instance != null);
            if (!g) { out.put("active", false); return out; }
            try {
                MediaSessionManager m = (MediaSessionManager) ctx.getSystemService(Context.MEDIA_SESSION_SERVICE);
                ComponentName cn = new ComponentName(ctx, MediaWatchService.class);
                List<MediaController> list = m.getActiveSessions(cn);
                if (list == null || list.isEmpty()) { out.put("active", false); return out; }
                JSONObject media = buildMediaJson(ctx, list.get(0));
                out.put("active", media != null);
                if (media != null) out.put("media", media);
            } catch (SecurityException se) {
                out.put("granted", false); out.put("active", false);
            }
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    public static boolean granted(Context ctx) {
        try {
            String flat = Settings.Secure.getString(
                    ctx.getContentResolver(), "enabled_notification_listeners");
            return flat != null && flat.contains(ctx.getPackageName());
        } catch (Exception e) { return false; }
    }

    private static String stateOf(PlaybackState ps) {
        if (ps == null) return "unknown";
        switch (ps.getState()) {
            case PlaybackState.STATE_PLAYING: case PlaybackState.STATE_BUFFERING:
            case PlaybackState.STATE_CONNECTING: case PlaybackState.STATE_FAST_FORWARDING:
            case PlaybackState.STATE_REWINDING: case PlaybackState.STATE_SKIPPING_TO_NEXT:
            case PlaybackState.STATE_SKIPPING_TO_PREVIOUS:
            case PlaybackState.STATE_SKIPPING_TO_QUEUE_ITEM: return "playing";
            case PlaybackState.STATE_PAUSED: return "paused";
            case PlaybackState.STATE_STOPPED: case PlaybackState.STATE_NONE:
            case PlaybackState.STATE_ERROR:
            default: return "stopped";
        }
    }

    private static String appLabel(Context ctx, String pkg) {
        try {
            return String.valueOf(ctx.getPackageManager()
                    .getApplicationLabel(ctx.getPackageManager().getApplicationInfo(pkg, 0)));
        } catch (Exception e) { return pkg; }
    }

    private static String metaString(MediaMetadata md, String key) {
        if (md == null) return "";
        try {
            String v = md.getString(key);
            return v == null ? "" : v.trim();
        } catch (Exception e) { return ""; }
    }

    private static String artDataUrl(MediaMetadata md) {
        if (md == null) return null;
        Bitmap bmp = md.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART);
        if (bmp == null) bmp = md.getBitmap(MediaMetadata.METADATA_KEY_ART);
        if (bmp == null) bmp = md.getBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON);
        if (bmp == null) return null;
        try {
            int maxDim = 256;
            int w = bmp.getWidth(), h = bmp.getHeight();
            float scale = Math.min(1f, (float) maxDim / Math.max(w, h));
            if (scale < 1f) {
                Bitmap scaled = Bitmap.createScaledBitmap(bmp, Math.max(1, Math.round(w * scale)),
                        Math.max(1, Math.round(h * scale)), true);
                if (scaled != bmp) bmp.recycle();
                bmp = scaled;
            }
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, 80, baos);
            byte[] bytes = baos.toByteArray();
            if (bytes.length > 60 * 1024) {
                baos.reset();
                bmp.compress(Bitmap.CompressFormat.JPEG, 55, baos);
                bytes = baos.toByteArray();
            }
            return "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
        } catch (Exception e) { return null; }
    }

    /** 设备互联的一次性媒体控制；不触发媒体陪伴的 LLM 事件。 */
    public static JSONObject control(Context ctx, String action, long positionMs) {
        JSONObject out = new JSONObject();
        try {
            MediaSessionManager msm;
            ComponentName cn = new ComponentName(ctx, MediaWatchService.class);
            if (instance != null && instance.msm != null) msm = instance.msm;
            else msm = (MediaSessionManager) ctx.getSystemService(Context.MEDIA_SESSION_SERVICE);
            List<MediaController> list = msm.getActiveSessions(cn);
            if (list == null || list.isEmpty()) {
                out.put("ok", false); out.put("error", "no-active-session");
                return out;
            }
            MediaController c = list.get(0);
            MediaController.TransportControls tc = c.getTransportControls();
            switch (action == null ? "status" : action) {
                case "play-pause":
                    PlaybackState ps = c.getPlaybackState();
                    if (ps != null && ps.getState() == PlaybackState.STATE_PLAYING) tc.pause(); else tc.play();
                    break;
                case "play": tc.play(); break;
                case "pause": tc.pause(); break;
                case "next": tc.skipToNext(); break;
                case "previous": tc.skipToPrevious(); break;
                case "seek": tc.seekTo(Math.max(0, positionMs)); break;
                case "status": break;
                default:
                    out.put("ok", false); out.put("error", "bad-action"); return out;
            }
            if (!"status".equals(action)) {
                try { Thread.sleep(220); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
            }
            JSONObject state = buildMediaJson(ctx, c);
            out.put("ok", state != null);
            if (state != null) out.put("state", state);
            else out.put("error", "no-state");
            return out;
        } catch (SecurityException e) {
            try { out.put("ok", false); out.put("error", "notification-permission-required"); } catch (Exception ignored) {}
            return out;
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", "media-control-failed"); } catch (Exception ignored) {}
            return out;
        }
    }

    private static JSONObject buildMediaJson(Context ctx, MediaController c) {
        if (c == null) return null;
        try {
            MediaMetadata md = c.getMetadata();
            PlaybackState ps = c.getPlaybackState();
            String pkg = String.valueOf(c.getPackageName());
            String title = metaString(md, MediaMetadata.METADATA_KEY_TITLE);
            if (title.isEmpty()) title = metaString(md, MediaMetadata.METADATA_KEY_DISPLAY_TITLE);
            if (title.isEmpty()) title = "未知曲目";
            String artist = metaString(md, MediaMetadata.METADATA_KEY_ARTIST);
            String album = metaString(md, MediaMetadata.METADATA_KEY_ALBUM);
            long duration = -1, position = -1;
            try { if (md != null) duration = md.getLong(MediaMetadata.METADATA_KEY_DURATION); } catch (Exception ignored) {}
            try { if (ps != null) position = ps.getPosition(); } catch (Exception ignored) {}
            JSONObject o = new JSONObject();
            o.put("appPkg", pkg);
            o.put("appName", appLabel(ctx, pkg));
            o.put("kind", VIDEO_PKGS.contains(pkg) ? "video" : "music");
            o.put("title", title);
            o.put("artist", artist);
            o.put("album", album);
            o.put("state", stateOf(ps));
            o.put("position", position);
            o.put("duration", duration);
            o.put("positionTs", SystemClock.elapsedRealtime());
            String art = artDataUrl(md);
            if (art != null) o.put("art", art);
            return o;
        } catch (Exception e) { return null; }
    }
}
