package com.dafeiyu.pet;

import android.app.Activity;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;

/** 投屏必须由用户每次系统授权弹窗确认；授权结果直接交给 MirrorService。 */
public class MirrorActivity extends Activity {
    private static final int REQ = 7002;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            startActivityForResult(mpm.createScreenCaptureIntent(), REQ);
        } catch (Exception e) {
            MirrorService.finishStart(this, false, "无法打开屏幕录制授权");
            finish();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ) {
            if (resultCode == RESULT_OK && data != null) {
                Intent service = new Intent(this, MirrorService.class);
                service.putExtra("code", resultCode);
                service.putExtra("data", data);
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(service);
                else startService(service);
            } else {
                MirrorService.finishStart(this, false, "你取消了屏幕录制授权");
            }
        }
        finish();
    }
}
