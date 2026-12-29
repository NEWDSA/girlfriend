package com.dafeiyu.pet;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * 把电脑端 JPEG 快照代理到 https://localhost 同源路径，避免 HTTPS 页面加载
 * 局域网 HTTP 图片时被 WebView 的混合内容策略拦截。只允许访问已配对电脑的
 * pc-control 快照接口，不接受页面传入任意 URL。
 */
final class PcFrameProxy {
    private static final String PATH = "/__ww_pc_frame";
    private static final Pattern DEVICE_ID = Pattern.compile("dev_[a-f0-9]{8,32}");
    private static final int MAX_FRAME_BYTES = 4 * 1024 * 1024;

    private PcFrameProxy() {}

    static WebResourceResponse intercept(Context context, Uri uri) {
        if (uri == null || !"https".equals(uri.getScheme()) || !"localhost".equals(uri.getHost())
                || !PATH.equals(uri.getPath())) return null;
        String deviceId = uri.getQueryParameter("device");
        String grant = uri.getQueryParameter("grant");
        String action = uri.getQueryParameter("action");
        if (deviceId == null || !DEVICE_ID.matcher(deviceId).matches()
                || grant == null || grant.length() < 20 || grant.length() > 200
                || !"snapshot".equals(action)) {
            return error(400, "bad frame request");
        }

        String host = DeviceLinkService.prefs(context).getString("host", "").trim();
        int port = DeviceLinkService.prefs(context).getInt("port", 47820);
        if (host.isEmpty() || !host.matches("[A-Za-z0-9.\\-]{1,253}") || port < 1 || port > 65535) {
            return error(409, "desktop not paired");
        }

        HttpURLConnection conn = null;
        try {
            URL url = new URL("http://" + host + ":" + port + "/v1/pc-control/"
                    + deviceId + "/snapshot?grant=" + Uri.encode(grant));
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(12000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Cache-Control", "no-store");
            int code = conn.getResponseCode();
            if (code != 200) {
                return error(code == 403 ? 403 : 502, "desktop frame unavailable");
            }
            InputStream in = conn.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[16384];
            int total = 0;
            int n;
            while ((n = in.read(buffer)) >= 0) {
                total += n;
                if (total > MAX_FRAME_BYTES) {
                    try { in.close(); } catch (Exception ignored) {}
                    return error(502, "frame too large");
                }
                out.write(buffer, 0, n);
            }
            try { in.close(); } catch (Exception ignored) {}
            byte[] bytes = out.toByteArray();
            if (bytes.length < 16 || (bytes[0] & 0xff) != 0xff || (bytes[1] & 0xff) != 0xd8) {
                return error(502, "not jpeg");
            }
            Map<String, String> headers = noStoreHeaders();
            return new WebResourceResponse("image/jpeg", null, 200, "OK", headers,
                    new ByteArrayInputStream(bytes));
        } catch (Exception e) {
            return error(502, "desktop unreachable");
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static Map<String, String> noStoreHeaders() {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store, no-cache, must-revalidate");
        headers.put("Pragma", "no-cache");
        return headers;
    }

    private static WebResourceResponse error(int code, String message) {
        byte[] bytes = message.getBytes(java.nio.charset.StandardCharsets.UTF_8);
        Map<String, String> headers = noStoreHeaders();
        headers.put("Content-Type", "text/plain; charset=utf-8");
        String reason = code == 403 ? "Forbidden" : code == 404 ? "Not Found" : "Bad Gateway";
        return new WebResourceResponse("text/plain", "utf-8", code, reason, headers,
                new ByteArrayInputStream(bytes));
    }
}
