package com.dafeiyu.pet;

import android.content.Context;
import android.os.SystemClock;
import android.util.Log;

import com.k2fsa.sherpa.onnx.EndpointConfig;
import com.k2fsa.sherpa.onnx.EndpointRule;
import com.k2fsa.sherpa.onnx.FeatureConfig;
import com.k2fsa.sherpa.onnx.OnlineModelConfig;
import com.k2fsa.sherpa.onnx.OnlineRecognizer;
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig;
import com.k2fsa.sherpa.onnx.SileroVadModelConfig;
import com.k2fsa.sherpa.onnx.Vad;
import com.k2fsa.sherpa.onnx.VadModelConfig;

import java.io.File;

/**
 * 流式 zipformer 中英双语 ASR + silero VAD。
 * 单例常驻模式：recognizer + vad 启动时加载一次，后续按住/通话只复用、新建 stream（瞬间完成）。
 */
public final class SherpaAsr {
    private static final String TAG = "SherpaAsr";
    public static final int WINDOW = 512; // silero v4 固定窗长（32ms@16k）

    public interface Listener {
        void onPartial(String text);
        void onFinal(String text);
    }

    // ---- 单例静态层：常驻内存 ----
    private static OnlineRecognizer recognizer;
    private static Vad vad;
    private static volatile boolean loaded = false;

    // ---- 会话层：每次 startSession 新建 ----
    private static final Object DECODE_LOCK = new Object();
    private OnlineStream stream;
    private Listener listener;
    private volatile String lastPartial = "";
    private volatile long lastPartialAt = 0L;
    private volatile long lastSoundAt = 0L;
    private boolean autoEndpoint = true;
    private boolean inputFinished = false;

    public static boolean ready(Context ctx) {
        File d = new File(ctx.getFilesDir(), "models");
        return new File(d, "asr/encoder-epoch-99-avg-1.int8.onnx").exists()
                && new File(d, "asr/decoder-epoch-99-avg-1.onnx").exists()
                && new File(d, "asr/joiner-epoch-99-avg-1.int8.onnx").exists()
                && new File(d, "vad/silero_vad.onnx").exists();
    }

    /** 首次加载 recognizer + vad（阻塞，约 1-3s）。后续调用立即返回。 */
    public static synchronized void initOnce(Context ctx) throws Exception {
        if (loaded && recognizer != null && vad != null) return;
        String a = new File(ctx.getFilesDir(), "models/asr").getAbsolutePath();
        String v = new File(ctx.getFilesDir(), "models/vad/silero_vad.onnx").getAbsolutePath();

        FeatureConfig feat = new FeatureConfig(16000, 80, 0f);
        OnlineTransducerModelConfig transducer = new OnlineTransducerModelConfig();
        transducer.setEncoder(a + "/encoder-epoch-99-avg-1.int8.onnx");
        // int8 decoder 会让这套旧 zipformer 在中文上连续重复 token（如“厂厂厂区”）；
        // 上游只建议 encoder 使用 int8，decoder 必须保留全精度。
        transducer.setDecoder(a + "/decoder-epoch-99-avg-1.onnx");
        transducer.setJoiner(a + "/joiner-epoch-99-avg-1.int8.onnx");
        OnlineModelConfig model = new OnlineModelConfig();
        model.setTransducer(transducer);
        model.setTokens(a + "/tokens.txt");
        model.setNumThreads(2);
        model.setDebug(false);
        model.setProvider("cpu");
        model.setModelingUnit("cjkchar");
        EndpointConfig ep = new EndpointConfig(
                new EndpointRule(false, 2.0f, 0f),
                new EndpointRule(true, 0.6f, 0f),
                new EndpointRule(false, 0.0f, 15f));
        OnlineRecognizerConfig cfg = new OnlineRecognizerConfig();
        cfg.setFeatConfig(feat);
        cfg.setModelConfig(model);
        cfg.setEndpointConfig(ep);
        cfg.setEnableEndpoint(true);
        cfg.setDecodingMethod("greedy_search");
        cfg.setMaxActivePaths(4);
        recognizer = new OnlineRecognizer(null, cfg);

        SileroVadModelConfig sv = new SileroVadModelConfig(v, 0.45f, 0.3f, 0.2f, WINDOW, 15f);
        VadModelConfig vcfg = new VadModelConfig();
        vcfg.setSileroVadModelConfig(sv);
        vcfg.setTenVadModelConfig(new com.k2fsa.sherpa.onnx.TenVadModelConfig());
        vcfg.setSampleRate(16000);
        vcfg.setNumThreads(1);
        vcfg.setProvider("cpu");
        vcfg.setDebug(false);
        vad = new Vad(null, vcfg);
        loaded = true;
        Log.i(TAG, "ASR + VAD loaded (singleton, 后续按住秒开)");
    }

    /** 整个 App 生命周期只调一次：释放常驻模型。 */
    public static synchronized void shutdown() {
        try { if (recognizer != null) recognizer.release(); } catch (Throwable ignored) {}
        try { if (vad != null) vad.release(); } catch (Throwable ignored) {}
        recognizer = null;
        vad = null;
        loaded = false;
        Log.i(TAG, "ASR singleton released");
    }

    /** 开始一个新识别会话（按住说话 / 通话）。initOnce 必须已调用过。 */
    public void startSession(Listener l) {
        startSession(l, true);
    }

    /** @param segmentAtEndpoint 通话可在静音处自动分段；按住说话应整次保留，避免上下文重复/尾段遗漏。 */
    public void startSession(Listener l, boolean segmentAtEndpoint) {
        synchronized (DECODE_LOCK) {
            if (recognizer == null) throw new IllegalStateException("SherpaAsr 未初始化");
            this.listener = l;
            this.stream = recognizer.createStream("");
            this.lastPartial = "";
            this.lastPartialAt = 0L;
            this.lastSoundAt = 0L;
            this.autoEndpoint = segmentAtEndpoint;
            this.inputFinished = false;
            // VAD 是跨会话单例，进入新一轮前清掉上一轮的语音状态
            try { if (vad != null) vad.reset(); } catch (Throwable ignored) {}
        }
    }

    /** 结束当前会话，释放 stream，但 recognizer/vad 不释放（下一次复用）。 */
    public void endSession() {
        synchronized (DECODE_LOCK) {
            try { if (stream != null) stream.release(); } catch (Throwable ignored) {}
            stream = null;
            listener = null;
            lastPartial = "";
            lastPartialAt = 0L;
            lastSoundAt = 0L;
            inputFinished = false;
            try { if (vad != null) vad.reset(); } catch (Throwable ignored) {}
        }
    }

    /** 输入 16k 单声道 float 窗（建议 512 样本）。 */
    public void feed(float[] window) {
        feed(window, window == null ? 0 : window.length);
    }

    /** 输入实际读到的样本；短读时 n < window.length，绝不能把上一帧尾部重复送入。 */
    public void feed(float[] window, int n) {
        if (window == null || n <= 0) return;
        final int count = Math.min(n, window.length);
        final float[] samples = count == window.length ? window : new float[count];
        if (samples != window) System.arraycopy(window, 0, samples, 0, count);
        double energy = 0;
        for (float sample : samples) energy += sample * sample;
        double rms = Math.sqrt(energy / samples.length);
        synchronized (DECODE_LOCK) {
            long now = SystemClock.uptimeMillis();
            if (rms >= 0.015) lastSoundAt = now;
            Vad v = vad;
            // silero v4 只接受固定 512 样本窗；不足一帧时跳过 VAD，ASR 仍可接收任意长度
            if (v != null && samples.length == WINDOW) {
                try { v.acceptWaveform(samples); } catch (Throwable ignored) {}
            }
            OnlineRecognizer r = recognizer;
            OnlineStream s = stream;
            if (r == null || s == null || inputFinished) return;
            s.acceptWaveform(samples, 16000);
            while (r.isReady(s)) r.decode(s);
            String text = r.getResult(s).getText().trim();
            if (!text.equals(lastPartial)) {
                lastPartial = text;
                lastPartialAt = text.isEmpty() ? 0L : now;
                if (!text.isEmpty() && listener != null) listener.onPartial(text);
            }
            boolean endpoint = r.isEndpoint(s) && autoEndpoint;
            // 某些 ROM/模型组合不触发内置 endpoint。识别文本已稳定且麦克风安静约 0.9 秒时，
            // 主动结束本段，避免通话一直停在 partial、LLM 永远收不到用户这句话。
            if (!endpoint && autoEndpoint && !lastPartial.isEmpty()
                    && now - lastPartialAt >= 1200L && now - lastSoundAt >= 900L) {
                Log.i(TAG, "silence-stable endpoint: " + text);
                endpoint = true;
            }
            if (endpoint) {
                r.reset(s);
                lastPartial = "";
                lastPartialAt = 0L;
                if (!text.isEmpty() && listener != null) listener.onFinal(text);
            }
        }
    }

    /** 收尾：标记音频输入结束并解码尾部剩余 chunk，避免最后一个字因不足 chunk 被丢掉。 */
    public String flush() {
        synchronized (DECODE_LOCK) {
            OnlineRecognizer r = recognizer;
            OnlineStream s = stream;
            if (r == null || s == null) return "";
            try {
                while (r.isReady(s)) r.decode(s);
                if (!inputFinished) {
                    s.inputFinished();
                    inputFinished = true;
                }
                // inputFinished 后特征提取器会补尾部帧，必须再次循环 decode
                while (r.isReady(s)) r.decode(s);
                String text = r.getResult(s).getText().trim();
                r.reset(s);
                lastPartial = "";
                return text;
            } catch (Throwable t) {
                Log.w(TAG, "flush failed", t);
                return "";
            }
        }
    }

    /** 用户是否正在开口（打断检测）。 */
    public boolean speechDetected() {
        synchronized (DECODE_LOCK) {
            Vad v = vad;
            return v != null && v.isSpeechDetected();
        }
    }

    /** 当前是否已识别出真实文字——纯能量（回声/噪声）不算用户开口。 */
    public boolean hasPartial() {
        return !lastPartial.isEmpty();
    }

    /** 最近 thresholdMs 内是否有明显麦克风声音，用于避免在用户连续说话时抢话。 */
    public boolean hasRecentSound(long thresholdMs) {
        long at = lastSoundAt;
        return at > 0 && SystemClock.uptimeMillis() - at < thresholdMs;
    }

    // ---- 兼容旧接口（通话用）：start 内部会调 initOnce，stop 只 endSession 不 shutdown ----

    public void start(Context ctx, Listener l) throws Exception {
        initOnce(ctx);
        startSession(l);
    }

    public void stop() {
        endSession();
    }
}
