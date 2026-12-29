package com.dafeiyu.pet;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.telecom.TelecomManager;
import android.util.Log;

import androidx.core.content.ContextCompat;

import org.json.JSONObject;

/**
 * 实验性 SIM 来电辅助：在系统允许时代为接听，并通知用户。
 * 注意：普通第三方应用通常拿不到蜂窝下行音频，也不能把 TTS 注入蜂窝上行；
 * 因此这里不承诺完整 AI 电话对话或双向录音。
 */
final class SimPhoneController {
    private static final String TAG = "SimPhoneController";
    private static final String PREFS = "wwp";
    private static long lastAnswerAt;
    private static String lastEvent = "idle";
    private static long lastEventAt;

    private SimPhoneController() {}

    static boolean enabled(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getBoolean("sim_auto_answer", false);
    }

    static void setEnabled(Context ctx, boolean on) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putBoolean("sim_auto_answer", on).apply();
        if (on) {
            lastEvent = "armed";
            lastEventAt = System.currentTimeMillis();
        }
    }

    static void onRinging(Context ctx) {
        if (!enabled(ctx)) return;
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_PHONE_STATE)
                != PackageManager.PERMISSION_GRANTED) {
            note("missing-phone-permission");
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastAnswerAt < 15000) return;
        lastAnswerAt = now;

        boolean answered = false;
        String method = "";
        try {
            if (Build.VERSION.SDK_INT >= 26
                    && ContextCompat.checkSelfPermission(ctx, Manifest.permission.ANSWER_PHONE_CALLS)
                    == PackageManager.PERMISSION_GRANTED) {
                TelecomManager tm = (TelecomManager) ctx.getSystemService(Context.TELECOM_SERVICE);
                if (tm != null) {
                    tm.acceptRingingCall();
                    answered = true;
                    method = "telecom";
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "acceptRingingCall failed", t);
        }

        note(answered ? "answer-requested-" + method : "answer-unavailable");
        try {
            if (answered) {
                Notifier.show(ctx, "大肥鱼 · 已请求系统接听",
                        "请留意系统通话界面。蜂窝声音不向普通应用开放，大肥鱼不能替你对话或录制对方。");
            }
        } catch (Throwable t) {
            Log.w(TAG, "answer notification failed", t);
        }
    }

    static void note(String event) {
        lastEvent = event;
        lastEventAt = System.currentTimeMillis();
    }

    static JSONObject status(Context ctx) {
        JSONObject o = new JSONObject();
        try {
            boolean phone = ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_PHONE_STATE)
                    == PackageManager.PERMISSION_GRANTED;
            boolean answerSupported = Build.VERSION.SDK_INT >= 26;
            boolean answer = answerSupported
                    && ContextCompat.checkSelfPermission(ctx, Manifest.permission.ANSWER_PHONE_CALLS)
                    == PackageManager.PERMISSION_GRANTED;
            boolean mic = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO)
                    == PackageManager.PERMISSION_GRANTED;
            o.put("ok", true);
            o.put("on", enabled(ctx));
            o.put("phonePermission", phone);
            o.put("answerPermission", answer);
            o.put("answerSupported", answerSupported);
            o.put("micPermission", mic);
            o.put("canTryAnswer", phone && answer);
            o.put("audioBridgeSupported", false);
            o.put("lastEvent", lastEvent);
            o.put("lastEventAt", lastEventAt);
            o.put("androidSdk", Build.VERSION.SDK_INT);
        } catch (Exception ignored) {}
        return o;
    }
}
