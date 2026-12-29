package com.dafeiyu.pet;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ResolveInfo;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.Voice;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;

public final class Tts {
    private static final String TAG = "WanwanTts";
    private static TextToSpeech engine;
    private static Context appCtx;
    private static boolean ready = false;
    private static boolean langOk = false;
    private static String pending = null;
    private static String currentVoice = null;
    private static String enginePkg = null;

    private static final List<String> candidates = new ArrayList<>();
    private static int candidateIdx = 0;
    private static TextToSpeech creating;
    private static String creatingPkg;
    private static TextToSpeech fallback;
    private static String fallbackPkg;

    private Tts() {}

    public static synchronized void init(Context ctx) {
        if (appCtx != null) return;
        appCtx = ctx.getApplicationContext();
        try {
            String def = Settings.Secure.getString(appCtx.getContentResolver(), Settings.Secure.TTS_DEFAULT_SYNTH);
            if (def != null && !def.isEmpty()) {
                // 值是 "包名/服务类名" 格式，TextToSpeech 构造器只接受纯包名
                int slash = def.indexOf('/');
                candidates.add(slash > 0 ? def.substring(0, slash) : def);
            }
            try {
                List<ResolveInfo> services = appCtx.getPackageManager()
                        .queryIntentServices(new Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), 0);
                for (ResolveInfo ri : services) {
                    String pkg = ri.serviceInfo.packageName;
                    if (!candidates.contains(pkg)) candidates.add(pkg);
                }
            } catch (Exception e) { Log.w(TAG, "engine query: " + e); }
            // 系统默认引擎永远作为最后兜底
            if (!candidates.contains(null)) candidates.add(null);
            Log.i(TAG, "engines found: default=" + def + " all=" + candidates);
            candidateIdx = 0;
            createNext();
        } catch (Throwable t) {
            // TTS 初始化绝不允许崩掉启动路径
            Log.w(TAG, "init failed: " + t);
        }
    }

    private static void createNext() {
        if (candidateIdx >= candidates.size()) {
            if (fallback != null) adopt(fallback, fallbackPkg, false);
            return;
        }
        creatingPkg = candidates.get(candidateIdx++);
        try {
            creating = creatingPkg == null
                    ? new TextToSpeech(appCtx, Tts::onInit)
                    : new TextToSpeech(appCtx, Tts::onInit, creatingPkg);
        } catch (Exception e) {
            // 个别 ROM 对无效包名直接抛异常而不是回调错误，崩在启动路径上会造成闪退循环
            Log.w(TAG, "construct failed for " + creatingPkg + ": " + e);
            creating = null;
            createNext();
        }
    }

    private static synchronized void onInit(int status) {
        TextToSpeech t = creating;
        String pkg = creatingPkg;
        creating = null;
        if (t == null) return;
        try {
            if (status != TextToSpeech.SUCCESS) {
                Log.w(TAG, "init failed " + status + " for " + pkg);
                try { t.shutdown(); } catch (Exception ignored) {}
                createNext();
                return;
            }
            if (hasChinese(t)) {
                adopt(t, pkg, true);
            } else {
                Log.w(TAG, "no Chinese voice data in " + pkg);
                if (fallback == null) { fallback = t; fallbackPkg = pkg; }
                else { try { t.shutdown(); } catch (Exception ignored) {} }
                createNext();
            }
        } catch (Throwable e) {
            Log.w(TAG, "onInit handling failed for " + pkg + ": " + e);
            try { t.shutdown(); } catch (Exception ignored) {}
            createNext();
        }
    }

    private static void adopt(TextToSpeech t, String pkg, boolean chinese) {
        try {
            engine = t;
            enginePkg = pkg;
            langOk = chinese;
            if (chinese) {
                String saved = prefs().getString("tts-voice", null);
                if (saved == null || !applyVoice(saved)) pickBestVoice();
            }
            engine.setPitch(1.12f);
            engine.setSpeechRate(1.02f);
            ready = true;
            if (pending != null) { String x = pending; pending = null; speak(x); }
        } catch (Throwable e) {
            Log.w(TAG, "adopt failed for " + pkg + ": " + e);
            ready = false;
        }
    }

    private static boolean hasChinese(TextToSpeech t) {
        try {
            if (t.setLanguage(Locale.CHINA) >= TextToSpeech.LANG_AVAILABLE) return true;
            if (t.setLanguage(Locale.SIMPLIFIED_CHINESE) >= TextToSpeech.LANG_AVAILABLE) return true;
            Set<Voice> vs = t.getVoices();
            if (vs != null) {
                for (Voice v : vs) {
                    if (isZh(v)) { t.setVoice(v); return true; }
                }
            }
        } catch (Exception e) { Log.w(TAG, "lang check: " + e); }
        return false;
    }

    private static SharedPreferences prefs() {
        return appCtx.getSharedPreferences("wanwan", Context.MODE_PRIVATE);
    }

    private static boolean isZh(Voice v) {
        return v.getLocale() != null && v.getLocale().getLanguage().startsWith("zh");
    }

    private static boolean femaleName(Voice v) {
        String n = v.getName() == null ? "" : v.getName().toLowerCase(Locale.ROOT);
        return n.contains("female") || n.contains("woman") || n.contains("xiaoxiao")
                || n.contains("huihui") || n.contains("tingting") || n.contains("xiaoyi");
    }

    // 端侧神经声线 = 高质量(quality>=300)且不需要联网；按质量分离线优先打分
    private static int score(Voice v) {
        int s = v.getQuality() * 2;
        if (!v.isNetworkConnectionRequired()) s += 150;
        if (femaleName(v)) s += 60;
        return s;
    }

    private static void pickBestVoice() {
        try {
            Set<Voice> voices = engine.getVoices();
            if (voices == null) return;
            Voice best = null;
            for (Voice v : voices) {
                if (!isZh(v)) continue;
                if (best == null || score(v) > score(best)) best = v;
            }
            if (best != null) {
                engine.setVoice(best);
                currentVoice = best.getName();
            }
        } catch (Exception e) { Log.w(TAG, "voice pick: " + e); }
    }

    private static boolean applyVoice(String name) {
        try {
            Set<Voice> voices = engine.getVoices();
            if (voices == null) return false;
            for (Voice v : voices) {
                if (v.getName() != null && v.getName().equals(name)) {
                    engine.setVoice(v);
                    currentVoice = name;
                    return true;
                }
            }
        } catch (Exception e) { Log.w(TAG, "apply voice: " + e); }
        return false;
    }

    public static synchronized String voicesJson() {
        JSONObject out = new JSONObject();
        try {
            JSONArray arr = new JSONArray();
            Set<Voice> voices = engine == null ? null : engine.getVoices();
            if (voices != null) {
                for (Voice v : voices) {
                    if (!isZh(v)) continue;
                    JSONObject o = new JSONObject();
                    o.put("name", v.getName());
                    o.put("quality", v.getQuality());
                    o.put("offline", !v.isNetworkConnectionRequired());
                    o.put("female", femaleName(v));
                    arr.put(o);
                }
            }
            out.put("ok", true);
            out.put("ready", ready);
            out.put("langOk", langOk);
            out.put("engine", enginePkg);
            out.put("current", currentVoice);
            out.put("voices", arr);
        } catch (Exception e) {
            try { out.put("ok", false).put("error", String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out.toString();
    }

    public static synchronized String setVoice(String name) {
        JSONObject out = new JSONObject();
        try {
            boolean ok = engine != null && applyVoice(name);
            if (ok) prefs().edit().putString("tts-voice", name).apply();
            out.put("ok", ok);
            if (!ok) out.put("error", "voice-not-found");
        } catch (Exception e) {
            try { out.put("ok", false).put("error", String.valueOf(e)); } catch (Exception ignored) {}
        }
        return out.toString();
    }

    public static synchronized String speak(String text) {
        if (text == null || text.isEmpty()) return "empty";
        // 通话中且"保持安静"开关打开：非通话语音一律不播
        if (appCtx != null && WanwanNative.mutedForCall(appCtx)) return "quiet";
        if (!ready) { pending = text; return "pending"; }
        if (!langOk) return "no-chinese";
        try {
            engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "wanwan-" + System.currentTimeMillis());
        } catch (Throwable t) {
            // 桥接在 binder 线程调用，异常逃逸会带崩整个进程
            Log.w(TAG, "speak failed: " + t);
            return "error:" + t;
        }
        return "ok";
    }

    public static synchronized void stop() {
        try { if (engine != null && ready) engine.stop(); } catch (Throwable ignored) {}
        pending = null;
    }
}