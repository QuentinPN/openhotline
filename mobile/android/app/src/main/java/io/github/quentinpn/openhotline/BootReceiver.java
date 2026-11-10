package io.github.quentinpn.openhotline;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Redémarrage du téléphone ou mise à jour de l'appli : on se reconnecte tout seul. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) return;
        AppLog.init(context);
        AppLog.i("Démarrage automatique (" + intent.getAction() + ")");
        CallService.start(context);
    }
}
