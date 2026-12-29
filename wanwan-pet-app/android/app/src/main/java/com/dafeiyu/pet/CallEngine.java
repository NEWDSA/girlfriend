package com.dafeiyu.pet;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.NoiseSuppressor;
import android.util.Log;

import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 通话音频回路：AudioRecord 16k → SherpaAsr（partial/final）→ 上层 LLM+TTS →
 * speak() 排队播放；播放中检测到用户开口立即停播（barge-in）。
 */
public final class CallEngine {
    private static final String TAG = "CallEngine";
    private static final int RATE = 16000;

    public interface Listener {
        void onUserPartial(String text);
        void onUserFinal(String text);
        void onBargeIn();
        void onPlayStart();
        void onPlayDone();
    }

    private final Context ctx;
    private final Listener listener;
    private final SherpaAsr asr = new SherpaAsr();
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicBoolean playing = new AtomicBoolean(false);
    private volatile AudioTrack outTrack;
    private final LinkedBlockingQueue<float[]> pcmQueue = new LinkedBlockingQueue<>();
    private volatile int outRate = 24000;
    private Thread captureThread, playThread;
    private AudioRecord record;
    private AcousticEchoCanceler aec;
    private NoiseSuppressor ns;
    private int bargeHits;
    private volatile CallRecorder recorder;

    public CallEngine(Context ctx, Listener l) { this.ctx = ctx; this.listener = l; }

    public void setRecorder(CallRecorder recorder) { this.recorder = recorder; }

    public void start() throws Exception {
        asr.start(ctx, new SherpaAsr.Listener() {
            @Override public void onPartial(String text) { listener.onUserPartial(text); }
            @Override public void onFinal(String text) { listener.onUserFinal(text); }
        });

        int minBuf = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        record = new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(minBuf, RATE));
        if (record.getState() != AudioRecord.STATE_INITIALIZED) throw new Exception("AudioRecord-init-failed");
        try {
            // create() 只建实例，必须显式 setEnabled(true) 才生效——之前漏了这步，
            // 回声不消导致她自己的声音被当成用户开口，播放刚开始就被误打断
            aec = AcousticEchoCanceler.isAvailable() ? AcousticEchoCanceler.create(record.getAudioSessionId()) : null;
            if (aec != null) aec.setEnabled(true);
            ns = NoiseSuppressor.isAvailable() ? NoiseSuppressor.create(record.getAudioSessionId()) : null;
            if (ns != null) ns.setEnabled(true);
            Log.i(TAG, "AEC=" + (aec != null && aec.getEnabled()) + " NS=" + (ns != null && ns.getEnabled()));
        } catch (Throwable ignored) {}
        record.startRecording();
        running.set(true);
        startCapture();
        startPlay();
    }

    private void startCapture() {
        captureThread = new Thread(() -> {
            short[] sbuf = new short[SherpaAsr.WINDOW];
            float[] fbuf = new float[SherpaAsr.WINDOW];
            while (running.get()) {
                int n = record.read(sbuf, 0, sbuf.length);
                if (n <= 0) continue;
                for (int i = 0; i < n; i++) fbuf[i] = sbuf[i] / 32768f;
                CallRecorder rec = recorder;
                if (rec != null) rec.recordUser(sbuf, n);
                try {
                    // 短读时只送实际读到的样本，避免重复识别 fbuf 尾部残留
                    asr.feed(fbuf, n);
                } catch (Throwable t) { Log.w(TAG, "feed", t); }
                // 打断：播放中连续 6 窗（约 200ms）检出语音，且 ASR 真的识别出文字才停播；
                // 只看 VAD 能量会被她自己的回声误触发
                if (playing.get() && asr.speechDetected() && asr.hasPartial()) {
                    if (++bargeHits >= 6) {
                        bargeHits = 0;
                        Log.i(TAG, "barge-in: user interrupted playback");
                        stopSpeaking();
                        listener.onBargeIn();
                    }
                } else {
                    bargeHits = 0;
                }
            }
        }, "wwp-call-capture");
        captureThread.setDaemon(true);
        captureThread.start();
    }

    private void startPlay() {
        playThread = new Thread(() -> {
            while (running.get()) {
                float[] pcm;
                try { pcm = pcmQueue.take(); } catch (InterruptedException e) { return; }
                if (pcm == null) continue;
                playing.set(true);
                listener.onPlayStart();
                try {
                    playBlocking(pcm, outRate);
                } catch (Exception e) {
                    Log.w(TAG, "play", e);
                }
                playing.set(false);
                listener.onPlayDone();
            }
        }, "wwp-call-play");
        playThread.setDaemon(true);
        playThread.start();
    }

    /** rate 由调用方在 enqueue 前设置（Kokoro 输出 24k）。 */
    public void setOutRate(int rate) { outRate = rate; }

    public void speak(float[] samples, int rate) {
        if (samples == null || samples.length == 0 || rate <= 0) {
            Log.w(TAG, "speak skipped: empty audio len=" + (samples == null ? -1 : samples.length) + " rate=" + rate);
            return;
        }
        outRate = rate;
        pcmQueue.offer(samples);
    }

    /** 清空待播队列并中断当前播放（打断/挂断）。 */
    public void stopSpeaking() {
        pcmQueue.clear();
        AudioTrack t = outTrack;
        if (t != null) { try { t.stop(); } catch (Exception ignored) {} }
    }

    private void playBlocking(float[] samples, int rate) throws Exception {
        short[] s = new short[samples.length];
        for (int i = 0; i < samples.length; i++)
            s[i] = (short) Math.max(-32768, Math.min(32767, samples[i] * 32767));
        int minBuf = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        AudioTrack t = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(new AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(rate)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setBufferSizeInBytes(Math.max(minBuf, rate * 2 / 10))
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build();
        outTrack = t;
        t.play();
        CallRecorder rec = recorder;
        if (rec != null) rec.beginAssistantTrack();
        int off = 0, chunk = 2048;
        short[] tmp = new short[chunk];
        while (off < s.length && running.get() && playing.get()) {
            int n = Math.min(chunk, s.length - off);
            System.arraycopy(s, off, tmp, 0, n);
            int w = t.write(tmp, 0, n);
            if (w < 0) break;
            if (rec != null) rec.recordAssistant(tmp, w, rate);
            off += w;
        }
        try { t.stop(); } catch (Exception ignored) {}
        t.release();
        if (outTrack == t) outTrack = null;
    }

    public boolean isPlaying() { return playing.get(); }

    /** 正在播放或还有已合成句子排队；沉默检测不能在多句回复之间误判为说完。 */
    public boolean isSpeakingOrQueued() {
        return playing.get() || !pcmQueue.isEmpty();
    }

    /** 已有可识别的 partial，通常表示用户正在说话或刚说完，暂不主动抢话。 */
    public boolean userProbablySpeaking() {
        return asr.hasPartial();
    }

    public void stop() {
        running.set(false);
        stopSpeaking();
        try { if (record != null) { record.stop(); } } catch (Exception ignored) {}
        try { if (record != null) record.release(); } catch (Exception ignored) {}
        record = null;
        asr.stop();
        if (captureThread != null) captureThread.interrupt();
        if (playThread != null) playThread.interrupt();
    }
}
