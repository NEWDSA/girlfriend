package com.dafeiyu.pet;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.Calendar;
import java.util.Date;

/**
 * 后台 Service 使用的完整人设。
 *
 * 唯一人设源是 wanwan-pet/persona.json：前端构建时打进 pet.js，Capacitor 同步时放进 assets/public。
 * 前端还会把最新的生活状态、记忆和近期话语以 JSON 快照写入 SharedPreferences；
 * WebView 被回收后，后台仍可用“快照 + 内置核心人设”独立生成提示词。
 */
final class PersonaPrompt {
    private static final String PREF = "wwp";
    private static final String KEY_SNAPSHOT = "native_persona_snapshot";

    private PersonaPrompt() {}

    /** 保存前端同步的最终上下文快照；只校验核心字段，避免坏数据清空人设。 */
    static void saveSnapshot(Context ctx, String json) throws Exception {
        JSONObject o = new JSONObject(json);
        String core = o.optString("core", "").trim();
        if (core.isEmpty()) throw new IllegalArgumentException("empty persona core");
        ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_SNAPSHOT, o.toString())
                .putBoolean("game_write", o.optBoolean("gameWrite", false))
                .apply();
    }

    static String forVoice(Context ctx) {
        return build(ctx, "voiceRules", "voice");
    }

    static String forNotification(Context ctx) {
        return build(ctx, "notificationRules", "notification");
    }

    static String forTelegram(Context ctx) {
        return build(ctx, "", "telegram")
                + "\n\n现在正在 Telegram 私聊。直接输出简短、自然的中文回复，"
                + "像平时聊天一样回应他；不要调用工具，不要输出卡片、按钮、标记语言或解释。";
    }

    /** 通话的精简提示词额外带一小段今日生活与记忆，让她有自己的事可讲。 */
    static String forCall(Context ctx, String fallback) {
        String base = forLocal(ctx, "call", fallback);
        JSONObject snapshot = readSnapshot(ctx);
        String context = snapshot == null ? "" : snapshot.optString("context", "").trim();
        if (context.isEmpty()) return base;
        String life = "\n\n【你最近的生活和记忆，打电话时可以自然讲给他听】\n"
                + limit(context, 2400);
        // 用户的自定义追加规则仍保持在最终 system 末尾。
        int customAt = base.indexOf("\n\n【用户自定义规则】");
        if (customAt < 0) return base + life;
        return base.substring(0, customAt) + life + base.substring(customAt);
    }

    /** 本地小模型只保留短身份、可选自定义核心和追加规则，不带入完整生活/知识库上下文。 */
    static String forLocal(Context ctx, String scene, String fallback) {
        JSONObject snapshot = readSnapshot(ctx);
        JSONObject prompt = snapshot == null ? null : snapshot.optJSONObject("prompt");
        StringBuilder sb = new StringBuilder(fallback == null ? "" : fallback.trim());
        if (prompt != null && prompt.optBoolean("advanced", false)) {
            String customCore = prompt.optString("core", "").trim();
            if (!customCore.isEmpty()) {
                sb.append("\n\n【用户自定义核心人设（优先于默认身份与表达习惯）】\n")
                        .append(limit(customCore, 1600));
            }
        }
        String rules = customRules(prompt, scene);
        if (!rules.isEmpty()) sb.append("\n\n【用户自定义规则】\n").append(rules);
        return sb.toString();
    }

    private static String build(Context ctx, String rulesKey, String scene) {
        JSONObject snapshot = readSnapshot(ctx);
        JSONObject defaults = readAsset(ctx);
        JSONObject prompt = snapshot == null ? null : snapshot.optJSONObject("prompt");

        // 默认核心始终优先使用安装包内的最新 persona.json；高级覆盖启用时改用用户文本。
        String core = "";
        if (prompt != null && prompt.optBoolean("advanced", false)) {
            core = prompt.optString("core", "").trim();
        }
        if (core.isEmpty()) {
            core = firstNonEmpty(
                    fieldFromAsset(defaults, "core"),
                    snapshot == null ? "" : snapshot.optString("core", ""));
        }
        // 写游戏开关关闭时，后台也不注入 gameHobby 这段（很长），省 token 并避免她主动提写游戏。
        // 主界面会在切换开关时同步快照；这里读同一个 SharedPreferences 作为双保险。
        boolean gameWrite = ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE)
                .getBoolean("game_write", false);
        if (gameWrite) {
            String hobby = fieldFromAsset(defaults, "gameHobby");
            if (!hobby.isEmpty()) core = core + "\n" + hobby;
        }
        String rules = firstNonEmpty(
                fieldFromAsset(defaults, rulesKey),
                snapshot == null ? "" : snapshot.optString(rulesKey, ""));
        String context = snapshot == null ? "" : snapshot.optString("context", "").trim();
        long at = snapshot == null ? 0L : snapshot.optLong("at", 0L);

        StringBuilder sb = new StringBuilder();
        sb.append(core.trim());
        sb.append("\n\n现在时间：").append(nowText());

        if (!context.isEmpty()) {
            sb.append("\n\n");
            if (at > 0 && !sameDay(at, System.currentTimeMillis())) {
                sb.append("【最近同步的生活与记忆】以下内容同步于 ").append(shortDate(at))
                        .append("。若其中“你此刻的状态”与今天日期不符，只把它当作最近发生过的事，")
                        .append("不要把昨天正在做的事说成今天正在做；关于他的长期记忆和雷区仍然有效。\n");
            }
            sb.append(context);
        }
        if (!rules.isEmpty()) sb.append("\n\n").append(rules.trim());
        String custom = customRules(prompt, scene);
        if (!custom.isEmpty()) sb.append("\n\n【用户自定义规则】\n").append(custom);
        return sb.toString();
    }

    private static String customRules(JSONObject prompt, String scene) {
        if (prompt == null) return "";
        try {
            JSONObject scenes = prompt.optJSONObject("scenes");
            if (scenes == null || !scenes.optBoolean(scene, true)) return "";
            return limit(prompt.optString("append", "").trim(), 12000);
        } catch (Exception e) {
            return "";
        }
    }

    private static String limit(String value, int max) {
        if (value == null) return "";
        return value.length() <= max ? value : value.substring(0, max);
    }

    private static JSONObject readSnapshot(Context ctx) {
        try {
            SharedPreferences sp = ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE);
            String raw = sp.getString(KEY_SNAPSHOT, "");
            if (raw == null || raw.isEmpty()) return null;
            JSONObject o = new JSONObject(raw);
            return o.optString("core", "").trim().isEmpty() ? null : o;
        } catch (Exception e) {
            return null;
        }
    }

    private static JSONObject readAsset(Context ctx) {
        // Capacitor 把 webDir 同步到 assets/public；同时兼容直接放在 assets 根目录的情况。
        String[] paths = {"public/persona.json", "persona.json"};
        for (String path : paths) {
            try (InputStream is = ctx.getAssets().open(path)) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int n;
                while ((n = is.read(buf)) >= 0) out.write(buf, 0, n);
                return new JSONObject(out.toString("UTF-8"));
            } catch (Exception ignored) {
                // try next path
            }
        }
        return null;
    }

    /** persona.json 中 core/voiceRules/notificationRules 都是字符串数组。 */
    private static String fieldFromAsset(JSONObject asset, String key) {
        if (asset == null) return "";
        try {
            JSONArray arr = asset.optJSONArray(key);
            if (arr != null) {
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < arr.length(); i++) {
                    if (i > 0) sb.append('\n');
                    sb.append(arr.getString(i));
                }
                return sb.toString();
            }
            return asset.optString(key, "");
        } catch (Exception e) {
            return "";
        }
    }

    private static String firstNonEmpty(String a, String b) {
        return a != null && !a.trim().isEmpty() ? a : (b == null ? "" : b);
    }

    private static String nowText() {
        Calendar c = Calendar.getInstance();
        return (c.get(Calendar.MONTH) + 1) + "月" + c.get(Calendar.DAY_OF_MONTH) + "日 "
                + two(c.get(Calendar.HOUR_OF_DAY)) + ":" + two(c.get(Calendar.MINUTE));
    }

    private static String shortDate(long millis) {
        Calendar c = Calendar.getInstance();
        c.setTime(new Date(millis));
        return (c.get(Calendar.MONTH) + 1) + "月" + c.get(Calendar.DAY_OF_MONTH) + "日";
    }

    private static boolean sameDay(long a, long b) {
        Calendar ca = Calendar.getInstance();
        Calendar cb = Calendar.getInstance();
        ca.setTimeInMillis(a);
        cb.setTimeInMillis(b);
        return ca.get(Calendar.YEAR) == cb.get(Calendar.YEAR)
                && ca.get(Calendar.DAY_OF_YEAR) == cb.get(Calendar.DAY_OF_YEAR);
    }

    private static String two(int n) {
        return n < 10 ? "0" + n : String.valueOf(n);
    }
}
