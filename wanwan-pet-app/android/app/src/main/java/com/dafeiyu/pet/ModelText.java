package com.dafeiyu.pet;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 本地模型回复清洗：推理字段/思考段不能进入聊天气泡、TTS 或下一轮历史。 */
final class ModelText {
    private static final Pattern CLOSED_THINK = Pattern.compile(
            "<(think|thinking|thought|reasoning|analysis)\\b[^>]*>[\\s\\S]*?</\\1\\s*>",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern OPEN_THINK = Pattern.compile(
            "<(think|thinking|thought|reasoning|analysis)\\b[^>]*>",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern PLAIN_REASONING = Pattern.compile(
            "^[\\s*#-]*(?:(?:thinking|reasoning|analysis)\\s+process|analyze\\s+the\\s+request|思考过程|推理过程|分析过程)[\\s*#]*[：:]",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern FINAL_ANSWER = Pattern.compile(
            "(?:final\\s+(?:response|answer)|answer\\s*here|最终\\s*(?:回复|回答|答案)|正式回复)[\\s*#]*[：:]\\s*",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern PROMPT_ECHO = Pattern.compile(
            "(?:【底层设定·最高优先级】|【你此刻的状态】|【知识库检索结果】|<\\|im_start\\|>\\s*system|^\\s*你是大肥鱼|你有自己的一天：每天在(?:摸鱼|吃白饭)|规则：只输出中文回复本身|记得下面[\"“]记忆[\"”]里关于主人的事)",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern IM_ASSISTANT = Pattern.compile(
            "<\\|im_start\\|>\\s*assistant\\s*\\n?([\\s\\S]*?)(?=<\\|im_end\\|>|$)",
            Pattern.CASE_INSENSITIVE);

    private ModelText() {}

    static String clean(String raw) {
        if (raw == null) return "";
        String text = raw.replace("\r\n", "\n").trim();
        if (text.isEmpty()) return "";

        Matcher im = IM_ASSISTANT.matcher(text);
        String lastAssistant = null;
        while (im.find()) lastAssistant = im.group(1);
        if (lastAssistant != null) text = lastAssistant.trim();

        text = CLOSED_THINK.matcher(text).replaceAll("");
        Matcher open = OPEN_THINK.matcher(text);
        if (open.find()) text = text.substring(0, open.start()).trim();

        if (PLAIN_REASONING.matcher(text).find() || PROMPT_ECHO.matcher(text).find()) {
            Matcher fin = FINAL_ANSWER.matcher(text);
            int start = -1;
            while (fin.find()) start = fin.end();
            text = start >= 0 ? text.substring(start) : "";
        }
        return text.replaceAll("<\\|im_end\\|>|<\\|endoftext\\|>|<\\|eot_id\\|>", "")
                .replaceFirst("^\\s*(?:assistant|latex)\\s*\\n+", "")
                .trim();
    }

    /** 流式 TTS 门控：正式回答出现前，不把 reasoning_content 或思考原文送去合成。 */
    static final class StreamGate {
        private final StringBuilder all = new StringBuilder();
        private String pending = "";
        private boolean answerStarted;
        private boolean inThink;
        private boolean waitingFinalMarker;

        String accept(String delta) {
            if (delta == null || delta.isEmpty() || "null".equals(delta)) return "";
            all.append(delta);
            if (answerStarted) return delta;

            if (waitingFinalMarker) {
                pending += delta;
                Matcher fin = FINAL_ANSWER.matcher(pending);
                if (fin.find()) {
                    answerStarted = true;
                    String out = pending.substring(fin.end());
                    pending = "";
                    return out;
                }
                // 只保留可能跨 chunk 组成 Final Response 的尾部，避免长推理占用过多内存。
                if (pending.length() > 4096) pending = pending.substring(pending.length() - 256);
                return "";
            }

            pending += delta;
            while (!pending.isEmpty()) {
                if (inThink) {
                    int close = closeThinkEnd(pending);
                    if (close < 0) {
                        if (pending.length() > 128) pending = pending.substring(pending.length() - 64);
                        return "";
                    }
                    pending = pending.substring(close);
                    inThink = false;
                    continue;
                }

                Matcher open = OPEN_THINK.matcher(pending);
                if (open.find()) {
                    String before = pending.substring(0, open.start());
                    pending = pending.substring(open.end());
                    inThink = true;
                    if (!before.trim().isEmpty()) {
                        answerStarted = true;
                        String out = before;
                        pending = "";
                        return out;
                    }
                    continue;
                }

                if (PLAIN_REASONING.matcher(pending).find()) {
                    waitingFinalMarker = true;
                    pending = "";
                    return "";
                }

                String trimmed = pending.trim();
                if (trimmed.length() < 24 && looksLikeReasoningPrefix(trimmed)) return "";
                answerStarted = true;
                String out = pending;
                pending = "";
                return out;
            }
            return "";
        }

        String finish() {
            if (answerStarted) {
                pending = "";
                return "";
            }
            String rest = waitingFinalMarker || inThink ? "" : pending;
            pending = "";
            if (!rest.trim().isEmpty() && !PLAIN_REASONING.matcher(rest).find()) {
                answerStarted = true;
                return rest;
            }
            return "";
        }

        String fullText() {
            return clean(all.toString());
        }

        private static int closeThinkEnd(String s) {
            Matcher m = Pattern.compile("</(?:think|thinking|thought|reasoning|analysis)\\s*>",
                    Pattern.CASE_INSENSITIVE).matcher(s);
            return m.find() ? m.end() : -1;
        }

        private static boolean looksLikeReasoningPrefix(String s) {
            if (s.isEmpty()) return true;
            // 标签或 Markdown 标题可能被 SSE 任意切块，前缀未完整前先短暂等待。
            if (s.startsWith("<") && s.length() < 16) return true;
            String lower = s.replaceFirst("^[\\s*#-]+", "").toLowerCase();
            if (lower.isEmpty()) return true;
            return "thinking process:".startsWith(lower)
                    || "analyze the request:".startsWith(lower)
                    || "reasoning process:".startsWith(lower)
                    || "思考过程：".startsWith(lower)
                    || "推理过程：".startsWith(lower);
        }
    }
}
