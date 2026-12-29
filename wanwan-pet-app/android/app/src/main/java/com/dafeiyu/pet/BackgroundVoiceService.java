package com.dafeiyu.pet;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 后台语音陪伴前台服务（microphone type）。
 * 常驻：AudioRecord(AEC+降噪) → SherpaAsr → LLM 流式断句 → SherpaTts → AudioTrack
 * 多轮对话历史 + 媒体上下文（MediaWatchService 快照）+ 打断逻辑（barge-in）
 * 不依赖 Activity UI，完全原生层自包含。
 */
public class BackgroundVoiceService extends Service {

    private static final String TAG = "BgVoice";
    private static final int NOTIFY_ID = 20260401;
    public static volatile BackgroundVoiceService instance;

    private CallEngine engine;
    private AudioRouter audioRouter;
    private AiProfile primaryProfile;
    private AiProfile fallbackProfile;
    private String paidRequestId = "";

    private synchronized boolean chargePaidOnce(String requestId, boolean local) {
        if (local || requestId.equals(paidRequestId)) return true;
        if (!WanwanNative.consumePaidRequest(this)) return false;
        paidRequestId = requestId;
        return true;
    }
    private final List<Map<String, String>> history = new ArrayList<>();
    private final AtomicInteger turn = new AtomicInteger(0);
    private volatile boolean stopped = false;
    private AudioManager audioManager;

    /** MediaWatchService 触发：检测到媒体播放 + App 后台时唤起语音陪伴 */
    public static void startIfEnabled(Context ctx) {
        if (instance != null) return;
        if (!WanwanNative.mediaWatchEnabled(ctx)) return;
        // 正在通话中绝对不能启动后台语音——两个 CallEngine 同时跑会叠音
        if (CallActivity.active()) return;
        try {
            Intent i = new Intent(ctx, BackgroundVoiceService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Exception e) {
            Log.w(TAG, "startIfEnabled failed", e);
        }
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        // 开机广播不会经过 MainActivity，必须自行初始化模型目录和通知渠道。
        ModelManager.init(getApplicationContext());
        SherpaTts.init(getApplicationContext());
        Notifier.channels(this);

        // 读取 AI 配置
        primaryProfile = WanwanNative.aiProfile(this);
        if (primaryProfile == null) {
            Log.w(TAG, "no AI config, self stop");
            stopSelf();
            return;
        }
        fallbackProfile = WanwanNative.fallbackAiProfile(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Log.i(TAG, "onStartCommand");
        stopped = false;
        try {
            // 前台常驻通知（Android 12+ 强制要求 startForeground 先于 start）
            startForeground(NOTIFY_ID, buildVoiceNotification("大肥鱼在听你说话…"));
            // 开机通知后回到 App、onResume 或用户重复点开关都可能再次 ensure；
            // 已有录音回路时不能再建一套 AudioRecord / AudioRouter。
            if (engine != null) {
                Log.i(TAG, "already running, ignore duplicate start");
                return START_STICKY;
            }

            // 音频路由：自动选蓝牙/有线/听筒/外放（不能写死 speakerphone，否则蓝牙耳机被压住）
            audioRouter = new AudioRouter(this);
            audioRouter.start();

            // SherpaAsr 加载（CallEngine.start 内部会再调一次，幂等）
            SherpaAsr.initOnce(this);

            // 创建 CallEngine
            engine = new CallEngine(this, new CallEngine.Listener() {
                @Override public void onUserPartial(String text) {
                    updateVoiceNotification(text.length() > 10 ? "听到：" + text : "");
                }
                @Override public void onUserFinal(String text) { onHeard(text); }
                @Override public void onBargeIn() {
                    turn.incrementAndGet();
                    Log.i(TAG, "barge-in, turn=" + turn.get());
                }
                @Override public void onPlayStart() {}
                @Override public void onPlayDone() {}
            });
            engine.start();
            Log.i(TAG, "engine started");
        } catch (Exception e) {
            Log.e(TAG, "start failed", e);
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        Log.i(TAG, "onDestroy");
        stopped = true;
        if (engine != null) {
            engine.stop();
            engine = null;
        }
        if (audioRouter != null) {
            audioRouter.stop();
            audioRouter = null;
        }
        try { audioManager.setMode(AudioManager.MODE_NORMAL); } catch (Exception ignored) {}
        try { stopForeground(STOP_FOREGROUND_REMOVE); } catch (Exception ignored) {}
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(NOTIFY_ID);
        instance = null;
        super.onDestroy();
    }

    // ============================================================
    // 对话回路（从 CallActivity 原样搬，去掉 UI 依赖）
    // ============================================================

    private synchronized void onHeard(String userText) {
        if (engine == null || stopped) return;
        int myTurn = turn.get();
        Map<String, String> um = new HashMap<>();
        um.put("role", "user");
        um.put("content", enrichWithMedia(userText));
        synchronized (history) { history.add(um); }
        Log.i(TAG, "user: " + userText);
        final String requestId = "u-" + myTurn + "-" + System.nanoTime();
        new Thread(() -> llmTurn(userText, myTurn, requestId), "wwp-bg-llm").start();
    }

    /** 把媒体上下文拼进 user prompt，让 LLM 知道他在听什么 */
    private String enrichWithMedia(String userText) {
        try {
            JSONObject media = MediaWatchService.snapshot(this).optJSONObject("media");
            if (media == null) return userText;
            String title = media.optString("title", "");
            String artist = media.optString("artist", "");
            String kind = media.optString("kind", "music");
            String state = media.optString("state", "");
            if (title.isEmpty()) return userText;
            StringBuilder sb = new StringBuilder();
            sb.append("[媒体上下文：").append(kind.equals("video") ? "看" : "听");
            sb.append("《").append(title).append("》");
            if (!artist.isEmpty()) sb.append(" - ").append(artist);
            sb.append("，状态：").append(state).append("] ");
            sb.append(userText);
            return sb.toString();
        } catch (Exception e) { return userText; }
    }

    private String llmSystemPrompt(AiProfile profile) {
        if (!profile.compact) return PersonaPrompt.forVoice(this);
        return PersonaPrompt.forLocal(this, "voice",
            "你是大肥鱼（蓝色鲸鱼娘），正在后台用语音陪主人。用温柔自然的中文口语回复，每次最多两三句短句，"
            + "不要列表、markdown、表情或解释，不要假装执行了操作。");
    }

    private void appendLlmHistory(JSONArray msgs, AiProfile profile) throws Exception {
        synchronized (history) {
            int start = profile.historyStart(history.size());
            for (int i = start; i < history.size(); i++) {
                Map<String, String> m = history.get(i);
                JSONObject mm = new JSONObject();
                mm.put("role", m.get("role"));
                mm.put("content", m.get("content"));
                msgs.put(mm);
            }
        }
    }

    private static void setLlmAuth(HttpURLConnection c, String apiKey) {
        if (apiKey != null && !apiKey.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + apiKey);
    }

    private static boolean retriableHttp(HttpURLConnection c) {
        if (c == null) return true;
        try {
            int code = c.getResponseCode();
            return code == 408 || code == 429 || code >= 500;
        } catch (Exception e) {
            return true;
        }
    }

    /** 流式 LLM → 按句切分 → SherpaTts → engine.speak() */
    private void llmTurn(String userText, int myTurn, String requestId) {
        if (!chargePaidOnce(requestId, primaryProfile.local)) {
            if (fallbackProfile != null && fallbackProfile.local)
                fallbackNonStream(userText, myTurn, fallbackProfile, requestId);
            return;
        }
        HttpURLConnection c = null;
        ModelText.StreamGate answerGate = new ModelText.StreamGate();
        StringBuilder full = new StringBuilder();
        StringBuilder sentBuf = new StringBuilder();
        try {
            JSONObject body = new JSONObject();
            body.put("model", primaryProfile.model);
            body.put("stream", true);
            primaryProfile.applyRequestOptions(body, primaryProfile.local ? 180 : 150);
            body.put("temperature", 0.9);
            JSONArray msgs = new JSONArray();
            JSONObject sys = new JSONObject();
            sys.put("role", "system");
            sys.put("content", llmSystemPrompt(primaryProfile));
            msgs.put(sys);
            appendLlmHistory(msgs, primaryProfile);
            body.put("messages", msgs);

            c = (HttpURLConnection) new URL(primaryProfile.base + "/chat/completions").openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(15000);
            c.setReadTimeout(primaryProfile.readTimeoutMs(60000));
            c.setRequestProperty("Content-Type", "application/json");
            setLlmAuth(c, primaryProfile.key);
            c.setDoOutput(true);
            OutputStream os = c.getOutputStream();
            os.write(body.toString().getBytes("UTF-8"));
            os.flush();
            os.close();

            BufferedReader br = new BufferedReader(new InputStreamReader(c.getInputStream(), "UTF-8"));
            String line;
            while ((line = br.readLine()) != null) {
                if (stopped || engine == null || turn.get() != myTurn) break;
                if (!line.startsWith("data:")) continue;
                String payload = line.substring(5).trim();
                if ("[DONE]".equals(payload)) break;
                try {
                    JSONObject o = new JSONObject(payload);
                    JSONArray ch = o.optJSONArray("choices");
                    if (ch == null || ch.length() == 0) continue;
                    JSONObject deltaObj = ch.getJSONObject(0).optJSONObject("delta");
                    if (deltaObj == null) continue;
                    Object dc = deltaObj.opt("content");
                    String rawDelta = (dc == null || dc instanceof JSONObject || dc == JSONObject.NULL) ? "" : String.valueOf(dc);
                    String delta = answerGate.accept(rawDelta);
                    if (delta.isEmpty()) continue;
                    full.append(delta);
                    for (int i = 0; i < delta.length(); i++) {
                        char ch2 = delta.charAt(i);
                        sentBuf.append(ch2);
                        if ("。！？!?；;\n".indexOf(ch2) >= 0 || sentBuf.length() >= 40) {
                            String s = sentBuf.toString().trim();
                            sentBuf.setLength(0);
                            if (!s.isEmpty()) speakSentence(s, myTurn);
                        }
                    }
                } catch (Exception ignored) {}
            }
            br.close();
            String gateTail = answerGate.finish();
            if (!gateTail.isEmpty()) { full.append(gateTail); sentBuf.append(gateTail); }
            String tail = sentBuf.toString().trim();
            if (!tail.isEmpty() && turn.get() == myTurn) speakSentence(tail, myTurn);
            String reply = ModelText.clean(full.toString());
            if (!reply.isEmpty()) {
                Map<String, String> am = new HashMap<>();
                am.put("role", "assistant");
                am.put("content", reply);
                synchronized (history) { history.add(am); }
                // 只保留最近 10 轮，避免 context 无限膨胀
                while (history.size() > 20) history.remove(0);
            }
        } catch (Exception e) {
            Log.w(TAG, "llm stream failed: " + e.getMessage());
            if (full.length() == 0 && !stopped) {
                boolean retriable = retriableHttp(c);
                boolean got = fallbackNonStream(userText, myTurn, primaryProfile, requestId);
                if (!got && retriable && fallbackProfile != null && turn.get() == myTurn) {
                    fallbackNonStream(userText, myTurn, fallbackProfile, requestId);
                }
            }
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** 流式失败时非流式兜底；主模型可重试失败后可再试一次备用。 */
    private boolean fallbackNonStream(String userText, int myTurn, AiProfile profile, String requestId) {
        HttpURLConnection c = null;
        try {
            if (!chargePaidOnce(requestId, profile.local)) return false;
            JSONObject body = new JSONObject();
            body.put("model", profile.model);
            body.put("stream", false);
            JSONArray msgs = new JSONArray();
            JSONObject sys = new JSONObject();
            sys.put("role", "system");
            sys.put("content", llmSystemPrompt(profile));
            msgs.put(sys);
            appendLlmHistory(msgs, profile);
            body.put("messages", msgs);
            profile.applyRequestOptions(body, profile.local ? 180 : 150);
            c = (HttpURLConnection) new URL(profile.base + "/chat/completions").openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(15000);
            c.setReadTimeout(profile.readTimeoutMs(profile.local ? 90000 : 60000));
            c.setRequestProperty("Content-Type", "application/json");
            setLlmAuth(c, profile.key);
            c.setDoOutput(true);
            OutputStream os = c.getOutputStream();
            os.write(body.toString().getBytes("UTF-8"));
            os.flush();
            os.close();
            BufferedReader br = new BufferedReader(new InputStreamReader(c.getInputStream(), "UTF-8"));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            br.close();
            JSONObject o = new JSONObject(sb.toString());
            Object rc = o.getJSONArray("choices").getJSONObject(0)
                    .getJSONObject("message").opt("content");
            String reply = (rc == null || rc instanceof JSONObject || rc == JSONObject.NULL)
                    ? "" : ModelText.clean(String.valueOf(rc));
            if ("null".equals(reply)) reply = "";
            if (!reply.isEmpty() && turn.get() == myTurn) {
                Map<String, String> am = new HashMap<>();
                am.put("role", "assistant");
                am.put("content", reply);
                synchronized (history) { history.add(am); }
                speakSentence(reply, myTurn);
                return true;
            }
        } catch (Exception e) {
            Log.w(TAG, "fallback failed: " + e.getMessage());
        } finally {
            if (c != null) c.disconnect();
        }
        return false;
    }

    /** SherpaTts 异步合成 → engine.speak() 播放 */
    private void speakSentence(String sentence, int myTurn) {
        updateVoiceNotification("大肥鱼：" + (sentence.length() > 15 ? sentence.substring(0, 15) + "…" : sentence));
        final long t0 = System.currentTimeMillis();
        SherpaTts.generateAsync(sentence, (samples, rate, err) -> {
            long ms = System.currentTimeMillis() - t0;
            if (err != null) {
                Log.w(TAG, "tts failed: " + err);
                return;
            }
            if (samples == null || stopped || engine == null || turn.get() != myTurn) {
                Log.i(TAG, "tts dropped len=" + sentence.length() + " synthMs=" + ms);
                return;
            }
            Log.i(TAG, "tts ok len=" + sentence.length() + " synthMs=" + ms);
            engine.speak(samples, rate);
        });
    }

    // ============================================================
    // 常驻通知
    // ============================================================

    private Notification buildVoiceNotification(String text) {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, NOTIFY_ID, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, Notifier.CHANNEL_VOICE)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("大肥鱼在听你说话")
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setContentIntent(pi);
        return b.build();
    }

    private void updateVoiceNotification(String text) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;
            nm.notify(NOTIFY_ID, buildVoiceNotification(text.isEmpty() ? "大肥鱼在听你说话…" : text));
        } catch (Exception ignored) {}
    }
}
