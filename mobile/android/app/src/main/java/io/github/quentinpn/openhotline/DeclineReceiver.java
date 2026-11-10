package io.github.quentinpn.openhotline;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** "Refuser" dans la notification : arrête la sonnerie sur ce téléphone (les collègues sonnent toujours). */
public class DeclineReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        AppLog.init(context);
        AppLog.i("Appel refusé depuis la notification");
        CallNotifications.cancelIncoming(context);
    }
}
