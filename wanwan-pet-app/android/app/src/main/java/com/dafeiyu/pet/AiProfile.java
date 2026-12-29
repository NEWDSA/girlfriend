package com.dafeiyu.pet;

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
    /** 本地模型请求超时（秒）：0 = 沿用各场景默认，>0 时由前端设置面板统一调节。 */
    int localTimeout = 0;

    static AiProfile fromJson(JSONObject o) {
        if (o == null) return null;
        AiProfile p = new AiProfile();
        p.base = o.optString("base", "").replaceAll("/+$", "");
        p.model = o.optString("model", "");
        p.key = o.optString("key", "");
        p.local = o.optBoolean("local", false);
        // 旧版本只传 local：保留当时的短上下文/关闭思考默认；新版显式传值可覆盖。
        p.compact = o.has("compact") ? o.optBoolean("compact") : p.local;
        String lowerModel = p.model.toLowerCase();
        boolean flashDefault = lowerModel.startsWith("deepseek-flash") || lowerModel.startsWith("deepseek-v4-flash");
        p.disableThinking = o.has("disableThinking") ? o.optBoolean("disableThinking") : (p.local || flashDefault);
        p.historyLimit = o.optInt("historyLimit", p.local ? 6 : 0);
        p.maxTokens = o.optInt("maxTokens", p.local ? 512 : 0);
        p.localTimeout = o.optInt("localTimeout", 0);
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
        p.localTimeout = sp.getInt(prefix + "localTimeout", 0);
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
        // maxTokens 是用户在模型设置里调节的输出 Token 上限：>0 时调大或调小都直接生效，0 跟随场景默认。
        if (maxTokens > 0) return Math.max(64, Math.min(32000, maxTokens));
        return sceneDefault;
    }

    /** 本地模型读超时（毫秒）：面板填了 localTimeout（秒）就统一生效，否则沿用该场景默认。 */
    int readTimeoutMs(int sceneDefaultMs) {
        if (local && localTimeout > 0) {
            return Math.max(10, Math.min(1800, localTimeout)) * 1000;
        }
        return sceneDefaultMs;
    }

    boolean isDeepSeek() {
        String m = model == null ? "" : model.toLowerCase();
        String b = base == null ? "" : base.toLowerCase();
        return m.contains("deepseek") || b.contains("deepseek");
    }

    void applyRequestOptions(JSONObject body, int sceneDefaultTokens) throws Exception {
        body.put("max_tokens", outputTokens(sceneDefaultTokens));
        if (disableThinking) {
            JSONArray messages = body.optJSONArray("messages");
            if (isDeepSeek()) {
                // DeepSeek V4 思考模型：reasoning 与正文共用 max_tokens，用 thinking.type=disabled 关闭。
                body.put("thinking", new JSONObject().put("type", "disabled"));
                return;
            }
            body.put("reasoning_format", "auto");
            body.put("chat_template_kwargs", new JSONObject().put("enable_thinking", false));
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
