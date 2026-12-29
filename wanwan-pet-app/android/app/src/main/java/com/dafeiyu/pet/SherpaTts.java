package com.dafeiyu.pet;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;

import org.json.JSONObject;

import java.io.File;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;

/**
 * sherpa-onnx Kokoro 离线 TTS。懒加载（首次合成才 new OfflineTts），
 * 闲置 5 分钟自动释放（int8 常驻约 300MB）。合成结果 wav 存 cacheDir/voice/。
 */
public final class SherpaTts {
    private static final String TAG = "SherpaTts";
    private static final long IDLE_MS = 5 * 60 * 1000;

    private static Context appCtx;
    private static volatile OfflineTts tts;
    private static final Object lock = new Object();
    private static final Executor exec = Executors.newSingleThreadExecutor();
    private static final android.os.Handler idleH = new android.os.Handler(android.os.Looper.getMainLooper());
    private static final Runnable unload = () -> release();

    public interface Callback { void onDone(JSONObject result); }

    public interface GenCallback { void onAudio(float[] samples, int rate, Throwable error); }
    public interface CancelCheck { boolean cancelled(); }

    /** 通话回路用：直接返回 PCM 样本（不写 wav），在合成线程回调。 */
    public static void generateAsync(String text, GenCallback cb) {
        generateAsync(text, null, cb);
    }

    /** @param cancelCheck 在排队任务真正开始合成前检查；被打断的旧句子不再占用单线程合成器。 */
    public static void generateAsync(String text, CancelCheck cancelCheck, GenCallback cb) {
        exec.execute(() -> {
            try {
                if (cancelCheck != null && cancelCheck.cancelled()) {
                    cb.onAudio(null, 0, null);
                    return;
                }
                OfflineTts t = ensure();
                com.k2fsa.sherpa.onnx.GeneratedAudio g = t.generate(text, defaultSid(), 1.0f);
                scheduleUnload();
                float[] pcm = g.getSamples();
                if (pcm == null || pcm.length == 0 || g.getSampleRate() <= 0) {
                    cb.onAudio(null, 0, new Exception("empty-audio"));
                    return;
                }
                cb.onAudio(pcm, g.getSampleRate(), null);
            } catch (Throwable e) {
                cb.onAudio(null, 0, e);
            }
        });
    }

    private SherpaTts() {}

    public static void init(Context ctx) {
        appCtx = ctx.getApplicationContext();
        ModelManager.init(appCtx);
    }

    public static boolean ready() {
        return ModelManager.groupReady("tts") && new File(ttsDir(), "model-steps-3.onnx").exists();
    }

    /** 应用启动即预热：首次 generate 有 ~3 分钟一次性开销，提前在后台吃掉。 */
    public static void warmup() {
        if (appCtx == null || !ready()) return;
        exec.execute(() -> { try { ensure(); } catch (Throwable ignored) {} });
    }

    private static String ttsDir() { return new File(appCtx.getFilesDir(), "models/tts").getAbsolutePath(); }

    // matcha-icefall-zh-baker 是单说话人，sid 恒为 0；接口保留兼容旧设置页
    public static int defaultSid() { return 0; }

    public static void setSid(int sid) { }

    private static OfflineTts ensure() throws Exception {
        idleH.removeCallbacks(unload);
        synchronized (lock) {
            if (tts != null) return tts;
            String d = ttsDir();
            com.k2fsa.sherpa.onnx.OfflineTtsMatchaModelConfig matcha = new com.k2fsa.sherpa.onnx.OfflineTtsMatchaModelConfig(
                    d + "/model-steps-3.onnx",
                    d + "/vocos-22khz-univ.onnx",
                    d + "/lexicon.txt",
                    d + "/tokens.txt",
                    "",   // dataDir：espeak 已弃用
                    "",   // dictDir：新版 matcha 不需要 jieba
                    0.667f, // noiseScale
                    1.0f);  // lengthScale
            OfflineTtsModelConfig model = new OfflineTtsModelConfig();
            model.setVits(new com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig());
            model.setMatcha(matcha);
            model.setKokoro(new OfflineTtsKokoroModelConfig("", "", "", "", "", "", "", 1.0f));
            model.setZipvoice(new com.k2fsa.sherpa.onnx.OfflineTtsZipVoiceModelConfig());
            model.setKitten(new com.k2fsa.sherpa.onnx.OfflineTtsKittenModelConfig());
            model.setPocket(new com.k2fsa.sherpa.onnx.OfflineTtsPocketModelConfig());
            model.setSupertonic(new com.k2fsa.sherpa.onnx.OfflineTtsSupertonicModelConfig());
            model.setNumThreads(4);
            model.setDebug(false);
            model.setProvider("cpu");
            String rules = d + "/date.fst," + d + "/number.fst," + d + "/phone.fst";
            OfflineTtsConfig cfg = new OfflineTtsConfig(model, rules, "", 1, 0.2f);
            tts = new OfflineTts(null, cfg);
            Log.i(TAG, "matcha-zh-baker loaded");
            // 预热：首次 generate 有词典/计算图一次性开销
            try { tts.generate("嗯", 0, 1.0f); } catch (Throwable ignored) {}
            Log.i(TAG, "TTS warmup done");
            return tts;
        }
    }

    /** 异步合成。id 用于回推关联；结果 {id, ok, path, durationMs, error}。 */
    public static void synthesize(String id, String text, Callback cb) {
        exec.execute(() -> {
            JSONObject o = new JSONObject();
            try {
                o.put("id", id);
                if (!ready()) {
                    o.put("ok", false);
                    o.put("error", "model-not-ready");
                } else {
                    OfflineTts t = ensure();
                    long t0 = System.currentTimeMillis();
                    com.k2fsa.sherpa.onnx.GeneratedAudio audio = t.generate(text, defaultSid(), 1.0f);
                    float[] s = audio.getSamples();
                    int rate = audio.getSampleRate();
                    if (s == null || s.length == 0 || rate <= 0) throw new Exception("empty-audio");
                    File dir = new File(appCtx.getCacheDir(), "voice");
                    if (!dir.exists()) dir.mkdirs();
                    File wav = new File(dir, "v_" + id + ".wav");
                    writeWav(wav.getAbsolutePath(), s, rate);
                    long durMs = Math.round(s.length * 1000.0 / rate);
                    o.put("ok", true);
                    o.put("path", wav.getAbsolutePath());
                    o.put("durationMs", durMs);
                    Log.i(TAG, "synth " + text.length() + " chars -> " + durMs + "ms audio in "
                            + (System.currentTimeMillis() - t0) + "ms wall");
                    scheduleUnload();
                }
            } catch (Throwable e) {
                Log.w(TAG, "synth failed", e);
                try {
                    o.put("ok", false);
                    o.put("error", String.valueOf(e.getMessage() == null ? e : e.getMessage()));
                } catch (Exception ignored) {}
            }
            if (cb != null) cb.onDone(o);
        });
    }

    private static void scheduleUnload() {
        idleH.removeCallbacks(unload);
        idleH.postDelayed(unload, IDLE_MS);
    }

    public static void release() {
        synchronized (lock) {
            if (tts != null) {
                try { tts.release(); } catch (Throwable ignored) {}
                tts = null;
                Log.i(TAG, "Kokoro unloaded");
            }
        }
    }

    /** float [-1,1] → 16bit PCM wav */
    private static void writeWav(String path, float[] samples, int rate) throws Exception {
        int dataLen = samples.length * 2;
        java.io.OutputStream out = new java.io.BufferedOutputStream(new java.io.FileOutputStream(path));
        writeStr(out, "RIFF");
        writeLE32(out, 36 + dataLen);
        writeStr(out, "WAVE");
        writeStr(out, "fmt ");
        writeLE32(out, 16);
        writeLE16(out, 1);            // PCM
        writeLE16(out, 1);            // mono
        writeLE32(out, rate);
        writeLE32(out, rate * 2);
        writeLE16(out, 2);
        writeLE16(out, 16);
        writeStr(out, "data");
        writeLE32(out, dataLen);
        byte[] buf = new byte[8192];
        int bi = 0;
        for (float f : samples) {
            int v = (int) Math.max(-32768, Math.min(32767, f * 32767));
            buf[bi++] = (byte) (v & 0xff);
            buf[bi++] = (byte) ((v >> 8) & 0xff);
            if (bi == buf.length) { out.write(buf); bi = 0; }
        }
        if (bi > 0) out.write(buf, 0, bi);
        out.flush();
        out.close();
    }

    private static void writeStr(java.io.OutputStream out, String s) throws Exception { out.write(s.getBytes("US-ASCII")); }

    private static void writeLE32(java.io.OutputStream out, int v) throws Exception {
        out.write(v & 0xff);
        out.write((v >> 8) & 0xff);
        out.write((v >> 16) & 0xff);
        out.write((v >> 24) & 0xff);
    }

    private static void writeLE16(java.io.OutputStream out, int v) throws Exception {
        out.write(v & 0xff);
        out.write((v >> 8) & 0xff);
    }
}
