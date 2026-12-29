package com.dafeiyu.pet;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 首次启动把 sherpa-onnx 模型下载到 filesDir/models/（不打进 APK）。
 * 逐文件下载、Range 断点续传、进度回调；镜像可配，默认 hf-mirror.com。
 */
public final class ModelManager {
    private static final String TAG = "ModelManager";
    private static final String[] DEFAULT_MIRRORS = {"https://hf-mirror.com", "https://huggingface.co"};

    // ---- 文件清单 ----
    // TTS: matcha-icefall-zh-baker 中文女声（RTF≈0.1，比 Kokoro multi-lang 快 20 倍）
    // 声学模型 ~73MB + vocos 声码器 ~51MB
    private static final String TTS_REPO = "csukuangfj/matcha-icefall-zh-baker";
    private static final String[] TTS_FILES = {
            "model-steps-3.onnx", "tokens.txt", "lexicon.txt",
            "date.fst", "number.fst", "phone.fst",
    };
    private static final String[] VOCODER_URLS = {
            "https://gh-proxy.com/https://github.com/k2-fsa/sherpa-onnx/releases/download/vocoder-models/vocos-22khz-univ.onnx",
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/vocoder-models/vocos-22khz-univ.onnx",
    };
    // ASR: 流式 zipformer 中英双语（encoder/joiner int8，decoder 全精度）
    // int8 decoder 已实测会导致中文叠字，故不能为了省 1MB 用量化版。
    private static final String ASR_REPO = "csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20";
    private static final String[] ASR_FILES = {
            "encoder-epoch-99-avg-1.int8.onnx",
            "decoder-epoch-99-avg-1.onnx",
            "joiner-epoch-99-avg-1.int8.onnx",
            "tokens.txt",
    };
    // VAD: silero v4（0.6MB），走 GitHub release + gh-proxy 加速
    private static final String[] VAD_URLS = {
            "https://gh-proxy.com/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
    };

    private static final String[] GROUPS = {"tts", "asr", "vad"};

    public interface Progress {
        void onProgress(JSONObject o);
    }

    private static Context appCtx;
    private static volatile Progress listener;
    private static final AtomicBoolean downloading = new AtomicBoolean(false);
    private static volatile String state = "idle"; // idle | downloading | done | error | cancelled
    private static volatile String lastError = "";
    private static Thread worker;
    private static ExecutorService pool;
    private static final AtomicBoolean cancelled = new AtomicBoolean(false);

    private ModelManager() {}

    public static void init(Context ctx) { appCtx = ctx.getApplicationContext(); }

    public static void setListener(Progress p) { listener = p; }

    public static String modelsDir() {
        return new File(appCtx.getFilesDir(), "models").getAbsolutePath();
    }

    private static File groupDir(String group) {
        return new File(appCtx.getFilesDir(), "models/" + group);
    }

    private static String prefKey(String group) { return "model_ready_" + group; }

    public static boolean groupReady(String group) {
        SharedPreferences p = appCtx.getSharedPreferences("wwp", Context.MODE_PRIVATE);
        File dir = groupDir(group);
        boolean filesOk = dir.exists();
        if (filesOk) {
            if (group.equals("tts"))
                filesOk = new File(dir, "model-steps-3.onnx").exists()
                        && new File(dir, "vocos-22khz-univ.onnx").exists();
            else if (group.equals("asr")) {
                File[] mandatory = {
                        new File(dir, "encoder-epoch-99-avg-1.int8.onnx"),
                        new File(dir, "decoder-epoch-99-avg-1.onnx"),
                        new File(dir, "joiner-epoch-99-avg-1.int8.onnx"),
                        new File(dir, "tokens.txt"),
                };
                for (File f : mandatory) if (!f.exists()) { filesOk = false; break; }
            } else if (group.equals("vad"))
                filesOk = new File(dir, "silero_vad.onnx").exists();
        }
        boolean flag = p.getBoolean(prefKey(group), false);
        if (filesOk && !flag) {
            // 文件齐了但 flag 丢了（可能 .apply() 进程被杀），自动补上
            p.edit().putBoolean(prefKey(group), true).commit();
            return true;
        }
        if (!filesOk && flag) {
            // flag 还在但文件没了，清掉 flag 让前端知道需要重下
            p.edit().putBoolean(prefKey(group), false).commit();
            return false;
        }
        return flag && filesOk;
    }

    public static boolean allReady() {
        return groupReady("tts") && groupReady("asr") && groupReady("vad");
    }

    public static List<String> missingGroups() {
        List<String> m = new ArrayList<>();
        for (String g : GROUPS) if (!groupReady(g)) m.add(g);
        return m;
    }

    public static String mirrorsJson() {
        try {
            JSONArray a = new JSONArray();
            for (String m : DEFAULT_MIRRORS) a.put(m);
            return a.toString();
        } catch (Exception e) { return "[]"; }
    }

    public static String statusJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", true);
            o.put("state", state);
            o.put("downloading", downloading.get());
            o.put("error", lastError);
            o.put("ttsReady", groupReady("tts"));
            o.put("asrReady", groupReady("asr"));
            o.put("vadReady", groupReady("vad"));
            o.put("modelsDir", modelsDir());
            o.put("sizeBytes", dirSize(new File(appCtx.getFilesDir(), "models")));
        } catch (Exception e) { return "{\"ok\":false}"; }
        return o.toString();
    }

    private static long dirSize(File f) {
        if (!f.exists()) return 0;
        if (f.isFile()) return f.length();
        long s = 0;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) s += dirSize(k);
        return s;
    }

    /** 异步下载缺失的模型组；已在下载则忽略。group 传 null 表示全部。 */
    public static void startDownload(String group, String mirror) {
        if (appCtx == null) return;
        if (downloading.getAndSet(true)) return;
        final String g = (group == null || group.isEmpty()) ? "all" : group;
        final String mir = (mirror == null || mirror.isEmpty()) ? DEFAULT_MIRRORS[0] : mirror;
        cancelled.set(false);
        state = "downloading";
        lastError = "";
        worker = new Thread(() -> {
            try {
                for (String grp : GROUPS) {
                    if (cancelled.get()) break;
                    if (!g.equals("all") && !g.equals(grp)) continue;
                    if (groupReady(grp)) continue;
                    downloadGroup(grp, mir);
                }
                if (cancelled.get()) state = "cancelled";
                else state = allReady() ? "done" : "error";
                if (!allReady() && lastError.isEmpty() && !cancelled.get()) lastError = "incomplete";
            } catch (Exception e) {
                if (cancelled.get()) { state = "cancelled"; }
                else { state = "error"; lastError = String.valueOf(e); Log.w(TAG, "download failed", e); }
            } finally {
                if (pool != null) { pool.shutdownNow(); pool = null; }
                downloading.set(false);
                push(null);
            }
        }, "wwp-model-dl");
        worker.setDaemon(true);
        worker.start();
    }

    public static void cancel() {
        cancelled.set(true);
        if (pool != null) { pool.shutdownNow(); pool = null; }
        if (worker != null) { try { worker.interrupt(); } catch (Exception ignored) {} }
        state = "cancelled";
    }

    /** 老版本 Kokoro 文件全部作废，删掉腾出 200MB+ 给 matcha。 */
    private static void purgeLegacyKokoro(File ttsDir) {
        String[] legacy = {"model.int8.onnx", "voices.bin", "lexicon-zh.txt", "lexicon-us-en.txt",
                "date-zh.fst", "number-zh.fst", "phone-zh.fst"};
        for (String n : legacy) {
            File f = new File(ttsDir, n);
            if (f.exists()) f.delete();
        }
        for (String d : new String[]{"dict", "espeak-ng-data"}) {
            File dir = new File(ttsDir, d);
            if (dir.exists()) deleteRecursive(dir);
        }
    }

    private static void deleteRecursive(File f) {
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) deleteRecursive(k);
        }
        f.delete();
    }

    private static void downloadGroup(String group, String mirror) throws Exception {
        File dir = groupDir(group);
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("mkdir-failed:" + dir);
        List<String[]> jobs = new ArrayList<>(); // {url, fallbackUrl, relPath}
        if (group.equals("vad")) {
            jobs.add(new String[]{VAD_URLS[0], VAD_URLS[1], "silero_vad.onnx"});
        } else if (group.equals("tts")) {
            purgeLegacyKokoro(dir);
            for (String rel : TTS_FILES)
                jobs.add(new String[]{mirror + "/" + TTS_REPO + "/resolve/main/" + rel, null, rel});
            jobs.add(new String[]{VOCODER_URLS[0], VOCODER_URLS[1], "vocos-22khz-univ.onnx"});
        } else {
            for (String rel : ASR_FILES) {
                // 老版本升级时只补缺失文件（例如全精度 decoder），不要重下 182MB encoder
                File dest = new File(dir, rel);
                if (dest.isFile() && dest.length() > 0) continue;
                jobs.add(new String[]{mirror + "/" + ASR_REPO + "/resolve/main/" + rel, null, rel});
            }
        }
        // espeak-ng-data 有几百个小文件，每个都要重定向握手；4 路并发把总时长压到 1/4
        pool = Executors.newFixedThreadPool(4);
        java.util.List<java.util.concurrent.Future<?>> fs = new ArrayList<>();
        final Exception[] failure = new Exception[1];
        for (String[] j : jobs) {
            fs.add(pool.submit(() -> {
                if (cancelled.get() || failure[0] != null) return;
                try { downloadFile(j[0], j[1], new File(dir, j[2]), group, j[2]); }
                catch (Exception e) { synchronized (jobs) { if (failure[0] == null && !cancelled.get()) failure[0] = e; } }
            }));
        }
        for (java.util.concurrent.Future<?> f : fs) { try { f.get(); } catch (Exception ignored) {} }
        pool.shutdown();
        pool = null;
        if (cancelled.get()) throw new Exception("cancelled");
        if (failure[0] != null) throw failure[0];
        // 后台线程用 commit() 同步落盘，避免 apply() 进程被杀时丢失
        appCtx.getSharedPreferences("wwp", Context.MODE_PRIVATE).edit().putBoolean(prefKey(group), true).commit();
        push(group);
    }

    private static void downloadFile(String url, String fallbackUrl, File dest, String group, String rel) throws Exception {
        File parent = dest.getParentFile();
        if (!parent.exists() && !parent.mkdirs()) throw new Exception("mkdir-failed:" + parent);
        File part = new File(parent, dest.getName() + ".part");
        Exception last = null;
        // 移动网络下大文件经常中途断，重试 4 次并从 .part 断点续传
        for (int attempt = 1; attempt <= 4; attempt++) {
            if (cancelled.get()) throw new Exception("cancelled:" + rel);
            long have = part.exists() ? part.length() : 0;
            boolean ok = tryFetch(url, part, have, group, rel);
            if (!ok && fallbackUrl != null) ok = tryFetch(fallbackUrl, part, part.exists() ? part.length() : 0, group, rel);
            if (ok) break;
            if (cancelled.get()) throw new Exception("cancelled:" + rel);
            last = new Exception("download-failed:" + rel + " attempt " + attempt);
            Log.w(TAG, rel + " attempt " + attempt + " failed, retry in " + (attempt * 2) + "s");
            try { Thread.sleep(attempt * 2000L); } catch (InterruptedException e) { throw new Exception("cancelled:" + rel); }
        }
        if (!part.exists() && !dest.exists()) throw last != null ? last : new Exception("download-failed:" + rel);
        if (dest.exists()) dest.delete();
        if (part.exists() && !part.renameTo(dest)) throw new Exception("rename-failed:" + rel);
    }

    /** 返回 true 表示文件已完整落盘（.part）。416/200 都按成功处理。 */
    private static boolean tryFetch(String url, File part, long resumeFrom, String group, String rel) {
        HttpURLConnection c = null;
        try {
            String cur = url;
            // 手动跟随重定向：hf-mirror 302/307 到 CDN，自动跟随会丢 Range 头
            for (int hop = 0; hop < 6; hop++) {
                c = (HttpURLConnection) new URL(cur).openConnection();
                c.setConnectTimeout(20000);
                c.setReadTimeout(30000);
                c.setInstanceFollowRedirects(false);
                c.setRequestProperty("User-Agent", "wanwan-pet/1.0");
                if (resumeFrom > 0) c.setRequestProperty("Range", "bytes=" + resumeFrom + "-");
                int code = c.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = c.getHeaderField("Location");
                    c.disconnect();
                    if (loc == null) return false;
                    cur = loc.startsWith("http") ? loc : new URL(new URL(cur), loc).toString();
                    continue;
                }
                boolean append;
                long total = c.getContentLength();
                if (code == 206) append = true;
                else if (code == 200) append = false; // 服务端不支持 Range，整文件重下
                else if (code == 416) { c.disconnect(); return true; } // 已下完
                else { c.disconnect(); return false; }
                if (total > 0 && append) total += resumeFrom;
                long expectTotal = total;
                InputStream in = c.getInputStream();
                OutputStream out = new FileOutputStream(part, append);
                byte[] b = new byte[64 * 1024];
                long done = append ? resumeFrom : 0;
                long lastPush = 0;
                int n;
                while ((n = in.read(b)) > 0) {
                    if (cancelled.get()) { out.close(); in.close(); c.disconnect(); return false; }
                    out.write(b, 0, n);
                    done += n;
                    long now = System.currentTimeMillis();
                    if (now - lastPush > 400) { lastPush = now; pushProgress(group, rel, done, expectTotal); }
                }
                out.flush();
                out.close();
                in.close();
                c.disconnect();
                // 有总长且没下够 = 中途断，交给外层重试续传
                if (expectTotal > 0 && done < expectTotal) {
                    Log.w(TAG, rel + " truncated at " + done + "/" + expectTotal);
                    return false;
                }
                pushProgress(group, rel, done, expectTotal > 0 ? expectTotal : done);
                return true;
            }
            return false; // 重定向次数超限
        } catch (Exception e) {
            Log.w(TAG, "fetch " + rel + ": " + e);
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static void pushProgress(String group, String file, long done, long total) {
        Progress p = listener;
        if (p == null) return;
        try {
            JSONObject o = new JSONObject();
            o.put("event", "progress");
            o.put("group", group);
            o.put("file", file);
            o.put("done", done);
            o.put("total", total);
            p.onProgress(o);
        } catch (Exception ignored) {}
    }

    private static void push(String finishedGroup) {
        Progress p = listener;
        if (p == null) return;
        try {
            JSONObject o = new JSONObject(statusJson());
            o.put("event", finishedGroup == null ? "state" : "group-done");
            if (finishedGroup != null) o.put("group", finishedGroup);
            p.onProgress(o);
        } catch (Exception ignored) {}
    }
}
