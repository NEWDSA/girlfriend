package com.dafeiyu.pet;

import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.MimeTypeMap;

import androidx.core.content.FileProvider;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

/** 设备互联文件：应用专属目录、流式上传/下载、系统打开。 */
final class LinkTransfer {
    private static final long MAX_SIZE = 2L * 1024 * 1024 * 1024;

    private LinkTransfer() {}

    static File dir(Context ctx) {
        File f = new File(ctx.getFilesDir(), "link-files");
        if (!f.isDirectory()) f.mkdirs();
        return f;
    }

    static File safeTarget(Context ctx, String name) {
        String clean = name == null ? "file" : name.replaceAll("[\\x00-\\x1f/\\\\]", "_");
        if (clean.isEmpty()) clean = "file";
        if (clean.length() > 160) clean = clean.substring(clean.length() - 160);
        return new File(dir(ctx), System.currentTimeMillis() + "-" + clean);
    }

    interface Progress {
        void onProgress(long done, long total);
    }

    static JSONObject download(Context ctx, String url, String name, long expected, Progress progress) throws Exception {
        if (expected > MAX_SIZE) throw new IllegalArgumentException("file-too-large");
        OkHttpClient http = new OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(120, TimeUnit.SECONDS)
                .build();
        Request req = new Request.Builder().url(url).get().build();
        File target = safeTarget(ctx, name);
        try (Response response = http.newCall(req).execute()) {
            if (!response.isSuccessful() || response.body() == null) throw new Exception("http-" + response.code());
            long total = expected > 0 ? expected : response.body().contentLength();
            if (total > MAX_SIZE) throw new IllegalArgumentException("file-too-large");
            InputStream in = response.body().byteStream();
            long done = 0;
            try (OutputStream out = new FileOutputStream(target)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                long lastPush = 0;
                while ((n = in.read(buf)) >= 0) {
                    out.write(buf, 0, n);
                    done += n;
                    if (done > MAX_SIZE) throw new IllegalArgumentException("file-too-large");
                    long now = System.currentTimeMillis();
                    if (progress != null && now - lastPush > 500) {
                        lastPush = now;
                        progress.onProgress(done, total);
                    }
                }
                out.flush();
            }
            if (expected > 0 && done != expected) throw new Exception("truncated-download");
            if (total > 0 && done != total) throw new Exception("truncated-download");
            if (progress != null) progress.onProgress(done, total);
        } catch (Exception e) {
            try { target.delete(); } catch (Exception ignored) {}
            throw e;
        }
        JSONObject o = new JSONObject();
        o.put("ok", true);
        o.put("path", target.getAbsolutePath());
        o.put("name", name);
        o.put("size", target.length());
        return o;
    }

    static JSONObject upload(String uploadUrl, File file, Progress progress) throws Exception {
        if (file.length() > MAX_SIZE) throw new IllegalArgumentException("file-too-large");
        OkHttpClient http = new OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .writeTimeout(120, TimeUnit.SECONDS)
                .readTimeout(60, TimeUnit.SECONDS)
                .build();
        okhttp3.RequestBody body = new okhttp3.RequestBody() {
            @Override public okhttp3.MediaType contentType() {
                return okhttp3.MediaType.get("application/octet-stream");
            }
            @Override public long contentLength() { return file.length(); }
            @Override public void writeTo(okio.BufferedSink sink) throws java.io.IOException {
                try (java.io.FileInputStream in = new java.io.FileInputStream(file)) {
                    byte[] buf = new byte[64 * 1024];
                    long done = 0, lastPush = 0;
                    int n;
                    while ((n = in.read(buf)) >= 0) {
                        sink.write(buf, 0, n);
                        done += n;
                        long now = System.currentTimeMillis();
                        if (progress != null && now - lastPush > 500) {
                            lastPush = now;
                            progress.onProgress(done, file.length());
                        }
                    }
                }
            }
        };
        Request req = new Request.Builder().url(uploadUrl).put(body).build();
        try (Response response = http.newCall(req).execute()) {
            String raw = response.body() != null ? response.body().string() : "{}";
            JSONObject result = new JSONObject(raw);
            if (!response.isSuccessful() || !result.optBoolean("ok")) {
                throw new Exception(result.optString("error", "http-" + response.code()));
            }
            return result;
        }
    }

    static String mime(String name) {
        String ext = MimeTypeMap.getFileExtensionFromUrl(name == null ? "" : name.toLowerCase());
        String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        if (m != null) return m;
        if (name != null && name.toLowerCase().endsWith(".pptx")) {
            return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
        }
        if (name != null && name.toLowerCase().endsWith(".ppt")) return "application/vnd.ms-powerpoint";
        return "application/octet-stream";
    }

    static void open(Context ctx, String path, String name) {
        try {
            File file = new File(path);
            Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", file);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, mime(name));
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception ignored) {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(Uri.fromFile(new File(path)), mime(name));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
            } catch (Exception ignored2) {}
        }
    }

    /** 系统下载目录副本，便于用户在文件管理器找到；失败不影响应用内打开。 */
    static Uri exportToDownloads(Context ctx, File file, String name) {
        if (Build.VERSION.SDK_INT < 29) return null;
        try {
            ContentValues v = new ContentValues();
            v.put(MediaStore.Downloads.DISPLAY_NAME, name);
            v.put(MediaStore.Downloads.MIME_TYPE, mime(name));
            v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/大肥鱼互联");
            v.put(MediaStore.Downloads.IS_PENDING, 1);
            android.content.ContentResolver cr = ctx.getContentResolver();
            Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (uri == null) return null;
            try (OutputStream out = cr.openOutputStream(uri); InputStream in = new java.io.FileInputStream(file)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) >= 0) out.write(buf, 0, n);
            }
            v.clear();
            v.put(MediaStore.Downloads.IS_PENDING, 0);
            cr.update(uri, v, null, null);
            return uri;
        } catch (Exception e) { return null; }
    }
}
