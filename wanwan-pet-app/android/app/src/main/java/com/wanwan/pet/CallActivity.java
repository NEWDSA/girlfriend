package com.wanwan.pet;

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
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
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
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 全屏来电/通话界面（原生，无 XML）。响铃+振动 → 接听进入双向语音回路：
 * CallEngine 采集 → ASR → 流式 LLM → 逐句 Kokoro TTS 播放，支持打断。
 * 挂断后把通话记录推给 Web（window.__wanwanCallEnded）。
 */
public class CallActivity extends Activity {
    private static CallActivity self;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private String base = "", key = "", model = "", systemPrompt = "";
    private String fallbackBase = "", fallbackKey = "", fallbackModel = "";
    private boolean localModel = false, fallbackLocal = false;
    private String paidRequestId = "";

    private synchronized boolean chargePaidOnce(String requestId, boolean local) {
        if (local || requestId.equals(paidRequestId)) return true;
        if (!WanwanNative.consumePaidRequest(this)) return false;
        paidRequestId = requestId;
        return true;
    }
    private final List<Map<String, String>> history = new ArrayList<>();
    private final List<JSONObject> transcript = new ArrayList<>();

    private CallEngine engine;
    private AudioRouter audioRouter;
    private Ringtone ringtone;
    private Vibrator vibrator;
    private volatile boolean connected = false;
    private volatile boolean ended = false;
    private long connectAt = 0;
    private long lastActivityAt = 0;       // 最后一次有对话的时间戳
    private final AtomicInteger turn = new AtomicInteger(0); // 打断/新一轮：作废在途合成与 LLM 流

    // 沉默/超时控制
    private static final long PROACTIVE_GAP_MS = 20_000L;   // 沉默 20 秒后主动搭话
    private static final long SILENCE_HANGUP_MS = 180_000L; // 连续沉默 3 分钟自动挂断
    private static final long MAX_CALL_MS = 30 * 60_000L;   // 最长通话 30 分钟
    private Runnable silenceCheckRunnable;

    private TextView statusTv, timerTv;
    private LinearLayout msgCol;
    private ScrollView msgScroll;
    private Button acceptBtn;
    private TextView liveUserTv; // 正在实时识别中的"我"的气泡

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
        // 正在播的其它语音立刻停下，避免和通话叠音
        Tts.stop();
        VoicePlayer.stop();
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
            base = cfg.optString("base", "").replaceAll("/+$", "");
            key = cfg.optString("key", "");
            model = cfg.optString("model", "");
            localModel = cfg.optBoolean("local", false);
            JSONObject fb = cfg.optJSONObject("fallback");
            if (fb != null) {
                fallbackBase = fb.optString("base", "").replaceAll("/+$", "");
                fallbackKey = fb.optString("key", "");
                fallbackModel = fb.optString("model", "");
                fallbackLocal = fb.optBoolean("local", false);
            }
            systemPrompt = cfg.optString("systemPrompt", 
                "你是晚晚，他的女朋友，正在和他打电话。\n"
                + "说话要口语化、自然，像真实情侣打电话那样。\n"
                + "短句子，每次不超过两三句，像在聊天不是写作文。\n"
                + "带点情绪和温度——可以撒娇、可以关心、可以开玩笑。\n"
                + "主动找话题：问问他在干嘛、今天怎么样、想吃什么、想不想你。\n"
                + "偶尔用点语气词：嗯、哦、对吧、好不好、嘻嘻。\n"
                + "他沉默的时候你主动搭话，不要让冷场超过10秒。\n"
                + "聊天气氛轻松甜蜜，像真的在打电话一样。");
        } catch (Exception ignored) {}

        buildUi();

        boolean auto = getIntent().getBooleanExtra("auto", false);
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
        name.setText("晚晚");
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

        // 对话气泡区：像微信通话窗口一样贴底——消息少时沉在挂断按钮上方，
        // 随对话增长再向上滚动，而不是悬在头像下面一大截空白
        msgScroll = new ScrollView(this);
        msgScroll.setVerticalScrollBarEnabled(false);
        msgScroll.setFillViewport(true);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f);
        slp.topMargin = dp(18);
        root.addView(msgScroll, slp);

        msgCol = new LinearLayout(this);
        msgCol.setOrientation(LinearLayout.VERTICAL);
        msgCol.setGravity(Gravity.BOTTOM);
        msgCol.setPadding(0, 0, 0, dp(10));
        msgScroll.addView(msgCol, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.MATCH_PARENT));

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

    /** 追加一条气泡消息：her=左侧粉色，me=右侧淡紫。返回气泡 TextView 便于实时更新。 */
    private TextView addBubble(String who, String text) {
        TextView tv = new TextView(this);
        tv.setTextSize(who.equals("her") ? 16 : 14.5f);
        tv.setTextColor(who.equals("her") ? Color.parseColor("#2B1226") : Color.parseColor("#E6DCF5"));
        tv.setPadding(dp(14), dp(9), dp(14), dp(9));
        tv.setMaxWidth(dp(250));
        tv.setBackground(round(who.equals("her") ? Color.parseColor("#F7D9E9") : Color.parseColor("#33294B"), 16));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(8);
        lp.gravity = who.equals("her") ? Gravity.START : Gravity.END;
        tv.setText(text);
        msgCol.addView(tv, lp);
        msgScroll.post(() -> msgScroll.fullScroll(View.FOCUS_DOWN));
        return tv;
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

    // ---------- 接通 ----------
    private void connect() {
        if (connected || ended) return;
        stopRinging();
        // 自动路由：蓝牙耳机/有线耳机优先，没耳机才外放（原写死 speakerphone 会压住蓝牙）
        audioRouter = new AudioRouter(this);
        audioRouter.start();
        connected = true;
        connectAt = System.currentTimeMillis();
        lastActivityAt = connectAt;
        statusTv.setText("已接通");
        acceptBtn.setVisibility(View.GONE); // 接通后只保留一个挂断按钮
        ui.post(ticker);
        try {
            engine = new CallEngine(this, new CallEngine.Listener() {
                @Override public void onUserPartial(String text) {
                    ui.post(() -> {
                        if (liveUserTv == null) liveUserTv = addBubble("me", "你: " + text);
                        else liveUserTv.setText("你: " + text);
                    });
                }
                @Override public void onUserFinal(String text) {
                    ui.post(() -> {
                        if (liveUserTv == null) addBubble("me", "你: " + text);
                        else liveUserTv.setText("你: " + text);
                        liveUserTv = null;
                    });
                    onHeard(text);
                }
                @Override public void onBargeIn() {
                    turn.incrementAndGet();
                }
                @Override public void onPlayStart() { }
                @Override public void onPlayDone() { }
            });
            engine.start();
            // 启动沉默检查：每 5 秒看看要不要主动搭话或超时挂断
            startSilenceCheck();
            // 接通后让晚晚先开口打个招呼，不要干等用户说第一句
            ui.postDelayed(() -> proactiveSay("喂~ 你在干嘛呀？我是晚晚~", turn.get()), 1200);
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
                long silenceMs = now - lastActivityAt;
                long callMs = now - connectAt;

                // 最长通话 30 分钟 → 温柔道别后挂断
                if (callMs >= MAX_CALL_MS) {
                    proactiveSay("亲爱的，我们打了好久啦，你该休息了哦~ 晚安，爱你~", turn.get());
                    ui.postDelayed(() -> { if (connected && !ended) hangup(); }, 4000);
                    return;
                }

                // 连续沉默 3 分钟 → 温柔挂断（可能他把手机放一边了）
                if (silenceMs >= SILENCE_HANGUP_MS) {
                    proactiveSay("喂？你还在吗？那我先挂啦，想我了再打给我哦~", turn.get());
                    ui.postDelayed(() -> { if (connected && !ended) hangup(); }, 4000);
                    return;
                }

                // 沉默 20 秒但引擎没在播放 → 主动搭话
                if (silenceMs >= PROACTIVE_GAP_MS && engine != null && !engine.isPlaying()) {
                    lastActivityAt = now; // 先更新防止重复触发
                    proactiveAsk();
                }

                ui.postDelayed(this, 5000);
            }
        };
        ui.postDelayed(silenceCheckRunnable, 5000);
    }

    /** 让 LLM 生成一句主动搭话（作为 system 指令注入，不走正常 user 消息通道） */
    private void proactiveAsk() {
        final int myTurn = turn.get();
        final String requestId = "p-" + myTurn + "-" + System.nanoTime();
        if (!chargePaidOnce(requestId, localModel)) return;
        new Thread(() -> {
            HttpURLConnection c = null;
            StringBuilder full = new StringBuilder();
            StringBuilder sentBuf = new StringBuilder();
            try {
                JSONObject body = new JSONObject();
                body.put("model", model);
                body.put("stream", true);
                body.put("max_tokens", localModel ? 100 : 60); // 本地预留少量正文 token
                body.put("temperature", 1.0); // 搭话可以更有创造性
                applyLocalOptions(body, localModel);
                JSONArray msgs = new JSONArray();
                JSONObject sys = new JSONObject();
                sys.put("role", "system");
                sys.put("content", llmSystemPrompt(localModel));
                msgs.put(sys);
                appendLlmHistory(msgs, localModel);
                // 注入一条虚拟的 user 消息，引导 LLM 主动搭话
                JSONObject hint = new JSONObject();
                hint.put("role", "user");
                hint.put("content", "[系统提示：现在对方沉默了，你主动说点什么吧，问个问题或者聊个话题，自然一点。]");
                msgs.put(hint);
                body.put("messages", msgs);

                c = (HttpURLConnection) new URL(base + "/chat/completions").openConnection();
                c.setRequestMethod("POST");
                c.setConnectTimeout(15000);
                c.setReadTimeout(30000); // 主动搭话不需要太长时间
                c.setRequestProperty("Content-Type", "application/json");
                setLlmAuth(c, key);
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
                        Object dc = ch.getJSONObject(0).getJSONObject("delta").opt("content");
                        String delta = (dc == null || dc instanceof JSONObject || dc == JSONObject.NULL) ? "" : String.valueOf(dc);
                        if (delta.isEmpty() || "null".equals(delta)) continue;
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
                String tail = sentBuf.toString().trim();
                if (!tail.isEmpty() && turn.get() == myTurn) speakSentence(tail, myTurn);
                String reply = full.toString().trim();
                if (!reply.isEmpty()) {
                    Map<String, String> am = new HashMap<>();
                    am.put("role", "assistant");
                    am.put("content", reply);
                    synchronized (history) { history.add(am); }
                }
            } catch (Exception e) {
                android.util.Log.w("CallActivity", "proactive failed: " + e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        }, "wwp-call-proactive").start();
    }

    /** 直接播一句固定内容（接通招呼/道别） */
    private void proactiveSay(String text, int myTurn) {
        speakSentence(text, myTurn);
        ui.post(() -> addBubble("her", text));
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
    private String llmSystemPrompt(boolean local) {
      if (!local) return systemPrompt;
      return "你是林晚（晚晚），正在和男朋友打语音电话。用温柔自然的中文口语回复，每次最多两三句短句，"
          + "不要列表、markdown、表情或解释，不要假装执行了操作。认真回应他说的话，可以自然反问。";
    }

    private void appendLlmHistory(JSONArray msgs, boolean local) throws Exception {
      synchronized (history) {
        int start = local ? Math.max(0, history.size() - 6) : 0;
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

    private static void applyLocalOptions(JSONObject body, boolean local) throws Exception {
      if (local) body.put("chat_template_kwargs", new JSONObject().put("enable_thinking", false));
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
        // 用户说话了 → 重置沉默计时器
        lastActivityAt = System.currentTimeMillis();
        // 用户说新句子不再作废她正在生成的回复（电话节奏：说完这句再接新的）；
        // 只有明确打断（barge-in）才丢弃本轮剩余语音
        final int myTurn = turn.get();
        Map<String, String> um = new HashMap<>();
        um.put("role", "user");
        um.put("content", userText);
        synchronized (history) { history.add(um); }
        final String requestId = "u-" + myTurn + "-" + System.nanoTime();
        new Thread(() -> llmTurn(userText, myTurn, requestId), "wwp-call-llm").start();
    }

    /** 流式 LLM：按句切分，逐句 TTS 入队播放。 */
    private void llmTurn(String userText, int myTurn, String requestId) {
        if (!chargePaidOnce(requestId, localModel)) {
            if (fallbackLocal && !fallbackBase.isEmpty())
                fallbackNonStream(userText, myTurn, fallbackBase, fallbackModel, fallbackKey, true, requestId);
            return;
        }
        HttpURLConnection c = null;
        StringBuilder full = new StringBuilder();
        StringBuilder sentBuf = new StringBuilder();
        try {
            JSONObject body = new JSONObject();
            body.put("model", model);
            body.put("stream", true);
            JSONArray msgs = new JSONArray();
            JSONObject sys = new JSONObject();
            sys.put("role", "system");
            sys.put("content", llmSystemPrompt(localModel));
            msgs.put(sys);
            appendLlmHistory(msgs, localModel);
            body.put("messages", msgs);
            // 电话场景必须短：限制输出长度，首句才能快速进合成
            body.put("max_tokens", localModel ? 180 : 150);
            body.put("temperature", 0.9);
            applyLocalOptions(body, localModel);

            c = (HttpURLConnection) new URL(base + "/chat/completions").openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(15000);
            c.setReadTimeout(60000);
            c.setRequestProperty("Content-Type", "application/json");
            setLlmAuth(c, key);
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
                    Object dc = ch.getJSONObject(0).getJSONObject("delta").opt("content");
                    String delta = (dc == null || dc instanceof JSONObject || dc == JSONObject.NULL) ? "" : String.valueOf(dc);
                    if (delta.isEmpty() || "null".equals(delta)) continue;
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
            String tail = sentBuf.toString().trim();
            if (!tail.isEmpty() && turn.get() == myTurn) speakSentence(tail, myTurn);
            String reply = full.toString().trim();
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
        } catch (Exception e) {
            // 流式失败：先非流式回退；主模型完全无正文且属于可重试错误时才换备用。
            if (full.length() == 0 && !ended) {
                boolean retriable = retriableHttp(c);
                boolean got = fallbackNonStream(userText, myTurn, base, model, key, localModel, requestId);
                if (!got && retriable && !fallbackBase.isEmpty() && turn.get() == myTurn) {
                    fallbackNonStream(userText, myTurn, fallbackBase, fallbackModel, fallbackKey, fallbackLocal, requestId);
                }
            }
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private boolean fallbackNonStream(String userText, int myTurn, String apiBase, String apiModel, String apiKey, boolean local, String requestId) {
        HttpURLConnection c = null;
        try {
            if (!chargePaidOnce(requestId, local)) return false;
            JSONObject body = new JSONObject();
            body.put("model", apiModel);
            body.put("stream", false);
            body.put("max_tokens", local ? 180 : 150);
            applyLocalOptions(body, local);
            JSONArray msgs = new JSONArray();
            JSONObject sys = new JSONObject();
            sys.put("role", "system");
            sys.put("content", llmSystemPrompt(local));
            msgs.put(sys);
            appendLlmHistory(msgs, local);
            body.put("messages", msgs);
            c = (HttpURLConnection) new URL(apiBase + "/chat/completions").openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(15000);
            c.setReadTimeout(local ? 90000 : 60000);
            c.setRequestProperty("Content-Type", "application/json");
            setLlmAuth(c, apiKey);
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
                    ? "" : String.valueOf(rc).trim();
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

    private void speakSentence(String sentence, int myTurn) {
        ui.post(() -> addBubble("her", sentence));
        final long t0 = System.currentTimeMillis();
        SherpaTts.generateAsync(sentence, (samples, rate, err) -> {
            long ms = System.currentTimeMillis() - t0;
            if (err != null) {
                android.util.Log.w("CallActivity", "call tts failed: " + err);
                return;
            }
            if (samples == null || ended || turn.get() != myTurn) {
                android.util.Log.i("CallActivity", "call tts dropped (turn/ended) len=" + sentence.length() + " synthMs=" + ms);
                return;
            }
            android.util.Log.i("CallActivity", "call tts ok len=" + sentence.length() + " synthMs=" + ms);
            CallEngine e = engine;
            if (e != null) e.speak(samples, rate);
        });
    }

    // ---------- 挂断 ----------
    private void hangup() {
        if (ended) return;
        ended = true;
        stopRinging();
        ui.removeCallbacks(silenceCheckRunnable); // 停掉沉默检测
        long dur = connected ? (System.currentTimeMillis() - connectAt) / 1000 : 0;
        if (engine != null) engine.stop();
        if (audioRouter != null) { audioRouter.stop(); audioRouter = null; }
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            am.setMode(AudioManager.MODE_NORMAL);
        } catch (Exception ignored) {}
        try {
            JSONObject o = new JSONObject();
            o.put("durationSec", dur);
            o.put("answered", connected);
            JSONArray tr = new JSONArray();
            synchronized (transcript) {
                for (JSONObject t : transcript) tr.put(t);
            }
            o.put("transcript", tr);
            WanwanNative.pushToJs("window.__wanwanCallEnded && window.__wanwanCallEnded(" + o + ")");
        } catch (Exception ignored) {}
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
    }
}
