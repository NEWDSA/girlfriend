package com.wanwan.pet;

import android.content.ComponentName;
import android.content.Context;
import android.graphics.Bitmap;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.os.SystemClock;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.util.Base64;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 媒体监听陪伴：通过系统 MediaSession 感知其他 App（网易云/QQ音乐/爱优腾/B站等）
 * 正在播放的媒体元数据与播放状态，经 WanwanNative.pushToJs 回推前端。
 * 只读取系统公开的会话元数据，不访问任何 App 的私有文件或加密缓存。
 * 需要用户在系统设置授予"通知使用权"，服务由系统绑定，被杀后自动重建。
 */
public class MediaWatchService extends NotificationListenerService {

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

    private MediaSessionManager msm;
    private ComponentName listenerComponent;
    private MediaSessionManager.OnActiveSessionsChangedListener sessionsListener;
    private final Map<MediaController, MediaController.Callback> callbacks = new HashMap<>();
    private String lastPushKey = "";

    public static boolean isConnected() { return instance != null; }

    /** 通知使用权是否已授予 */
    public static boolean granted(Context ctx) {
        try {
            String flat = Settings.Secure.getString(
                    ctx.getContentResolver(), "enabled_notification_listeners");
            return flat != null && flat.contains(ctx.getPackageName());
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public void onListenerConnected() {
        instance = this;
        listenerComponent = new ComponentName(this, MediaWatchService.class);
        msm = (MediaSessionManager) getSystemService(Context.MEDIA_SESSION_SERVICE);
        sessionsListener = this::onSessionsChanged;
        try {
            msm.addOnActiveSessionsChangedListener(sessionsListener, listenerComponent);
            onSessionsChanged(msm.getActiveSessions(listenerComponent));
        } catch (Exception ignored) {
            // 权限被撤销等情况：静默等待下一次 onListenerConnected
        }
    }

    @Override
    public void onListenerDisconnected() {
        cleanup();
        instance = null;
    }

    @Override
    public void onDestroy() {
        cleanup();
        instance = null;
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

    /** 重新计算当前会话（活跃列表按最近播放排序，取第一个），状态/曲目变化才推送 */
    private void evaluate() {
        List<MediaController> list;
        try {
            list = msm.getActiveSessions(listenerComponent);
        } catch (Exception e) {
            return;
        }
        if (list == null || list.isEmpty()) {
            if (!"__none__".equals(lastPushKey)) {
                lastPushKey = "__none__";
                WanwanNative.pushToJs("window.__wanwanMediaUpdate && window.__wanwanMediaUpdate({active:false})");
            }
            return;
        }
        JSONObject media = buildMediaJson(this, list.get(0));
        if (media == null) return;
        String key = media.optString("appPkg") + "|" + media.optString("title") + "|" + media.optString("state");
        if (key.equals(lastPushKey)) return;
        lastPushKey = key;
        JSONObject wrap = new JSONObject();
        try {
            wrap.put("active", true);
            wrap.put("media", media);
        } catch (Exception ignored) {}
        WanwanNative.pushToJs("window.__wanwanMediaUpdate && window.__wanwanMediaUpdate(" + wrap + ")");
    }

    /** 前端主动查询的快照（WanwanNative.mediaWatchStatus 调用），服务未连接时也能用 */
    public static JSONObject snapshot(Context ctx) {
        JSONObject out = new JSONObject();
        try {
            out.put("ok", true);
            boolean g = granted(ctx);
            out.put("granted", g);
            out.put("connected", instance != null);
            if (!g) {
                out.put("active", false);
                return out;
            }
            try {
                MediaSessionManager m = (MediaSessionManager) ctx.getSystemService(Context.MEDIA_SESSION_SERVICE);
                ComponentName cn = new ComponentName(ctx, MediaWatchService.class);
                List<MediaController> list = m.getActiveSessions(cn);
                if (list == null || list.isEmpty()) {
                    out.put("active", false);
                    return out;
                }
                JSONObject media = buildMediaJson(ctx, list.get(0));
                out.put("active", media != null);
                if (media != null) out.put("media", media);
            } catch (SecurityException se) {
                // 权限在查询瞬间被撤销
                out.put("granted", false);
                out.put("active", false);
            }
        } catch (Exception e) {
            try { out.put("ok", false); out.put("error", String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out;
    }

    // ---------- 媒体元数据组装 ----------

    private static String stateOf(PlaybackState ps) {
        if (ps == null) return "unknown";
        switch (ps.getState()) {
            case PlaybackState.STATE_PLAYING:
            case PlaybackState.STATE_BUFFERING:
            case PlaybackState.STATE_CONNECTING:
            case PlaybackState.STATE_FAST_FORWARDING:
            case PlaybackState.STATE_REWINDING:
            case PlaybackState.STATE_SKIPPING_TO_NEXT:
            case PlaybackState.STATE_SKIPPING_TO_PREVIOUS:
            case PlaybackState.STATE_SKIPPING_TO_QUEUE_ITEM:
                return "playing";
            case PlaybackState.STATE_PAUSED:
                return "paused";
            case PlaybackState.STATE_STOPPED:
            case PlaybackState.STATE_NONE:
            case PlaybackState.STATE_ERROR:
            default:
                return "stopped";
        }
    }

    private static String appLabel(Context ctx, String pkg) {
        try {
            return String.valueOf(ctx.getPackageManager()
                    .getApplicationLabel(ctx.getPackageManager().getApplicationInfo(pkg, 0)));
        } catch (Exception e) {
            return pkg;
        }
    }

    private static String metaString(MediaMetadata md, String key) {
        if (md == null) return "";
        try {
            String v = md.getString(key);
            return v == null ? "" : v.trim();
        } catch (Exception e) {
            return "";
        }
    }

    /** 封面压缩为 256px/JPEG dataURL，控制 evaluateJavascript 传输体积 */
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
            // 超 60KB 再降一档质量
            if (bytes.length > 60 * 1024) {
                baos.reset();
                bmp.compress(Bitmap.CompressFormat.JPEG, 55, baos);
                bytes = baos.toByteArray();
            }
            return "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
        } catch (Exception e) {
            return null;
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
        } catch (Exception e) {
            return null;
        }
    }
}
