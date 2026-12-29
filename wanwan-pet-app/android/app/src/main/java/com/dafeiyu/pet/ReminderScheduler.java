package com.dafeiyu.pet;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;

public final class ReminderScheduler {
    public static final String[][] REMINDERS = {
            {"morning", "08:30", "早安", "早呀，窗帘拉开一点点就好。今天也要好好吃早饭。"},
            {"lunch", "12:20", "午饭", "到饭点啦，别又对着屏幕随便扒两口。"},
            {"offwork", "18:35", "下班", "下班了吗？路上慢一点，回去我给你留了热牛奶。"},
            {"bath", "22:40", "洗漱", "去洗个热水澡吧，今天辛苦了，剩下的事明天再说。"},
            {"sleep", "23:30", "睡觉", "该睡了。手机放远一点，我关灯了啊。"},
            {"late", "00:40", "夜深了", "都几点了还不睡…再刷五分钟就躺下，好不好？"},
    };

    private ReminderScheduler() {}

    public static void scheduleNext(Context ctx) {
        Context app = ctx.getApplicationContext();
        SharedPreferences p = app.getSharedPreferences("wwp", Context.MODE_PRIVATE);
        // Web 侧推送的动态列表：{"on":bool,"list":[...],"ones":[{"id","at","msg"}]}
        // 没有推送过（老版本/刚装）时回退到内置默认提醒
        List<String[]> items = new ArrayList<>();
        List<String[]> ones = new ArrayList<>();
        try {
            String json = p.getString("rem_list", null);
            if (json != null) {
                JSONObject o = new JSONObject(json);
                if (!o.optBoolean("on", true)) { cancelPending(app); return; }
                JSONArray arr = o.optJSONArray("list");
                if (arr != null) {
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject it = arr.getJSONObject(i);
                        if (!it.optBoolean("on", true)) continue;
                        items.add(new String[]{
                                it.optString("key", "r" + i),
                                it.optString("t", ""),
                                it.optString("title", "提醒"),
                                it.optString("line", ""),
                        });
                    }
                }
                JSONArray arrOnes = o.optJSONArray("ones");
                if (arrOnes != null) {
                    for (int i = 0; i < arrOnes.length(); i++) {
                        JSONObject it = arrOnes.getJSONObject(i);
                        ones.add(new String[]{
                                it.optString("id", ""),
                                String.valueOf(it.optLong("at", 0)),
                                it.optString("msg", "时间到啦"),
                        });
                    }
                }
            }
        } catch (Exception ignored) {}
        long now = System.currentTimeMillis();
        if (items.isEmpty()) {
            for (String[] r : REMINDERS) items.add(r);
        }
        long bestAt = Long.MAX_VALUE;
        String[] best = null;
        for (String[] r : items) {
            if (r[1] == null || !r[1].matches("\\d{1,2}:\\d{2}")) continue;
            long at = nextTriggerMillis(r[1], now);
            if (at < bestAt) { bestAt = at; best = r; }
        }
        if (best == null) cancelPendingCode(app, 1);
        else {
            // 优先用 Web 侧每天预置的动态文案，避免熄屏通知永远是同一句
            String body = best[3];
            try {
                String dyn = p.getString("rem_line_" + best[0], null);
                if (dyn != null && !dyn.trim().isEmpty()) body = dyn;
            } catch (Exception ignored) {}
            fireAt(app, 1, bestAt, best[0], best[2], body);
        }
        // 一次性提醒：只排最近的一条到点闹钟，触发/删除后由本方法重排
        long bestOneAt = Long.MAX_VALUE;
        String[] bestOne = null;
        for (String[] o : ones) {
            long at = parseLong(o[1], 0);
            if (at <= now) continue;
            if (at < bestOneAt) { bestOneAt = at; bestOne = o; }
        }
        if (bestOne == null) cancelPendingCode(app, 2);
        else fireAt(app, 2, bestOneAt, "one-" + bestOne[0], "提醒", bestOne[2]);
    }

    private static long parseLong(String s, long def) {
        try { return Long.parseLong(s); } catch (Exception e) { return def; }
    }

    private static void fireAt(Context app, int reqCode, long at, String key, String title, String body) {
        Intent intent = new Intent(app, ReminderReceiver.class);
        intent.setAction(ReminderReceiver.ACTION_FIRE);
        intent.putExtra("key", key);
        intent.putExtra("title", title);
        intent.putExtra("body", body);
        // 固定 requestCode：每次重排都替换掉上一个闹钟，删掉的提醒不会残留
        PendingIntent pi = PendingIntent.getBroadcast(app, reqCode, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        AlarmManager am = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
        if (Build.VERSION.SDK_INT >= 23) {
            boolean exactOk = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
            if (exactOk) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        } else {
            am.setExact(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    /** 一次性提醒触发后从存储里销账，下一次 scheduleNext 会重排剩余最近的。 */
    public static void removeOneShot(Context ctx, String id) {
        Context app = ctx.getApplicationContext();
        SharedPreferences p = app.getSharedPreferences("wwp", Context.MODE_PRIVATE);
        try {
            String json = p.getString("rem_list", null);
            if (json == null) return;
            JSONObject o = new JSONObject(json);
            JSONArray arr = o.optJSONArray("ones");
            if (arr == null) return;
            for (int i = arr.length() - 1; i >= 0; i--) {
                if (id.equals(arr.getJSONObject(i).optString("id"))) arr.remove(i);
            }
            p.edit().putString("rem_list", o.toString()).apply();
        } catch (Exception ignored) {}
    }

    private static void cancelPending(Context app) {
        cancelPendingCode(app, 1);
        cancelPendingCode(app, 2);
    }

    private static void cancelPendingCode(Context app, int reqCode) {
        try {
            Intent intent = new Intent(app, ReminderReceiver.class);
            intent.setAction(ReminderReceiver.ACTION_FIRE);
            PendingIntent pi = PendingIntent.getBroadcast(app, reqCode, intent,
                    PendingIntent.FLAG_NO_CREATE | PendingIntent.FLAG_IMMUTABLE);
            if (pi != null) {
                ((AlarmManager) app.getSystemService(Context.ALARM_SERVICE)).cancel(pi);
                pi.cancel();
            }
        } catch (Exception ignored) {}
    }

    private static long nextTriggerMillis(String hhmm, long now) {
        String[] p = hhmm.split(":");
        Calendar c = Calendar.getInstance();
        c.set(Calendar.HOUR_OF_DAY, Integer.parseInt(p[0]));
        c.set(Calendar.MINUTE, Integer.parseInt(p[1]));
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        if (c.getTimeInMillis() <= now) c.add(Calendar.DAY_OF_YEAR, 1);
        return c.getTimeInMillis();
    }

    /** 主动引擎心跳：30~60 分钟随机一次，触发 window.__wanwanTick 由页面决策。 */
    public static void scheduleHeartbeat(Context ctx) {
        Context app = ctx.getApplicationContext();
        SharedPreferences p = app.getSharedPreferences("wwp", Context.MODE_PRIVATE);
        if (!p.getBoolean("heartbeat_on", false)) return;
        long at = System.currentTimeMillis() + (30 + (long) (Math.random() * 30)) * 60_000L;
        Intent intent = new Intent(app, ReminderReceiver.class);
        intent.setAction(ReminderReceiver.ACTION_TICK);
        PendingIntent pi = PendingIntent.getBroadcast(app, 999, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        AlarmManager am = (AlarmManager) app.getSystemService(Context.ALARM_SERVICE);
        if (Build.VERSION.SDK_INT >= 23) am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        else am.set(AlarmManager.RTC_WAKEUP, at, pi);
    }

    public static void setHeartbeat(Context ctx, boolean on) {
        ctx.getApplicationContext().getSharedPreferences("wwp", Context.MODE_PRIVATE)
                .edit().putBoolean("heartbeat_on", on).apply();
        if (on) scheduleHeartbeat(ctx);
    }
}