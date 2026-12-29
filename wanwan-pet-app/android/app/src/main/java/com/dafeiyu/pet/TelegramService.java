package com.dafeiyu.pet;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.IBinder;
import android.util.Log;

import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 同一个用户、同一个 Bot 的私聊文字同步。
 *
 * 所有 Telegram/AI 网络请求都在单条轮询线程中串行执行；SharedPreferences 中的
 * update/message 去重记录先于 AI 调用落盘，避免重启或网络重试造成重复回复。
 */
public class TelegramService extends Service {
    private static final String TAG = "WanwanTelegram";
    private static final String PREF = "wwp";

    static final String K_TOKEN = "tg_token";
    static final String K_ENABLED = "tg_enabled";
    private static final String K_CHAT_ID = "tg_chat_id";
    private static final String K_PAIR_CODE = "tg_pair_code";
    private static final String K_PAIR_EXPIRES = "tg_pair_expires_at";
    private static final String K_OFFSET = "tg_offset";
    private static final String K_BOT_USERNAME = "tg_bot_username";
    private static final String K_ENTRIES = "tg_entries";
    private static final String K_DIALOG = "tg_dialog";
    static final String K_APP_CONTEXT = "tg_app_context";
    static final String K_CHAT_OPEN = "tg_chat_open";
    private static final String K_SEEN_UPDATES = "tg_seen_updates";
    private static final String K_SEEN_MESSAGES = "tg_seen_messages";
    private static final String K_ERROR_STATUS = "tg_error_status";
    private static final String K_STATUS_MESSAGE = "tg_status_message";
    private static final String K_LAST_ERROR = "tg_last_error";
    private static final String K_PENDING_FAILURE = "tg_pending_failure";

    private static final int MAX_ENTRIES = 100;
    private static final int MAX_CONTEXT = 20;
    private static final int MAX_SEEN_UPDATES = 600;
    private static final int MAX_SEEN_MESSAGES = 1000;
    private static final int MAX_TEXT = 4000;
    private static final long PAIR_TTL_MS = 10 * 60 * 1000L;
    private static final long[] BACKOFF_MS = {3000L, 6000L, 12000L, 30000L, 60000L};
    private static final int NOTIFICATION_ID = 77;
    private static final String ACTION_RESTART = "com.dafeiyu.pet.telegram.RESTART";

    private static final Object STORE_LOCK = new Object();
    private static final AtomicInteger BUSY = new AtomicInteger(0);
    private static volatile TelegramService instance;
    private static volatile boolean testing;

    private volatile boolean polling;
    private volatile int generation;
    private volatile Thread worker;
    private volatile String activeToken = "";
    private int backoffIndex;

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        Notifier.channels(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            startForeground(NOTIFICATION_ID, Notifier.telegramSync(this));
        } catch (Throwable t) {
            Log.w(TAG, "startForeground failed: " + t.getClass().getSimpleName());
        }

        SharedPreferences sp = prefs(this);
        String token = sp.getString(K_TOKEN, "");
        if (!sp.getBoolean(K_ENABLED, false) || token == null || token.trim().isEmpty()) {
            stopSelf();
            return START_NOT_STICKY;
        }

        boolean restart = intent != null && ACTION_RESTART.equals(intent.getAction());
        startWorker(restart);
        pushUpdate(this);
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        generation++;
        polling = false;
        Thread t = worker;
        if (t != null) t.interrupt();
        try {
            if (android.os.Build.VERSION.SDK_INT >= 24) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Throwable ignored) {}
        if (instance == this) instance = null;
        pushUpdate(this);
        super.onDestroy();
    }

    private void startWorker(boolean restart) {
        if (!restart && polling && worker != null && worker.isAlive()) return;
        if (restart) {
            generation++;
            Thread old = worker;
            if (old != null) old.interrupt();
        }
        polling = true;
        final int gen = generation;
        Thread t = new Thread(() -> pollLoop(gen), "wwp-telegram-poll");
        worker = t;
        t.start();
    }

    private void pollLoop(final int gen) {
        final String token = prefs(this).getString(K_TOKEN, "");
        activeToken = token;
        backoffIndex = 0;
        try {
            while (isActive(gen, token)) {
                try {
                    JSONObject params = new JSONObject();
                    params.put("offset", currentOffset(token));
                    params.put("timeout", 25);
                    params.put("allowed_updates", new JSONArray().put("message"));

                    JSONObject response = request(token, "getUpdates", params, 10000, 35000);
                    if (!isActive(gen, token)) break;

                    backoffIndex = 0;
                    markPollSuccess();
                    JSONArray updates = response.optJSONArray("result");
                    int count = updates == null ? 0 : updates.length();
                    for (int i = 0; i < count; i++) {
                        if (!isActive(gen, token)) break;
                        JSONObject update = updates.optJSONObject(i);
                        if (update == null) continue;
                        long updateId = update.optLong("update_id", -1L);
                        if (updateId >= 0 && hasSeenUpdate(token, updateId)) {
                            commitOffset(gen, token, updateId);
                            continue;
                        }

                        boolean failed = false;
                        boolean processed = false;
                        try {
                            failed = processUpdate(token, update);
                            processed = true;
                        } catch (Exception e) {
                            Log.w(TAG, "update processing failed: " + e.getClass().getSimpleName());
                            if (isActive(gen, token)) {
                                recordFailure("error", "消息处理失败", "update-processing-error", true);
                            }
                        }
                        if (processed) {
                            // 业务已处理（包括已记录的 AI/发送失败）才标记 update 并推进 offset。
                            if (updateId >= 0) claimUpdate(token, updateId);
                            if (updateId >= 0) commitOffset(gen, token, updateId);
                        }
                        if (failed || !processed) {
                            awaitBackoff(token);
                            break;
                        }
                    }
                    // 正常 getUpdates 会挂起约 25 秒；代理立即返回空数组时避免无间隔空转。
                    if (count == 0 && isActive(gen, token)) Thread.sleep(500L);
                } catch (ApiException e) {
                    if (!isActive(gen, token)) break;
                    if (e.code == 409) {
                        recordFailure("conflict", "另一台设备正在轮询同一个 Bot，稍后自动重试", "polling-conflict");
                    } else if (e.code == 401) {
                        recordFailure("error", "Bot Token 无效，请检查后重新保存", "telegram-unauthorized");
                    } else if (e.code > 0) {
                        recordFailure("error", "Telegram 连接异常，稍后自动重试", "telegram-http-" + e.code);
                    } else {
                        recordFailure("error", "无法连接 Telegram，请检查网络或代理", "telegram-network-error");
                    }
                    awaitBackoff(token);
                } catch (Exception e) {
                    if (!isActive(gen, token)) break;
                    recordFailure("error", "Telegram 同步异常，稍后自动重试", "poll-loop-" + e.getClass().getSimpleName());
                    awaitBackoff(token);
                }
            }
        } finally {
            if (gen == generation) {
                polling = false;
                pushUpdate(this);
            }
        }
    }

    private boolean processUpdate(String token, JSONObject update) throws Exception {
        // 第一期只接受普通 message；edited_message/channel_post 等直接忽略。
        JSONObject message = update.optJSONObject("message");
        if (message == null) return false;
        JSONObject chat = message.optJSONObject("chat");
        if (chat == null || !"private".equals(chat.optString("type", ""))) return false;

        long chatId = chat.optLong("id", 0L);
        long messageId = message.optLong("message_id", 0L);
        if (chatId == 0L || messageId == 0L) return false;

        long boundChatId = prefs(this).getLong(K_CHAT_ID, 0L);
        String text = message.optString("text", "");

        if (boundChatId == 0L) {
            if (!isStartCommand(text)) return false;
            // 配对命令也走 message_id 去重，避免重试导致重复绑定提示。
            if (!claimMessage(token, chatId, messageId)) return false;

            String code = startCode(text);
            String savedCode = prefs(this).getString(K_PAIR_CODE, "");
            long expires = prefs(this).getLong(K_PAIR_EXPIRES, 0L);
            long now = System.currentTimeMillis();
            boolean valid = code != null && code.length() == 8
                    && savedCode != null && savedCode.length() == 8
                    && now < expires
                    && savedCode.equalsIgnoreCase(code);

            if (!valid) {
                boolean sent = sendPlain(token, chatId,
                        "配对没有成功：验证码无效或已过期。请在大肥鱼设置中重新生成后再试。");
                if (!sent && isActive(token)) {
                    recordFailure("error", "配对提示发送失败，请重新发送 /start", "telegram-send-failed");
                    return true;
                }
                return false;
            }

            SharedPreferences.Editor ed = prefs(this).edit();
            ed.putLong(K_CHAT_ID, chatId);
            ed.remove(K_PAIR_CODE);
            ed.remove(K_PAIR_EXPIRES);
            ed.commit();
            pushUpdate(this);
            boolean sent = sendPlain(token, chatId, "配对成功，现在可以直接给大肥鱼发消息啦。");
            if (!sent && isActive(token)) {
                recordFailure("error", "配对已完成，但成功提示发送失败", "telegram-send-failed");
                return true;
            }
            markPollSuccess();
            return false;
        }

        // 绑定后其他 chat_id 一律忽略，且不进入去重/AI/日记。
        if (chatId != boundChatId) return false;
        if (!claimMessage(token, chatId, messageId)) return false;

        if (text == null || text.trim().isEmpty()) {
            boolean sent = sendPlain(token, chatId, "目前只支持文字消息，发文字给我吧。");
            if (!sent && isActive(token)) {
                recordFailure("error", "Telegram 提示发送失败，请重新发一次", "telegram-send-failed");
                return true;
            }
            return false;
        }

        text = text.trim();
        if (text.length() > MAX_TEXT) text = text.substring(0, MAX_TEXT);

        if (text.startsWith("/")) {
            if (isStartCommand(text)) {
                boolean sent = sendPlain(token, chatId, "已经配对好啦，直接发文字给我就可以。");
                if (!sent && isActive(token)) {
                    recordFailure("error", "Telegram 帮助发送失败，请重新发送命令", "telegram-send-failed");
                    return true;
                }
            }
            // 其他命令安静忽略，绝不触发 AI。
            return false;
        }

        return handleChatText(token, update.optLong("update_id", -1L), chatId, messageId, text);
    }

    private boolean handleChatText(String token, long updateId, long chatId, long messageId, String text) {
        final long at = System.currentTimeMillis();
        JSONObject me = entry(updateId, chatId, messageId, "me", text, at);
        if (!upsertEntry(token, me)) return false;
        appendDialog(token, "me", text);
        pushUpdate(this);

        BUSY.incrementAndGet();
        pushUpdate(this);
        try {
            if (!isActive(token)) return false;

            String reply;
            try {
                reply = callAi(text);
            } catch (Exception e) {
                if (!isActive(token)) return false;
                recordFailure("error", "AI 暂时没有回复，请检查模型配置后重试", aiErrorCode(e), true);
                // 只提示一次；去重记录已在 AI 调用前落盘，重试不会再次AI或重复提示。
                sendFailureHint(token, chatId);
                return true;
            }

            if (!isActive(token)) return false;
            SendResult sent = sendAiReply(token, updateId, chatId, reply);
            if (sent.stale) return false;

            if (sent.text.length() > 0) {
                String replyText = sent.text.toString();
                appendDialog(token, "her", replyText);
                if (!FloatingPetService.appForeground
                        || !prefs(this).getBoolean(K_CHAT_OPEN, false)) {
                    try {
                        Notifier.show(this, "大肥鱼", replyText);
                    } catch (Throwable ignored) {}
                }
            }

            if (sent.failed) {
                recordFailure("error", "回复没有完整发送到 Telegram，请重新发一次", "telegram-send-failed", true);
                sendFailureHint(token, chatId);
                return true;
            }
            clearProcessingFailure();
            return false;
        } finally {
            BUSY.decrementAndGet();
            pushUpdate(this);
        }
    }

    private String callAi(String newText) throws Exception {
        // Telegram 与当前前端一致：本地 OpenAI 兼容服务允许空 Key；其他后台仍用 WanwanNative.aiConfig。
        SharedPreferences aiSp = prefs(this);
        String aiBase = aiSp.getString("ai_base", "");
        String aiModel = aiSp.getString("ai_model", "");
        String aiKey = aiSp.getString("ai_key", "");
        boolean aiLocal = aiSp.getBoolean("ai_local", false);
        if (aiBase == null || aiBase.isEmpty() || aiModel == null || aiModel.isEmpty()) {
            throw new AiException("ai-not-configured");
        }
        if (!aiLocal && !WanwanNative.consumePaidRequest(this)) {
            throw new AiException("paid-budget-exceeded");
        }
        AiProfile profile = AiProfile.fromPrefs(aiSp, "ai_");
        String[] cfg = {aiBase, aiModel, aiKey == null ? "" : aiKey};

        JSONArray messages = new JSONArray();
        messages.put(new JSONObject().put("role", "system").put("content", PersonaPrompt.forTelegram(this)));
        appendContextMessages(messages, readContext(K_APP_CONTEXT), Integer.MAX_VALUE);
        JSONArray dialog = readContext(K_DIALOG);
        int dialogCount = dialog.length();
        // 当前消息已先写入 TG 对话，构造请求时排除末尾这条，避免与 newText 重复。
        if (dialogCount > 0) {
            JSONObject last = dialog.optJSONObject(dialogCount - 1);
            if (last != null && "me".equals(last.optString("who", ""))
                    && newText.equals(last.optString("text", ""))) dialogCount--;
        }
        appendContextMessages(messages, dialog, dialogCount);
        messages.put(new JSONObject().put("role", "user").put("content", newText));

        JSONObject body = new JSONObject();
        body.put("model", cfg[1]);
        body.put("messages", messages);
        body.put("temperature", 0.9);
        if (profile != null) profile.applyRequestOptions(body, aiLocal ? 512 : 500);
        else body.put("max_tokens", 500);

        String base = cfg[0] == null ? "" : cfg[0].replaceAll("/+$", "");
        HttpURLConnection conn = null;
        try {
            URL url = new URL(base + "/chat/completions");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(profile != null ? profile.readTimeoutMs(90000) : 90000);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            if (cfg[2] != null && !cfg[2].isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + cfg[2]);
            }
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }

            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new AiException("ai-http-" + code);
            }
            String raw = readStream(conn.getInputStream(), 1024 * 1024);
            JSONObject response = new JSONObject(raw);
            JSONArray choices = response.optJSONArray("choices");
            if (choices == null || choices.length() == 0) throw new AiException("ai-empty-response");
            JSONObject first = choices.optJSONObject(0);
            JSONObject msg = first == null ? null : first.optJSONObject("message");
            Object content = msg == null ? null : msg.opt("content");
            String text = "";
            if (content instanceof String) {
                text = ((String) content).trim();
            } else if (content instanceof JSONArray) {
                // 兼容部分 OpenAI 兼容服务返回 content parts；只拼接文本，不执行任何工具。
                JSONArray parts = (JSONArray) content;
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < parts.length(); i++) {
                    JSONObject part = parts.optJSONObject(i);
                    if (part != null && "text".equals(part.optString("type", ""))) {
                        sb.append(part.optString("text", ""));
                    }
                }
                text = sb.toString().trim();
            }
            text = ModelText.clean(text);
            if (text.isEmpty()) throw new AiException("ai-empty-reply");
            return text;
        } catch (AiException e) {
            throw e;
        } catch (Exception e) {
            throw new AiException("ai-network-or-parse-error");
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static void appendContextMessages(JSONArray target, JSONArray history, int count) throws JSONException {
        if (history == null) return;
        int limit = Math.min(history.length(), count);
        for (int i = 0; i < limit; i++) {
            JSONObject item = history.optJSONObject(i);
            if (item == null) continue;
            String who = item.optString("who", "");
            String text = item.optString("text", "");
            if (text.trim().isEmpty()) continue;
            String role = ("her".equals(who) || "assistant".equals(who)) ? "assistant" : "user";
            target.put(new JSONObject().put("role", role).put("content", text));
        }
    }

    private SendResult sendAiReply(String token, long updateId, long chatId, String reply) {
        SendResult result = new SendResult();
        String[] chunks = splitText(reply, MAX_TEXT);
        long firstSentId = -1L;
        JSONObject her = null;

        for (String chunk : chunks) {
            if (!isActive(token)) {
                result.stale = true;
                return result;
            }
            try {
                long sentId = sendChunk(token, chatId, chunk);
                if (sentId <= 0) throw new ApiException(-1, "missing-message-id", 0);
                if (firstSentId < 0) firstSentId = sentId;
                result.text.append(chunk);

                if (her == null) {
                    her = entry(updateId, chatId, firstSentId, "her", result.text.toString(), System.currentTimeMillis());
                } else {
                    her.put("text", result.text.toString());
                }
                if (!upsertEntry(token, her)) {
                    result.stale = true;
                    return result;
                }
                pushUpdate(this);
            } catch (Exception e) {
                result.failed = true;
                break;
            }
        }
        return result;
    }

    private long sendChunk(String token, long chatId, String text) throws Exception {
        JSONObject params = new JSONObject();
        params.put("chat_id", chatId);
        params.put("text", text);
        params.put("disable_web_page_preview", true);
        JSONObject response = request(token, "sendMessage", params, 10000, 20000);
        JSONObject result = response.optJSONObject("result");
        return result == null ? -1L : result.optLong("message_id", -1L);
    }

    private boolean sendPlain(String token, long chatId, String text) {
        if (!isActive(token)) return false;
        try {
            return sendChunk(token, chatId, text) > 0;
        } catch (Exception e) {
            return false;
        }
    }

    private void sendFailureHint(String token, long chatId) {
        try {
            sendPlain(token, chatId, "大肥鱼这边暂时没回复出来，稍后再试一次吧。");
        } catch (Throwable ignored) {}
    }

    /** 按字符切分，并避免把结尾的高代理项单独留在一段。 */
    static String[] splitText(String text, int limit) {
        if (text == null) return new String[0];
        if (text.length() <= limit) return new String[]{text};
        java.util.ArrayList<String> parts = new java.util.ArrayList<>();
        int start = 0;
        while (start < text.length()) {
            int end = Math.min(start + limit, text.length());
            if (end < text.length() && end > start
                    && Character.isHighSurrogate(text.charAt(end - 1))
                    && Character.isLowSurrogate(text.charAt(end))) {
                end--;
            }
            parts.add(text.substring(start, end));
            start = end;
        }
        return parts.toArray(new String[0]);
    }

    private JSONObject entry(long updateId, long chatId, long messageId, String who, String text, long at) {
        try {
            String prefix = "me".equals(who) ? "m" : "a";
            String token = prefs(this).getString(K_TOKEN, "");
            String botId = token != null && token.contains(":") ? token.substring(0, token.indexOf(':')) : "bot";
            JSONObject o = new JSONObject();
            o.put("key", "b" + botId + "c" + chatId + prefix + messageId);
            o.put("updateId", updateId);
            o.put("chatId", chatId);
            o.put("messageId", messageId);
            o.put("who", who);
            o.put("text", text == null ? "" : text);
            o.put("at", at);
            return o;
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static boolean upsertEntry(String token, JSONObject entry) {
        if (entry == null || entry.length() == 0 || !tokenMatches(token)) return false;
        synchronized (STORE_LOCK) {
            try {
                SharedPreferences sp = prefs(instanceOrNullContext());
                if (!token.equals(sp.getString(K_TOKEN, ""))) return false;
                JSONArray entries = readArray(sp.getString(K_ENTRIES, ""));
                String key = entry.optString("key", "");
                boolean replaced = false;
                for (int i = 0; i < entries.length(); i++) {
                    JSONObject old = entries.optJSONObject(i);
                    if (old != null && key.equals(old.optString("key", ""))) {
                        entries.put(i, entry);
                        replaced = true;
                        break;
                    }
                }
                if (!replaced) entries.put(entry);
                entries = trimFront(entries, MAX_ENTRIES);
                return sp.edit().putString(K_ENTRIES, entries.toString()).commit();
            } catch (Exception e) {
                return false;
            }
        }
    }

    private static void appendDialog(String token, String who, String text) {
        if (!tokenMatches(token) || text == null || text.isEmpty()) return;
        synchronized (STORE_LOCK) {
            try {
                Context ctx = instanceOrNullContext();
                if (ctx == null) return;
                SharedPreferences sp = prefs(ctx);
                if (!token.equals(sp.getString(K_TOKEN, ""))) return;
                JSONArray dialog = readArray(sp.getString(K_DIALOG, ""));
                dialog.put(new JSONObject().put("who", who).put("text", text));
                dialog = trimFront(dialog, MAX_CONTEXT);
                sp.edit().putString(K_DIALOG, dialog.toString()).commit();
            } catch (Exception ignored) {}
        }
    }

    private static JSONArray readContext(String key) {
        Context ctx = applicationContext();
        if (ctx == null) return new JSONArray();
        return readArray(prefs(ctx).getString(key, ""));
    }

    private static boolean hasSeenUpdate(String token, long updateId) {
        return hasSeenId(token, K_SEEN_UPDATES, String.valueOf(updateId));
    }

    private static boolean claimUpdate(String token, long updateId) {
        return claimId(token, K_SEEN_UPDATES, String.valueOf(updateId), MAX_SEEN_UPDATES);
    }

    private static boolean claimMessage(String token, long chatId, long messageId) {
        return claimId(token, K_SEEN_MESSAGES, "c" + chatId + "m" + messageId, MAX_SEEN_MESSAGES);
    }

    private static boolean hasSeenId(String token, String prefKey, String id) {
        synchronized (STORE_LOCK) {
            try {
                Context ctx = applicationContext();
                if (ctx == null) return false;
                SharedPreferences sp = prefs(ctx);
                if (!token.equals(sp.getString(K_TOKEN, ""))) return false;
                JSONArray seen = readArray(sp.getString(prefKey, ""));
                for (int i = 0; i < seen.length(); i++) {
                    if (id.equals(seen.optString(i, ""))) return true;
                }
            } catch (Exception ignored) {}
            return false;
        }
    }

    private static boolean claimId(String token, String prefKey, String id, int max) {
        synchronized (STORE_LOCK) {
            try {
                Context ctx = applicationContext();
                if (ctx == null) return false;
                SharedPreferences sp = prefs(ctx);
                if (!token.equals(sp.getString(K_TOKEN, ""))) return false;
                JSONArray seen = readArray(sp.getString(prefKey, ""));
                for (int i = 0; i < seen.length(); i++) {
                    if (id.equals(seen.optString(i, ""))) return false;
                }
                seen.put(id);
                seen = trimFront(seen, max);
                sp.edit().putString(prefKey, seen.toString()).commit();
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }

    private long currentOffset(String token) {
        SharedPreferences sp = prefs(this);
        if (!token.equals(sp.getString(K_TOKEN, ""))) return 0L;
        return sp.getLong(K_OFFSET, 0L);
    }

    private void commitOffset(int gen, String token, long processedUpdateId) {
        if (processedUpdateId < 0 || !isActive(gen, token)) return;
        synchronized (STORE_LOCK) {
            try {
                if (!isActive(gen, token)) return;
                SharedPreferences sp = prefs(this);
                if (!token.equals(sp.getString(K_TOKEN, ""))) return;
                long next = processedUpdateId + 1L;
                long old = sp.getLong(K_OFFSET, 0L);
                if (next > old) sp.edit().putLong(K_OFFSET, next).commit();
            } catch (Exception ignored) {}
        }
    }

    private void awaitBackoff(String token) {
        long delay = BACKOFF_MS[Math.min(backoffIndex, BACKOFF_MS.length - 1)];
        if (backoffIndex < BACKOFF_MS.length - 1) backoffIndex++;
        try {
            Thread.sleep(delay);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private boolean isActive(int gen, String token) {
        return polling && gen == generation && token != null && tokenMatches(token);
    }

    private boolean isActive(String token) {
        return isActive(generation, token);
    }

    private static boolean tokenMatches(String token) {
        TelegramService self = instance;
        if (self == null || token == null || !token.equals(self.activeToken)) return false;
        Context ctx = applicationContext();
        if (ctx == null) return false;
        SharedPreferences sp = prefs(ctx);
        return sp.getBoolean(K_ENABLED, false)
                && token.equals(sp.getString(K_TOKEN, ""));
    }

    private void recordFailure(String status, String message, String error) {
        recordFailure(status, message, error, false);
    }

    private void recordFailure(String status, String message, String error, boolean processingFailure) {
        if (!polling) return;
        try {
            SharedPreferences.Editor ed = prefs(this).edit()
                    .putString(K_ERROR_STATUS, status)
                    .putString(K_STATUS_MESSAGE, message)
                    .putString(K_LAST_ERROR, error);
            if (processingFailure) ed.putBoolean(K_PENDING_FAILURE, true);
            ed.commit();
            pushUpdate(this);
        } catch (Exception ignored) {}
    }

    private void clearProcessingFailure() {
        try {
            SharedPreferences sp = prefs(this);
            if (!sp.getBoolean(K_PENDING_FAILURE, false)) return;
            sp.edit().remove(K_PENDING_FAILURE)
                    .remove(K_ERROR_STATUS)
                    .remove(K_STATUS_MESSAGE)
                    .remove(K_LAST_ERROR)
                    .commit();
            pushUpdate(this);
        } catch (Exception ignored) {}
    }

    private void markPollSuccess() {
        try {
            SharedPreferences sp = prefs(this);
            String lastError = sp.getString(K_LAST_ERROR, "");
            boolean processingError = "telegram-send-failed".equals(lastError)
                    || "update-processing-error".equals(lastError)
                    || (lastError != null && lastError.startsWith("ai-"));
            // AI/发送失败不能被下一次空轮询伪装成已恢复；网络/冲突状态则随轮询成功清除。
            if (sp.getBoolean(K_PENDING_FAILURE, false) && processingError) return;
            if (sp.contains(K_ERROR_STATUS) || sp.contains(K_LAST_ERROR)) {
                sp.edit().remove(K_ERROR_STATUS).remove(K_STATUS_MESSAGE)
                        .remove(K_LAST_ERROR).remove(K_PENDING_FAILURE).commit();
                pushUpdate(this);
            }
        } catch (Exception ignored) {}
    }

    private static String aiErrorCode(Exception e) {
        if (e instanceof AiException) return e.getMessage();
        return "ai-request-failed";
    }

    // ============================================================
    // WanwanNative / BootReceiver API
    // ============================================================

    public static void ensure(Context context) {
        try {
            Context ctx = context.getApplicationContext();
            SharedPreferences sp = prefs(ctx);
            String token = sp.getString(K_TOKEN, "");
            if (!sp.getBoolean(K_ENABLED, false) || token == null || token.trim().isEmpty()) return;
            Intent i = new Intent(ctx, TelegramService.class);
            ContextCompat.startForegroundService(ctx, i);
        } catch (Throwable t) {
            Log.w(TAG, "ensure failed: " + t.getClass().getSimpleName());
        }
    }

    static void restart(Context context) {
        try {
            Context ctx = context.getApplicationContext();
            if (instance != null) {
                Intent i = new Intent(ctx, TelegramService.class).setAction(ACTION_RESTART);
                ContextCompat.startForegroundService(ctx, i);
            } else {
                ensure(ctx);
            }
        } catch (Throwable t) {
            Log.w(TAG, "restart failed: " + t.getClass().getSimpleName());
        }
    }

    static boolean isEnabled(Context ctx) {
        return prefs(ctx).getBoolean(K_ENABLED, false);
    }

    static boolean hasToken(Context ctx) {
        String token = prefs(ctx).getString(K_TOKEN, "");
        return token != null && !token.trim().isEmpty();
    }

    static JSONObject saveToken(Context context, String rawToken) {
        Context ctx = context.getApplicationContext();
        String token = rawToken == null ? "" : rawToken.trim();
        if (token.isEmpty()) return snapshot(ctx);

        SharedPreferences sp = prefs(ctx);
        String old = sp.getString(K_TOKEN, "");
        SharedPreferences.Editor ed = sp.edit();
        if (!token.equals(old)) {
            // 新 Bot 的 update_id/message_id 与旧 Bot 不再属于同一序列，必须一起清空。
            ed.remove(K_CHAT_ID)
                    .remove(K_PAIR_CODE)
                    .remove(K_PAIR_EXPIRES)
                    .remove(K_OFFSET)
                    .remove(K_BOT_USERNAME)
                    .remove(K_ENTRIES)
                    .remove(K_DIALOG)
                    .remove(K_SEEN_UPDATES)
                    .remove(K_SEEN_MESSAGES)
                    .remove(K_ERROR_STATUS)
                    .remove(K_STATUS_MESSAGE)
                    .remove(K_LAST_ERROR)
                    .remove(K_PENDING_FAILURE);
        }
        ed.putString(K_TOKEN, token).commit();

        if (sp.getBoolean(K_ENABLED, false)) restart(ctx);
        pushUpdate(ctx);
        return snapshot(ctx);
    }

    static JSONObject setEnabled(Context context, boolean enabled) {
        Context ctx = context.getApplicationContext();
        SharedPreferences sp = prefs(ctx);
        if (enabled && !hasToken(ctx)) return errorJson("no-token");
        sp.edit().putBoolean(K_ENABLED, enabled).commit();
        if (enabled) {
            ensure(ctx);
        } else {
            try {
                ctx.stopService(new Intent(ctx, TelegramService.class));
            } catch (Exception ignored) {}
            sp.edit().remove(K_ERROR_STATUS).remove(K_STATUS_MESSAGE)
                    .remove(K_LAST_ERROR).remove(K_PENDING_FAILURE).commit();
        }
        pushUpdate(ctx);
        return snapshot(ctx);
    }

    static JSONObject startPair(Context context) {
        Context ctx = context.getApplicationContext();
        String code = randomPairCode();
        long expires = System.currentTimeMillis() + PAIR_TTL_MS;
        prefs(ctx).edit()
                .putString(K_PAIR_CODE, code)
                .putLong(K_PAIR_EXPIRES, expires)
                .commit();
        pushUpdate(ctx);
        return snapshot(ctx);
    }

    static JSONObject testConnection(Context context, String suppliedToken) {
        Context ctx = context.getApplicationContext();
        String savedToken = prefs(ctx).getString(K_TOKEN, "");
        String token = suppliedToken == null ? "" : suppliedToken.trim();
        if (token.isEmpty()) token = savedToken;
        if (token == null || token.trim().isEmpty()) {
            return errorJson("no-token");
        }
        token = token.trim();
        final boolean testingSavedToken = token.equals(savedToken);

        testing = true;
        pushUpdate(ctx);
        try {
            JSONObject response = request(token, "getMe", new JSONObject(), 6000, 12000);
            JSONObject result = response.optJSONObject("result");
            if (result == null) return errorJson("telegram-bad-response");

            String username = result.optString("username", "");
            if (testingSavedToken && !username.isEmpty()) {
                prefs(ctx).edit().putString(K_BOT_USERNAME, username).apply();
            }
            JSONObject bot = new JSONObject();
            bot.put("id", result.optLong("id", 0L));
            bot.put("is_bot", result.optBoolean("is_bot", true));
            bot.put("first_name", result.optString("first_name", ""));
            bot.put("username", username);
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("bot", bot);
            return out;
        } catch (ApiException e) {
            if (e.code == 401) return errorJson("Bot Token 无效");
            if (e.code > 0) return errorJson("Telegram 请求失败（HTTP " + e.code + "）");
            return errorJson("无法连接 Telegram，请检查网络或代理");
        } catch (Exception e) {
            return errorJson("无法连接 Telegram，请检查网络或代理");
        } finally {
            testing = false;
            pushUpdate(ctx);
        }
    }

    static JSONObject snapshot(Context context) {
        Context ctx = context.getApplicationContext();
        SharedPreferences sp = prefs(ctx);
        JSONObject out = new JSONObject();
        try {
            String token = sp.getString(K_TOKEN, "");
            boolean configured = token != null && !token.trim().isEmpty();
            boolean enabled = sp.getBoolean(K_ENABLED, false);
            long chatId = sp.getLong(K_CHAT_ID, 0L);
            boolean paired = chatId != 0L;
            boolean running = instance != null && instance.polling;
            String status;
            String message;

            if (testing) {
                status = "testing";
                message = "正在测试 Bot 连接…";
            } else if (!enabled) {
                status = "stopped";
                message = "Telegram 同步已停用";
            } else if (!configured) {
                status = "stopped";
                message = "请先保存 Bot Token";
            } else if (!running) {
                status = "stopped";
                message = "Telegram 同步未运行";
            } else {
                String errorStatus = sp.getString(K_ERROR_STATUS, "");
                if ("conflict".equals(errorStatus)) {
                    status = "conflict";
                } else if ("error".equals(errorStatus)) {
                    status = "error";
                } else {
                    status = paired ? "running" : "waiting";
                }
                message = sp.getString(K_STATUS_MESSAGE, "");
                if (message == null || message.isEmpty()) {
                    message = paired ? "正在同步 Telegram 私聊" : "等待私聊配对";
                }
            }

            String pairCode = sp.getString(K_PAIR_CODE, "");
            long pairExpires = sp.getLong(K_PAIR_EXPIRES, 0L);
            boolean pairValid = pairCode != null && pairCode.length() == 8
                    && System.currentTimeMillis() < pairExpires;

            out.put("ok", true);
            out.put("configured", configured);
            out.put("enabled", enabled);
            out.put("running", running);
            out.put("paired", paired);
            out.put("chatId", chatId);
            out.put("botUsername", sp.getString(K_BOT_USERNAME, ""));
            out.put("status", status);
            out.put("message", message);
            out.put("lastError", sp.getString(K_LAST_ERROR, ""));
            out.put("busy", BUSY.get() > 0);
            out.put("pairCode", pairValid ? pairCode : "");
            out.put("pairExpiresAt", pairValid ? pairExpires : 0L);
            synchronized (STORE_LOCK) {
                out.put("entries", readArray(sp.getString(K_ENTRIES, "")));
            }
        } catch (Exception e) {
            try {
                out.put("ok", false).put("error", "snapshot-failed");
            } catch (Exception ignored) {}
        }
        return out;
    }

    static void syncContext(Context context, JSONArray history, Boolean chatOpen, JSONObject ai) throws Exception {
        Context ctx = context.getApplicationContext();
        if (ai != null) {
            String base = ai.optString("base", "").replaceAll("/+$", "");
            String model = ai.optString("model", "");
            String key = ai.optString("key", "");
            if (!base.isEmpty() && !model.isEmpty()) {
                prefs(ctx).edit()
                        .putString("ai_base", base)
                        .putString("ai_model", model)
                        .putString("ai_key", key)
                        .putBoolean("ai_local", ai.optBoolean("local", false))
                        .putInt("ai_localTimeout", ai.optInt("localTimeout", 0))
                        .putLong("ai_config_at", System.currentTimeMillis())
                        .apply();
            }
        } else {
            // 前端显式传 null：当前没有可用模型，不能继续用旧配置后台回复。
            prefs(ctx).edit().remove("ai_base").remove("ai_model").remove("ai_key").remove("ai_local").remove("ai_localTimeout").apply();
        }
        JSONArray clean = new JSONArray();
        if (history != null) {
            int start = Math.max(0, history.length() - MAX_CONTEXT);
            for (int i = start; i < history.length(); i++) {
                JSONObject item = history.optJSONObject(i);
                if (item == null) continue;
                String who = item.optString("who", "");
                String text = item.optString("text", "");
                if (text == null || text.trim().isEmpty()) continue;
                if (text.length() > MAX_TEXT) text = text.substring(0, MAX_TEXT);
                clean.put(new JSONObject().put("who", who).put("text", text));
            }
        }
        SharedPreferences.Editor ed = prefs(ctx).edit()
                .putString(K_APP_CONTEXT, clean.toString());
        if (chatOpen != null) ed.putBoolean(K_CHAT_OPEN, chatOpen);
        ed.apply();
        pushUpdate(ctx);
    }

    static void setChatVisible(Context context, boolean visible) {
        Context ctx = context.getApplicationContext();
        prefs(ctx).edit().putBoolean(K_CHAT_OPEN, visible).apply();
        pushUpdate(ctx);
    }

    static void clearContext(Context context) {
        Context ctx = context.getApplicationContext();
        prefs(ctx).edit().remove(K_APP_CONTEXT).remove(K_DIALOG).commit();
        pushUpdate(ctx);
    }

    static void pushUpdate(Context context) {
        try {
            Context ctx = context.getApplicationContext();
            String json = snapshot(ctx).toString()
                    .replace("\u2028", "\\u2028")
                    .replace("\u2029", "\\u2029");
            WanwanNative.pushToJs("window.__wanwanTelegramUpdate && window.__wanwanTelegramUpdate(" + json + ")");
        } catch (Throwable ignored) {}
    }

    // ============================================================
    // HTTP / storage helpers
    // ============================================================

    private static JSONObject request(String token, String method, JSONObject params,
                                      int connectTimeout, int readTimeout) throws ApiException {
        HttpURLConnection conn = null;
        try {
            // token 只放进 URL，不写日志、不进入状态或异常文本。
            URL url = new URL("https://api.telegram.org/bot" + token + "/" + method);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(connectTimeout);
            conn.setReadTimeout(readTimeout);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            byte[] data = params.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(data);
            }

            int code = conn.getResponseCode();
            InputStream is = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
            String raw = readStream(is, 512 * 1024);
            JSONObject body = null;
            try {
                if (!raw.isEmpty()) body = new JSONObject(raw);
            } catch (Exception ignored) {}

            if (code < 200 || code >= 300 || body == null || !body.optBoolean("ok", false)) {
                int apiCode = body == null ? code : body.optInt("error_code", code);
                if (apiCode <= 0) apiCode = code;
                throw new ApiException(apiCode, "telegram-api-error", 0);
            }
            return body;
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw new ApiException(-1, "telegram-network-error", 0);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String readStream(InputStream is, int maxBytes) throws Exception {
        if (is == null) return "";
        try (InputStream input = is) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int total = 0;
            int n;
            while ((n = input.read(buf)) >= 0) {
                int allow = Math.min(n, maxBytes - total);
                if (allow > 0) {
                    out.write(buf, 0, allow);
                    total += allow;
                }
                if (total >= maxBytes) break;
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    private static Context applicationContext() {
        TelegramService s = instance;
        if (s != null) return s.getApplicationContext();
        return instanceOrNullContext();
    }

    private static Context instanceOrNullContext() {
        TelegramService s = instance;
        return s == null ? null : s.getApplicationContext();
    }

    private static JSONArray readArray(String raw) {
        if (raw == null || raw.isEmpty()) return new JSONArray();
        try {
            return new JSONArray(raw);
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private static JSONArray trimFront(JSONArray source, int max) {
        int len = source.length();
        if (len <= max) return source;
        JSONArray out = new JSONArray();
        for (int i = len - max; i < len; i++) out.put(source.opt(i));
        return out;
    }

    private static String randomPairCode() {
        final String alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        SecureRandom random = new SecureRandom();
        StringBuilder sb = new StringBuilder(8);
        for (int i = 0; i < 8; i++) sb.append(alphabet.charAt(random.nextInt(alphabet.length())));
        return sb.toString();
    }

    private static boolean isStartCommand(String text) {
        if (text == null) return false;
        String t = text.trim();
        if (!t.startsWith("/start")) return false;
        int end = 0;
        while (end < t.length() && !Character.isWhitespace(t.charAt(end))) end++;
        String command = t.substring(0, end);
        return "/start".equals(command) || command.startsWith("/start@");
    }

    private static String startCode(String text) {
        if (text == null) return "";
        String t = text.trim();
        int split = -1;
        for (int i = 0; i < t.length(); i++) {
            if (Character.isWhitespace(t.charAt(i))) {
                split = i;
                break;
            }
        }
        if (split < 0) return "";
        String rest = t.substring(split).trim();
        int end = 0;
        while (end < rest.length() && !Character.isWhitespace(rest.charAt(end))) end++;
        return rest.substring(0, end);
    }

    private static JSONObject errorJson(String error) {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", false).put("error", error == null ? "telegram-error" : error);
        } catch (Exception ignored) {}
        return o;
    }

    private static final class ApiException extends Exception {
        final int code;
        final String safeMessage;

        ApiException(int code, String safeMessage, int retryAfter) {
            super(safeMessage);
            this.code = code;
            this.safeMessage = safeMessage;
        }
    }

    private static final class AiException extends Exception {
        AiException(String code) {
            super(code);
        }
    }

    private static final class SendResult {
        final StringBuilder text = new StringBuilder();
        boolean failed;
        boolean stale;
    }
}
