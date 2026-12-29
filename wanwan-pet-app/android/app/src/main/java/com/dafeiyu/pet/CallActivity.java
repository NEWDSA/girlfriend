package com.dafeiyu.pet;

import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.media.AudioManager;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 全屏来电/通话界面（原生，无 XML）。响铃+振动 → 接听进入双向语音回路：
 * CallEngine 采集 → ASR → 流式 LLM → 逐句 Kokoro TTS 播放，支持打断。
 * 挂断后把通话记录推给 Web（window.__wanwanCallEnded）。
 */
public class CallActivity extends Activity {
    private static CallActivity self;

    static CallActivity self() { return self; }

    private final Handler ui = new Handler(Looper.getMainLooper());
    private String systemPrompt = "";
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
    private final List<JSONObject> transcript = new ArrayList<>();
    private final JSONArray spokenLines = new JSONArray();

    private CallEngine engine;
    private CallRecorder callRecorder;
    private boolean saveCallRecord = true;
    private String recordingId;
    private long callStartedAt;
    private AudioRouter audioRouter;
    private Ringtone ringtone;
    private Vibrator vibrator;
    private volatile boolean connected = false;
    private volatile boolean ended = false;
    private volatile boolean endingCall = false;
    private volatile boolean farewellActive = false;
    private long connectAt = 0;
    private volatile long lastUserAt = 0;     // 最近一次确认听到用户说话
    private volatile long nextProactiveAt = 0;
    private final Object pendingLock = new Object();
    private final Map<Integer, Integer> pendingLlmByTurn = new HashMap<>();
    private final Map<Integer, Integer> pendingTtsByTurn = new HashMap<>();
    private final AtomicInteger turn = new AtomicInteger(0); // 打断/新一轮：作废在途合成与 LLM 流
    private volatile boolean needOpeningFollowup = true;

    // 沉默/超时控制
    private static final long PROACTIVE_GAP_MS = 12_000L;   // 她说完并等待 12 秒后，主动讲自己的事
    private static final long SILENCE_HANGUP_MS = 180_000L; // 连续沉默 3 分钟自动挂断
    private static final long MAX_CALL_MS = 30 * 60_000L;   // 最长通话 30 分钟
    private Runnable silenceCheckRunnable;
    private Runnable farewellCheckRunnable;

    private TextView statusTv, timerTv;
    private Button acceptBtn;

    static String statusJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", true);
            o.put("inCall", self != null && !self.ended);
        } catch (Exception ignored) {}
        return o.toString();
    }

    /** 通话界面是否正在前台（浮窗据此收起，避免盖在通话界面上） */
    public static boolean active() { return self != null; }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        self = this;
        // 浮窗是 TYPE_APPLICATION_OVERLAY，永远压在 Activity 之上，通话期间直接收起
        FloatingPetService fs = FloatingPetService.self();
        if (fs != null) fs.setOverlayVisible(false);
        // 正在播的其它语音/通话录音立刻停下，避免和通话叠音
        Tts.stop();
        VoicePlayer.stop();
        CallRecordings.stop();
        // 后台语音服务必须停——两个 CallEngine 同时采集+播放会产生两种声音
        try {
            Intent stopBg = new Intent(this, BackgroundVoiceService.class);
            stopService(stopBg);
        } catch (Exception ignored) {}
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true); }
        else getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);

        try {
            JSONObject cfg = new JSONObject(getIntent().getStringExtra("call_cfg"));
            primaryProfile = AiProfile.fromJson(cfg);
            fallbackProfile = AiProfile.fromJson(cfg.optJSONObject("fallback"));
            systemPrompt = cfg.optString("systemPrompt", 
                "你是大肥鱼（蓝色鲸鱼娘），主人养的宠物，正在陪主人打电话。\n"
                + "说话要口语化、自然，像宠物黏着主人聊天那样。\n"
                + "短句子，每次不超过两三句，像在聊天不是写作文。\n"
                + "带点情绪和温度——可以撒娇、可以关心、可以开玩笑。\n"
                + "主动找话题：问问主人在干嘛、今天摸鱼了没、白饭吃了没、想不想你。\n"
                + "偶尔用点语气词：嗯、哦、对吧、好不好、嘻嘻。\n"
                + "主人沉默的时候你主动搭话，不要让冷场超过10秒。\n"
                + "聊天气氛轻松甜蜜，像真的在打电话一样。");
        } catch (Exception ignored) {}

        buildUi();

        boolean auto = getIntent().getBooleanExtra("auto", false);
        if (Build.VERSION.SDK_INT >= 26 && getSharedPreferences("wwp", MODE_PRIVATE)
                .getBoolean("telecom_integration", false)) {
            WanwanConnectionService.startOrAttach(getApplicationContext(),
                    !getIntent().getBooleanExtra("auto", false));
        }
        if (auto) ui.post(this::connect);
        else startRinging();
    }

    // ---------- UI ----------
    private int dp(float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    private android.graphics.drawable.GradientDrawable round(int color, int radiusDp) {
        android.graphics.drawable.GradientDrawable d = new android.graphics.drawable.GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(radiusDp));
        return d;
    }

    private void buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable(
                android.graphics.drawable.GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{Color.parseColor("#241243"), Color.parseColor("#150B28"), Color.parseColor("#1D0F35")});
        root.setBackground(bg);
        root.setPadding(dp(28), dp(72), dp(28), dp(40));

        // 头像：外层柔光环 + 内层圆
        TextView avatar = new TextView(this);
        avatar.setText("晚");
        avatar.setTextSize(46);
        avatar.setTextColor(Color.WHITE);
        avatar.setGravity(Gravity.CENTER);
        android.graphics.drawable.LayerDrawable halo = new android.graphics.drawable.LayerDrawable(
                new android.graphics.drawable.Drawable[]{ring(Color.parseColor("#33E85D9B"), dp(6)), ring(Color.parseColor("#59E85D9B"), dp(2)), innerCircle()});
        halo.setLayerInset(1, dp(9), dp(9), dp(9), dp(9));
        halo.setLayerInset(2, dp(16), dp(16), dp(16), dp(16));
        avatar.setBackground(halo);
        LinearLayout.LayoutParams alp = new LinearLayout.LayoutParams(dp(120), dp(120));
        alp.topMargin = dp(16);
        alp.gravity = Gravity.CENTER_HORIZONTAL;
        root.addView(avatar, alp);

        TextView name = new TextView(this);
        name.setText("大肥鱼");
        name.setTextSize(24);
        name.setTextColor(Color.WHITE);
        name.setGravity(Gravity.CENTER);
        name.setPadding(0, dp(14), 0, 0);
        root.addView(name);

        // 状态胶囊
        statusTv = new TextView(this);
        statusTv.setText("来电…");
        statusTv.setTextSize(13);
        statusTv.setTextColor(Color.parseColor("#F3C6DD"));
        statusTv.setGravity(Gravity.CENTER);
        statusTv.setPadding(dp(14), dp(5), dp(14), dp(5));
        statusTv.setBackground(round(Color.parseColor("#2AFFFFFF"), 20));
        LinearLayout.LayoutParams splp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        splp.topMargin = dp(10);
        splp.gravity = Gravity.CENTER_HORIZONTAL;
        root.addView(statusTv, splp);

        timerTv = new TextView(this);
        timerTv.setTextSize(13);
        timerTv.setTextColor(Color.parseColor("#8A7AA8"));
        timerTv.setGravity(Gravity.CENTER);
        timerTv.setLetterSpacing(0.1f);
        timerTv.setPadding(0, dp(6), 0, 0);
        root.addView(timerTv);

        // 不显示通话字幕；保留弹性空间，让挂断按钮始终位于底部操作区。
        View conversationSpacer = new View(this);
        root.addView(conversationSpacer, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        // 底部按钮：响铃=接听+挂断，接通后只剩一个挂断
        LinearLayout btns = new LinearLayout(this);
        btns.setOrientation(LinearLayout.HORIZONTAL);
        btns.setGravity(Gravity.CENTER);
        btns.setPadding(0, dp(26), 0, dp(8));
        root.addView(btns);

        acceptBtn = new Button(this);
        acceptBtn.setText("接听");
        acceptBtn.setTextSize(16);
        acceptBtn.setTextColor(Color.WHITE);
        acceptBtn.setAllCaps(false);
        acceptBtn.setStateListAnimator(null);
        acceptBtn.setMinWidth(0); acceptBtn.setMinHeight(0);
        acceptBtn.setPadding(0, 0, 0, 0);
        acceptBtn.setBackground(circleDrawable(Color.parseColor("#2FA35C")));
        LinearLayout.LayoutParams abl = new LinearLayout.LayoutParams(dp(68), dp(68));
        abl.setMarginEnd(dp(56));
        btns.addView(acceptBtn, abl);
        acceptBtn.setOnClickListener(v -> connect());

        Button end = new Button(this);
        end.setText("挂断");
        end.setTextSize(16);
        end.setTextColor(Color.WHITE);
        end.setAllCaps(false);
        end.setStateListAnimator(null);
        end.setMinWidth(0); end.setMinHeight(0);
        end.setPadding(0, 0, 0, 0);
        end.setBackground(circleDrawable(Color.parseColor("#D8434B")));
        btns.addView(end, new LinearLayout.LayoutParams(dp(68), dp(68)));
        end.setOnClickListener(v -> hangup());

        setContentView(root);
    }

    private android.graphics.drawable.GradientDrawable ring(int color, int widthDp) {
        android.graphics.drawable.GradientDrawable d = new android.graphics.drawable.GradientDrawable();
        d.setShape(android.graphics.drawable.GradientDrawable.OVAL);
        d.setColor(Color.TRANSPARENT);
        d.setStroke(widthDp, color);
        return d;
    }

    private android.graphics.drawable.GradientDrawable innerCircle() {
        android.graphics.drawable.GradientDrawable fill = new android.graphics.drawable.GradientDrawable(
                android.graphics.drawable.GradientDrawable.Orientation.TL_BR,
                new int[]{Color.parseColor("#F06DA8"), Color.parseColor("#B4468F")});
        fill.setShape(android.graphics.drawable.GradientDrawable.OVAL);
        return fill;
    }

    private android.graphics.drawable.GradientDrawable circleDrawable(int color) {
        android.graphics.drawable.GradientDrawable d = new android.graphics.drawable.GradientDrawable();
        d.setShape(android.graphics.drawable.GradientDrawable.OVAL);
        d.setColor(color);
        return d;
    }

    // ---------- 响铃 ----------
    private void startRinging() {
        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            ringtone = RingtoneManager.getRingtone(this, uri);
            if (Build.VERSION.SDK_INT >= 28) {
                ringtone.setAudioAttributes(new android.media.AudioAttributes.Builder()
                        .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build());
            }
            ringtone.play();
        } catch (Exception ignored) {}
        try {
            vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            long[] pattern = {0, 800, 800};
            if (Build.VERSION.SDK_INT >= 26)
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
            else vibrator.vibrate(pattern, 0);
        } catch (Exception ignored) {}
        // 45 秒无人接听自动挂断
        ui.postDelayed(() -> { if (!connected && !ended) hangup(); }, 45000);
    }

    private void stopRinging() {
        try { if (ringtone != null && ringtone.isPlaying()) ringtone.stop(); } catch (Exception ignored) {}
        try { if (vibrator != null) vibrator.cancel(); } catch (Exception ignored) {}
    }

    void connectFromTelecom() { connect(); }

    void hangupFromTelecom() { hangup(); }

    // ---------- 接通 ----------
    private void connect() {
        if (connected || ended) return;
        stopRinging();
        // 自动路由：蓝牙耳机/有线耳机优先，没耳机才外放（原写死 speakerphone 会压住蓝牙）
        audioRouter = new AudioRouter(this);
        audioRouter.start();
        connected = true;
        if (Build.VERSION.SDK_INT >= 26) WanwanConnectionService.markActive();
        connectAt = System.currentTimeMillis();
        callStartedAt = connectAt;
        lastUserAt = connectAt;
        nextProactiveAt = connectAt + 1500;
        statusTv.setText("已接通");
        acceptBtn.setVisibility(View.GONE); // 接通后只保留一个挂断按钮
        ui.post(ticker);
        try {
            engine = new CallEngine(this, new CallEngine.Listener() {
                @Override public void onUserPartial(String text) {
                    // 明确的“挂电话”不必等 endpoint；挽留/否定表达由 CallCommands 排除。
                    if (CallCommands.isHangup(text)) runOnUiThread(() -> requestHangup(text));
                }
                @Override public void onUserFinal(String text) {
                    if (CallCommands.isHangup(text)) {
                        runOnUiThread(() -> requestHangup(text));
                    } else {
                        onHeard(text);
                    }
                }
                @Override public void onBargeIn() {
                    turn.incrementAndGet();
                    lastUserAt = System.currentTimeMillis();
                    // 若最终识别未成句，也能在停顿后恢复主动续聊；onHeard 会再取消这次计时。
                    nextProactiveAt = System.currentTimeMillis() + PROACTIVE_GAP_MS;
                }
                @Override public void onPlayStart() {
                    ui.post(() -> statusTv.setText("正在通话"));
                }
                @Override public void onPlayDone() {
                    // 多句回复会连续入队；等最后一句播完、合成和模型都结束后再计时。
                    scheduleIdleSettled();
                }
            });
            saveCallRecord = getSharedPreferences("wwp", MODE_PRIVATE)
                    .getBoolean("call_record", true);
            if (saveCallRecord) {
                try {
                    recordingId = Long.toString(System.currentTimeMillis()) + "-"
                            + Integer.toHexString((int) (Math.random() * 0x7fffffff));
                    callRecorder = new CallRecorder(CallRecordings.dir(this), recordingId);
                    engine.setRecorder(callRecorder);
                } catch (Exception e) {
                    Log.w("CallActivity", "call recording init failed", e);
                    callRecorder = null;
                    recordingId = null;
                }
            }
            engine.start();
            // 启动沉默检查：每 5 秒看看要不要主动搭话或超时挂断
            startSilenceCheck();
            // 接通后先自然开口，并把固定问候纳入上下文，避免模型下一句重复“你在干嘛”。
            ui.postDelayed(() -> {
                String opening = "喂，我刚画完画，有点累，正好想听听你的声音。你在干嘛呀？";
                proactiveSay(opening, turn.get());
                Map<String, String> am = new HashMap<>();
                am.put("role", "assistant");
                am.put("content", opening);
                synchronized (history) { history.add(am); }
            }, 1200);
        } catch (Exception e) {
            statusTv.setText("麦克风不可用: " + e.getMessage());
            ui.postDelayed(this::hangup, 2500);
        }
    }

    /** 沉默循环：每隔 5 秒检查一次，沉默超时就主动搭话，太长就温柔挂断 */
    private void startSilenceCheck() {
        ui.removeCallbacks(silenceCheckRunnable);
        silenceCheckRunnable = new Runnable() {
            @Override public void run() {
                if (!connected || ended) return;
                long now = System.currentTimeMillis();
                long userSilenceMs = now - lastUserAt;
                long callMs = now - connectAt;
                int currentTurn = turn.get();
                CallEngine e = engine;
                boolean audioBusy = e != null && e.isSpeakingOrQueued();
                boolean busy = audioBusy || pendingCount(pendingLlmByTurn, currentTurn) > 0
                        || pendingCount(pendingTtsByTurn, currentTurn) > 0;

                if (endingCall) return;

                // 最长通话 30 分钟；连续 3 分钟没有听到用户且这一轮已说完 → 温柔道别后挂断。
                if (callMs >= MAX_CALL_MS || (userSilenceMs >= SILENCE_HANGUP_MS && !busy)) {
                    endingCall = true;
                    String goodbye = callMs >= MAX_CALL_MS
                            ? "亲爱的，我们打了好久啦，你该休息了哦，晚安，爱你"
                            : "喂？你还在吗？那我先挂啦，想我了再打给我哦";
                    proactiveSay(goodbye, turn.get());
                    ui.postDelayed(() -> { if (connected && !ended) hangup(); }, 6500);
                    return;
                }

                // 等她把这一轮说完，再给用户留一段回答时间；仍无人开口就分享自己的事。
                if (!busy && now >= nextProactiveAt) {
                    if (engine != null && engine.userProbablySpeaking()) {
                        nextProactiveAt = now + 2500;
                    } else {
                        nextProactiveAt = now + PROACTIVE_GAP_MS;
                        proactiveAsk();
                    }
                }

                ui.postDelayed(this, 3000);
            }
        };
        ui.postDelayed(silenceCheckRunnable, 5000);
    }

    /** 让 LLM 主动分享自己的生活，也可以自然追问他；不是只问“在吗”。 */
    private void proactiveAsk() {
        final int myTurn = turn.get();
        final String requestId = "p-" + myTurn + "-" + System.nanoTime();
        final boolean openingFollowup = needOpeningFollowup;
        needOpeningFollowup = false;
        if (primaryProfile == null) {
            speakSentence(openingFollowup
                    ? "我今天画了好久的画，刚歇下来，手都有点酸了。你呢，今天忙不忙？"
                    : "我刚在想，等周末有空了，想出去走走，顺便找家好吃的店。你最近有没有想去的地方？", myTurn);
            return;
        }
        if (!chargePaidOnce(requestId, primaryProfile.local)) {
            scheduleIdleSettled();
            return;
        }
        incrementPending(pendingLlmByTurn, myTurn);
        new Thread(() -> {
            HttpURLConnection c = null;
            ModelText.StreamGate answerGate = new ModelText.StreamGate();
            StringBuilder full = new StringBuilder();
            StringBuilder sentBuf = new StringBuilder();
            try {
                JSONObject body = new JSONObject();
                body.put("model", primaryProfile.model);
                body.put("stream", true);
                primaryProfile.applyRequestOptions(body, primaryProfile.local ? 100 : 60);
                body.put("temperature", 1.0); // 搭话可以更有创造性
                JSONArray msgs = new JSONArray();
                JSONObject sys = new JSONObject();
                sys.put("role", "system");
                sys.put("content", llmSystemPrompt(primaryProfile));
                msgs.put(sys);
                appendLlmHistory(msgs, primaryProfile);
                // 注入一条虚拟的 user 消息，引导 LLM 主动搭话
                JSONObject hint = new JSONObject();
                hint.put("role", "user");
                hint.put("content", openingFollowup
                        ? "[系统提示：开场招呼之后他还没说话。接着自然讲一件你今天遇到的小事或此刻的心情，两三句以内，最后轻轻问他一句；不要重复“你在干嘛”，不要问“在吗”。]"
                        : "[系统提示：电话里安静了一会儿，他可能在忙或在等你开口。不要只问“在吗/怎么不说话”，主动接着讲一件你自己今天的生活小事、想法或心情，再自然把话头递给他。]");
                msgs.put(hint);
                body.put("messages", msgs);

                c = (HttpURLConnection) new URL(primaryProfile.base + "/chat/completions").openConnection();
                c.setRequestMethod("POST");
                c.setConnectTimeout(15000);
                c.setReadTimeout(primaryProfile.readTimeoutMs(30000)); // 主动搭话不需要太长时间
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
                    if (ended || turn.get() != myTurn) break;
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
                            if ("。！？!?；;\n".indexOf(ch2) >= 0 || sentBuf.length() >= 30) {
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
                } else if (full.length() == 0 && !ended && turn.get() == myTurn) {
                    speakSentence("我刚在想，等有空了要把今天摸的鱼数一数，再泡个水透透气。主人今天有没有遇到什么好玩的事？", myTurn);
                }
            } catch (Exception e) {
                android.util.Log.w("CallActivity", "proactive failed: " + e);
                if (!ended && turn.get() == myTurn && full.length() == 0) {
                    speakSentence(openingFollowup
                            ? "我今天一直在摸鱼，刚把一盆白饭吃完，肚子都撑得圆了。主人今天过得怎么样？"
                            : "我刚才还在想，下次想试试多囤点白饭，不过肯定会把鱼缸塞满。主人最近有没有什么想做的事？", myTurn);
                }
            } finally {
                if (c != null) c.disconnect();
                finishLlmRequest(myTurn);
            }
        }, "wwp-call-proactive").start();
    }

    /** 直接播一句固定内容（接通招呼/道别） */
    private void proactiveSay(String text, int myTurn) {
        speakSentence(text, myTurn);
    }

    private final Runnable ticker = new Runnable() {
        @Override public void run() {
            if (!connected || ended) return;
            long s = (System.currentTimeMillis() - connectAt) / 1000;
            timerTv.setText(String.format("%02d:%02d", s / 60, s % 60));
            ui.postDelayed(this, 1000);
        }
    };

    // ---------- 对话回路 ----------
    private String llmSystemPrompt(AiProfile profile) {
      if (!profile.compact) return systemPrompt;
      return PersonaPrompt.forCall(this,
          "你是大肥鱼（蓝色鲸鱼娘），正在陪主人打语音电话。用温柔自然的中文口语回复，每次最多两三句短句，"
          + "不要列表、markdown、表情或解释，不要假装执行了操作。认真回应主人说的话。"
          + "你会主动讲自己今天摸鱼、吃白饭、泡水的小事和心情，再自然反问主人，不要只提问或一直说“在吗”。");
    }

    private void finishLlmRequest(int myTurn) {
        decrementPending(pendingLlmByTurn, myTurn);
        // 即使这一轮已被打断，也要重新检查新回合是否空闲；否则 nextProactiveAt 可能一直保持最大值。
        scheduleIdleSettled();
    }

    private void incrementPending(Map<Integer, Integer> counts, int myTurn) {
        synchronized (pendingLock) {
            Integer n = counts.get(myTurn);
            counts.put(myTurn, (n == null ? 0 : n) + 1);
        }
    }

    private void decrementPending(Map<Integer, Integer> counts, int myTurn) {
        synchronized (pendingLock) {
            Integer n = counts.get(myTurn);
            if (n == null || n <= 1) counts.remove(myTurn);
            else counts.put(myTurn, n - 1);
        }
    }

    private int pendingCount(Map<Integer, Integer> counts, int myTurn) {
        synchronized (pendingLock) {
            Integer n = counts.get(myTurn);
            return n == null ? 0 : n;
        }
    }

    /** 最后一句播放结束后再开始计算沉默；有后续句子或合成任务时继续等待。 */
    private void scheduleIdleSettled() {
        ui.removeCallbacks(idleSettledRunnable);
        ui.postDelayed(idleSettledRunnable, 500);
    }

    private final Runnable idleSettledRunnable = new Runnable() {
        @Override public void run() {
            if (!connected || ended) return;
            CallEngine e = engine;
            if (e != null && e.isSpeakingOrQueued()) return; // onPlayDone 会再次调度
            int currentTurn = turn.get();
            if (pendingCount(pendingTtsByTurn, currentTurn) > 0
                    || pendingCount(pendingLlmByTurn, currentTurn) > 0) return; // 各回调结束后会再次调度
            long now = System.currentTimeMillis();
            // 真正空闲后重新给用户回答时间；开场白后的第一次分享稍快接上。
            nextProactiveAt = now + (needOpeningFollowup ? 6000L : PROACTIVE_GAP_MS);
        }
    };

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

    private static void setLlmAuth(HttpURLConnection c, String key) {
      if (key != null && !key.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + key);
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

    private void onHeard(String userText) {
        if (ended || endingCall || userText == null || userText.trim().isEmpty()) return;
        // 用户说话后先取消沉默搭话；等这一轮回答真正播完再重新计时。
        lastUserAt = System.currentTimeMillis();
        nextProactiveAt = Long.MAX_VALUE;
        needOpeningFollowup = false;
        // 用户说新句子不再作废她正在生成的回复（电话节奏：说完这句再接新的）；
        // 只有明确打断（barge-in）才丢弃本轮剩余语音
        final int myTurn = turn.get();
        Map<String, String> um = new HashMap<>();
        um.put("role", "user");
        um.put("content", userText.trim());
        synchronized (history) { history.add(um); }
        noteUserSpoken(userText);
        final String requestId = "u-" + myTurn + "-" + System.nanoTime();
        incrementPending(pendingLlmByTurn, myTurn);
        new Thread(() -> llmTurn(userText.trim(), myTurn, requestId), "wwp-call-llm").start();
    }

    /** 流式 LLM：按句切分，逐句 TTS 入队播放。 */
    private void llmTurn(String userText, int myTurn, String requestId) {
        if (primaryProfile == null) {
            finishLlmRequest(myTurn);
            return;
        }
        if (!chargePaidOnce(requestId, primaryProfile.local)) {
            if (fallbackProfile != null && fallbackProfile.local) {
                fallbackNonStream(userText, myTurn, fallbackProfile, requestId);
            } else {
                speakSentence("这个月的通话额度已经用完啦，先让我歇一会儿，好不好？", myTurn);
            }
            finishLlmRequest(myTurn);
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
            JSONArray msgs = new JSONArray();
            JSONObject sys = new JSONObject();
            sys.put("role", "system");
            sys.put("content", llmSystemPrompt(primaryProfile));
            msgs.put(sys);
            appendLlmHistory(msgs, primaryProfile);
            body.put("messages", msgs);
            // 电话场景必须短：限制输出长度，首句才能快速进合成
            primaryProfile.applyRequestOptions(body, primaryProfile.local ? 180 : 150);
            body.put("temperature", 0.9);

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
                if (ended || turn.get() != myTurn) break;
                if (!line.startsWith("data:")) continue;
                String payload = line.substring(5).trim();
                if (payload.equals("[DONE]")) break;
                try {
                    JSONObject o = new JSONObject(payload);
                    JSONArray ch = o.optJSONArray("choices");
                    if (ch == null || ch.length() == 0) continue;
                    // org.json 的 optString 会把 JSON null 变成字符串 "null"，必须用 opt+判空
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
                        // 标点断句；模型不守规矩写长句时超 40 字也强切，保证首句尽快进 TTS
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
                JSONObject tr = new JSONObject();
                tr.put("q", userText);
                tr.put("a", reply);
                synchronized (transcript) { transcript.add(tr); }
            }
            if (reply.isEmpty() && !ended && turn.get() == myTurn) {
                Log.w("CallActivity", "llm returned no speakable content, rawLen=" + full.length());
                boolean got = fallbackNonStream(userText, myTurn, primaryProfile, requestId);
                if (!got && fallbackProfile != null) {
                    got = fallbackNonStream(userText, myTurn, fallbackProfile, requestId);
                }
                if (!got) speakSentence("嗯，我在听呢。刚刚有点走神了，你再跟我说一句好不好？", myTurn);
            }
        } catch (Exception e) {
            Log.w("CallActivity", "llm turn failed: " + e);
            // 流式失败：先非流式回退；主模型完全无正文且属于可重试错误时才换备用。
            if (full.length() == 0 && !ended) {
                boolean retriable = retriableHttp(c);
                boolean got = fallbackNonStream(userText, myTurn, primaryProfile, requestId);
                if (!got && retriable && fallbackProfile != null && turn.get() == myTurn) {
                    got = fallbackNonStream(userText, myTurn, fallbackProfile, requestId);
                }
                if (!got && turn.get() == myTurn) {
                    speakSentence("喂，我这边刚刚信号有点不好，你再说一遍好不好？", myTurn);
                }
            }
        } finally {
            if (c != null) c.disconnect();
            finishLlmRequest(myTurn);
        }
    }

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
                JSONObject tr = new JSONObject();
                tr.put("q", userText);
                tr.put("a", reply);
                synchronized (transcript) { transcript.add(tr); }
                speakSentence(reply, myTurn);
                return true;
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.disconnect();
        }
        return false;
    }

    /** 记录实际送入 TTS 的句子；完整记录按时间排列，聊天回填仍使用 transcript。 */
    private void noteSpoken(String text) {
        if (!saveCallRecord || text == null || text.trim().isEmpty()) return;
        try {
            JSONObject line = new JSONObject();
            line.put("who", "her");
            line.put("text", text.trim());
            line.put("at", System.currentTimeMillis());
            synchronized (spokenLines) { spokenLines.put(line); }
        } catch (Exception ignored) {}
    }

    private void noteUserSpoken(String text) {
        if (!saveCallRecord || text == null || text.trim().isEmpty()) return;
        try {
            JSONObject line = new JSONObject();
            line.put("who", "me");
            line.put("text", text.trim());
            line.put("at", System.currentTimeMillis());
            synchronized (spokenLines) { spokenLines.put(line); }
        } catch (Exception ignored) {}
    }

    private void speakSentence(String sentence, int myTurn) {
        if (sentence == null || sentence.trim().isEmpty() || ended || turn.get() != myTurn) return;
        final String text = sentence.trim();
        incrementPending(pendingTtsByTurn, myTurn);
        final long t0 = System.currentTimeMillis();
        SherpaTts.generateAsync(text,
                () -> ended || turn.get() != myTurn,
                (samples, rate, err) -> {
            long ms = System.currentTimeMillis() - t0;
            try {
                if (err != null) {
                    android.util.Log.w("CallActivity", "call tts failed: " + err);
                    return;
                }
                if (samples == null || ended || turn.get() != myTurn) {
                    android.util.Log.i("CallActivity", "call tts dropped (turn/ended) len=" + text.length() + " synthMs=" + ms);
                    return;
                }
                noteSpoken(text);
                android.util.Log.i("CallActivity", "call tts ok len=" + text.length() + " synthMs=" + ms);
                CallEngine e = engine;
                if (e != null) e.speak(samples, rate);
            } finally {
                decrementPending(pendingTtsByTurn, myTurn);
                scheduleIdleSettled();
            }
        });
    }

    // ---------- 挂断 ----------
    /** 用户明确说“挂电话”：不让 LLM 再决定是否执行，也不等它把这轮话说完。 */
    private void requestHangup(String heardText) {
        if (ended || farewellActive || !connected) return;
        farewellActive = true;
        endingCall = true;
        turn.incrementAndGet();
        ui.removeCallbacks(silenceCheckRunnable);
        CallEngine e = engine;
        if (e != null) e.stopSpeaking();
        statusTv.setText("正在挂断…");

        String farewell = "好，那我先挂啦，拜拜，想我了随时打给我。";
        String q = heardText == null ? "" : heardText.trim();
        noteUserSpoken(q);
        if (!q.isEmpty()) {
            JSONObject tr = new JSONObject();
            try {
                tr.put("q", q);
                tr.put("a", farewell);
                synchronized (transcript) { transcript.add(tr); }
            } catch (Exception ignored) {}
        }
        final int farewellTurn = turn.get();
        speakSentence(farewell, farewellTurn);

        final long deadline = System.currentTimeMillis() + 9000;
        farewellCheckRunnable = new Runnable() {
            @Override public void run() {
                if (ended) return;
                CallEngine current = engine;
                boolean synthesizing = pendingCount(pendingTtsByTurn, farewellTurn) > 0;
                boolean speaking = current != null && current.isSpeakingOrQueued();
                if ((!synthesizing && !speaking) || System.currentTimeMillis() >= deadline) {
                    hangup();
                } else {
                    ui.postDelayed(this, 200);
                }
            }
        };
        // speakSentence 已同步登记 pendingTts，因此首次检查不会误判为播放完毕。
        ui.postDelayed(farewellCheckRunnable, 300);
    }

    private void hangup() {
        if (ended) return;
        ended = true;
        farewellActive = false;
        turn.incrementAndGet();
        if (Build.VERSION.SDK_INT >= 26) WanwanConnectionService.end();
        stopRinging();
        ui.removeCallbacks(silenceCheckRunnable); // 停掉沉默检测
        if (farewellCheckRunnable != null) ui.removeCallbacks(farewellCheckRunnable);
        final long dur = connected ? (System.currentTimeMillis() - connectAt) / 1000 : 0;
        final boolean wasAnswered = connected;
        final CallRecorder recorderToFinish = callRecorder;
        final String savedRecordingId = recordingId;
        final long savedStartedAt = callStartedAt;
        callRecorder = null;
        recordingId = null;
        CallEngine callEngine = engine;
        if (callEngine != null) {
            callEngine.setRecorder(null);
            callEngine.stop();
        }
        if (audioRouter != null) { audioRouter.stop(); audioRouter = null; }
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            am.setMode(AudioManager.MODE_NORMAL);
        } catch (Exception ignored) {}

        final JSONArray tr = new JSONArray();
        synchronized (transcript) {
            for (JSONObject t : transcript) tr.put(t);
        }
        final JSONArray lines = new JSONArray();
        synchronized (spokenLines) {
            for (int i = 0; i < spokenLines.length(); i++) lines.put(spokenLines.optJSONObject(i));
        }
        final Context appCtx = getApplicationContext();
        if (saveCallRecord && savedRecordingId != null) {
            Thread saveThread = new Thread(() -> {
                String recordId = null;
                boolean savedOk = false;
                boolean audio = false;
                try {
                    recorderToFinish.finish();
                    JSONObject saved = CallRecordings.save(appCtx, savedRecordingId, savedStartedAt,
                            dur, tr, lines, recorderToFinish.wavFile());
                    savedOk = saved != null;
                    audio = savedOk && saved.optBoolean("audioAvailable");
                    if (savedOk) recordId = savedRecordingId;
                } catch (Exception e) {
                    Log.w("CallActivity", "save call recording failed", e);
                }
                try {
                    JSONObject o = new JSONObject();
                    o.put("durationSec", dur);
                    o.put("answered", wasAnswered);
                    o.put("transcript", tr);
                    o.put("recordingSaved", savedOk);
                    o.put("audioAvailable", audio);
                    if (recordId != null) o.put("recordingId", recordId);
                    WanwanNative.pushToJs("window.__wanwanCallEnded && window.__wanwanCallEnded(" + o + ")");
                } catch (Exception ignored) {}
            }, "wwp-call-save");
            saveThread.setDaemon(true);
            saveThread.start();
        } else {
            try {
                JSONObject o = new JSONObject();
                o.put("durationSec", dur);
                o.put("answered", wasAnswered);
                o.put("transcript", tr);
                o.put("recordingSaved", false);
                WanwanNative.pushToJs("window.__wanwanCallEnded && window.__wanwanCallEnded(" + o + ")");
            } catch (Exception ignored) {}
        }
        self = null;
        // 通话结束，若主 App 不在前台则把浮窗放回来
        FloatingPetService fs = FloatingPetService.self();
        if (fs != null && FloatingPetService.overlayEnabled(this)
                && !FloatingPetService.appForeground
                && android.provider.Settings.canDrawOverlays(this)) fs.setOverlayVisible(true);
        finish();
    }

    @Override
    public void onBackPressed() { hangup(); }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (!ended) hangup();
        if (Build.VERSION.SDK_INT >= 26) WanwanConnectionService.end();
    }
}
