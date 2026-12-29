package com.dafeiyu.pet;

import android.content.Context;
import android.content.Intent;
import android.media.MediaPlayer;
import android.net.Uri;
import android.util.Log;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/** App 内通话的录音、完整文字、回放和分享；只读写 filesDir/call-recordings。 */
final class CallRecordings {
    private static final String TAG = "CallRecordings";
    private static MediaPlayer player;
    private static String playingId;

    private CallRecordings() {}

    static File dir(Context ctx) {
        File d = new File(ctx.getFilesDir(), "call-recordings");
        if (!d.exists() && !d.mkdirs()) Log.w(TAG, "cannot create recording dir");
        return d;
    }

    static JSONObject save(Context ctx, String id, long startedAt, long durationSec,
                           JSONArray transcript, JSONArray lines, File wav) {
        try {
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("startedAt", startedAt);
            o.put("durationSec", Math.max(0, durationSec));
            o.put("savedAt", System.currentTimeMillis());
            o.put("audioAvailable", wav != null && wav.exists() && wav.length() > 44);
            o.put("transcript", transcript == null ? new JSONArray() : transcript);
            o.put("lines", lines == null ? new JSONArray() : lines);
            File meta = new File(dir(ctx), id + ".json");
            try (FileOutputStream out = new FileOutputStream(meta)) {
                out.write(o.toString().getBytes("UTF-8"));
            }
            return o;
        } catch (Exception e) {
            Log.w(TAG, "save metadata failed", e);
            return null;
        }
    }

    static String listJson(Context ctx) {
        JSONObject root = new JSONObject();
        JSONArray items = new JSONArray();
        try {
            File[] files = dir(ctx).listFiles((d, name) -> name.endsWith(".json"));
            List<File> list = new ArrayList<>();
            if (files != null) Collections.addAll(list, files);
            Collections.sort(list, Comparator.comparingLong(File::lastModified).reversed());
            long totalBytes = 0;
            int count = 0;
            for (File f : list) {
                try {
                    JSONObject o = readJson(f);
                    String id = o.optString("id");
                    if (!validId(id)) continue;
                    File wav = wavFile(ctx, id);
                    boolean audio = wav.exists() && wav.length() > 44;
                    JSONObject item = new JSONObject();
                    item.put("id", id);
                    item.put("startedAt", o.optLong("startedAt"));
                    item.put("durationSec", o.optLong("durationSec"));
                    item.put("audioAvailable", audio);
                    item.put("sizeBytes", audio ? wav.length() : 0);
                    item.put("turns", o.optJSONArray("transcript") == null ? 0 : o.optJSONArray("transcript").length());
                    items.put(item);
                    totalBytes += audio ? wav.length() : 0;
                    count++;
                } catch (Exception ignored) {}
            }
            root.put("ok", true);
            root.put("items", items);
            root.put("totalBytes", totalBytes);
            root.put("count", count);
        } catch (Exception e) {
            try { root.put("ok", false); root.put("error", String.valueOf(e)); } catch (Exception ignored) {}
        }
        return root.toString();
    }

    static String getJson(Context ctx, String id) {
        try {
            if (!validId(id)) return err("bad-id");
            JSONObject o = readJson(new File(dir(ctx), id + ".json"));
            File wav = wavFile(ctx, id);
            o.put("ok", true);
            o.put("audioAvailable", wav.exists() && wav.length() > 44);
            o.put("sizeBytes", wav.exists() ? wav.length() : 0);
            return o.toString();
        } catch (Exception e) {
            return err("not-found");
        }
    }

    static String delete(Context ctx, String id) {
        try {
            if (!validId(id)) return err("bad-id");
            stopPlayback(id);
            File d = dir(ctx);
            new File(d, id + ".json").delete();
            wavFile(ctx, id).delete();
            new File(d, id + ".me.pcm").delete();
            new File(d, id + ".her.pcm").delete();
            return "{\"ok\":true}";
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    static String share(Context ctx, String id, String what) {
        try {
            if (!validId(id)) return err("bad-id");
            Intent send = new Intent(Intent.ACTION_SEND);
            send.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if ("text".equals(what)) {
                JSONObject o = readJson(new File(dir(ctx), id + ".json"));
                send.setType("text/plain");
                send.putExtra(Intent.EXTRA_SUBJECT, "大肥鱼通话文字记录");
                send.putExtra(Intent.EXTRA_TEXT, transcriptText(o));
            } else {
                File wav = wavFile(ctx, id);
                if (!wav.exists()) return err("audio-not-found");
                Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", wav);
                send.setType("audio/wav");
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.putExtra(Intent.EXTRA_SUBJECT, "大肥鱼通话录音");
            }
            Intent chooser = Intent.createChooser(send, "分享通话记录");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(chooser);
            return "{\"ok\":true}";
        } catch (Exception e) { return err(String.valueOf(e)); }
    }

    static synchronized String play(Context ctx, String id) {
        try {
            if (!validId(id)) return err("bad-id");
            File wav = wavFile(ctx, id);
            if (!wav.exists()) return err("audio-not-found");
            stopPlayer();
            MediaPlayer mp = new MediaPlayer();
            mp.setDataSource(wav.getAbsolutePath());
            mp.setOnCompletionListener(p -> {
                releasePlayer(p, id);
                pushPlayback(id, "ended");
            });
            mp.setOnErrorListener((p, what, extra) -> {
                Log.w(TAG, "playback error " + what + "/" + extra);
                releasePlayer(p, id);
                pushPlayback(id, "error");
                return true;
            });
            mp.prepare();
            player = mp;
            playingId = id;
            mp.start();
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("id", id);
            return o.toString();
        } catch (Exception e) {
            return err(String.valueOf(e));
        }
    }

    static synchronized String stop() {
        stopPlayer();
        return "{\"ok\":true}";
    }

    private static synchronized void stopPlayback(String id) {
        if (id != null && id.equals(playingId)) stopPlayer();
    }

    private static synchronized void stopPlayer() {
        MediaPlayer p = player;
        player = null;
        playingId = null;
        if (p != null) {
            try { p.stop(); } catch (Exception ignored) {}
            try { p.release(); } catch (Exception ignored) {}
        }
    }

    private static synchronized void releasePlayer(MediaPlayer p, String id) {
        if (player == p) {
            player = null;
            playingId = null;
        }
        try { p.release(); } catch (Exception ignored) {}
    }

    private static void pushPlayback(String id, String state) {
        try {
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("state", state);
            WanwanNative.pushToJs("window.__wanwanCallRecordPlayback && window.__wanwanCallRecordPlayback(" + o + ")");
        } catch (Exception ignored) {}
    }

    private static String transcriptText(JSONObject o) {
        StringBuilder sb = new StringBuilder();
        sb.append("大肥鱼通话 · ").append(o.optLong("durationSec")).append("秒\n\n");
        JSONArray lines = o.optJSONArray("lines");
        if (lines != null && lines.length() > 0) {
            for (int i = 0; i < lines.length(); i++) {
                JSONObject line = lines.optJSONObject(i);
                if (line == null) continue;
                String text = line.optString("text", "").trim();
                if (text.isEmpty()) continue;
                sb.append("me".equals(line.optString("who")) ? "我：" : "大肥鱼：")
                        .append(text).append("\n");
            }
            return sb.toString();
        }
        JSONArray tr = o.optJSONArray("transcript");
        if (tr != null) {
            for (int i = 0; i < tr.length(); i++) {
                JSONObject t = tr.optJSONObject(i);
                if (t == null) continue;
                String q = t.optString("q", "").trim();
                String a = t.optString("a", "").trim();
                if (!q.isEmpty()) sb.append("我：").append(q).append('\n');
                if (!a.isEmpty()) sb.append("大肥鱼：").append(a).append("\n\n");
            }
        }
        return sb.toString();
    }

    private static JSONObject readJson(File f) throws Exception {
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] data = new byte[(int) Math.min(f.length(), 4 * 1024 * 1024)];
            int off = 0;
            while (off < data.length) {
                int n = in.read(data, off, data.length - off);
                if (n < 0) break;
                off += n;
            }
            return new JSONObject(new String(data, 0, off, "UTF-8"));
        }
    }

    private static File wavFile(Context ctx, String id) { return new File(dir(ctx), id + ".wav"); }

    private static boolean validId(String id) {
        return id != null && id.matches("[A-Za-z0-9_-]{8,80}");
    }

    private static String err(String error) {
        return "{\"ok\":false,\"error\":\"" + error.replace("\"", "'") + "\"}";
    }
}
