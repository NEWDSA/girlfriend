package com.dafeiyu.pet;

import android.util.Log;

import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.RandomAccessFile;

/**
 * 通话录音：左声道用户麦克风，右声道大肥鱼播放声。
 * 两路先写原始 PCM；TTS 句子可能有间隔，因此播放轨按用户采集帧数定位，
 * 最后统一混成 16kHz / 16bit / 立体声 WAV，避免各句时间轴越拼越偏。
 */
final class CallRecorder {
    private static final String TAG = "CallRecorder";
    private static final int RATE = 16000;

    private final File userRaw;
    private final File assistantRaw;
    private final File wavFile;
    private final Object userLock = new Object();
    private final Object assistantLock = new Object();
    private RandomAccessFile userRaf;
    private RandomAccessFile assistantRaf;
    private volatile long userFrames;
    private long assistantCursor;
    private long assistantMaxFrames;
    private double assistantResamplePos;
    private boolean closed;

    CallRecorder(File dir, String id) throws Exception {
        userRaw = new File(dir, id + ".me.pcm");
        assistantRaw = new File(dir, id + ".her.pcm");
        wavFile = new File(dir, id + ".wav");
        userRaf = new RandomAccessFile(userRaw, "rw");
        assistantRaf = new RandomAccessFile(assistantRaw, "rw");
        userRaf.setLength(0);
        assistantRaf.setLength(0);
    }

    void recordUser(short[] samples, int count) {
        if (samples == null || count <= 0) return;
        synchronized (userLock) {
            if (closed || userRaf == null) return;
            try {
                byte[] buf = new byte[count * 2];
                for (int i = 0; i < count; i++) {
                    int v = samples[i];
                    buf[i * 2] = (byte) v;
                    buf[i * 2 + 1] = (byte) (v >>> 8);
                }
                userRaf.write(buf);
                userFrames += count;
            } catch (Exception e) {
                Log.w(TAG, "write user pcm", e);
            }
        }
    }

    /** 每一句/每一个 AudioTrack 开始时，把播放锚点对齐到当前通话时间轴。 */
    void beginAssistantTrack() {
        synchronized (assistantLock) {
            // 采集线程可能有短暂调度滞后；至少接上一句末尾，不能回写覆盖。
            assistantCursor = Math.max(assistantCursor, userFrames);
            assistantResamplePos = 0;
        }
    }

    void recordAssistant(short[] samples, int count, int sourceRate) {
        if (samples == null || count <= 0 || sourceRate <= 0) return;
        synchronized (assistantLock) {
            if (closed || assistantRaf == null) return;
            try {
                double step = sourceRate / (double) RATE;
                int estimated = (int) Math.max(1, count / step + 2);
                byte[] buf = new byte[estimated * 2];
                int outFrames = 0;
                for (; assistantResamplePos < count; assistantResamplePos += step) {
                    int index = (int) assistantResamplePos;
                    if (index >= count) break;
                    int v = samples[index];
                    buf[outFrames * 2] = (byte) v;
                    buf[outFrames * 2 + 1] = (byte) (v >>> 8);
                    outFrames++;
                }
                // 跨 block 保留不足一个输出步长的位置；若本块没有输出，pos 仍可能 >= count。
                assistantResamplePos -= count;
                if (outFrames > 0) {
                    assistantRaf.seek(assistantCursor * 2);
                    assistantRaf.write(buf, 0, outFrames * 2);
                    assistantCursor += outFrames;
                    assistantMaxFrames = Math.max(assistantMaxFrames, assistantCursor);
                }
            } catch (Exception e) {
                Log.w(TAG, "write assistant pcm", e);
            }
        }
    }

    /** 停止采集后在后台调用：关闭 raw 并合成最终 WAV。 */
    void finish() {
        long totalFrames;
        synchronized (userLock) {
            synchronized (assistantLock) {
                if (closed) return;
                closed = true;
                totalFrames = Math.max(userFrames, assistantMaxFrames);
                closeQuietly(userRaf);
                closeQuietly(assistantRaf);
                userRaf = null;
                assistantRaf = null;
            }
        }
        try {
            mixToWav(totalFrames);
        } catch (Exception e) {
            Log.w(TAG, "mix wav failed", e);
        } finally {
            if (!userRaw.delete()) userRaw.deleteOnExit();
            if (!assistantRaw.delete()) assistantRaw.deleteOnExit();
        }
    }

    File wavFile() { return wavFile; }

    private void mixToWav(long totalFrames) throws Exception {
        long dataBytes = totalFrames * 4L;
        if (dataBytes > Integer.MAX_VALUE - 36) {
            throw new IllegalStateException("recording too large for WAV");
        }
        try (RandomAccessFile me = new RandomAccessFile(userRaw, "r");
             RandomAccessFile her = new RandomAccessFile(assistantRaw, "r");
             FileOutputStream fos = new FileOutputStream(wavFile);
             BufferedOutputStream out = new BufferedOutputStream(fos, 64 * 1024)) {
            writeWavHeader(out, (int) dataBytes);
            int framesPerChunk = 4096;
            byte[] meBuf = new byte[framesPerChunk * 2];
            byte[] herBuf = new byte[framesPerChunk * 2];
            byte[] stereo = new byte[framesPerChunk * 4];
            long remaining = totalFrames;
            while (remaining > 0) {
                int frames = (int) Math.min(framesPerChunk, remaining);
                int meBytes = readFullyOrZeros(me, meBuf, frames * 2);
                int herBytes = readFullyOrZeros(her, herBuf, frames * 2);
                for (int i = 0; i < frames; i++) {
                    int mi = i * 2;
                    stereo[i * 4] = mi + 1 < meBytes ? meBuf[mi] : 0;
                    stereo[i * 4 + 1] = mi + 1 < meBytes ? meBuf[mi + 1] : 0;
                    stereo[i * 4 + 2] = mi + 1 < herBytes ? herBuf[mi] : 0;
                    stereo[i * 4 + 3] = mi + 1 < herBytes ? herBuf[mi + 1] : 0;
                }
                out.write(stereo, 0, frames * 4);
                remaining -= frames;
            }
        }
    }

    private static int readFullyOrZeros(RandomAccessFile input, byte[] buf, int length) throws Exception {
        int off = 0;
        while (off < length) {
            int n = input.read(buf, off, length - off);
            if (n < 0) break;
            off += n;
        }
        return off;
    }

    private static void writeWavHeader(BufferedOutputStream out, int dataBytes) throws Exception {
        int byteRate = RATE * 2 * 2;
        byte[] h = new byte[44];
        System.arraycopy("RIFF".getBytes("US-ASCII"), 0, h, 0, 4);
        putLittle(h, 4, 36 + dataBytes);
        System.arraycopy("WAVE".getBytes("US-ASCII"), 0, h, 8, 4);
        System.arraycopy("fmt ".getBytes("US-ASCII"), 0, h, 12, 4);
        putLittle(h, 16, 16);
        putLittle(h, 20, 1); // PCM
        putLittle(h, 22, 2); // stereo
        putLittle(h, 24, RATE);
        putLittle(h, 28, byteRate);
        putLittle(h, 32, 4); // block align
        putLittle(h, 34, 16);
        System.arraycopy("data".getBytes("US-ASCII"), 0, h, 36, 4);
        putLittle(h, 40, dataBytes);
        out.write(h);
    }

    private static void putLittle(byte[] b, int off, int value) {
        b[off] = (byte) value;
        b[off + 1] = (byte) (value >>> 8);
        b[off + 2] = (byte) (value >>> 16);
        b[off + 3] = (byte) (value >>> 24);
    }

    private static void closeQuietly(RandomAccessFile f) {
        try { if (f != null) f.close(); } catch (Exception ignored) {}
    }
}
