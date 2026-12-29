package com.dafeiyu.pet;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.DhcpInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;

import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.Signature;
import java.util.Enumeration;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/** 与电脑端保持一条双向任务长连接。投屏采集由 MirrorService 负责，触控注入不在本类中。 */
public class DeviceLinkService extends Service {
    private static final String TAG = "WanwanLink";
    private static final String PREF = "wwp_link";
    private static final String ACTION_RESTART = "com.dafeiyu.pet.link.RESTART";
    private static final int NOTIFICATION_ID = 78;
    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");
    private static final long[] BACKOFF = {3000, 5000, 10000, 20000, 40000, 60000};
    // 可信设备免配对码：设备密钥（AndroidKeyStore，不可导出）+ 局域网发现。
    private static final String TRUST_KEY_ALIAS = "dafeiyu_link_trust";
    private static final int DISCOVERY_PORT = 47820;
    private static final String DISCOVERY_PROTOCOL = "DAFEIYU_DISCOVER_v1";
    private static final long SESSION_TTL_MS = 24L * 60 * 60 * 1000;

    private static volatile DeviceLinkService instance;
    private static volatile boolean connected;
    private static volatile String statusText = "未连接";
    private static volatile String lastError = "";
    private static volatile String desktopName = "";
    private static final org.json.JSONArray pendingOffers = new org.json.JSONArray();

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService tasks = Executors.newSingleThreadExecutor();
    private final ExecutorService transfers = Executors.newCachedThreadPool();
    private OkHttpClient http;
    private WebSocket socket;
    private WifiManager.WifiLock wifiLock;
    private android.os.PowerManager.WakeLock wakeLock;
    private int generation;
    private int backoffIndex;
    private boolean stopped;
    private boolean authenticating;
    private final java.util.LinkedHashMap<String, Long> seenTaskIds = new java.util.LinkedHashMap<>();
    private String host = "";
    private int port = 47820;

    public static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    public static boolean isEnabled(Context ctx) {
        return prefs(ctx).getBoolean("enabled", false);
    }

    /** 供本应用 WebView 调用桌面 RPC 时使用的鉴权头；token 不出原生层存储。 */
    public static String authHeader(Context ctx) {
        try {
            SharedPreferences sp = prefs(ctx);
            // 免码换来的短时 token 优先；过期或没有则回退到配对时的长期 token。
            String session = sp.getString("session_token", "");
            long expires = sp.getLong("session_expires_at", 0L);
            if (session != null && !session.isEmpty() && expires > System.currentTimeMillis()) {
                return "Bearer " + session;
            }
            String token = sp.getString("token", "");
            if (token == null || token.isEmpty()) return "";
            return "Bearer " + token;
        } catch (Exception e) {
            return "";
        }
    }

    public static boolean isPaired(Context ctx) {
        SharedPreferences sp = prefs(ctx);
        return !sp.getString("device_id", "").isEmpty() && !sp.getString("token", "").isEmpty();
    }

    /**
     * 设备信任密钥。放在独立静态类里，低版本 API 不会因为类加载失败而崩。
     * 私钥留在 AndroidKeyStore，不导出、不进备份；重装 App 后密钥消失，需要重新配对一次。
     */
    private static final class TrustKeys {
        static KeyPair get() {
            try {
                KeyStore store = KeyStore.getInstance("AndroidKeyStore");
                store.load(null);
                KeyStore.Entry entry = store.getEntry(TRUST_KEY_ALIAS, null);
                if (entry instanceof KeyStore.PrivateKeyEntry) {
                    KeyStore.PrivateKeyEntry pk = (KeyStore.PrivateKeyEntry) entry;
                    return new KeyPair(pk.getCertificate().getPublicKey(), pk.getPrivateKey());
                }
            } catch (Throwable ignored) {}
            try {
                android.security.keystore.KeyGenParameterSpec spec =
                        new android.security.keystore.KeyGenParameterSpec.Builder(
                                TRUST_KEY_ALIAS,
                                android.security.keystore.KeyProperties.PURPOSE_SIGN
                                        | android.security.keystore.KeyProperties.PURPOSE_VERIFY)
                                .setAlgorithmParameterSpec(new java.security.spec.ECGenParameterSpec("secp256r1"))
                                .setDigests(android.security.keystore.KeyProperties.DIGEST_SHA256)
                                .build();
                KeyPairGenerator gen = KeyPairGenerator.getInstance("EC", "AndroidKeyStore");
                gen.initialize(spec);
                return gen.generateKeyPair();
            } catch (Throwable ignored) {}
            return null;
        }

        static String publicKeyBase64() {
            try {
                KeyPair kp = get();
                if (kp == null) return "";
                return Base64.encodeToString(kp.getPublic().getEncoded(), Base64.NO_WRAP);
            } catch (Throwable ignored) {
                return "";
            }
        }

        static String sign(String payload) {
            try {
                KeyPair kp = get();
                if (kp == null) return "";
                Signature sig = Signature.getInstance("SHA256withECDSA");
                sig.initSign(kp.getPrivate());
                sig.update(payload.getBytes("UTF-8"));
                return Base64.encodeToString(sig.sign(), Base64.NO_WRAP);
            } catch (Throwable ignored) {
                return "";
            }
        }

        static void delete() {
            try {
                KeyStore store = KeyStore.getInstance("AndroidKeyStore");
                store.load(null);
                if (store.containsAlias(TRUST_KEY_ALIAS)) store.deleteEntry(TRUST_KEY_ALIAS);
            } catch (Throwable ignored) {}
        }
    }

    /** 本机是否已具备免码连接能力（有设备密钥且已配对）。 */
    public static boolean isTrustedReady(Context ctx) {
        try {
            SharedPreferences sp = prefs(ctx);
            return !sp.getString("device_id", "").isEmpty()
                    && !sp.getString("public_key", "").isEmpty();
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** 免码换来的短时 token 是否仍然有效。 */
    public static boolean sessionValid(Context ctx) {
        try {
            SharedPreferences sp = prefs(ctx);
            String token = sp.getString("session_token", "");
            long expires = sp.getLong("session_expires_at", 0L);
            return token != null && !token.isEmpty() && expires > System.currentTimeMillis();
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** 建立长连接时使用的凭据：优先免码短时 token，没有或过期则用配对时的长期 token。 */
    static String activeToken(Context ctx) {
        try {
            SharedPreferences sp = prefs(ctx);
            String session = sp.getString("session_token", "");
            long expires = sp.getLong("session_expires_at", 0L);
            if (session != null && !session.isEmpty() && expires > System.currentTimeMillis()) return session;
            return sp.getString("token", "");
        } catch (Throwable ignored) {
            return "";
        }
    }

    public static void ensure(Context ctx) {
        ensure(ctx, false);
    }

    private static void ensure(Context ctx, boolean restart) {
        try {
            if (isEnabled(ctx) && isPaired(ctx)) {
                Intent intent = new Intent(ctx, DeviceLinkService.class);
                if (restart) intent.setAction(ACTION_RESTART);
                ContextCompat.startForegroundService(ctx, intent);
            }
        } catch (Throwable t) {
            Log.w(TAG, "ensure failed: " + t.getClass().getSimpleName());
        }
    }

    public static void setEnabled(Context ctx, boolean on) {
        prefs(ctx).edit().putBoolean("enabled", on).apply();
        if (on) ensure(ctx);
        else {
            try { ctx.stopService(new Intent(ctx, DeviceLinkService.class)); } catch (Throwable ignored) {}
            connected = false;
            statusText = "已关闭";
            emitState();
        }
    }

    public static JSONObject stateJson(Context ctx) {
        try {
            SharedPreferences sp = prefs(ctx);
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("supported", true);
            o.put("enabled", sp.getBoolean("enabled", false));
            o.put("paired", isPaired(ctx));
            o.put("connected", connected && instance != null);
            o.put("connecting", instance != null && !connected);
            o.put("host", sp.getString("host", ""));
            o.put("port", sp.getInt("port", 47820));
            o.put("deviceId", sp.getString("device_id", ""));
            o.put("deviceName", sp.getString("device_name", android.os.Build.MODEL));
            o.put("desktopName", desktopName);
            o.put("status", statusText);
            o.put("lastError", lastError);
            o.put("mirrorActive", MirrorService.isActive());
            o.put("controlEnabled", RemoteControlService.isEnabled(ctx));
            o.put("controlConnected", RemoteControlService.isConnected());
            // 免码连接相关状态
            o.put("trusted", isTrustedReady(ctx));
            o.put("sessionValid", sessionValid(ctx));
            o.put("sessionExpiresAt", sp.getLong("session_expires_at", 0L));
            o.put("lastPeerIp", sp.getString("last_peer_ip", ""));
            return o;
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    static void emitState() {
        try {
            Context ctx = instance != null ? instance : null;
            if (ctx == null) return;
            JSONObject state = stateJson(ctx);
            WanwanNative.pushToJs("window.__wanwanLinkState && window.__wanwanLinkState(" + state + ")");
            NotificationHelper.refresh(ctx);
        } catch (Throwable ignored) {}
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        Notifier.channels(this);
        http = new OkHttpClient.Builder()
                .connectTimeout(12, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.MILLISECONDS)
                .pingInterval(20, TimeUnit.SECONDS)
                .retryOnConnectionFailure(true)
                .build();
        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "dafeiyu-link");
                wifiLock.setReferenceCounted(false);
            }
        } catch (Throwable ignored) {}
        try {
            android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "dafeiyu:device-link");
                wakeLock.setReferenceCounted(false);
            }
        } catch (Throwable ignored) {}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            startForeground(NOTIFICATION_ID, Notifier.linkStatus(this, statusText));
        } catch (Throwable t) {
            Log.w(TAG, "startForeground failed: " + t.getClass().getSimpleName());
        }
        SharedPreferences sp = prefs(this);
        host = sp.getString("host", "").trim();
        port = sp.getInt("port", 47820);
        if (!sp.getBoolean("enabled", false) || !isPaired(this) || host.isEmpty()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        acquireWifiLock();
        // MainActivity.onCreate、配对成功和开机广播可能连续 ensure。已有连接/正在连接时
        // 重复 startService 不应generation++并主动踢掉自己，否则启动后会出现 restart 竞争。
        boolean restart = intent != null && ACTION_RESTART.equals(intent.getAction());
        if (!restart && !stopped && generation > 0 && (connected || authenticating || socket != null)) {
            Log.i(TAG, "onStartCommand ignored: link already active gen=" + generation);
            return START_STICKY;
        }
        stopped = false;
        generation++;
        try { if (socket != null) socket.close(1000, "restart"); } catch (Exception ignored) {}
        socket = null;
        connect(generation);
        return START_STICKY;
    }

    private void acquireWifiLock() {
        try { if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire(); } catch (Throwable ignored) {}
        try { if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire(); } catch (Throwable ignored) {}
    }

    private void releaseWifiLock() {
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (Throwable ignored) {}
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Throwable ignored) {}
    }

    private void connect(final int gen) {
        if (stopped || gen != generation) return;
        SharedPreferences sp = prefs(this);
        host = sp.getString("host", host).trim();
        port = sp.getInt("port", port);
        if (host.isEmpty()) return;
        connected = false;
        authenticating = false;
        statusText = "正在连接电脑…";
        lastError = "";
        emitState();
        String url = "ws://" + host + ":" + port + "/v1/ws";
        Request request;
        try {
            request = new Request.Builder().url(url).build();
        } catch (Exception e) {
            failLater(gen, "电脑地址格式不正确");
            return;
        }
        try {
            http.newWebSocket(request, new WebSocketListener() {
                @Override public void onOpen(WebSocket webSocket, Response response) {
                    if (gen != generation || stopped) {
                        webSocket.close(1000, "stale");
                        return;
                    }
                    socket = webSocket;
                    authenticating = true;
                    statusText = "正在验证配对…";
                    JSONObject auth = new JSONObject();
                    try {
                        auth.put("type", "auth");
                        auth.put("deviceId", prefs(DeviceLinkService.this).getString("device_id", ""));
                        auth.put("token", activeToken(DeviceLinkService.this));
                        webSocket.send(auth.toString());
                    } catch (Exception ignored) {}
                    emitState();
                }

                @Override public void onMessage(WebSocket webSocket, String text) {
                    if (gen != generation) return;
                    handleMessage(webSocket, text);
                }

                @Override public void onClosing(WebSocket webSocket, int code, String reason) {
                    webSocket.close(1000, null);
                    onClosed(webSocket, code, reason);
                }

                @Override public void onClosed(WebSocket webSocket, int code, String reason) {
                    if (gen != generation || stopped) {
                        if (socket == webSocket) socket = null;
                        return;
                    }
                    if (socket == webSocket) socket = null;
                    connected = false;
                    authenticating = false;
                    if (code == 4003 || code == 4004) {
                        if (code == 4004) {
                            lastError = "配对已被电脑移除";
                            statusText = "需要重新配对";
                            unpair(DeviceLinkService.this, false);
                            prefs(DeviceLinkService.this).edit().putBoolean("enabled", false).apply();
                            stopped = true;
                            emitState();
                            stopSelf();
                            return;
                        }
                        // 4003 有两种可能：电脑重启后短时 token 失效，或长期 token 真被撤销。
                        // 先丢掉短时 token，用配对时的长期 token 重试一次，再判断要不要重新配对。
                        SharedPreferences sp = prefs(DeviceLinkService.this);
                        String session = sp.getString("session_token", "");
                        if (session != null && !session.isEmpty()) {
                            sp.edit().remove("session_token").remove("session_expires_at").apply();
                            lastError = "免码凭证已过期，正在用配对凭证重连";
                            statusText = "正在重新连接电脑";
                            emitState();
                            scheduleRetry(gen);
                            return;
                        }
                        lastError = "配对令牌无效";
                        statusText = "需要重新配对";
                        prefs(DeviceLinkService.this).edit().putBoolean("enabled", false).apply();
                        stopped = true;
                        emitState();
                        stopSelf();
                        return;
                    }
                    statusText = "连接已断开，等待重连";
                    emitState();
                    MirrorService.stopOnDisconnect();
                    scheduleRetry(gen);
                }

                @Override public void onFailure(WebSocket webSocket, Throwable t, Response response) {
                    if (gen != generation || stopped) {
                        if (socket == webSocket) socket = null;
                        return;
                    }
                    if (socket == webSocket) socket = null;
                    connected = false;
                    authenticating = false;
                    lastError = "无法连接电脑";
                    statusText = "等待重连";
                    emitState();
                    MirrorService.stopOnDisconnect();
                    scheduleRetry(gen);
                }
            });
        } catch (Throwable t) {
            failLater(gen, "连接失败");
        }
    }

    private void failLater(int gen, String message) {
        lastError = message;
        statusText = "等待重连";
        emitState();
        scheduleRetry(gen);
    }

    private void scheduleRetry(final int gen) {
        if (stopped || gen != generation) return;
        final long delay = BACKOFF[Math.min(backoffIndex++, BACKOFF.length - 1)];
        handler.removeCallbacksAndMessages(null);
        handler.postDelayed(() -> {
            if (!stopped && gen == generation) connect(gen);
        }, delay);
    }

    private void handleMessage(final WebSocket ws, String raw) {
        try {
            JSONObject msg = new JSONObject(raw);
            String type = msg.optString("type", "");
            if ("ready".equals(type)) {
                connected = true;
                authenticating = false;
                backoffIndex = 0;
                desktopName = msg.optString("desktopName", "我的电脑");
                statusText = "已连接 " + desktopName;
                lastError = "";
                emitState();
                sendControlStatus();
                return;
            }
            if ("pong".equals(type)) return;
            if ("rtc-signal".equals(type)) {
                String direction = msg.optString("direction", "");
                if ("phone-screen".equals(direction)) {
                    MirrorService.onRtcSignal(msg);
                } else if ("pc-screen".equals(direction)) {
                    WanwanNative.pushToJs("window.__wanwanLinkEvent && window.__wanwanLinkEvent(" + msg + ")");
                }
                return;
            }
            if ("rtc-signal-error".equals(type)) {
                WanwanNative.pushToJs("window.__wanwanLinkEvent && window.__wanwanLinkEvent(" + msg + ")");
                return;
            }
            if ("ping".equals(type)) {
                JSONObject pong = new JSONObject().put("type", "pong");
                ws.send(pong.toString());
                return;
            }
            if ("control".equals(type)) {
                final String requestId = msg.optString("requestId", "");
                final String action = msg.optString("action", "");
                final JSONObject args = msg.optJSONObject("args");
                if (requestId.isEmpty() || action.isEmpty()) return;
                RemoteControlService.performAction(action, args == null ? new JSONObject() : args,
                        (ok, message) -> sendControlResult(ws, requestId, ok, message));
                return;
            }
            if ("task".equals(type)) {
                final String id = msg.optString("id", "");
                final String action = msg.optString("action", "");
                final JSONObject args = msg.optJSONObject("args");
                if (id.isEmpty() || action.isEmpty()) return;
                synchronized (seenTaskIds) {
                    long now = System.currentTimeMillis();
                    java.util.Iterator<java.util.Map.Entry<String, Long>> it = seenTaskIds.entrySet().iterator();
                    while (it.hasNext()) {
                        if (now - it.next().getValue() > 24 * 60 * 60 * 1000L) it.remove();
                    }
                    if (seenTaskIds.containsKey(id)) {
                        JSONObject duplicate = new JSONObject();
                        duplicate.put("type", "task-result");
                        duplicate.put("id", id);
                        duplicate.put("ok", true);
                        duplicate.put("message", "duplicate-ignored");
                        duplicate.put("duplicate", true);
                        ws.send(duplicate.toString());
                        return;
                    }
                    seenTaskIds.put(id, now);
                    if (seenTaskIds.size() > 1000) {
                        java.util.Iterator<String> oldest = seenTaskIds.keySet().iterator();
                        if (oldest.hasNext()) { oldest.next(); oldest.remove(); }
                    }
                }
                tasks.execute(() -> executeTask(ws, id, action, args == null ? new JSONObject() : args));
                return;
            }
            if ("task-result".equals(type)) {
                String id = msg.optString("id", "");
                JSONObject result = new JSONObject();
                result.put("type", "result");
                result.put("requestId", id);
                result.put("ok", msg.optBoolean("ok", false));
                result.put("message", msg.optString("message", ""));
                WanwanNative.pushToJs("window.__wanwanLinkResult && window.__wanwanLinkResult(" + result + ")");
                return;
            }
            if ("file-offer".equals(type) || "file-decision".equals(type)
                    || "media-result".equals(type) || "media-state".equals(type)
                    || "pc-screen".equals(type) || "pc-control-result".equals(type)
                    || "relay".equals(type)) {
                if ("file-offer".equals(type)) {
                    synchronized (pendingOffers) {
                        pendingOffers.put(msg);
                        while (pendingOffers.length() > 20) pendingOffers.remove(0);
                    }
                }
                WanwanNative.pushToJs("window.__wanwanLinkEvent && window.__wanwanLinkEvent(" + msg + ")");
                if ("file-offer".equals(type) && !FloatingPetService.appForeground) {
                    JSONObject file = msg.optJSONObject("file");
                    String name = file != null ? file.optString("name", "文件") : "文件";
                    Notifier.show(this, "电脑发来文件", name + " · 打开大肥鱼的设备互联页确认接收");
                }
            }
            // 电脑端发来的媒体控制命令（手机端执行 MediaWatchService.control 并回结果）
            else if ("media-command".equals(type)) {
                String requestId = msg.optString("requestId", "");
                String action = msg.optString("action", "status");
                long position = 0;
                try {
                    JSONObject args = msg.optJSONObject("args");
                    if (args != null) position = args.optLong("position", 0);
                } catch (Exception ignored) {}
                JSONObject r = DeviceLinkService.mediaControl(this, action, position);
                JSONObject result = new JSONObject();
                try {
                    result.put("type", "media-result");
                    if (!requestId.isEmpty()) result.put("requestId", requestId);
                    if (r != null) {
                        result.put("ok", r.optBoolean("ok", false));
                        if (r.has("state")) result.put("state", r.get("state"));
                        if (r.has("error")) result.put("error", r.get("error"));
                    } else {
                        result.put("ok", false); result.put("error", "media-control-failed");
                    }
                    ws.send(result.toString());
                } catch (Exception ignored) {}
                // 控制动作会触发 MediaSession 变化，evaluate() 会自动 relay 更新给电脑；
                // 这里额外推一次 media-state 让电脑端立刻拿到最新快照，不必等下一个 evaluate 周期。
                try {
                    JSONObject snap = MediaWatchService.snapshot(this);
                    if (snap != null) {
                        JSONObject wrap = new JSONObject();
                        wrap.put("type", "media-state");
                        if (snap.optBoolean("active", false) && snap.has("media")) {
                            wrap.put("state", snap.get("media"));
                        }
                        ws.send(wrap.toString());
                    }
                } catch (Exception ignored) {}
            }
        } catch (Exception e) {
            Log.w(TAG, "bad message: " + e.getClass().getSimpleName());
        }
    }

    private void executeTask(WebSocket ws, String id, String action, JSONObject args) {
        boolean ok;
        String message;
        try {
            switch (action) {
                case "phone.ping":
                    ok = true;
                    message = "手机在线";
                    break;
                case "phone.notify": {
                    String title = clip(args.optString("title", "来自电脑的任务"), 80);
                    String body = clip(args.optString("body", ""), 1000);
                    if (body.isEmpty()) { ok = false; message = "通知内容为空"; break; }
                    Notifier.show(this, title, body);
                    ok = true;
                    message = "手机已显示通知";
                    break;
                }
                case "phone.speak": {
                    String text = clip(args.optString("text", ""), 4000);
                    if (text.isEmpty()) { ok = false; message = "播报内容为空"; break; }
                    Tts.init(getApplicationContext());
                    Tts.speak(text);
                    ok = true;
                    message = "已交给手机语音播报";
                    break;
                }
                case "phone.openUrl": {
                    String url = safeHttpUrl(args.optString("url", ""));
                    if (url.isEmpty()) { ok = false; message = "只允许 HTTP/HTTPS 网址"; break; }
                    boolean foreground = FloatingPetService.appForeground;
                    if (!foreground) Notifier.showLink(this, "电脑发来一个链接", url, url, false);
                    if (foreground) {
                        Intent open = new Intent(this, WebBrowserActivity.class);
                        open.putExtra(WebBrowserActivity.EXTRA_URL, url);
                        open.putExtra(WebBrowserActivity.EXTRA_TITLE, "电脑发来的网页");
                        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(open);
                        message = "已在手机上打开网页";
                    } else {
                        message = "已显示通知，点击后打开网页";
                    }
                    ok = true;
                    break;
                }
                case "phone.forwardToWanwan": {
                    String text = clip(args.optString("text", ""), 4000);
                    if (text.isEmpty()) { ok = false; message = "文字内容为空"; break; }
                    if (FloatingPetService.appForeground && MainActivity.mainWebView != null) {
                        String promptId = "p_" + System.currentTimeMillis() + "_" + (int) (Math.random() * 10000);
                        JSONObject pending = new JSONObject().put("id", promptId).put("text", text);
                        prefs(this).edit().putString("pending_prompt", pending.toString()).apply();
                        JSONObject event = new JSONObject().put("id", promptId).put("text", text);
                        WanwanNative.pushToJs("window.__wanwanLinkPrompt && window.__wanwanLinkPrompt(" + event + ")");
                        message = "已交给手机端大肥鱼";
                    } else {
                        String promptId = "p_" + System.currentTimeMillis() + "_" + (int) (Math.random() * 10000);
                        JSONObject pending = new JSONObject().put("id", promptId).put("text", text);
                        prefs(this).edit().putString("pending_prompt", pending.toString()).apply();
                        Notifier.showPrompt(this, text);
                        message = "手机在后台，已显示通知；点击后交给大肥鱼";
                    }
                    ok = true;
                    break;
                }
                case "phone.mirrorStart": {
                    String uploadUrl = args.optString("uploadUrl", "");
                    String uploadToken = args.optString("uploadToken", "");
                    JSONObject r = MirrorService.startFromLink(this, uploadUrl, uploadToken,
                            args.optInt("fps", 10), args.optInt("maxWidth", 960), args.optInt("quality", 60),
                            args.optString("transport", "auto"));
                    ok = r.optBoolean("ok", false);
                    message = r.optString("message", ok ? "已请求投屏" : "投屏启动失败");
                    break;
                }
                case "phone.mirrorStop": {
                    MirrorService.stopFromLink(this);
                    ok = true;
                    message = "手机投屏已停止";
                    break;
                }
                case "phone.openControlSettings": {
                    boolean opened = WanwanNative.openAccessibilitySettings(this);
                    ok = opened;
                    message = opened ? "已打开手机无障碍设置，请手动启用大肥鱼远程触控" : "无法打开无障碍设置";
                    break;
                }
                default:
                    ok = false;
                    message = "手机暂不支持这个动作";
            }
        } catch (Exception e) {
            ok = false;
            message = "执行失败：" + e.getClass().getSimpleName();
        }
        try {
            JSONObject result = new JSONObject();
            result.put("type", "task-result");
            result.put("id", id);
            result.put("ok", ok);
            result.put("message", message);
            ws.send(result.toString());
        } catch (Exception ignored) {}
    }

    public static String safeHttpUrl(String raw) {
        try {
            String s = raw == null ? "" : raw.trim();
            android.net.Uri u = android.net.Uri.parse(s);
            String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(java.util.Locale.ROOT);
            if ((scheme.equals("http") || scheme.equals("https")) && u.getHost() != null) return s;
        } catch (Exception ignored) {}
        return "";
    }

    private static String clip(String s, int max) {
        if (s == null) return "";
        s = s.trim();
        return s.length() <= max ? s : s.substring(0, max);
    }

    /** 由 WebView 调用；requestId 用于把电脑端结果回传给具体 Promise。 */
    public boolean sendTask(String requestId, String action, String argsJson) {
        WebSocket ws = socket;
        if (!connected || ws == null) return false;
        try {
            JSONObject args = new JSONObject(argsJson == null || argsJson.isEmpty() ? "{}" : argsJson);
            JSONObject msg = new JSONObject();
            msg.put("type", "task");
            msg.put("id", requestId);
            msg.put("action", action);
            msg.put("args", args);
            return ws.send(msg.toString());
        } catch (Exception e) {
            return false;
        }
    }

    public static boolean sendTaskFromContext(Context ctx, String requestId, String action, String argsJson) {
        DeviceLinkService s = instance;
        return s != null && s.sendTask(requestId, action, argsJson);
    }

    /** 高频电脑触控指令：与任务历史分离，requestId 用于匹配逐条执行结果。 */
    public static boolean sendPcControlFromContext(Context ctx, String requestId, String action, String argsJson) {
        DeviceLinkService s = instance;
        WebSocket ws = s != null ? s.socket : null;
        if (s == null || !s.connected || ws == null) return false;
        try {
            JSONObject args = new JSONObject(argsJson == null || argsJson.isEmpty() ? "{}" : argsJson);
            JSONObject msg = new JSONObject();
            msg.put("type", "pc-control");
            msg.put("requestId", requestId);
            msg.put("action", action);
            msg.put("args", args);
            // 高频移动的合并/序号字段由 Web 输入状态机提供，不能在原生桥丢失。
            if (args.has("noAck") || args.has("__noAck")) {
                msg.put("noAck", args.optBoolean("noAck", args.optBoolean("__noAck", false)));
                args.remove("noAck");
                args.remove("__noAck");
            }
            if (args.has("seq") || args.has("__seq")) {
                msg.put("seq", args.optLong("seq", args.optLong("__seq", 0)));
                args.remove("seq");
                args.remove("__seq");
            }
            return ws.send(msg.toString());
        } catch (Exception e) {
            return false;
        }
    }

    public static String takePendingOffers() {
        synchronized (pendingOffers) {
            String raw = pendingOffers.toString();
            while (pendingOffers.length() > 0) pendingOffers.remove(0);
            return raw;
        }
    }

    /** 无障碍服务连接状态变化时通知电脑，并刷新手机面板。 */
    public static void sendControlStatus() {
        try {
            Context ctx = instance;
            if (ctx != null) {
                JSONObject payload = RemoteControlService.statusJson(ctx);
                payload.put("type", "status");
                JSONObject msg = new JSONObject();
                msg.put("type", "relay");
                msg.put("kind", "control-status");
                msg.put("payload", payload);
                sendRawFromContext(ctx, msg.toString());
                emitState();
            }
        } catch (Exception ignored) {}
    }

    private static void sendControlResult(WebSocket ws, String requestId, boolean ok, String message) {
        try {
            JSONObject result = new JSONObject();
            result.put("type", "control-result");
            result.put("requestId", requestId);
            result.put("ok", ok);
            result.put("message", clipStatic(message, 300));
            ws.send(result.toString());
        } catch (Exception ignored) {}
    }

    public static boolean sendRawFromContext(Context ctx, String json) {
        DeviceLinkService s = instance;
        if (s == null || !s.connected || s.socket == null) return false;
        try { return s.socket.send(json); } catch (Exception e) { return false; }
    }

    public static void sendRtcReady(String direction) {
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "rtc-ready");
            msg.put("direction", direction);
            sendRawFromContext(instance, msg.toString());
        } catch (Exception ignored) {}
    }

    /** 投屏服务把尺寸、授权或采集中断状态通过 relay 告知电脑端。 */
    public static void sendMirrorStatus(String state, String message) {
        sendMirrorStatus(state, message, 0, 0);
    }

    public static void sendMirrorStatus(String state, String message, int width, int height) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("type", "status");
            payload.put("state", state);
            payload.put("message", message == null ? "" : clipStatic(message, 300));
            if (width > 0 && height > 0) {
                payload.put("width", width);
                payload.put("height", height);
            }
            JSONObject msg = new JSONObject();
            msg.put("type", "relay");
            msg.put("kind", "mirror-status");
            msg.put("payload", payload);
            sendRawFromContext(instance, msg.toString());
            emitState();
        } catch (Exception ignored) {}
    }

    /** 实际成功上报的帧统计，不把目标 fps 当成实际 fps。 */
    public static void sendMirrorStats(double actualFps, int frames, long bytes, int lastFrameBytes) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("type", "stats");
            payload.put("actualFps", actualFps);
            payload.put("frames", frames);
            payload.put("bytes", bytes);
            payload.put("lastFrameBytes", lastFrameBytes);
            JSONObject msg = new JSONObject();
            msg.put("type", "relay");
            msg.put("kind", "mirror-stats");
            msg.put("payload", payload);
            sendRawFromContext(instance, msg.toString());
        } catch (Exception ignored) {}
    }

    private static String clipStatic(String s, int max) {
        if (s == null) return "";
        return s.length() <= max ? s : s.substring(0, max);
    }

    public static JSONObject mediaControl(Context ctx, String action, long position) {
        return MediaWatchService.control(ctx, action, position);
    }

    /** 通用 relay 发送：MediaWatchService / 其他 Service 往电脑端广播状态变化。 */
    public static void sendRelay(String kind, Object payload) {
        if (kind == null || kind.isEmpty()) return;
        try {
            JSONObject msg = new JSONObject();
            msg.put("type", "relay");
            msg.put("kind", kind);
            msg.put("payload", payload == null ? JSONObject.NULL : payload);
            sendRawFromContext(instance, msg.toString());
        } catch (Exception ignored) {}
    }

    public static void downloadFile(Context ctx, String requestId, String url, String name, long size) {
        Context app = ctx.getApplicationContext();
        DeviceLinkService service = instance;
        if (service == null) {
            try {
                JSONObject r = new JSONObject();
                r.put("ok", false); r.put("requestId", requestId); r.put("error", "service-stopped");
                WanwanNative.pushToJs("window.__wanwanLinkDownloadDone && window.__wanwanLinkDownloadDone(" + r + ")");
            } catch (Exception ignored) {}
            return;
        }
        service.transfers.execute(() -> {
            try {
                JSONObject result = LinkTransfer.download(app, url, name, size, (done, total) -> {
                    try {
                        JSONObject p = new JSONObject();
                        p.put("requestId", requestId);
                        p.put("done", done); p.put("total", total);
                        WanwanNative.pushToJs("window.__wanwanLinkDownloadProgress && window.__wanwanLinkDownloadProgress(" + p + ")");
                    } catch (Exception ignored) {}
                });
                result.put("requestId", requestId);
                result.put("name", name);
                WanwanNative.pushToJs("window.__wanwanLinkDownloadDone && window.__wanwanLinkDownloadDone(" + result + ")");
                Notifier.show(app, "文件已接收", name + " · 可在设备互联页打开");
            } catch (Exception e) {
                try {
                    JSONObject r = new JSONObject();
                    r.put("ok", false); r.put("requestId", requestId);
                    r.put("error", e.getClass().getSimpleName());
                    WanwanNative.pushToJs("window.__wanwanLinkDownloadDone && window.__wanwanLinkDownloadDone(" + r + ")");
                } catch (Exception ignored) {}
                Notifier.show(app, "文件接收失败", name);
            }
        });
    }

    public static JSONObject pair(Context ctx, String host, int port, String code, String name) {
        OkHttpClient client = new OkHttpClient.Builder()
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(20, TimeUnit.SECONDS)
                .build();
        JSONObject out = new JSONObject();
        try {
            JSONObject body = new JSONObject();
            body.put("code", code);
            body.put("name", name);
            body.put("model", Build.BRAND + " " + Build.MODEL);
            body.put("platform", "phone");
            // 交换设备公钥，建立长期信任：之后同网段可以免 6 位码连接。
            String publicKey = TrustKeys.publicKeyBase64();
            if (!publicKey.isEmpty()) body.put("publicKey", publicKey);
            Request request = new Request.Builder()
                    .url("http://" + host + ":" + port + "/v1/pair")
                    .post(RequestBody.create(body.toString(), JSON))
                    .build();
            try (Response response = client.newCall(request).execute()) {
                String raw = response.body() != null ? response.body().string() : "{}";
                JSONObject data = new JSONObject(raw);
                if (response.isSuccessful() && data.optBoolean("ok")) {
                    boolean trusted = data.optBoolean("trusted", false);
                    SharedPreferences.Editor e = prefs(ctx).edit()
                            .putString("host", host)
                            .putInt("port", port)
                            .putString("device_id", data.getString("deviceId"))
                            .putString("token", data.getString("token"))
                            .putString("desktop_name", data.optString("desktopName", ""))
                            .putString("last_peer_ip", host)
                            .remove("session_token")
                            .remove("session_expires_at")
                            .putBoolean("enabled", true);
                    // 只有电脑端确认登记了公钥，才把本机标记为可信设备。
                    if (trusted && !publicKey.isEmpty()) e.putString("public_key", publicKey);
                    e.commit();
                    ensure(ctx, true);
                    out.put("ok", true);
                    out.put("desktopName", data.optString("desktopName", "我的电脑"));
                    out.put("trusted", trusted);
                } else {
                    out.put("ok", false);
                    out.put("error", data.optString("error", "pair-failed"));
                }
            }
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", "cannot-connect");
            } catch (Exception ignored) {}
        }
        return out;
    }

    /** 免码连接第一步：向电脑取一次性挑战值。 */
    public static JSONObject trustedChallenge(Context ctx, String host, int port, String deviceId) {
        OkHttpClient client = new OkHttpClient.Builder()
                .connectTimeout(8, TimeUnit.SECONDS)
                .readTimeout(12, TimeUnit.SECONDS)
                .build();
        JSONObject out = new JSONObject();
        try {
            JSONObject body = new JSONObject();
            body.put("deviceId", deviceId);
            Request request = new Request.Builder()
                    .url("http://" + host + ":" + port + "/v1/trusted-challenge")
                    .post(RequestBody.create(body.toString(), JSON))
                    .build();
            try (Response response = client.newCall(request).execute()) {
                String raw = response.body() != null ? response.body().string() : "{}";
                JSONObject data = new JSONObject(raw);
                if (response.isSuccessful() && data.optBoolean("ok")) {
                    out.put("ok", true);
                    out.put("nonce", data.optString("nonce", ""));
                    out.put("expiresAt", data.optLong("expiresAt", 0L));
                } else {
                    out.put("ok", false);
                    out.put("error", data.optString("error", "challenge-failed"));
                }
            }
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", "cannot-connect");
            } catch (Exception ignored) {}
        }
        return out;
    }

    /**
     * 免码连接第二步：用设备私钥对挑战值签名，换 24 小时短时 token。
     * 私钥不出原生层，签名在本地完成。
     */
    public static JSONObject trustedConnect(Context ctx, String host, int port, String deviceId, String nonce) {
        OkHttpClient client = new OkHttpClient.Builder()
                .connectTimeout(8, TimeUnit.SECONDS)
                .readTimeout(15, TimeUnit.SECONDS)
                .build();
        JSONObject out = new JSONObject();
        try {
            String signature = TrustKeys.sign(nonce == null ? "" : nonce);
            if (signature.isEmpty()) {
                out.put("ok", false);
                out.put("error", "no-trust-key");
                return out;
            }
            JSONObject body = new JSONObject();
            body.put("deviceId", deviceId);
            body.put("nonce", nonce);
            body.put("signature", signature);
            body.put("name", Build.BRAND + " " + Build.MODEL);
            body.put("model", Build.BRAND + " " + Build.MODEL);
            body.put("platform", "phone");
            Request request = new Request.Builder()
                    .url("http://" + host + ":" + port + "/v1/trusted-connect")
                    .post(RequestBody.create(body.toString(), JSON))
                    .build();
            try (Response response = client.newCall(request).execute()) {
                String raw = response.body() != null ? response.body().string() : "{}";
                JSONObject data = new JSONObject(raw);
                if (response.isSuccessful() && data.optBoolean("ok")) {
                    SharedPreferences.Editor e = prefs(ctx).edit()
                            .putString("host", host)
                            .putInt("port", data.optInt("port", port))
                            .putString("device_id", data.optString("deviceId", deviceId))
                            .putString("session_token", data.optString("token", ""))
                            .putLong("session_expires_at", data.optLong("expiresAt", System.currentTimeMillis() + SESSION_TTL_MS))
                            .putString("desktop_name", data.optString("desktopName", ""))
                            .putString("last_peer_ip", host)
                            .putBoolean("enabled", true);
                    e.commit();
                    ensure(ctx, true);
                    out.put("ok", true);
                    out.put("desktopName", data.optString("desktopName", "我的电脑"));
                    out.put("expiresAt", data.optLong("expiresAt", 0L));
                } else {
                    out.put("ok", false);
                    out.put("error", data.optString("error", "connect-failed"));
                }
            }
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("error", "cannot-connect");
            } catch (Exception ignored) {}
        }
        return out;
    }

    /**
     * 局域网发现：UDP 广播探测同网段的电脑。
     * 只拿到电脑地址与已配对设备名，不含 token；找到后仍要签名换 token。
     */
    public static JSONObject discover(Context ctx, int timeoutMs) {
        JSONObject out = new JSONObject();
        JSONArray found = new JSONArray();
        WifiManager.MulticastLock lock = null;
        DatagramSocket socket = null;
        try {
            out.put("ok", true);
            WifiManager wm = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                try {
                    lock = wm.createMulticastLock("dafeiyu-link-discovery");
                    lock.setReferenceCounted(false);
                    lock.acquire();
                } catch (Throwable ignored) {}
            }
            socket = new DatagramSocket();
            socket.setBroadcast(true);
            socket.setSoTimeout(900);
            byte[] payload = DISCOVERY_PROTOCOL.getBytes("UTF-8");
            for (InetAddress target : broadcastTargets(wm, socket)) {
                try {
                    socket.send(new DatagramPacket(payload, payload.length, target, DISCOVERY_PORT));
                } catch (Throwable ignored) {}
            }
            long deadline = System.currentTimeMillis() + Math.max(600, timeoutMs);
            byte[] buf = new byte[4096];
            while (System.currentTimeMillis() < deadline) {
                DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                try {
                    socket.receive(pkt);
                } catch (Throwable t) {
                    continue;
                }
                try {
                    JSONObject data = new JSONObject(new String(pkt.getData(), 0, pkt.getLength(), "UTF-8"));
                    if (!data.optBoolean("ok")) continue;
                    JSONObject row = new JSONObject();
                    row.put("host", pkt.getAddress() != null ? pkt.getAddress().getHostAddress() : "");
                    row.put("port", data.optInt("tcpPort", DISCOVERY_PORT));
                    row.put("desktopName", data.optString("desktopName", ""));
                    // 电脑端在发现报文里中继的解析桥地址（桥未启动为空），透传给前端片源面板。
                    row.put("bridgeUrl", data.optString("bridgeUrl", ""));
                    JSONArray devices = data.optJSONArray("devices");
                    row.put("devices", devices == null ? new JSONArray() : devices);
                    found.put(row);
                } catch (Throwable ignored) {}
            }
            out.put("devices", found);
            out.put("count", found.length());
        } catch (Throwable e) {
            try {
                out.put("ok", false);
                out.put("error", "discover-failed");
                out.put("devices", new JSONArray());
                out.put("count", 0);
            } catch (Throwable ignored) {}
        } finally {
            try { if (socket != null) socket.close(); } catch (Throwable ignored) {}
            try { if (lock != null && lock.isHeld()) lock.release(); } catch (Throwable ignored) {}
        }
        return out;
    }

    /** 广播目标：255.255.255.255 + 当前 Wi-Fi 网段的广播地址。 */
    private static InetAddress[] broadcastTargets(WifiManager wm, DatagramSocket socket) {
        java.util.List<InetAddress> list = new java.util.ArrayList<>();
        try {
            list.add(InetAddress.getByName("255.255.255.255"));
        } catch (Throwable ignored) {}
        try {
            if (wm != null) {
                DhcpInfo dhcp = wm.getDhcpInfo();
                if (dhcp != null && dhcp.ipAddress > 0 && dhcp.netmask > 0) {
                    int broadcast = (dhcp.ipAddress & dhcp.netmask) | (~dhcp.netmask);
                    list.add(InetAddress.getByName(Integer.toString(broadcast)));
                }
            }
        } catch (Throwable ignored) {}
        return list.toArray(new InetAddress[0]);
    }

    // ---------- 兜底发现：/24 网段扫描 ----------
    //
    // 场景：手机开热点时手机是网关（192.168.43.1），电脑是客户端（192.168.43.x）。
    // 广播不可用、announce 也可能被隔离，这时只能按网段逐个试探。
    // 做法：读本机所有 IPv4 网卡地址，按 /24 展开候选地址，
    //       对每个候选做一次短超时 TCP 连接（连上 47820 就是电脑），
    //       再用 /v1/health 确认确实是大肥鱼服务。

    /** 本机所有 IPv4 地址（去掉回环、链路本地、蜂窝与虚拟网卡）。 */
    private static java.util.List<String> localIPv4Addresses() {
        java.util.List<String> out = new java.util.ArrayList<>();
        try {
            Enumeration<NetworkInterface> nis = NetworkInterface.getNetworkInterfaces();
            while (nis != null && nis.hasMoreElements()) {
                NetworkInterface ni = nis.nextElement();
                try {
                    if (ni.isLoopback() || !ni.isUp()) continue;
                } catch (Throwable ignored) {}
                // 蜂窝与隧道网卡上的网段不可能有电脑，跳过以免白扫。
                String name = String.valueOf(ni.getName()).toLowerCase();
                if (name.startsWith("rmnet") || name.startsWith("cc0") || name.startsWith("pdp")
                    || name.startsWith("tun") || name.startsWith("ppp") || name.startsWith("ifb")
                    || name.startsWith("vpn") || name.startsWith("docker") || name.startsWith("veth")) continue;
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs != null && addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (a == null || a.isLoopbackAddress() || a.isLinkLocalAddress() || a.isMulticastAddress()) continue;
                    if (!(a instanceof Inet4Address)) continue;
                    String ip = a.getHostAddress();
                    if (ip == null || ip.isEmpty()) continue;
                    out.add(ip);
                }
            }
        } catch (Throwable ignored) {}
        return out;
    }

    /**
     * 由本机地址展开 /24 候选网段（每段 .1~.254，跳过本机地址）。
     * 先按「网段」去重再展开，避免多网卡时同一网段被重复展开挤掉上限。
     * 上限 768：最多覆盖 3 个 /24 网段，够用又不至于扫太久。
     */
    private static java.util.List<String> candidateHostsFor24() {
        java.util.Set<String> prefixes = new java.util.LinkedHashSet<>();
        java.util.Set<String> selfIps = new java.util.LinkedHashSet<>(localIPv4Addresses());
        for (String ip : selfIps) {
            String[] parts = ip.split("\\.");
            if (parts.length != 4) continue;
            prefixes.add(parts[0] + "." + parts[1] + "." + parts[2]);
        }
        java.util.Set<String> out = new java.util.LinkedHashSet<>();
        for (String prefix : prefixes) {
            for (int i = 1; i <= 254; i++) {
                String host = prefix + "." + i;
                if (selfIps.contains(host)) continue;
                out.add(host);
                if (out.size() >= 768) return new java.util.ArrayList<>(out);
            }
        }
        return new java.util.ArrayList<>(out);
    }

    /**
     * 确认该地址跑的是大肥鱼服务，并（可选）确认它是我们配对过的那台。
     *
     * 注意：桌面端的 TCP 端口不一定是 47820（被占用时会顺延到 47821/47826…），
     * 但 **UDP 发现端口恒为 47820**，且 UDP 回应里带正确的 tcpPort。
     * 所以确认身份必须走 UDP 发现，不能只看 TCP 端口开没开。
     */
    private static JSONObject probeByUdpDiscover(String host, int timeoutMs) {
        DatagramSocket socket = null;
        try {
            socket = new DatagramSocket();
            socket.setBroadcast(true);
            socket.setSoTimeout(Math.max(300, timeoutMs));
            byte[] payload = DISCOVERY_PROTOCOL.getBytes("UTF-8");
            socket.send(new DatagramPacket(payload, payload.length, InetAddress.getByName(host), DISCOVERY_PORT));
            byte[] buf = new byte[8192];
            DatagramPacket pkt = new DatagramPacket(buf, buf.length);
            socket.receive(pkt);
            String text = new String(pkt.getData(), 0, pkt.getLength(), "UTF-8");
            JSONObject data = new JSONObject(text);
            if (!data.optBoolean("ok")) return null;
            if (!"dafeiyu-link-discovery".equals(data.optString("protocol"))) return null;
            return data;
        } catch (Throwable ignored) {
            return null;
        } finally {
            try { if (socket != null) socket.close(); } catch (Throwable ignored) {}
        }
    }

    /**
     * 确认该地址跑的是大肥鱼服务，并（可选）确认它是我们配对过的那台。
     * 只靠「端口开着」会误认别的软件，必须再验一次身份。
     */
    private static boolean isWanwanService(String host, int port, String deviceId) {
        OkHttpClient client = new OkHttpClient.Builder()
                .connectTimeout(2, TimeUnit.SECONDS)
                .readTimeout(2, TimeUnit.SECONDS)
                .build();
        try {
            String url = "http://" + host + ":" + port + "/v1/health";
            if (deviceId != null && !deviceId.isEmpty()) {
                url = url + "?deviceId=" + java.net.URLEncoder.encode(deviceId, "UTF-8");
            }
            Request request = new Request.Builder().url(url).build();
            try (Response response = client.newCall(request).execute()) {
                String raw = response.body() != null ? response.body().string() : "{}";
                JSONObject data = new JSONObject(raw);
                if (!response.isSuccessful() || !data.optBoolean("ok")) return false;
                if (!"dafeiyu-link".equals(data.optString("app", ""))) return false;
                // 传了 deviceId 时，必须确认对方确实认得这个设备才算数。
                if (deviceId != null && !deviceId.isEmpty()) return data.optBoolean("paired");
                return true;
            }
        } catch (Throwable ignored) {
            return false;
        }
    }

    /**
     * /24 网段扫描兜底。
     *
     * 做法：并发向候选地址发 UDP 发现请求（发现端口固定 47820），
     * 收到回应即证明那台是大肥鱼服务，并且回应里直接带着正确的 tcpPort
     * （桌面端 TCP 端口可能被占用顺延，不能靠猜）。
     * 最后再用 /v1/health?deviceId 确认配对关系。
     *
     * 只在广播与 announce 都失败时调用；耗时受 timeoutMs 限制。
     */
    public static JSONObject scanSubnet(Context ctx, int timeoutMs) {
        JSONObject out = new JSONObject();
        JSONArray found = new JSONArray();
        try {
            out.put("ok", true);
            String deviceId = prefs(ctx).getString("device_id", "");
            int budget = Math.max(1200, timeoutMs);
            long deadline = System.currentTimeMillis() + budget;
            java.util.List<String> candidates = candidateHostsFor24();
            java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(64);
            java.util.List<java.util.concurrent.Future<JSONObject>> futures = new java.util.ArrayList<>();
            for (final String host : candidates) {
                if (System.currentTimeMillis() > deadline) break;
                futures.add(pool.submit(() -> {
                    JSONObject data = probeByUdpDiscover(host, 600);
                    if (data == null) return null;
                    try {
                        // 回应里的 tcpPort 才是真正可连的 TCP 端口。
                        int tcpPort = data.optInt("tcpPort", DISCOVERY_PORT);
                        if (tcpPort <= 0 || tcpPort > 65535) tcpPort = DISCOVERY_PORT;
                        JSONObject row = new JSONObject();
                        row.put("host", host);
                        row.put("port", tcpPort);
                        row.put("desktopName", data.optString("desktopName", ""));
                        row.put("source", "scan");
                        // 扫描回应同样中继桥地址，热点/广播不通时也能自动带出。
                        row.put("bridgeUrl", data.optString("bridgeUrl", ""));
                        JSONArray devs = data.optJSONArray("devices");
                        row.put("devices", devs == null ? new JSONArray() : devs);
                        return row;
                    } catch (Throwable ignored) {
                        return null;
                    }
                }));
            }
            for (java.util.concurrent.Future<JSONObject> f : futures) {
                try {
                    JSONObject row = f.get(Math.max(1, deadline - System.currentTimeMillis() + 2000), TimeUnit.MILLISECONDS);
                    if (row == null) continue;
                    // 再用 health 端点确认配对关系（扫描回应里的 devices 列表也可能不含我们）。
                    String host = row.optString("host", "");
                    int tcpPort = row.optInt("port", DISCOVERY_PORT);
                    boolean paired = !deviceId.isEmpty() && isWanwanService(host, tcpPort, deviceId);
                    row.put("matched", paired);
                    if (!deviceId.isEmpty() && !paired) {
                        // 不是我们配对过的那台就跳过，避免前端拿错机器去连。
                        continue;
                    }
                    found.put(row);
                } catch (Throwable ignored) {}
            }
            pool.shutdownNow();
            out.put("devices", found);
            out.put("count", found.length());
        } catch (Throwable e) {
            try {
                out.put("ok", false);
                out.put("error", "scan-failed");
                out.put("devices", new JSONArray());
                out.put("count", 0);
            } catch (Throwable ignored) {}
        }
        return out;
    }

    /**
     * 综合发现：先被动等 announce（电脑端主动宣告），再扫 /24 兜底。
     *
     * 顺序很关键：announce 是电脑主动单播给网关（手机），几乎一定能收到；
     * 扫描是最后手段，代价高但最稳。
     */
    public static JSONObject discoverWide(Context ctx, int timeoutMs) {
        JSONObject out = new JSONObject();
        JSONArray found = new JSONArray();
        try {
            out.put("ok", true);
            // 第一步：等 announce（电脑端每 2.5 秒发一轮，最多等 3.2 秒能收到两轮）
            JSONArray announced = listenAnnounce(Math.min(3200, Math.max(1200, timeoutMs)));
            for (int i = 0; i < announced.length(); i++) {
                JSONObject row = announced.getJSONObject(i);
                try { row.put("source", "announce"); } catch (Throwable ignored) {}
                found.put(row);
            }
            // 第二步：没找到才扫网段
            if (found.length() == 0) {
                JSONArray scanned = scanSubnet(ctx, Math.max(1500, timeoutMs)).optJSONArray("devices");
                if (scanned != null) {
                    for (int i = 0; i < scanned.length(); i++) found.put(scanned.getJSONObject(i));
                }
            }
            out.put("devices", found);
            out.put("count", found.length());
        } catch (Throwable e) {
            try {
                out.put("ok", false);
                out.put("error", "discover-failed");
                out.put("devices", new JSONArray());
                out.put("count", 0);
            } catch (Throwable ignored) {}
        }
        return out;
    }

    /**
     * 被动监听电脑端 announce：绑定 47820 收 UDP 报文。
     * 电脑开热点场景下，电脑会单播给默认网关（即手机），这个包一定能到。
     */
    public static JSONArray listenAnnounce(int timeoutMs) {
        JSONArray found = new JSONArray();
        DatagramSocket socket = null;
        try {
            socket = new DatagramSocket(null);
            socket.setReuseAddress(true);
            socket.setBroadcast(true);
            socket.bind(new InetSocketAddress("0.0.0.0", DISCOVERY_PORT));
            socket.setSoTimeout(700);
            long deadline = System.currentTimeMillis() + Math.max(800, timeoutMs);
            byte[] buf = new byte[8192];
            while (System.currentTimeMillis() < deadline) {
                DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                try { socket.receive(pkt); } catch (Throwable t) { continue; }
                try {
                    String text = new String(pkt.getData(), 0, pkt.getLength(), "UTF-8");
                    JSONObject data = new JSONObject(text);
                    if (!data.optBoolean("ok")) continue;
                    if (!"dafeiyu-link-discovery".equals(data.optString("protocol"))) continue;
                    JSONObject row = new JSONObject();
                    row.put("host", pkt.getAddress() != null ? pkt.getAddress().getHostAddress() : "");
                    row.put("port", data.optInt("tcpPort", DISCOVERY_PORT));
                    row.put("desktopName", data.optString("desktopName", ""));
                    // 电脑端在发现报文里中继的解析桥地址（桥未启动为空），透传给前端片源面板。
                    row.put("bridgeUrl", data.optString("bridgeUrl", ""));
                    JSONArray devices = data.optJSONArray("devices");
                    row.put("devices", devices == null ? new JSONArray() : devices);
                    found.put(row);
                } catch (Throwable ignored) {}
            }
        } catch (Throwable ignored) {
        } finally {
            try { if (socket != null) socket.close(); } catch (Throwable ignored) {}
        }
        return found;
    }

    public static void unpair(Context ctx, boolean clearHost) {
        MirrorService.stopOnDisconnect();
        synchronized (pendingOffers) {
            while (pendingOffers.length() > 0) pendingOffers.remove(0);
        }
        SharedPreferences.Editor e = prefs(ctx).edit()
                .remove("device_id")
                .remove("token")
                .remove("session_token")
                .remove("session_expires_at")
                .remove("public_key")
                .remove("last_peer_ip")
                .putBoolean("enabled", false);
        if (clearHost) e.remove("host").remove("desktop_name");
        e.apply();
        // 信任密钥一起删除：解除配对后设备不再享受免码连接，需重新配对一次。
        TrustKeys.delete();
        desktopName = "";
        connected = false;
        statusText = "未配对";
        lastError = "";
    }

    public static String takePendingPrompt(Context ctx) {
        SharedPreferences sp = prefs(ctx);
        String raw = sp.getString("pending_prompt", "");
        if (!raw.isEmpty()) sp.edit().remove("pending_prompt").apply();
        return raw;
    }

    public static void clearPendingPrompt(Context ctx, String id) {
        try {
            JSONObject p = new JSONObject(prefs(ctx).getString("pending_prompt", ""));
            if (id == null || id.equals(p.optString("id"))) {
                prefs(ctx).edit().remove("pending_prompt").apply();
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onDestroy() {
        stopped = true;
        generation++;
        handler.removeCallbacksAndMessages(null);
        MirrorService.stopOnDisconnect();
        try { if (socket != null) socket.close(1000, "service-stop"); } catch (Exception ignored) {}
        socket = null;
        connected = false;
        releaseWifiLock();
        tasks.shutdownNow();
        transfers.shutdownNow();
        try {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
            else stopForeground(true);
        } catch (Throwable ignored) {}
        if (instance == this) instance = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    private static final class NotificationHelper {
        static void refresh(Context ctx) {
            try {
                if (instance == null) return;
                android.app.NotificationManager nm = (android.app.NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) nm.notify(NOTIFICATION_ID, Notifier.linkStatus(ctx, statusText));
            } catch (Throwable ignored) {}
        }
    }
}
