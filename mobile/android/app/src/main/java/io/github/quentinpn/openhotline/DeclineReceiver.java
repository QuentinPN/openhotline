package io.github.quentinpn.openhotline;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** "Refuser" dans la notification : arrête la sonnerie sur ce téléphone (les collègues sonnent toujours). */
public class DeclineReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        AppLog.init(context);
        String linkedId = intent.getStringExtra(MainActivity.EXTRA_CLAIM);
        AppLog.i("Appel " + linkedId + " refusé depuis la notification");
        // Notification déjà remplacée par un autre appel : on ne coupe pas celui-là
        if (linkedId == null || linkedId.equals(CallNotifications.ringingLinkedId)) CallNotifications.cancelIncoming(context);
    }
}
