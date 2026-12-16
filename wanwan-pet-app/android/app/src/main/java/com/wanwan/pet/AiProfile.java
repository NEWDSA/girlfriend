package com.wanwan.pet;

import org.json.JSONArray;
import org.json.JSONObject;

/** 一个 OpenAI 兼容模型的连接与资源选项。local 仅表示本机/自托管和免付费计数。 */
final class AiProfile {
    String base = "";
    String model = "";
    String key = "";
    boolean local = false;
    boolean compact = false;
    boolean disableThinking = false;
    int historyLimit = 0;
    int maxTokens = 0;

    static AiProfile fromJson(JSONObject o) {
        if (o == null) return null;
        AiProfile p = new AiProfile();
        p.base = o.optString("base", "").replaceAll("/+$", "");
        p.model = o.optString("model", "");
        p.key = o.optString("key", "");
        p.local = o.optBoolean("local", false);
        // 旧版本只传 local：保留当时的短上下文/关闭思考默认；新版显式传值可覆盖。
        p.compact = o.has("compact") ? o.optBoolean("compact") : p.local;
        p.disableThinking = o.has("disableThinking") ? o.optBoolean("disableThinking") : p.local;
        p.historyLimit = o.optInt("historyLimit", p.local ? 6 : 0);
        p.maxTokens = o.optInt("maxTokens", p.local ? 512 : 0);
        return p.usable() ? p : null;
    }

    static AiProfile fromPrefs(android.content.SharedPreferences sp, String prefix) {
        String base = sp.getString(prefix + "base", "");
        String model = sp.getString(prefix + "model", "");
        String key = sp.getString(prefix + "key", "");
        boolean local = sp.getBoolean(prefix + "local", false);
        AiProfile p = new AiProfile();
        p.base = base == null ? "" : base;
        p.model = model == null ? "" : model;
        p.key = key == null ? "" : key;
        p.local = local;
        boolean hasOptions = sp.contains(prefix + "compact");
        p.compact = hasOptions ? sp.getBoolean(prefix + "compact", local) : local;
        p.disableThinking = hasOptions ? sp.getBoolean(prefix + "disableThinking", local) : local;
        p.historyLimit = sp.getInt(prefix + "historyLimit", local ? 6 : 0);
        p.maxTokens = sp.getInt(prefix + "maxTokens", local ? 512 : 0);
        return p.usable() ? p : null;
    }

    boolean usable() {
        return !base.isEmpty() && !model.isEmpty() && (!key.isEmpty() || local);
    }

    int historyStart(int size) {
        if (!compact || historyLimit <= 0) return 0;
        return Math.max(0, size - historyLimit);
    }

    int outputTokens(int sceneDefault) {
        return maxTokens > 0 ? Math.min(sceneDefault, maxTokens) : sceneDefault;
    }

    void applyRequestOptions(JSONObject body, int sceneDefaultTokens) throws Exception {
        body.put("max_tokens", outputTokens(sceneDefaultTokens));
        if (disableThinking) {
            body.put("reasoning_format", "auto");
            body.put("chat_template_kwargs", new JSONObject().put("enable_thinking", false));
            JSONArray messages = body.optJSONArray("messages");
            if (messages != null) {
                for (int i = 0; i < messages.length(); i++) {
                    JSONObject m = messages.optJSONObject(i);
                    if (m != null && "system".equals(m.optString("role"))) {
                        String s = m.optString("content", "");
                        m.put("content", s + "\n只输出最终回复，不要输出思考过程。");
                    }
                }
                for (int i = messages.length() - 1; i >= 0; i--) {
                    JSONObject m = messages.optJSONObject(i);
                    if (m != null && "user".equals(m.optString("role"))) {
                        String s = m.optString("content", "");
                        m.put("content", s + "\n/no_think");
                        break;
                    }
                }
            }
        }
    }
}
