package com.dafeiyu.pet;

import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "WanwanOverlay")
public class WanwanOverlayPlugin extends Plugin {

    @PluginMethod
    public void start(PluginCall call) {
        // androidServiceStart() 只启动提醒/守护 Service，不传 enabled，不能顺手打开浮窗。
        // 用户从设置里点“开启悬浮桌宠”时 platform.js 显式传 enabled:true。
        Boolean enabled = call.getBoolean("enabled");
        if (enabled != null) FloatingPetService.setOverlayEnabled(getContext(), enabled);
        Intent i = new Intent(getContext(), FloatingPetService.class);
        ContextCompat.startForegroundService(getContext(), i);
        // 主界面在前台时只启动后台服务，浮窗等 MainActivity.onPause 再显示，避免盖住 App。
        FloatingPetService s = FloatingPetService.self();
        if (s != null && FloatingPetService.overlayEnabled(getContext())
                && !FloatingPetService.appForeground && !CallActivity.active()) {
            s.setOverlayVisible(true);
        }
        JSObject o = new JSObject();
        o.put("ok", true);
        call.resolve(o);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        // 只关闭“悬浮桌宠”，不要杀掉同一个 Service 承载的提醒/使用时长守护。
        FloatingPetService.setOverlayEnabled(getContext(), false);
        FloatingPetService s = FloatingPetService.self();
        if (s != null) s.setOverlayVisible(false);
        FloatingPetService.stopIfNoUsageGuard(getContext());
        JSObject o = new JSObject();
        o.put("ok", true);
        call.resolve(o);
    }

    @PluginMethod
    public void state(PluginCall call) {
        JSObject o = new JSObject();
        FloatingPetService s = FloatingPetService.self();
        o.put("running", FloatingPetService.running);
        o.put("visible", s != null && s.hasOverlayView());
        o.put("enabled", FloatingPetService.overlayEnabled(getContext()));
        o.put("migrated", FloatingPetService.overlayStateMigrated(getContext()));
        o.put("granted", Settings.canDrawOverlays(getContext()));
        o.put("background", FloatingPetService.backgroundModeEnabled(getContext()));
        call.resolve(o);
    }

    /** 一次性迁移旧版主 WebView localStorage 中的 wwp-overlayOn。 */
    @PluginMethod
    public void migrateState(PluginCall call) {
        Boolean enabled = call.getBoolean("enabled");
        if (enabled != null && !FloatingPetService.overlayStateMigrated(getContext())) {
            FloatingPetService.setOverlayEnabled(getContext(), enabled);
        }
        call.resolve(new JSObject());
    }

    @PluginMethod
    public void hasPermission(PluginCall call) {
        JSObject o = new JSObject();
        o.put("granted", Settings.canDrawOverlays(getContext()));
        call.resolve(o);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:" + getContext().getPackageName()));
        startActivityForResult(call, i, "permResult");
    }

    @ActivityCallback
    private void permResult(PluginCall call, androidx.activity.result.ActivityResult result) {
        JSObject o = new JSObject();
        o.put("granted", Settings.canDrawOverlays(getContext()));
        call.resolve(o);
    }
}