package com.dafeiyu.pet;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import androidx.core.content.ContextCompat;

import java.util.List;

/**
 * 通话音频路由自动选择：蓝牙（HFP SCO / BLE 耳机）→ 有线/USB 耳机 → 听筒 → 外放。
 *
 * 关键点：绝不能无条件 setSpeakerphoneOn(true)，否则蓝牙永远被压住走外放。
 * - API 31+：用 getAvailableCommunicationDevices() + setCommunicationDevice()，同时覆盖 HFP 与 BLE Audio；
 * - API 23-30：startBluetoothSco() + setBluetoothScoOn(true) 拉起 SCO；
 * - 监听设备热插拔：蓝牙连上/断开时自动重新路由。
 *
 * 用法：start(ctx) 进入通话模式并选路；stop() 恢复。
 */
public final class AudioRouter {
    private static final String TAG = "AudioRouter";

    private final Context appCtx;
    private final AudioManager am;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean started = false;
    private boolean scoStarted = false;

    private final AudioDeviceCallback deviceCallback = new AudioDeviceCallback() {
        @Override
        public void onAudioDevicesAdded(AudioDeviceInfo[] addedDevices) {
            if (started) handler.postDelayed(AudioRouter.this::route, 300); // 等设备路由就绪
        }
        @Override
        public void onAudioDevicesRemoved(AudioDeviceInfo[] removedDevices) {
            if (started) handler.postDelayed(AudioRouter.this::route, 300);
        }
    };

    public AudioRouter(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
        this.am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
    }

    /** 进入通话音频模式并选择最佳输出设备 */
    public void start() {
        if (started) return;
        started = true;
        try {
            am.setMode(AudioManager.MODE_IN_COMMUNICATION);
            am.registerAudioDeviceCallback(deviceCallback, handler);
        } catch (Exception e) {
            Log.w(TAG, "start setup failed", e);
        }
        // SCO 建立是异步的，先立即选一次，1.5s 后再选一次（等蓝牙耳机 HFP 连接完成）
        route();
        handler.postDelayed(this::route, 1500);
    }

    /** 退出通话模式，释放路由选择 */
    public void stop() {
        if (!started) return;
        started = false;
        handler.removeCallbacksAndMessages(null);
        try { am.unregisterAudioDeviceCallback(deviceCallback); } catch (Exception ignored) {}
        if (Build.VERSION.SDK_INT >= 31) {
            try { am.clearCommunicationDevice(); } catch (Exception ignored) {}
        }
        if (scoStarted) {
            try {
                am.setBluetoothScoOn(false);
                am.stopBluetoothSco();
            } catch (Exception ignored) {}
            scoStarted = false;
        }
        try { am.setSpeakerphoneOn(false); } catch (Exception ignored) {}
        try { am.setMode(AudioManager.MODE_NORMAL); } catch (Exception ignored) {}
    }

    /** 重新选择路由，返回选中的设备类型（仅用于日志/提示） */
    public int route() {
        if (!started || am == null) return -1;
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                return routeApi31();
            } else {
                return routeLegacy();
            }
        } catch (Exception e) {
            Log.w(TAG, "route failed", e);
            return -1;
        }
    }

    // ---------- Android 12+：通信设备 API ----------
    private int routeApi31() {
        if (!hasBtPermission()) {
            // 没蓝牙权限：不主动选蓝牙，但也不强制外放，交给系统默认（有线/听筒）
            am.setSpeakerphoneOn(false);
            return -1;
        }
        List<AudioDeviceInfo> devices = am.getAvailableCommunicationDevices();
        if (devices == null) devices = java.util.Collections.emptyList();

        AudioDeviceInfo bt = null, wired = null, earpiece = null, speaker = null;
        for (AudioDeviceInfo d : devices) {
            int t = d.getType();
            if (isBluetooth(t)) { if (bt == null) bt = d; }
            else if (isWired(t)) { if (wired == null) wired = d; }
            else if (t == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) { if (earpiece == null) earpiece = d; }
            else if (t == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) { if (speaker == null) speaker = d; }
        }

        AudioDeviceInfo target = bt != null ? bt : (wired != null ? wired : earpiece);
        boolean ok = false;
        if (target != null) {
            ok = am.setCommunicationDevice(target);
            Log.i(TAG, "routeApi31 target type=" + target.getType() + " ok=" + ok);
        }
        if (!ok) {
            // 没有耳机/听筒可选（少数平板），才开扬声器
            boolean useSpeaker = bt == null && wired == null && earpiece == null;
            am.setSpeakerphoneOn(useSpeaker);
            Log.i(TAG, "routeApi31 fallback speaker=" + useSpeaker);
            return useSpeaker ? AudioDeviceInfo.TYPE_BUILTIN_SPEAKER : -1;
        }
        // 成功切到非扬声器设备后，确保 speakerphone 关闭，避免叠加
        am.setSpeakerphoneOn(false);
        return target.getType();
    }

    // ---------- Android 6.0 ~ 11：SCO + speakerphone ----------
    @SuppressWarnings("deprecation")
    private int routeLegacy() {
        boolean btConnected = false;
        if (hasBtPermission()) {
            try {
                if (am.isBluetoothScoAvailableOffCall()) {
                    // 无法直接枚举 SCO 设备，先尝试启动；系统连上后 onAudioDevicesAdded 会再次触发
                    if (!scoStarted) {
                        am.startBluetoothSco();
                        am.setBluetoothScoOn(true);
                        scoStarted = true;
                    }
                    btConnected = true; // 乐观认为可用；若实际没连，系统会回落到默认
                }
            } catch (Exception e) {
                Log.w(TAG, "bluetooth sco failed", e);
            }
        }
        if (btConnected) {
            am.setSpeakerphoneOn(false);
            return AudioDeviceInfo.TYPE_BLUETOOTH_SCO;
        }
        boolean wired = hasWiredOrUsb();
        am.setSpeakerphoneOn(!wired);
        Log.i(TAG, "routeLegacy wired=" + wired + " speaker=" + !wired);
        return wired ? AudioDeviceInfo.TYPE_WIRED_HEADSET : AudioDeviceInfo.TYPE_BUILTIN_SPEAKER;
    }

    private boolean hasWiredOrUsb() {
        try {
            AudioDeviceInfo[] all = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            for (AudioDeviceInfo d : all) if (isWired(d.getType())) return true;
        } catch (Exception ignored) {}
        return false;
    }

    private boolean hasBtPermission() {
        // API 31+ 需要 BLUETOOTH_CONNECT；以下版本 BLUETOOTH 是普通权限，安装即授予
        if (Build.VERSION.SDK_INT >= 31) {
            return ContextCompat.checkSelfPermission(appCtx, Manifest.permission.BLUETOOTH_CONNECT)
                    == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private static boolean isBluetooth(int t) {
        return t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                || t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                || (Build.VERSION.SDK_INT >= 31 && (t == AudioDeviceInfo.TYPE_BLE_HEADSET
                || t == AudioDeviceInfo.TYPE_BLE_SPEAKER));
    }

    private static boolean isWired(int t) {
        return t == AudioDeviceInfo.TYPE_WIRED_HEADSET
                || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                || t == AudioDeviceInfo.TYPE_USB_HEADSET
                || t == AudioDeviceInfo.TYPE_USB_DEVICE
                || t == AudioDeviceInfo.TYPE_USB_ACCESSORY;
    }
}
