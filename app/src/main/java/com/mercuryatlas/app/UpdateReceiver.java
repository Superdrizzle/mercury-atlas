package com.mercuryatlas.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Relaunches Mercury Atlas right after an in-app update replaces the package. */
public class UpdateReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) {
            Intent launch = new Intent(context, MainActivity.class);
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
            try {
                context.startActivity(launch);
            } catch (Exception ignored) {
                // Background-start restrictions on some devices: user taps the icon.
            }
        }
    }
}
