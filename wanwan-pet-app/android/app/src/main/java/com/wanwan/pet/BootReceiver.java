package com.wanwan.pet;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 开机 / 覆盖安装后，把使用时长守护的前台服务重新拉起来（仅在开关打开且已授权时）。 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        String a = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(a)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) return;
        if (!UsageGuard.isOn(ctx) || !UsageGuard.hasPermission(ctx)) return;
        UsageGuard.ensureService(ctx, true);
    }
}
