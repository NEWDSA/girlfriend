package com.wanwan.pet;

import android.content.Context;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.util.Log;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 按住说话：AudioRecord 16k → SherpaAsr 流式识别。
 * 按住期间 partial 实时推给前端显示，松手 stop() 返回整句识别文本。
 */
public final class VoiceInput {
    private static final String TAG = "VoiceInput";
    private static final int RATE = 16000;
    private static volatile VoiceInput self;

    public interface Sink {
        void onPartial(String text);
    }

    private final SherpaAsr asr = new SherpaAsr();
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final StringBuilder finals = new StringBuilder();
    private volatile String partial = "";
    private AudioRecord record;
    private Thread captureThread;

    public static boolean active() { return self != null; }

    public static void start(Context ctx, Sink sink) throws Exception {
        cancel(); // 丢弃上一次没收尾的
        VoiceInput vi = new VoiceInput();
        self = vi;
        try {
            vi.run(ctx, sink);
        } catch (Exception e) {
            self = null;
            vi.release();
            throw e;
        }
    }

    private void run(Context ctx, Sink sink) throws Exception {
        asr.start(ctx, new SherpaAsr.Listener() {
            @Override public void onPartial(String text) {
                partial = text;
                if (sink != null) sink.onPartial(merged());
            }
            @Override public void onFinal(String text) {
                if (!text.isEmpty()) {
                    if (finals.length() > 0) finals.append(' ');
                    finals.append(text);
                }
                partial = "";
                if (sink != null) sink.onPartial(merged());
            }
        });
        int minBuf = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        record = new AudioRecord(MediaRecorder.AudioSource.MIC, RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(minBuf, RATE));
        if (record.getState() != AudioRecord.STATE_INITIALIZED) throw new Exception("AudioRecord-init-failed");
        record.startRecording();
        running.set(true);
        captureThread = new Thread(() -> {
            short[] sbuf = new short[SherpaAsr.WINDOW];
            float[] fbuf = new float[SherpaAsr.WINDOW];
            while (running.get()) {
                int n = record.read(sbuf, 0, sbuf.length);
                if (n <= 0) continue;
                for (int i = 0; i < n; i++) fbuf[i] = sbuf[i] / 32768f;
                try {
                    asr.feed(fbuf);
                } catch (Throwable t) { Log.w(TAG, "feed", t); }
            }
        }, "wwp-voice-input");
        captureThread.start();
    }

    private String merged() {
        String f = finals.toString();
        String p = partial;
        return p.isEmpty() ? f : (f.isEmpty() ? p : f + " " + p);
    }

    /** 松手：停采集、冲刷尾句，返回识别全文。 */
    public static String stop() {
        VoiceInput vi = self; self = null;
        if (vi == null) return "";
        String text;
        try {
            vi.running.set(false);
            // 先停采集线程再 flush，避免 feed 与 flush 并发碰同一条 stream
            try { if (vi.captureThread != null) vi.captureThread.join(500); } catch (InterruptedException ignored) {}
            String tail = vi.asr.flush();
            if (!tail.isEmpty()) {
                if (vi.finals.length() > 0) vi.finals.append(' ');
                vi.finals.append(tail);
            }
            vi.partial = "";
            text = vi.merged().trim();
        } finally {
            vi.release();
        }
        return text;
    }

    /** 上滑取消：直接丢弃。 */
    public static void cancel() {
        VoiceInput vi = self; self = null;
        if (vi == null) return;
        vi.running.set(false);
        vi.release();
    }

    private void release() {
        try { if (captureThread != null) captureThread.join(500); } catch (InterruptedException ignored) {}
        captureThread = null;
        try { if (record != null) { record.stop(); } } catch (Exception ignored) {}
        try { if (record != null) record.release(); } catch (Exception ignored) {}
        record = null;
        try { asr.stop(); } catch (Exception ignored) {}
    }
}
