package com.dafeiyu.pet;

import android.content.Context;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.util.Log;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 按住说话：AudioRecord 16k → SherpaAsr 流式识别。
 * SherpaAsr 采用单例常驻模式，recognizer+vad 只在首次加载一次，
 * 每次按住只新建 stream（瞬间完成），松手 endSession 不释放底层模型。
 * 按住期间 partial 实时推给前端显示，松手 stop() 返回整句识别文本。
 */
public final class VoiceInput {
    private static final String TAG = "VoiceInput";
    private static final int RATE = 16000;
    private static volatile VoiceInput self;

    public interface Sink {
        void onPartial(String text);
    }

    private final SherpaAsr asr;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final StringBuilder finals = new StringBuilder();
    private volatile String partial = "";
    private AudioRecord record;
    private Thread captureThread;
    private volatile long drainUntil = 0L;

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

    private VoiceInput() {
        asr = new SherpaAsr(); // 实例只持有会话，底层 recognizer+vad 是静态单例
    }

    private void run(Context ctx, Sink sink) throws Exception {
        SherpaAsr.initOnce(ctx); // 首次加载 ~1-3s，后续瞬间返回
        asr.startSession(new SherpaAsr.Listener() {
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
        }, false); // 按住说话是一整句，不要在停顿处自动 reset/分段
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
                    // read() 可能短读；只送前 n 个样本，不能把数组尾部上一帧的数据也识别进去
                    asr.feed(fbuf, n);
                } catch (Throwable t) { Log.w(TAG, "feed", t); }
                long until = drainUntil;
                if (until > 0 && android.os.SystemClock.uptimeMillis() >= until) {
                    running.set(false);
                }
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
            // 松手后继续读一小段：最后一个字可能还在 AudioRecord 缓冲里，立即 running=false 会丢尾字
            vi.drainUntil = android.os.SystemClock.uptimeMillis() + 220;
            try { if (vi.captureThread != null) vi.captureThread.join(1000); } catch (InterruptedException ignored) {}
            vi.running.set(false);
            try { if (vi.record != null) vi.record.stop(); } catch (Exception ignored) {}
            // 话音刚落就松手时，补一小段静音让特征提取器补齐尾部帧。
            // 实测可避免“冷冷的”只剩“这里”；不把这段时间用于重新等待用户说话。
            float[] silence = new float[SherpaAsr.WINDOW];
            for (int i = 0; i < 5; i++) vi.asr.feed(silence, silence.length); // 160ms
            String tail = vi.asr.flush();
            if (!tail.isEmpty()) {
                if (vi.finals.length() > 0) vi.finals.append(' ');
                vi.finals.append(tail);
            } else if (vi.finals.length() == 0 && !vi.partial.isEmpty()) {
                // flush 异常时也不能把已经显示出来的识别文字直接丢掉
                vi.finals.append(vi.partial);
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
        asr.endSession(); // 只释放 stream，recognizer/vad 单例继续留内存
    }
}
