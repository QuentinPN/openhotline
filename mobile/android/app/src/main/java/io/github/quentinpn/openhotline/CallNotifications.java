package io.github.quentinpn.openhotline;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Handler;
import android.os.Looper;

import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;

/** Notifications : service actif (discrète) et appel entrant (plein écran + sonnerie). */
final class CallNotifications {
    static final String CH_SERVICE = "service";
    static final String CH_CALLS = "incoming_calls_v1";
    static final int ID_SERVICE = 1;
    static final int ID_CALL = 2;

    /** Appel actuellement présenté (linkedid Asterisk), null sinon. */
    static volatile String ringingLinkedId;

    /** Durée de sonnerie : au-delà, le système retire la notification sans nous prévenir. */
    private static final long RING_TIMEOUT_MS = 90_000;
    private static final Handler main = new Handler(Looper.getMainLooper());

    private CallNotifications() {}

    static void createChannels(Context ctx) {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);

        NotificationChannel service = new NotificationChannel(CH_SERVICE, "Connexion à la hotline", NotificationManager.IMPORTANCE_MIN);
        service.setDescription("Indique que " + ctx.getString(R.string.app_name) + " est prêt à recevoir les appels");
        service.setShowBadge(false);
        nm.createNotificationChannel(service);

        NotificationChannel calls = new NotificationChannel(CH_CALLS, "Appels entrants", NotificationManager.IMPORTANCE_HIGH);
        calls.setDescription("Sonnerie des appels de la hotline");
        calls.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build());
        calls.enableVibration(true);
        calls.setVibrationPattern(new long[]{0, 800, 600, 800, 600});
        calls.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        calls.setBypassDnd(true);
        nm.createNotificationChannel(calls);
    }

    static Notification serviceNotification(Context ctx, String text) {
        PendingIntent open = PendingIntent.getActivity(ctx, 0, new Intent(ctx, MainActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(ctx, CH_SERVICE)
                .setSmallIcon(R.drawable.ic_stat_call)
                .setContentTitle(ctx.getString(R.string.app_name))
                .setContentText(text)
                .setContentIntent(open)
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .build();
    }

    static void showIncoming(Context ctx, String linkedId, String caller, String detail) {
        ringingLinkedId = linkedId;
        // Le système annule seul la notification au timeout : on ferme l'écran et on libère l'appel au même moment
        Context app = ctx.getApplicationContext();
        main.removeCallbacksAndMessages(null);
        main.postDelayed(() -> { if (linkedId.equals(ringingLinkedId)) cancelIncoming(app); }, RING_TIMEOUT_MS);

        Intent answer = new Intent(ctx, MainActivity.class)
                .setAction(MainActivity.ACTION_ANSWER)
                .putExtra(MainActivity.EXTRA_CLAIM, linkedId)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent answerPi = PendingIntent.getActivity(ctx, 1, answer,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        Intent decline = new Intent(ctx, DeclineReceiver.class).putExtra(MainActivity.EXTRA_CLAIM, linkedId);
        PendingIntent declinePi = PendingIntent.getBroadcast(ctx, 2, decline,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        Intent full = new Intent(ctx, IncomingCallActivity.class)
                .putExtra(MainActivity.EXTRA_CLAIM, linkedId)
                .putExtra(IncomingCallActivity.EXTRA_CALLER, caller)
                .putExtra(IncomingCallActivity.EXTRA_DETAIL, detail)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_USER_ACTION);
        PendingIntent fullPi = PendingIntent.getActivity(ctx, 3, full,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        Person person = new Person.Builder().setName(caller).setImportant(true).build();
        Notification n = new NotificationCompat.Builder(ctx, CH_CALLS)
                .setSmallIcon(R.drawable.ic_stat_call)
                .setContentTitle(caller)
                .setContentText(detail)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setFullScreenIntent(fullPi, true)
                .setStyle(NotificationCompat.CallStyle.forIncomingCall(person, declinePi, answerPi))
                .setTimeoutAfter(RING_TIMEOUT_MS)
                .build();
        n.flags |= Notification.FLAG_INSISTENT; // la sonnerie boucle jusqu'à réponse ou annulation
        ctx.getSystemService(NotificationManager.class).notify(ID_CALL, n);
    }

    /** Arrête la sonnerie (décroché ailleurs, raccroché, refusé...). */
    static void cancelIncoming(Context ctx) {
        ringingLinkedId = null;
        main.removeCallbacksAndMessages(null);
        ctx.getSystemService(NotificationManager.class).cancel(ID_CALL);
        IncomingCallActivity.closeIfOpen();
    }
}
