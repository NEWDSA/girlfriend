package com.dafeiyu.pet;

import android.content.ComponentName;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.telecom.Connection;
import android.telecom.ConnectionRequest;
import android.telecom.ConnectionService;
import android.telecom.DisconnectCause;
import android.telecom.PhoneAccount;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;
import android.util.Log;

import androidx.annotation.RequiresApi;

/** 大肥鱼自管理 VoIP 通话；不提供 SIM 拨号、蜂窝录音或默认拨号器能力。 */
@RequiresApi(26)
public class WanwanConnectionService extends ConnectionService {
    private static final String TAG = "WanwanTelecom";
    private static final String ACCOUNT_ID = "dafeiyu-call";
    /** Connection 创建后 60 秒内没有被激活/销毁 → 视为"没人接"，自动挂断。 */
    private static final long CONNECTION_TIMEOUT_MS = 60_000L;

    private static volatile WanwanConnection activeConnection;
    private static volatile boolean activeRequested;
    private static final Handler timeoutHandler = new Handler(Looper.getMainLooper());
    private static Runnable timeoutRunnable;

    static PhoneAccountHandle accountHandle(Context ctx) {
        ComponentName cn = new ComponentName(ctx, WanwanConnectionService.class);
        return new PhoneAccountHandle(cn, ACCOUNT_ID);
    }

    static void register(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            TelecomManager tm = (TelecomManager) ctx.getSystemService(Context.TELECOM_SERVICE);
            if (tm == null) return;
            PhoneAccountHandle handle = accountHandle(ctx);
            PhoneAccount account = PhoneAccount.builder(handle, "大肥鱼")
                    .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
                    .setShortDescription("大肥鱼的网络语音通话")
                    .build();
            tm.registerPhoneAccount(account);
        } catch (Throwable t) {
            Log.w(TAG, "register phone account failed", t);
        }
    }

    /** 发起/接入一通系统可见的自管理通话。重复调用只保留一个连接。 */
    static synchronized void startOrAttach(Context ctx, boolean incoming) {
        if (Build.VERSION.SDK_INT < 26) return;
        register(ctx);
        activeRequested = false;
        if (activeConnection != null) return;
        try {
            TelecomManager tm = (TelecomManager) ctx.getSystemService(Context.TELECOM_SERVICE);
            if (tm == null) return;
            Bundle extras = new Bundle();
            extras.putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, accountHandle(ctx));
            if (incoming) {
                extras.putParcelable(TelecomManager.EXTRA_INCOMING_CALL_ADDRESS, Uri.parse("tel:dafeiyu"));
                tm.addNewIncomingCall(accountHandle(ctx), extras);
            } else {
                extras.putBoolean(TelecomManager.EXTRA_START_CALL_WITH_SPEAKERPHONE, false);
                tm.placeCall(Uri.parse("tel:dafeiyu"), extras);
            }
        } catch (Throwable t) {
            // 某些 ROM 对自管理通话仍有限制；App 内通话必须继续可用。
            Log.w(TAG, "register self-managed call failed incoming=" + incoming, t);
        }
    }

    static synchronized void markActive() {
        activeRequested = true;
        cancelTimeout();
        if (activeConnection != null) {
            try { activeConnection.setActive(); } catch (Throwable ignored) {}
        }
    }

    static synchronized void end() {
        activeRequested = false;
        cancelTimeout();
        WanwanConnection c = activeConnection;
        activeConnection = null;
        if (c == null) return;
        try {
            c.setDisconnected(new DisconnectCause(DisconnectCause.LOCAL));
            c.destroy();
        } catch (Throwable ignored) {}
    }

    private static synchronized void cancelTimeout() {
        if (timeoutRunnable != null) {
            timeoutHandler.removeCallbacks(timeoutRunnable);
            timeoutRunnable = null;
        }
    }

    @Override
    public Connection onCreateOutgoingConnection(PhoneAccountHandle accountHandle, ConnectionRequest request) {
        return createConnection();
    }

    @Override
    public Connection onCreateIncomingConnection(PhoneAccountHandle accountHandle, ConnectionRequest request) {
        return createConnection();
    }

    private Connection createConnection() {
        WanwanConnection c = new WanwanConnection();
        c.setConnectionProperties(Connection.PROPERTY_SELF_MANAGED);
        c.setAudioModeIsVoip(true);
        c.setInitializing();
        c.setInitialized();
        activeConnection = c;
        if (activeRequested) {
            c.setActive();
        } else {
            // Connection 创建后 60 秒内没人接/没被激活 → 自动挂断
            cancelTimeout();
            timeoutRunnable = () -> {
                WanwanConnection current = activeConnection;
                if (current == c) {
                    Log.w(TAG, "connection timeout (" + CONNECTION_TIMEOUT_MS + "ms), nobody answered, hanging up");
                    activeConnection = null;
                    try {
                        current.setDisconnected(new DisconnectCause(DisconnectCause.MISSED));
                        current.destroy();
                    } catch (Throwable ignored) {}
                }
            };
            timeoutHandler.postDelayed(timeoutRunnable, CONNECTION_TIMEOUT_MS);
        }
        return c;
    }

    private static final class WanwanConnection extends Connection {
        @Override public void onAnswer() {
            super.onAnswer();
            cancelTimeout();
            setActive();
            CallActivity answer = CallActivity.self();
            if (answer != null) answer.runOnUiThread(answer::connectFromTelecom);
        }

        @Override public void onReject() {
            super.onReject();
            cancelTimeout();
            endCallActivity();
            setDisconnected(new DisconnectCause(DisconnectCause.REJECTED));
            destroy();
        }

        @Override public void onDisconnect() {
            super.onDisconnect();
            cancelTimeout();
            endCallActivity();
            setDisconnected(new DisconnectCause(DisconnectCause.LOCAL));
            destroy();
        }

        @Override public void onAbort() {
            super.onAbort();
            cancelTimeout();
            endCallActivity();
            setDisconnected(new DisconnectCause(DisconnectCause.CANCELED));
            destroy();
        }

        private void endCallActivity() {
            CallActivity a = CallActivity.self();
            if (a != null) a.runOnUiThread(a::hangupFromTelecom);
        }
    }
}
