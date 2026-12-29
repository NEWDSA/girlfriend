package com.dafeiyu.pet;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;

/**
 * AudioTrack 播放本地 wav（语音气泡点击播放）。<audio> 标签访问不到 filesDir/cacheDir，
 * 所以播放走原生，播完回推 JS。
 */
public final class VoicePlayer {
    private static final String TAG = "VoicePlayer";
    private static Thread playThread;
    private static volatile AudioTrack track;
    private static volatile String currentId;

    public interface Done { void onDone(String id, boolean finished); }

    private VoicePlayer() {}

    public static synchronized void play(Context ctx, String id, String wavPath, Done done) {
        // 通话中且"保持安静"开关打开：语音气泡/提醒 wav 不播，直接回推未播完让 JS 侧解挂
        if (WanwanNative.mutedForCall(ctx)) {
            if (done != null) done.onDone(id, false);
            return;
        }
        stop();
        currentId = id;
        playThread = new Thread(() -> {
            boolean finished = false;
            try {
                Wav w = readWav(new File(wavPath));
                AudioTrack t = new AudioTrack.Builder()
                        .setAudioAttributes(new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_MEDIA)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build())
                        .setAudioFormat(new AudioFormat.Builder()
                                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                .setSampleRate(w.rate)
                                .setChannelMask(w.channels == 2 ? AudioFormat.CHANNEL_OUT_STEREO : AudioFormat.CHANNEL_OUT_MONO)
                                .build())
                        .setBufferSizeInBytes(w.data.length)
                        .setTransferMode(AudioTrack.MODE_STATIC)
                        .build();
                t.write(w.data, 0, w.data.length);
                t.setVolume(1f);
                track = t;
                t.play();
                long durMs = Math.round(w.data.length / 2.0 / w.rate / w.channels * 1000);
                Thread.sleep(durMs + 120);
                finished = true;
            } catch (InterruptedException e) {
                finished = false; // 被 stop
            } catch (Exception e) {
                Log.w(TAG, "play failed", e);
            } finally {
                AudioTrack t = track;
                track = null;
                if (t != null) { try { t.release(); } catch (Exception ignored) {} }
                if (done != null) done.onDone(id, finished);
            }
        }, "wwp-voice-play");
        playThread.setDaemon(true);
        playThread.start();
    }

    public static synchronized void stop() {
        Thread th = playThread;
        AudioTrack t = track;
        playThread = null;
        if (t != null) { try { t.stop(); } catch (Exception ignored) {} }
        if (th != null) th.interrupt();
    }

    public static boolean isPlaying() { return track != null; }

    private static class Wav {
        byte[] data;
        int rate;
        int channels;
    }

    /** 解析我们自写的标准 PCM16 wav（RIFF/fmt/data），容忍额外 chunk。 */
    private static Wav readWav(File f) throws Exception {
        byte[] all = new byte[(int) f.length()];
        FileInputStream in = new FileInputStream(f);
        int off = 0;
        while (off < all.length) {
            int n = in.read(all, off, all.length - off);
            if (n <= 0) break;
            off += n;
        }
        in.close();
        if (off < 44 || all[0] != 'R' || all[1] != 'I' || all[2] != 'F' || all[3] != 'F') throw new Exception("bad-wav");
        Wav w = new Wav();
        int p = 12;
        int rate = 0, ch = 1, bits = 16;
        byte[] data = null;
        while (p + 8 <= off) {
            String tag = new String(all, p, 4, "US-ASCII");
            int len = le32(all, p + 4);
            if ("fmt ".equals(tag)) {
                ch = le16(all, p + 10);
                rate = le32(all, p + 12);
                bits = le16(all, p + 22);
            } else if ("data".equals(tag)) {
                int start = p + 8;
                int n = Math.min(len, off - start);
                data = new byte[n];
                System.arraycopy(all, start, data, 0, n);
            }
            p += 8 + len + (len & 1);
        }
        if (data == null || rate == 0 || bits != 16) throw new Exception("bad-wav-body");
        w.data = data;
        w.rate = rate;
        w.channels = ch;
        return w;
    }

    private static int le16(byte[] b, int i) { return (b[i] & 0xff) | ((b[i + 1] & 0xff) << 8); }

    private static int le32(byte[] b, int i) {
        return (b[i] & 0xff) | ((b[i + 1] & 0xff) << 8) | ((b[i + 2] & 0xff) << 16) | ((b[i + 3] & 0xff) << 24);
    }
}
