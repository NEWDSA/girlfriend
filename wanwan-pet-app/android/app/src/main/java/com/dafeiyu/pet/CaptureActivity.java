package com.dafeiyu.pet;

import android.app.Activity;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;

public class CaptureActivity extends Activity {
    private static final int REQ = 7001;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ScreenCaptureService.reset();
        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            startActivityForResult(mpm.createScreenCaptureIntent(), REQ);
        } catch (Exception e) {
            ScreenCaptureService.finish(null, String.valueOf(e));
            finish();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ) {
            if (resultCode == RESULT_OK && data != null) {
                Intent s = new Intent(this, ScreenCaptureService.class);
                s.putExtra("code", resultCode);
                s.putExtra("data", data);
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(s);
                else startService(s);
            } else {
                ScreenCaptureService.finish(null, "user-denied");
            }
        }
        finish();
    }
}