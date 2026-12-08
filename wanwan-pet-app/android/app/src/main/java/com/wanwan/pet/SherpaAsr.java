package com.wanwan.pet;

import android.content.Context;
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
 * 流式 zipformer 中英双语 ASR + silero VAD。通话回路专用：
 * feed(512 样本窗) → partial 实时字幕 / final 断句；speechDetected 供打断（barge-in）判断。
 */
public final class SherpaAsr {
    private static final String TAG = "SherpaAsr";
    public static final int WINDOW = 512; // silero v4 固定窗长（32ms@16k）

    public interface Listener {
        void onPartial(String text);
        void onFinal(String text);
    }

    private OnlineRecognizer recognizer;
    private Vad vad;
    private OnlineStream stream;
    private Listener listener;
    private String lastPartial = "";

    public static boolean ready(Context ctx) {
        File d = new File(ctx.getFilesDir(), "models");
        return new File(d, "asr/encoder-epoch-99-avg-1.int8.onnx").exists()
                && new File(d, "vad/silero_vad.onnx").exists();
    }

    public void start(Context ctx, Listener l) throws Exception {
        this.listener = l;
        String a = new File(ctx.getFilesDir(), "models/asr").getAbsolutePath();
        String v = new File(ctx.getFilesDir(), "models/vad/silero_vad.onnx").getAbsolutePath();

        FeatureConfig feat = new FeatureConfig(16000, 80, 0f);
        OnlineTransducerModelConfig transducer = new OnlineTransducerModelConfig();
        transducer.setEncoder(a + "/encoder-epoch-99-avg-1.int8.onnx");
        transducer.setDecoder(a + "/decoder-epoch-99-avg-1.int8.onnx");
        transducer.setJoiner(a + "/joiner-epoch-99-avg-1.int8.onnx");
        OnlineModelConfig model = new OnlineModelConfig();
        model.setTransducer(transducer);
        model.setTokens(a + "/tokens.txt");
        model.setNumThreads(2);
        model.setDebug(false);
        model.setProvider("cpu");
        model.setModelingUnit("cjkchar");
        // 断句：静音 0.6s 收尾（电话节奏要快）；最长 15s 强制断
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
        stream = recognizer.createStream("");

        SileroVadModelConfig sv = new SileroVadModelConfig(v, 0.45f, 0.3f, 0.2f, WINDOW, 15f);
        VadModelConfig vcfg = new VadModelConfig();
        vcfg.setSileroVadModelConfig(sv);
        vcfg.setTenVadModelConfig(new com.k2fsa.sherpa.onnx.TenVadModelConfig());
        vcfg.setSampleRate(16000);
        vcfg.setNumThreads(1);
        vcfg.setProvider("cpu");
        vcfg.setDebug(false);
        vad = new Vad(null, vcfg);
        Log.i(TAG, "ASR + VAD loaded");
    }

    /** 输入 16k 单声道 float 窗（建议 512 样本）。 */
    public void feed(float[] window) {
        Vad v = vad;
        if (v != null) {
            try { v.acceptWaveform(window); } catch (Throwable ignored) {}
        }
        OnlineRecognizer r = recognizer;
        OnlineStream s = stream;
        if (r == null || s == null) return;
        s.acceptWaveform(window, 16000);
        while (r.isReady(s)) r.decode(s);
        if (r.isEndpoint(s)) {
            String text = r.getResult(s).getText().trim();
            r.reset(s);
            lastPartial = "";
            if (!text.isEmpty() && listener != null) listener.onFinal(text);
        } else {
            String text = r.getResult(s).getText().trim();
            if (!text.equals(lastPartial)) {
                lastPartial = text;
                if (!text.isEmpty() && listener != null) listener.onPartial(text);
            }
        }
    }

    /** 收尾：解码流里剩余音频并取出文字（按住说话松手时用，避免丢掉尾句）。 */
    public String flush() {
        OnlineRecognizer r = recognizer;
        OnlineStream s = stream;
        if (r == null || s == null) return "";
        try {
            while (r.isReady(s)) r.decode(s);
            String text = r.getResult(s).getText().trim();
            r.reset(s);
            lastPartial = "";
            return text;
        } catch (Throwable t) { return ""; }
    }

    /** 用户是否正在开口（打断检测）。 */
    public boolean speechDetected() {
        Vad v = vad;
        return v != null && v.isSpeechDetected();
    }

    /** 当前是否已识别出真实文字——纯能量（回声/噪声）不算用户开口。 */
    public boolean hasPartial() {
        synchronized (this) { return !lastPartial.isEmpty(); }
    }

    public void stop() {
        try { if (stream != null) stream.release(); } catch (Throwable ignored) {}
        try { if (recognizer != null) recognizer.release(); } catch (Throwable ignored) {}
        try { if (vad != null) vad.release(); } catch (Throwable ignored) {}
        stream = null;
        recognizer = null;
        vad = null;
        listener = null;
    }
}
