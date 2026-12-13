package com.wanwan.pet;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

/** 开机 / 覆盖安装后，把使用时长守护的前台服务重新拉起来（仅在开关打开且已授权时）。 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        String a = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(a)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) return;
        // Telegram 不依赖悬浮窗权限；即使桌宠未开启，也按用户开关独立恢复。
        if (TelegramService.isEnabled(ctx) && TelegramService.hasToken(ctx)) {
            TelegramService.ensure(ctx);
        }
        if (FloatingPetService.overlayEnabled(ctx) && Settings.canDrawOverlays(ctx)) {
            // 用户开启了悬浮桌宠：正常启动服务，onStartCommand 会在桌面/锁屏恢复浮窗。
            Intent i = new Intent(ctx, FloatingPetService.class);
            ContextCompat.startForegroundService(ctx, i);
        } else if (UsageGuard.isOn(ctx) && UsageGuard.hasPermission(ctx)) {
            // 只开了使用时长守护：后台服务可以跑，但不要弹出悬浮宠物。
            UsageGuard.ensureService(ctx, true);
        }
    }
}
