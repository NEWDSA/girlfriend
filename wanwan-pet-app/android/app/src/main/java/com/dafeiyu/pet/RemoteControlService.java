package com.dafeiyu.pet;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.ComponentName;
import android.content.Context;
import android.graphics.Path;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import org.json.JSONObject;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 电脑远程触控：使用系统无障碍手势注入，不创建任何悬浮遮罩。
 * 只有用户在系统设置中显式启用本服务后才可用。
 */
public class RemoteControlService extends AccessibilityService {
    private static volatile RemoteControlService instance;
    private final Handler handler = new Handler(Looper.getMainLooper());
    // 手势按顺序执行，避免快速点击/滑动时后一个手势取消前一个。
    private final ThreadPoolExecutor controlExecutor = new ThreadPoolExecutor(
            1, 1, 0L, TimeUnit.MILLISECONDS, new LinkedBlockingQueue<>());

    public interface Callback {
        void onResult(boolean ok, String message);
    }

    public static boolean isConnected() {
        return instance != null;
    }

    public static boolean isEnabled(Context ctx) {
        if (ctx == null) return false;
        try {
            String expected = ctx.getPackageName() + "/" + RemoteControlService.class.getName();
            String raw = Settings.Secure.getString(ctx.getContentResolver(),
                    Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            if (TextUtils.isEmpty(raw)) return false;
            TextUtils.SimpleStringSplitter splitter = new TextUtils.SimpleStringSplitter(':');
            splitter.setString(raw);
            while (splitter.hasNext()) {
                ComponentName cn = ComponentName.unflattenFromString(splitter.next());
                if (cn != null && cn.getPackageName().equals(ctx.getPackageName())
                        && cn.getClassName().equals(RemoteControlService.class.getName())) {
                    return true;
                }
                if (expected.equalsIgnoreCase(raw.trim())) return true;
            }
        } catch (Exception ignored) {}
        return false;
    }

    public static void cancelPending() {
        RemoteControlService service = instance;
        if (service == null) return;
        try {
            for (Runnable task : service.controlExecutor.getQueue()) {
                if (service.controlExecutor.remove(task) && task instanceof ControlTask) {
                    ((ControlTask) task).cancel();
                }
            }
        } catch (Exception ignored) {}
    }

    private static final class ControlTask implements Runnable {
        final RemoteControlService service;
        final String action;
        final JSONObject args;
        final Callback callback;
        final AtomicBoolean completed = new AtomicBoolean(false);

        ControlTask(RemoteControlService service, String action, JSONObject args, Callback callback) {
            this.service = service;
            this.action = action;
            this.args = args;
            this.callback = callback;
        }

        @Override
        public void run() {
            if (completed.get()) return;
            service.execute(action, args, (ok, message) -> {
                if (completed.compareAndSet(false, true)) finish(callback, ok, message);
            });
        }

        void cancel() {
            if (completed.compareAndSet(false, true)) finish(callback, false, "投屏已结束，操作已取消");
        }
    }

    public static JSONObject statusJson(Context ctx) {
        JSONObject o = new JSONObject();
        try {
            o.put("enabled", isEnabled(ctx));
            o.put("connected", isConnected());
        } catch (Exception ignored) {}
        return o;
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
        DeviceLinkService.sendControlStatus();
    }

    @Override
    public boolean onUnbind(android.content.Intent intent) {
        if (instance == this) instance = null;
        DeviceLinkService.sendControlStatus();
        return super.onUnbind(intent);
    }

    @Override
    public void onDestroy() {
        if (instance == this) instance = null;
        controlExecutor.shutdownNow();
        DeviceLinkService.sendControlStatus();
        super.onDestroy();
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // 远程控制只在收到指令时读取焦点节点，不处理或保存界面事件。
    }

    @Override
    public void onInterrupt() {
        // 系统中断时没有正在维护的全局状态。
    }

    public static void performAction(String action, JSONObject args, Callback callback) {
        RemoteControlService service = instance;
        if (service == null) {
            finish(callback, false, "手机尚未开启“大肥鱼远程触控”无障碍服务");
            return;
        }
        try {
            // 新的直接操作优先：丢弃尚未开始的旧手势，避免弱网恢复后依次回放。
            if ("tap".equals(action) || "swipe".equals(action) || "longPress".equals(action)) {
                for (Runnable queued : service.controlExecutor.getQueue()) {
                    if (queued instanceof ControlTask && !"text".equals(((ControlTask) queued).action)
                            && !"key".equals(((ControlTask) queued).action)) {
                        if (service.controlExecutor.remove(queued)) ((ControlTask) queued).cancel();
                    }
                }
            }
            if (service.controlExecutor.getQueue().size() >= 8) {
                finish(callback, false, "远程操作排队过多，请稍后再试");
                return;
            }
            service.controlExecutor.execute(new ControlTask(service, action, args, callback));
        } catch (Exception e) {
            finish(callback, false, "远程控制服务已停止");
        }
    }

    private static void finish(Callback cb, boolean ok, String message) {
        if (cb == null) return;
        try { cb.onResult(ok, message); } catch (Exception ignored) {}
    }

    private void execute(String action, JSONObject args, Callback cb) {
        try {
            if (Build.VERSION.SDK_INT < 24 && !"key".equals(action) && !"text".equals(action)) {
                finish(cb, false, "Android 7.0 以下不支持远程手势");
                return;
            }
            switch (action) {
                case "tap": {
                    float x = norm(args.optDouble("x", -1));
                    float y = norm(args.optDouble("y", -1));
                    if (x < 0 || y < 0) { finish(cb, false, "坐标无效"); return; }
                    gesture(x, y, x, y, 45, cb);
                    return;
                }
                case "longPress": {
                    float x = norm(args.optDouble("x", -1));
                    float y = norm(args.optDouble("y", -1));
                    long duration = Math.max(400, Math.min(2500, args.optLong("duration", 650)));
                    if (x < 0 || y < 0) { finish(cb, false, "坐标无效"); return; }
                    gesture(x, y, x, y, duration, cb);
                    return;
                }
                case "swipe": {
                    float x1 = norm(args.optDouble("x1", -1));
                    float y1 = norm(args.optDouble("y1", -1));
                    float x2 = norm(args.optDouble("x2", -1));
                    float y2 = norm(args.optDouble("y2", -1));
                    long duration = Math.max(80, Math.min(3000, args.optLong("duration", 350)));
                    if (x1 < 0 || y1 < 0 || x2 < 0 || y2 < 0) {
                        finish(cb, false, "滑动坐标无效");
                        return;
                    }
                    gesture(x1, y1, x2, y2, duration, cb);
                    return;
                }
                case "key": {
                    String key = args.optString("key", "");
                    if ("enter".equals(key) || "backspace".equals(key)
                            || "up".equals(key) || "down".equals(key)
                            || "left".equals(key) || "right".equals(key)) {
                        inputKey(key, cb);
                        return;
                    }
                    int global;
                    switch (key) {
                        case "back": global = GLOBAL_ACTION_BACK; break;
                        case "home": global = GLOBAL_ACTION_HOME; break;
                        case "recents": global = GLOBAL_ACTION_RECENTS; break;
                        case "notifications": global = GLOBAL_ACTION_NOTIFICATIONS; break;
                        case "quickSettings": global = GLOBAL_ACTION_QUICK_SETTINGS; break;
                        default: finish(cb, false, "不支持的按键"); return;
                    }
                    boolean accepted = performGlobalAction(global);
                    finish(cb, accepted, accepted ? "已发送按键" : "系统拒绝了按键操作");
                    return;
                }
                case "text": {
                    String text = args.optString("text", "");
                    if (text.length() > 4000) text = text.substring(0, 4000);
                    boolean replace = "replace".equals(args.optString("mode", "append"));
                    boolean submit = args.optBoolean("submit", false);
                    inputText(text, replace, submit, cb);
                    return;
                }
                default:
                    finish(cb, false, "不支持的远程操作");
            }
        } catch (Exception e) {
            finish(cb, false, "远程操作失败：" + e.getClass().getSimpleName());
        }
    }

    private float norm(double value) {
        if (!Double.isFinite(value) || value < 0 || value > 1) return -1;
        return (float) value;
    }

    private void gesture(float nx1, float ny1, float nx2, float ny2, long duration, Callback cb) {
        DisplayMetrics dm = new DisplayMetrics();
        WindowManager wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        if (wm == null) { finish(cb, false, "无法读取屏幕尺寸"); return; }
        wm.getDefaultDisplay().getRealMetrics(dm);
        float x1 = nx1 * dm.widthPixels;
        float y1 = ny1 * dm.heightPixels;
        float x2 = nx2 * dm.widthPixels;
        float y2 = ny2 * dm.heightPixels;
        Path path = new Path();
        path.moveTo(x1, y1);
        if (x1 != x2 || y1 != y2) path.lineTo(x2, y2);
        GestureDescription.StrokeDescription stroke =
                new GestureDescription.StrokeDescription(path, 0, duration);
        GestureDescription gesture = new GestureDescription.Builder().addStroke(stroke).build();
        AtomicBoolean done = new AtomicBoolean(false);
        CountDownLatch finished = new CountDownLatch(1);
        Runnable timeout = () -> {
            if (done.compareAndSet(false, true)) {
                finish(cb, false, "手势执行超时");
                finished.countDown();
            }
        };
        handler.postDelayed(timeout, duration + 3500);
        boolean dispatched = dispatchGesture(gesture, new GestureResultCallback() {
            @Override
            public void onCompleted(GestureDescription gestureDescription) {
                handler.removeCallbacks(timeout);
                if (done.compareAndSet(false, true)) {
                    finish(cb, true, "操作已执行");
                    finished.countDown();
                }
            }

            @Override
            public void onCancelled(GestureDescription gestureDescription) {
                handler.removeCallbacks(timeout);
                if (done.compareAndSet(false, true)) {
                    finish(cb, false, "手势被系统取消");
                    finished.countDown();
                }
            }
        }, handler);
        if (!dispatched) {
            handler.removeCallbacks(timeout);
            if (done.compareAndSet(false, true)) {
                finish(cb, false, "系统未接受手势");
                finished.countDown();
            }
            return;
        }
        try {
            // 等系统回调后再执行队列里的下一条指令。
            finished.await(duration + 4000, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private AccessibilityNodeInfo findInputNode() {
        AccessibilityNodeInfo node = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (node == null) {
            AccessibilityNodeInfo root = getRootInActiveWindow();
            if (root != null) {
                try { node = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT); }
                finally { root.recycle(); }
            }
        }
        return node;
    }

    private void inputKey(String key, Callback cb) {
        AccessibilityNodeInfo node = null;
        try {
            node = findInputNode();
            if (node == null) {
                finish(cb, false, "请先在手机上点选输入框或可聚焦控件");
                return;
            }
            if ("enter".equals(key)) {
                if (Build.VERSION.SDK_INT < 30) {
                    finish(cb, false, "当前安卓版本不支持通过无障碍发送回车");
                    return;
                }
                boolean ok = node.performAction(
                        AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId(), null);
                finish(cb, ok, ok ? "已发送回车" : "当前输入框不支持远程回车");
                return;
            }
            if ("backspace".equals(key)) {
                backspace(node, cb);
                return;
            }
            if ("up".equals(key) || "down".equals(key) || "left".equals(key) || "right".equals(key)) {
                finish(cb, false, "安卓未开放通用方向键注入，请使用点按或滑动");
                return;
            }
            finish(cb, false, "不支持的导航键");
        } catch (Exception e) {
            finish(cb, false, "按键操作失败");
        } finally {
            if (node != null) {
                try { node.recycle(); } catch (Exception ignored) {}
            }
        }
    }

    private void backspace(AccessibilityNodeInfo node, Callback cb) {
        CharSequence text = node.getText();
        String value = text == null ? "" : text.toString();
        if (value.isEmpty()) {
            finish(cb, true, "输入框已为空");
            return;
        }
        int start = Math.max(0, Math.min(value.length(), node.getTextSelectionStart()));
        int end = Math.max(0, Math.min(value.length(), node.getTextSelectionEnd()));
        String next;
        int cursor;
        if (start != end) {
            int from = Math.min(start, end);
            int to = Math.max(start, end);
            next = value.substring(0, from) + value.substring(to);
            cursor = from;
        } else {
            cursor = start > 0 ? start - 1 : value.length() - 1;
            if (start == 0) {
                finish(cb, false, "光标已在开头，无法向前删除");
                return;
            }
            next = value.substring(0, cursor) + value.substring(start);
        }
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, next);
        boolean ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
        if (!ok) {
            finish(cb, false, "当前输入框不支持远程退格");
            return;
        }
        Bundle selection = new Bundle();
        selection.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, cursor);
        selection.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, cursor);
        node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, selection);
        finish(cb, true, "已删除前一个字符");
    }

    private void inputText(String text, boolean replace, boolean submit, Callback cb) {
        AccessibilityNodeInfo node = null;
        try {
            node = findInputNode();
            if (node == null) {
                finish(cb, false, "请先在手机上点选一个输入框");
                return;
            }
            Bundle args = new Bundle();
            CharSequence current = node.getText();
            String previous = current == null ? "" : current.toString();
            String next = replace ? text : previous + text;
            if (next.length() > 100000) {
                finish(cb, false, "输入框内容过长，无法写入文字");
                return;
            }
            args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, next);
            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS, null);
            boolean ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
            if (!ok) {
                finish(cb, false, "当前输入框不允许直接填入文字");
                return;
            }
            boolean entered = true;
            if (submit && Build.VERSION.SDK_INT >= 30) {
                entered = node.performAction(
                        AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId(), null);
            }
            String operation = replace ? "文字已替换" : "文字已追加到输入框末尾";
            String message = submit && Build.VERSION.SDK_INT < 30
                    ? operation + "；请在手机上手动回车"
                    : submit && !entered ? operation + "，但当前输入框不支持远程回车"
                    : submit ? operation + "并发送回车" : operation;
            finish(cb, true, message);
        } catch (Exception e) {
            finish(cb, false, "文字输入失败");
        } finally {
            if (node != null) {
                try { node.recycle(); } catch (Exception ignored) {}
            }
        }
    }
}
