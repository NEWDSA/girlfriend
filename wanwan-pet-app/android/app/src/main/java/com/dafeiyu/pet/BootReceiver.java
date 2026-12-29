package com.dafeiyu.pet;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

/** 开机 / 覆盖安装后，按用户原有开关恢复提醒、互联和各项后台服务。 */
public class BootReceiver extends BroadcastReceiver {
    private static final String PREFS = "wwp";

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String a = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(a)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) return;
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);

        // 闹钟在重启后会被系统清掉；它由 AlarmManager 调度，不依赖常驻 Service，
        // 所以即使关闭下面的“后台服务恢复”，也要保留用户已经设置的提醒。
        try { ReminderScheduler.scheduleNext(ctx); } catch (Throwable ignored) {}
        try { ReminderScheduler.scheduleHeartbeat(ctx); } catch (Throwable ignored) {}
        boolean restore = p.getBoolean("boot_restore_on", true);
        boolean bgMode = p.getBoolean("bg_mode_on", false);
        if (!restore && !bgMode) {
            p.edit().putBoolean("boot_voice_pending", false).apply();
            return;
        }

        // 每个服务独立兜底，避免某个 ROM 拒绝后台 FGS 后阻断其余恢复。
        if (restore) {
            try { DeviceLinkService.ensure(ctx); } catch (Throwable ignored) {}
            try {
                // Telegram 不依赖悬浮窗权限；即使桌宠未开启，也按用户开关独立恢复。
                if (TelegramService.isEnabled(ctx) && TelegramService.hasToken(ctx)) {
                    TelegramService.ensure(ctx);
                }
            } catch (Throwable ignored) {}
        }
        try {
            if (FloatingPetService.overlayEnabled(ctx) && Settings.canDrawOverlays(ctx) && restore) {
                // 用户开启了悬浮桌宠：正常启动服务，onStartCommand 会在桌面/锁屏恢复浮窗。
                Intent i = new Intent(ctx, FloatingPetService.class);
                ContextCompat.startForegroundService(ctx, i);
            } else if (bgMode) {
                // 显式后台运行模式：即使未开悬浮窗/使用守护，也要恢复前台服务与隐藏渲染层。
                // guard_only=true 避免只开后台模式时顺手把悬浮窗弹出来。
                Intent i = new Intent(ctx, FloatingPetService.class);
                i.putExtra("guard_only", true);
                ContextCompat.startForegroundService(ctx, i);
            } else if (restore && UsageGuard.isOn(ctx) && UsageGuard.hasPermission(ctx)) {
                // 只开了使用时长守护：后台服务可以跑，但不要弹出悬浮宠物。
                UsageGuard.ensureService(ctx, true);
            }
        } catch (Throwable ignored) {}
        // 麦克风属于“使用时”权限：即使收到 BOOT_COMPLETED，系统也不允许直接在后台
        // 创建 microphone 前台服务。这里标记待恢复并发通知，用户点开 App 到前台后再启动。
        boolean bootVoice = Intent.ACTION_BOOT_COMPLETED.equals(a)
                && p.getBoolean("bg_voice_on", false)
                && WanwanNative.backgroundVoicePrecondition(ctx) == null;
        p.edit().putBoolean("boot_voice_pending", bootVoice).commit();
        if (bootVoice) {
            try { Notifier.showBootVoiceReminder(ctx); } catch (Throwable ignored) {}
        }
    }
}
