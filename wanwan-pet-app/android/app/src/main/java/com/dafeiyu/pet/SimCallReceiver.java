package com.dafeiyu.pet;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.telephony.TelephonyManager;
import android.util.Log;

/** 只监听响铃/摘机状态；不读取通讯录、不上传电话号码。 */
public class SimCallReceiver extends BroadcastReceiver {
    private static final String TAG = "SimCallReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !TelephonyManager.ACTION_PHONE_STATE_CHANGED.equals(intent.getAction())) return;
        String state = intent.getStringExtra(TelephonyManager.EXTRA_STATE);
        if (!TelephonyManager.EXTRA_STATE_RINGING.equals(state)) return;
        try {
            SimPhoneController.onRinging(context.getApplicationContext());
        } catch (Throwable t) {
            Log.w(TAG, "handle ringing failed", t);
        }
    }
}
