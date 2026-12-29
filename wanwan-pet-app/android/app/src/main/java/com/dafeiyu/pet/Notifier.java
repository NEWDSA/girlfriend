package com.dafeiyu.pet;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.content.FileProvider;

import java.io.File;

public final class Notifier {
    public static final String CHANNEL = "dafeiyu_remind";
    public static final String CHANNEL_SILENT = "dafeiyu_presence";
    public static final String CHANNEL_CALL = "dafeiyu_call";
    public static final String CHANNEL_VOICE = "dafeiyu_voice";  // 后台语音陪伴常驻通知
    public static final String CHANNEL_TELEGRAM = "dafeiyu_telegram"; // Telegram 同步常驻/回复
    public static final String CHANNEL_LINK = "dafeiyu_link"; // 设备互联常驻与任务通知

    private Notifier() {}

    public static void channels(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        NotificationChannel remind = new NotificationChannel(CHANNEL, "大肥鱼的提醒", NotificationManager.IMPORTANCE_HIGH);
        remind.setDescription("到点时她会探出头叫你");
        remind.enableVibration(true);
        nm.createNotificationChannel(remind);
        NotificationChannel presence = new NotificationChannel(CHANNEL_SILENT, "大肥鱼陪着你", NotificationManager.IMPORTANCE_LOW);
        presence.setDescription("悬浮桌宠常驻通知");
        presence.setShowBadge(false);
        nm.createNotificationChannel(presence);
        // 来电渠道：CATEGORY_CALL + 最高优先级，FullScreenIntent 属合规通话场景
        NotificationChannel call = new NotificationChannel(CHANNEL_CALL, "大肥鱼的来电", NotificationManager.IMPORTANCE_HIGH);
        call.setDescription("她打电话过来时会全屏响铃");
        call.setSound(null, null); // 铃声由 CallActivity 自己放，避免双响
        call.enableVibration(false);
        call.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(call);
        // 后台语音陪伴渠道：常驻通知，最低 importance
        NotificationChannel voice = new NotificationChannel(CHANNEL_VOICE, "大肥鱼在听你说话", NotificationManager.IMPORTANCE_LOW);
        voice.setDescription("开启后她随时能听到你说话并回复");
        voice.setShowBadge(false);
        nm.createNotificationChannel(voice);
        // Telegram 轮询常驻通知：低优先级、无声，不影响回复消息使用的提醒渠道。
        NotificationChannel telegram = new NotificationChannel(CHANNEL_TELEGRAM, "Telegram 同步", NotificationManager.IMPORTANCE_LOW);
        telegram.setDescription("保持大肥鱼的 Telegram 私聊消息同步");
        telegram.setShowBadge(false);
        nm.createNotificationChannel(telegram);
        NotificationChannel link = new NotificationChannel(CHANNEL_LINK, "设备互联", NotificationManager.IMPORTANCE_LOW);
        link.setDescription("与电脑保持连接，并接收电脑发来的任务通知");
        link.setShowBadge(false);
        nm.createNotificationChannel(link);
    }

    public static Notification linkStatus(Context ctx, String status) {
        channels(ctx);
        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 60, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String text = status == null || status.isEmpty() ? "正在保持设备连接" : status;
        return new NotificationCompat.Builder(ctx, CHANNEL_LINK)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("大肥鱼 · 设备互联")
                .setContentText(text)
                .setOngoing(true)
                .setShowWhen(false)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setContentIntent(pi)
                .build();
    }

    /** 重启后不能直接从 BOOT_COMPLETED 启动麦克风服务，提醒用户回到 App 手动恢复。 */
    public static void showBootVoiceReminder(Context ctx) {
        channels(ctx);
        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 64, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(ctx, CHANNEL_VOICE)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("大肥鱼的后台语音还没恢复")
                .setContentText("点开大肥鱼，到聊天 ＋ → 陪伴里重新打开后台语音。")
                .setStyle(new NotificationCompat.BigTextStyle()
                        .bigText("安卓系统限制开机后直接启用麦克风。点开大肥鱼，到聊天 ＋ → 陪伴里重新打开后台语音即可。"))
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build();
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        nm.notify(20260402, n);
    }

    /** 后台收到链接：点击通知后打开应用内浏览器。 */
    public static void showLink(Context ctx, String title, String body, String url, boolean foreground) {
        channels(ctx);
        Intent open = new Intent(ctx, WebBrowserActivity.class);
        open.putExtra(WebBrowserActivity.EXTRA_URL, url);
        open.putExtra(WebBrowserActivity.EXTRA_TITLE, "电脑发来的网页");
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 61, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build();
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        nm.notify(610 + (int) (System.currentTimeMillis() % 1000), n);
    }

    public static void showPrompt(Context ctx, String text) {
        channels(ctx);
        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 62, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("电脑发来一句话")
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build();
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        nm.notify(620 + (int) (System.currentTimeMillis() % 1000), n);
    }

    /** 电脑请求投屏而 App 在后台：发一条可点击通知，由用户点进系统录屏授权页。 */
    public static void showMirrorConsent(Context ctx) {
        channels(ctx);
        Intent open = new Intent(ctx, MirrorActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(ctx, 63, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("电脑想查看手机画面")
                .setContentText("点击后在系统弹窗中允许屏幕录制；不点击不会开始采集")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build();
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(80, n);
    }

    public static void show(Context ctx, String title, String body) {
        channels(ctx);
        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build();
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        nm.notify((int) (System.currentTimeMillis() % 100000), n);
    }

    /** Telegram 前台服务常驻通知；点击回到主 App，不展示 Token、chat_id 或消息正文。 */
    public static Notification telegramSync(Context ctx) {
        channels(ctx);
        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 50, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(ctx, CHANNEL_TELEGRAM)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("大肥鱼的 Telegram 同步运行中")
                .setContentText("正在等待私聊消息 · 点按回到应用")
                .setOngoing(true)
                .setShowWhen(false)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setContentIntent(pi)
                .build();
    }

    public static Notification presence(Context ctx) {
        channels(ctx);
        Intent open = new Intent(ctx, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(ctx, 1, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        boolean bg = FloatingPetService.backgroundModeEnabled(ctx);
        return new NotificationCompat.Builder(ctx, CHANNEL_SILENT)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(bg ? "大肥鱼在后台运行" : "大肥鱼陪着你")
                .setContentText(bg ? "后台运行模式已开启 · 提醒和主动消息照常工作" : "到点她会叫你 · 点按回到应用")
                .setOngoing(true)
                .setShowWhen(false)
                .setContentIntent(pi)
                .build();
    }

    /** 她打来了：FullScreenIntent 锁屏全屏；应用在前台则直接拉起 CallActivity。 */
    public static void incomingCall(Context ctx, String cfgJson) {
        channels(ctx);
        Intent i = new Intent(ctx, CallActivity.class);
        i.putExtra("call_cfg", cfgJson);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        // 应用在前台：直接拉起通话界面；后台/锁屏：FullScreenIntent 通知（MIUI 需授予后台弹出界面）
        if (FloatingPetService.appForeground) {
            ctx.startActivity(i);
            return;
        }
        PendingIntent pi = PendingIntent.getActivity(ctx, 20, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL_CALL)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("大肥鱼 来电")
                .setContentText("接听 / 挂断")
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setContentIntent(pi)
                .setAutoCancel(true)
                .setOngoing(true);
        if (Build.VERSION.SDK_INT >= 21) b.setFullScreenIntent(pi, true);
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        nm.notify(20260, b.build());
    }

    /** 她发了张照片：BigPictureStyle 通知直接显示大图。 */
    public static void showPicture(Context ctx, String title, String body, String imagePath) {
        channels(ctx);
        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 30, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(pi);
        try {
            File f = new File(imagePath);
            if (f.exists()) {
                Uri u = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", f);
                b.setStyle(new NotificationCompat.BigPictureStyle()
                        .bigPicture(android.graphics.BitmapFactory.decodeStream(ctx.getContentResolver().openInputStream(u)))
                        .setSummaryText(body));
                b.setLargeIcon(BitmapFactory.decodeFile(imagePath));
            }
        } catch (Exception ignored) {}
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        nm.notify((int) (System.currentTimeMillis() % 100000), b.build());
    }

    /** 她发了条语音：通知带「播放」按钮，点了直接外放。 */
    public static void showVoice(Context ctx, String title, String body, String wavPath, int durationMs) {
        channels(ctx);
        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 40, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent play = new Intent(ctx, ReminderReceiver.class);
        play.setAction(ReminderReceiver.ACTION_PLAY_WAV);
        play.putExtra("path", wavPath);
        PendingIntent playPi = PendingIntent.getBroadcast(ctx, (int) (System.currentTimeMillis() % 10000), play,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body + " · 语音 " + Math.max(1, Math.round(durationMs / 1000f)) + "\"")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .addAction(0, "播放她的语音", playPi)
                .build();
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        nm.notify((int) (System.currentTimeMillis() % 100000), n);
    }
}