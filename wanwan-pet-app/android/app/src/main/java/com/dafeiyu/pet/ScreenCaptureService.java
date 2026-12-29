package com.dafeiyu.pet;

import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.view.WindowManager;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.ByteBuffer;

public class ScreenCaptureService extends Service {
    static volatile boolean done = false;
    static volatile String lastPath = null;
    static volatile String lastError = null;

    private MediaProjection projection;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean finished = false;

    static void reset() { done = false; lastPath = null; lastError = null; }

    static void finish(String path, String error) {
        lastPath = path; lastError = error; done = true;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(2, Notifier.presence(this), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            } else {
                startForeground(2, Notifier.presence(this));
            }
            int code = intent.getIntExtra("code", 0);
            Intent data = intent.getParcelableExtra("data");
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            projection = mpm.getMediaProjection(code, data);
            if (projection == null) { fail("no-projection"); return START_NOT_STICKY; }
            capture();
            handler.postDelayed(() -> { if (!finished) fail("timeout"); }, 5000);
        } catch (Exception e) {
            fail(String.valueOf(e));
        }
        return START_NOT_STICKY;
    }

    private void capture() {
        DisplayMetrics dm = new DisplayMetrics();
        WindowManager wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        wm.getDefaultDisplay().getRealMetrics(dm);
        final int w = dm.widthPixels, h = dm.heightPixels;
        imageReader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2);
        virtualDisplay = projection.createVirtualDisplay("wanwan-shot", w, h, dm.densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, imageReader.getSurface(), null, handler);
        imageReader.setOnImageAvailableListener(reader -> {
            if (finished) return;
            Image img = null;
            try {
                img = reader.acquireLatestImage();
                if (img == null) return;
                Image.Plane[] planes = img.getPlanes();
                ByteBuffer buf = planes[0].getBuffer();
                int pixelStride = planes[0].getPixelStride();
                int rowStride = planes[0].getRowStride();
                int rowPadding = rowStride - pixelStride * w;
                Bitmap bmp = Bitmap.createBitmap(w + rowPadding / pixelStride, h, Bitmap.Config.ARGB_8888);
                bmp.copyPixelsFromBuffer(buf);
                Bitmap cropped = Bitmap.createBitmap(bmp, 0, 0, w, h);
                if (cropped != bmp) bmp.recycle();
                File f = new File(getFilesDir(), "wanwan-shot-" + System.currentTimeMillis() + ".png");
                FileOutputStream out = new FileOutputStream(f);
                cropped.compress(Bitmap.CompressFormat.PNG, 100, out);
                out.close();
                cropped.recycle();
                finish(f.getAbsolutePath(), null);
                finished = true;
                cleanup();
                stopSelf();
            } catch (Exception e) {
                fail(String.valueOf(e));
            } finally {
                if (img != null) img.close();
            }
        }, handler);
    }

    private void fail(String error) {
        if (finished) return;
        finished = true;
        finish(null, error);
        cleanup();
        stopSelf();
    }

    private void cleanup() {
        try { if (virtualDisplay != null) virtualDisplay.release(); } catch (Exception ignored) {}
        try { if (imageReader != null) imageReader.close(); } catch (Exception ignored) {}
        try { if (projection != null) projection.stop(); } catch (Exception ignored) {}
        virtualDisplay = null; imageReader = null; projection = null;
    }

    @Override
    public void onDestroy() { cleanup(); super.onDestroy(); }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}