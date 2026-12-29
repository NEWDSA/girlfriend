package com.dafeiyu.pet;

import java.util.Locale;
import java.util.regex.Pattern;

/** 用户在通话中说出的确定性控制指令，不交给模型自行决定是否执行。 */
final class CallCommands {
    private static final Pattern SHORT_HANGUP = Pattern.compile(
            "^(?:好的?|好了|行|嗯|那|那就|我|我要|我先|你|你先|先)*挂(?:了|吧)(?:吧|啊|呀|哦|拜拜|再见)?$");

    private CallCommands() {}

    static boolean isHangup(String rawText) {
        if (rawText == null) return false;
        String text = normalize(rawText);
        if (text.isEmpty()) return false;
        // 以“吗”结尾的挂电话相关句子是询问，不是命令（如“她把电话挂了吗”）。
        if (text.contains("挂") && text.endsWith("吗")) return false;

        // 否定、挽留和“稍后再挂”都不能当成现在结束通话。
        String[] keepTalking = {
                "别挂", "不要挂", "不用挂", "不许挂", "不能挂", "不想挂", "不愿挂", "不挂",
                "等会挂", "等会儿挂", "等一下挂", "等下挂", "稍后挂", "晚点挂", "先别结束",
                "不要结束", "别结束", "先不结束", "再聊", "继续聊", "接着聊", "舍不得挂",
                "没说要挂", "没让你挂", "不是让你挂", "谁让你挂", "别急着挂",
                "为什么挂", "为什么要挂", "怎么挂", "如何挂", "什么时候挂",
                "要挂电话吗", "想挂电话吗", "你要挂电话", "你想挂电话",
                "挂了吗", "挂了没", "挂了没有", "电话挂了吗", "电话挂了没",
                "可以挂吗", "能挂吗", "挂好吗", "行不行挂", "方便挂吗"
        };
        for (String phrase : keepTalking) {
            if (text.contains(phrase)) return false;
        }

        // 明确指向电话/通话的说法可以出现在较长句子里。
        String[] explicit = {
                "挂电话", "挂了电话", "电话挂", "把电话挂", "挂断", "挂掉电话", "结束通话",
                "结束电话", "终止通话", "停止通话", "hangup", "endthecall"
        };
        for (String phrase : explicit) {
            if (text.contains(phrase)) return true;
        }

        // “我今天挂了号”“差点挂了”不是结束通话；较短的“挂了/先挂吧”才按口语指令处理。
        if (text.contains("差点挂") || text.contains("险些挂") || text.contains("挂了号")) {
            return false;
        }
        if (text.length() <= 14 && SHORT_HANGUP.matcher(text).matches()) return true;

        return text.equals("再见") || text.equals("拜拜") || text.equals("goodbye")
                || text.equals("bye") || text.equals("byebye");
    }

    private static String normalize(String raw) {
        String lower = raw.toLowerCase(Locale.ROOT);
        StringBuilder out = new StringBuilder(lower.length());
        for (int i = 0; i < lower.length(); i++) {
            char c = lower.charAt(i);
            if (Character.isLetterOrDigit(c)) out.append(c);
        }
        return out.toString();
    }
}
