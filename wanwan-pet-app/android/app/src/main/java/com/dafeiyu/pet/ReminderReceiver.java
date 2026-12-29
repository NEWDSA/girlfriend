package com.dafeiyu.pet;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class ReminderReceiver extends BroadcastReceiver {
    public static final String ACTION_FIRE = "com.dafeiyu.pet.REMINDER_FIRE";
    public static final String ACTION_PLAY_WAV = "com.dafeiyu.pet.PLAY_WAV";
    public static final String ACTION_TICK = "com.dafeiyu.pet.TICK";

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String action = intent.getAction();
        if (Intent.ACTION_TIME_CHANGED.equals(action) || Intent.ACTION_TIMEZONE_CHANGED.equals(action)) {
            ReminderScheduler.scheduleNext(ctx);
            return;
        }
        if (ACTION_PLAY_WAV.equals(action)) {
            String path = intent.getStringExtra("path");
            if (path != null) VoicePlayer.play(ctx, "notify", path, null);
            return;
        }
        if (ACTION_TICK.equals(action)) {
            // 主动引擎心跳：后台模式确保承载用的前台服务/隐藏 WebView 存活，再交给页面决定发什么
            if (FloatingPetService.backgroundModeEnabled(ctx) && !FloatingPetService.running) {
                try {
                    Intent svc = new Intent(ctx, FloatingPetService.class);
                    svc.putExtra("guard_only", true);
                    FloatingPetService.startServiceCompat(ctx, svc);
                } catch (Throwable ignored) {}
            }
            WanwanNative.pushToJs("window.__wanwanTick && window.__wanwanTick()");
            ReminderScheduler.scheduleHeartbeat(ctx);
            return;
        }
        if (!ACTION_FIRE.equals(action)) return;
        String key = intent.getStringExtra("key");
        String title = intent.getStringExtra("title");
        String body = intent.getStringExtra("body");
        Notifier.show(ctx, "大肥鱼 · " + title, body);
        // 进程可能是被闹钟广播冷启动的，服务没跑过时 TTS 尚未初始化
        Tts.init(ctx);
        FloatingPetService.fireReminder(key, body);
        // 一次性提醒触发即销账，scheduleNext 会重排剩余最近的
        if (key != null && key.startsWith("one-")) {
            ReminderScheduler.removeOneShot(ctx, key.substring(4));
        }
        ReminderScheduler.scheduleNext(ctx);
    }
}