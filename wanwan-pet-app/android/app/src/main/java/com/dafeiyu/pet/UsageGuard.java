package com.dafeiyu.pet;

import android.app.AppOpsManager;
import android.app.KeyguardManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.PowerManager;
import android.util.Log;

import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.util.Calendar;

/**
 * 连续使用时长守护。
 *
 * 前台服务（FloatingPetService）每分钟调用一次 tick()：
 *   屏幕亮 + 未锁屏 + 前台不是大肥鱼自己  =>  这一分钟计入"连续使用"
 *   否则累计"离开时长"，超过 3 分钟就把连续使用清零（重新一轮）
 * 累计到阈值（默认 60 分钟）发一条通知 + 让桌宠开口；
 * 一轮最多 3 次，两次之间至少 45 分钟，改阈值或手动重置会重新计时。
 *
 * 配置全部存在原生 SharedPreferences("wwp")，主 App 与悬浮层 WebView 共享，
 * 服务冷启动也能读到，不依赖 localStorage 的 origin。
 */
public final class UsageGuard {
    private static final String TAG = "WanwanUsage";

    public static final long SAMPLE_MS = 60_000L;           // 采样间隔
    private static final long BREAK_MS = 3 * 60_000L;       // 离开多久算中断
    private static final long COOLDOWN_MS = 45 * 60_000L;   // 两次提醒最小间隔
    private static final int MAX_FIRES = 3;                 // 一轮最多提醒次数
    private static final int MIN_MINUTES = 15, MAX_MINUTES = 180;

    private static final String PREF = "wwp";
    private static final String K_ON = "usage_on";
    private static final String K_MIN = "usage_min";
    private static final String K_USED = "usage_used_ms";
    private static final String K_BREAK = "usage_break_ms";
    private static final String K_FIRES = "usage_fires";
    private static final String K_LAST = "usage_last_tick";
    private static final String K_LAST_FIRE = "usage_last_fire";

    private UsageGuard() {}

    private static SharedPreferences p(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    public static boolean isOn(Context c) { return p(c).getBoolean(K_ON, true); }

    public static int minutes(Context c) {
        int m = p(c).getInt(K_MIN, 60);
        return Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, m));
    }

    /** PACKAGE_USAGE_STATS 是 AppOps 权限，不能靠 checkSelfPermission 判断。 */
    public static boolean hasPermission(Context c) {
        try {
            AppOpsManager ao = (AppOpsManager) c.getSystemService(Context.APP_OPS_SERVICE);
            return ao != null && ao.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS,
                    android.os.Process.myUid(), c.getPackageName()) == AppOpsManager.MODE_ALLOWED;
        } catch (Throwable t) { return false; }
    }

    /** 开关打开但服务没跑时（用户关过悬浮层 / 重启后），把它拉起来。guardOnly 不弹浮窗。 */
    public static void ensureService(Context c, boolean guardOnly) {
        if (!isOn(c)) return;
        try {
            Context app = c.getApplicationContext();
            Intent i = new Intent(app, FloatingPetService.class);
            if (guardOnly) i.putExtra("guard_only", true);
            ContextCompat.startForegroundService(app, i);
        } catch (Throwable t) { Log.w(TAG, "start service: " + t); }
    }

    public static String status(Context c) {
        try {
            SharedPreferences sp = p(c);
            long used = sp.getLong(K_USED, 0);
            int fires = sp.getInt(K_FIRES, 0);
            long threshold = minutes(c) * 60_000L;
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("enabled", isOn(c));
            o.put("minutes", minutes(c));
            o.put("permission", hasPermission(c));
            o.put("usedMs", used);
            o.put("firedCount", fires);
            o.put("lastFiredAt", sp.getLong(K_LAST_FIRE, 0));
            o.put("remainingMs", fires >= MAX_FIRES ? 0 : Math.max(0, threshold * (fires + 1) - used));
            o.put("sampling", FloatingPetService.running);
            o.put("inUse", isPhoneInUse(c));
            o.put("sampleMs", SAMPLE_MS);
            return o.toString();
        } catch (Exception e) { return err(e); }
    }

    public static String set(Context c, boolean on, int min) {
        int m = Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, min));
        p(c).edit()
                .putBoolean(K_ON, on)
                .putInt(K_MIN, m)
                .putLong(K_USED, 0)
                .putLong(K_BREAK, 0)
                .putInt(K_FIRES, 0)
                .putLong(K_LAST, System.currentTimeMillis())
                .putLong(K_LAST_FIRE, 0)
                .apply();
        if (on) ensureService(c, true);
        return status(c);
    }

    public static String reset(Context c) {
        p(c).edit()
                .putLong(K_USED, 0)
                .putLong(K_BREAK, 0)
                .putInt(K_FIRES, 0)
                .putLong(K_LAST, System.currentTimeMillis())
                .putLong(K_LAST_FIRE, 0)
                .apply();
        return status(c);
    }

    /** 面板上的「试一条」：立刻发通知，不消耗提醒次数、不进入冷却。 */
    public static String test(Context c) {
        fire(c, 1, minutes(c) * 60_000L, true);
        return "{\"ok\":true}";
    }

    /** 由前台服务定时调用；内部全 try/catch，任何异常都不能把服务带崩。 */
    public static void tick(Context c) {
        SharedPreferences sp = p(c);
        long now = System.currentTimeMillis();
        long last = sp.getLong(K_LAST, 0);
        SharedPreferences.Editor e = sp.edit().putLong(K_LAST, now);

        if (!isOn(c) || !hasPermission(c) || last <= 0) { e.apply(); return; }
        long delta = now - last;
        // 服务被杀后重启 / 手机深度休眠 / 系统时间被改：间隔异常的一分钟不计入，
        // 否则"睡一觉醒来"会被算成连续玩了几个小时。
        if (delta <= 0 || delta > SAMPLE_MS * 3) { e.apply(); return; }

        if (!isPhoneInUse(c)) {
            long brk = sp.getLong(K_BREAK, 0) + delta;
            if (brk >= BREAK_MS) {
                e.putLong(K_USED, 0).putLong(K_BREAK, 0).putInt(K_FIRES, 0);
            } else {
                e.putLong(K_BREAK, brk);
            }
            e.apply();
            return;
        }

        e.putLong(K_BREAK, 0);
        long used = sp.getLong(K_USED, 0) + delta;
        int fires = sp.getInt(K_FIRES, 0);
        long thresholdMs = minutes(c) * 60_000L;
        boolean due = used >= thresholdMs * (fires + 1)
                && fires < MAX_FIRES
                && now - sp.getLong(K_LAST_FIRE, 0) >= COOLDOWN_MS;
        if (due) {
            fires++;
            e.putInt(K_FIRES, fires).putLong(K_LAST_FIRE, now);
        }
        e.putLong(K_USED, used).apply();
        if (due) fire(c, fires, used, false);
    }

    private static boolean isPhoneInUse(Context c) {
        try {
            PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
            if (pm == null || !pm.isInteractive()) return false;
            KeyguardManager km = (KeyguardManager) c.getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null && km.isKeyguardLocked()) return false;
            String fg = foregroundPackage(c);
            // 在大肥鱼自己界面里聊天不算"刷手机"；查不到前台应用时按屏幕状态兜底
            return fg == null || !c.getPackageName().equals(fg);
        } catch (Throwable t) { return false; }
    }

    /** 取最近 10 分钟里最后一次前后台切换对应的包名，用于排除自家 App。 */
    private static String foregroundPackage(Context c) {
        if (!hasPermission(c)) return null;
        try {
            UsageStatsManager usm = (UsageStatsManager) c.getSystemService(Context.USAGE_STATS_SERVICE);
            if (usm == null) return null;
            long now = System.currentTimeMillis();
            UsageEvents events = usm.queryEvents(now - 10 * 60_000L, now);
            if (events == null) return null;
            UsageEvents.Event ev = new UsageEvents.Event();
            String pkg = null;
            long ts = 0;
            while (events.hasNextEvent()) {
                events.getNextEvent(ev);
                int type = ev.getEventType();
                if (type != UsageEvents.Event.MOVE_TO_FOREGROUND
                        && type != UsageEvents.Event.MOVE_TO_BACKGROUND) continue;
                if (ev.getTimeStamp() < ts) continue;
                ts = ev.getTimeStamp();
                pkg = type == UsageEvents.Event.MOVE_TO_FOREGROUND ? ev.getPackageName() : null;
            }
            return pkg;
        } catch (Throwable t) { return null; }
    }

    private static void fire(Context c, int n, long usedMs, boolean test) {
        String body = line(c, n, usedMs);
        Context app = c.getApplicationContext();
        try {
            Notifier.show(app, "大肥鱼 · " + (test ? "试一条提醒" : "该歇一会儿了"), body);
        } catch (Throwable t) { Log.w(TAG, "notify: " + t); }
        try {
            Tts.init(app);
            FloatingPetService.fireReminder("usage", body);
        } catch (Throwable t) { Log.w(TAG, "pet: " + t); }
    }

    private static String line(Context c, int n, long usedMs) {
        int mins = Math.max(1, (int) (usedMs / 60_000L));
        int h = Calendar.getInstance().get(Calendar.HOUR_OF_DAY);
        if (h >= 22 || h < 5) {
            if (n <= 1) return "连着玩了 " + mins + " 分钟啦。这个点该把手机放远一点了，早点睡嘛，我陪你。";
            if (n == 2) return "又过了一会儿…都 " + mins + " 分钟了。去洗漱吧，我把灯调暗一点。";
            return "我数着呢，" + mins + " 分钟了。真的该睡了，明天还想听你讲今天的事。";
        }
        if (h >= 20) {
            if (n <= 1) return "连着看了 " + mins + " 分钟屏幕啦。差不多该收一收，早点休息好不好？";
            return "已经 " + mins + " 分钟了哦。眼睛会累的，放下手机陪我说会儿话吧。";
        }
        if (n <= 1) return "盯着屏幕 " + mins + " 分钟了哦。抬头看看远处、喝口水，等下再来陪我。";
        return "又连着玩了 " + mins + " 分钟…休息一下嘛，我在这儿等你。";
    }

    private static String err(Exception e) {
        try { return new JSONObject().put("ok", false).put("error", String.valueOf(e)).toString(); }
        catch (Exception ignored) { return "{\"ok\":false}"; }
    }
}
