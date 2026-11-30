package io.github.quentinpn.openhotline;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

/**
 * Service de premier plan : garde une connexion WebSocket ouverte vers le serveur OpenHotline
 * (c'est notre "serveur de notifications" auto-hébergé) et fait sonner le téléphone
 * quand un appel arrive, même écran verrouillé et appli fermée.
 */
public class CallService extends Service {
    private static final String TAG = "OpenHotline";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final OkHttpClient client = new OkHttpClient.Builder()
            .pingInterval(25, TimeUnit.SECONDS) // détecte vite une connexion coupée (changement de réseau...)
            .build();
    private WebSocket socket;
    private boolean connected;
    private boolean stopped;
    private long retryDelay = 2000;
    private String myStatus = "available";
    private String pendingLinkedId;
    private String scheduledLinkedId; // sonnerie programmée (délai de 800 ms) mais pas encore affichée
    private final Runnable reconnectTask = this::connect;
    private ConnectivityManager.NetworkCallback networkCallback;

    static void start(Context ctx) {
        if (Prefs.token(ctx) == null) return;
        try {
            ctx.startForegroundService(new Intent(ctx, CallService.class));
        } catch (IllegalStateException e) {
            // Android 12+ refuse le démarrage depuis l'arrière-plan si l'appli subit l'optimisation de batterie :
            // il démarrera à la prochaine ouverture de l'appli (l'exemption est demandée à la connexion).
            AppLog.init(ctx);
            AppLog.w("Service non démarré (optimisation de batterie active ?) : " + e.getMessage());
        }
    }

    static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, CallService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        AppLog.init(this);
        AppLog.i("Service d'appels démarré");
        // Envoi régulier du journal au serveur
        handler.postDelayed(new Runnable() {
            @Override public void run() {
                AppLog.flush();
                if (!stopped) handler.postDelayed(this, 60_000);
            }
        }, 10_000);
        CallNotifications.createChannels(this);
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(CallNotifications.ID_SERVICE, CallNotifications.serviceNotification(this, "Connexion…"),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(CallNotifications.ID_SERVICE, CallNotifications.serviceNotification(this, "Connexion…"));
        }
        // Retour du réseau (Wi-Fi <-> 4G) : reconnexion immédiate
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network network) {
                handler.post(() -> { if (!connected) reconnectNow(); });
            }
        };
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(networkCallback);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (Prefs.token(this) == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        reconnectNow();
        return START_STICKY;
    }

    private void reconnectNow() {
        if (connected) return;
        handler.removeCallbacks(reconnectTask);
        retryDelay = 2000;
        connect();
    }

    private void connect() {
        if (stopped) return;
        WebSocket old = socket;
        socket = null; // les événements de l'ancienne connexion seront ignorés
        if (old != null) old.cancel();
        String api = Prefs.apiBase(this);
        String token = Prefs.token(this);
        if (api == null || token == null) { stopSelf(); return; }
        String url = api.replaceFirst("^http", "ws") + "/ws?token=" + URLEncoder.encode(token, StandardCharsets.UTF_8);
        AppLog.d("Connexion au serveur : " + api);
        socket = client.newWebSocket(new Request.Builder().url(url).build(), new Listener());
    }

    private void scheduleReconnect() {
        if (stopped) return;
        handler.postDelayed(reconnectTask, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 60_000);
    }

    private void setStatusText(String text) {
        getSystemService(android.app.NotificationManager.class)
                .notify(CallNotifications.ID_SERVICE, CallNotifications.serviceNotification(this, text));
    }

    private final class Listener extends WebSocketListener {
        @Override public void onOpen(WebSocket ws, Response response) {
            handler.post(() -> {
                if (ws != socket) return;
                AppLog.i("Connecté au serveur : prêt à recevoir les appels");
                connected = true;
                retryDelay = 2000;
                setStatusText("Prêt à recevoir les appels");
            });
        }

        @Override public void onMessage(WebSocket ws, String text) {
            handler.post(() -> { if (ws == socket) handleMessage(text); });
        }

        @Override public void onClosed(WebSocket ws, int code, String reason) {
            handler.post(() -> { if (ws == socket) onDisconnected(code); });
        }

        @Override public void onFailure(WebSocket ws, Throwable t, Response response) {
            handler.post(() -> {
                if (ws != socket) return; // connexion remplacée volontairement
                AppLog.w("Connexion au serveur perdue : " + t.getMessage());
                onDisconnected(response != null ? response.code() : 0);
            });
        }
    }

    private void onDisconnected(int code) {
        connected = false;
        AppLog.w("Déconnecté du serveur (code " + code + "), nouvel essai dans " + retryDelay / 1000 + " s");
        if (code == 4001 || code == 401) {
            // Jeton expiré (appli pas ouverte depuis 30 jours) : il faut se reconnecter
            setStatusText("Session expirée : ouvrez " + getString(R.string.app_name) + " pour vous reconnecter");
            return;
        }
        setStatusText("Reconnexion au serveur…");
        scheduleReconnect();
    }

    private void handleMessage(String text) {
        try {
            JSONObject msg = new JSONObject(text);
            String type = msg.optString("type");
            if ("presence".equals(type)) {
                JSONArray list = msg.getJSONArray("data");
                int me = Prefs.agentId(this);
                for (int i = 0; i < list.length(); i++) {
                    JSONObject p = list.getJSONObject(i);
                    if (p.optInt("agentId") == me) myStatus = p.optString("status", "available");
                }
            } else if ("call".equals(type) && !msg.isNull("data")) {
                onCall(msg.getJSONObject("data"));
            }
        } catch (Exception e) {
            AppLog.e("Message du serveur ignoré", e);
        }
    }

    private void onCall(JSONObject call) {
        String linkedId = call.optString("linkedid");
        boolean ringing = "inbound".equals(call.optString("direction"))
                && "ringing".equals(call.optString("status"))
                && call.isNull("ended_at")
                && !call.optBoolean("after_hours");

        if (ringing) {
            // Appli au premier plan : c'est elle qui sonne (ligne connectée), pas de doublon
            if (MainActivity.inForeground || !"available".equals(myStatus)) {
                AppLog.i("Appel " + linkedId + " : pas de notification (" + (MainActivity.inForeground ? "appli à l'écran, c'est elle qui sonne" : "statut " + myStatus) + ")");
                return;
            }
            String name = call.isNull("contact_name") ? null : call.optString("contact_name");
            String number = formatNumber(call.isNull("number") ? null : call.optString("number"));
            String company = call.isNull("contact_company") ? null : call.optString("contact_company");
            String caller = name != null ? name : number;
            String base = name != null ? number + (company != null ? " · " + company : "") : "Appel hotline";
            String detail = call.optBoolean("priority") ? "★ Client prioritaire · " + base : base;
            if (linkedId.equals(pendingLinkedId)) return; // déjà programmé, affiché ou refusé : pas de nouvelle sonnerie
            // Un seul appel sonne à la fois : un autre appel est ignoré tant que le courant n'est pas terminé
            String current = CallNotifications.ringingLinkedId != null ? CallNotifications.ringingLinkedId : scheduledLinkedId;
            if (!shouldRing(current, linkedId)) {
                AppLog.i("Appel " + linkedId + " : ignoré (l'appel " + current + " sonne déjà)");
                return;
            }
            // Petit délai : un appel hors horaires est signalé juste après sa création, il ne doit pas sonner
            pendingLinkedId = linkedId;
            scheduledLinkedId = linkedId;
            handler.postDelayed(() -> {
                if (linkedId.equals(scheduledLinkedId)) scheduledLinkedId = null;
                if (linkedId.equals(pendingLinkedId)) {
                    AppLog.i("Appel " + linkedId + " : sonnerie du téléphone (" + caller + ")");
                    CallNotifications.showIncoming(this, linkedId, caller, detail);
                }
            }, 800);
        } else {
            if (linkedId.equals(pendingLinkedId)) pendingLinkedId = null;
            if (linkedId.equals(scheduledLinkedId)) scheduledLinkedId = null;
            if (linkedId.equals(CallNotifications.ringingLinkedId)) {
                AppLog.i("Appel " + linkedId + " : fin de sonnerie (" + call.optString("status") + ", " + call.optString("agent_name", "") + ")");
                CallNotifications.cancelIncoming(this); // décroché par un collègue, raccroché, messagerie...
            }
        }
    }

    /** Un seul appel sonne à la fois : on accepte s'il n'y a pas d'appel courant (null) ou si c'est le même. */
    static boolean shouldRing(String current, String incoming) {
        return current == null || current.equals(incoming);
    }

    /** +33612345678 -> 06 12 34 56 78 */
    static String formatNumber(String n) {
        if (n == null || n.isEmpty()) return "Numéro masqué";
        if (n.matches("^\\+33\\d{9}$")) return ("0" + n.substring(3)).replaceAll("(\\d{2})(?=\\d)", "$1 ");
        return n;
    }

    @Override
    public void onDestroy() {
        AppLog.i("Service d'appels arrêté");
        AppLog.flush();
        stopped = true;
        handler.removeCallbacksAndMessages(null);
        WebSocket old = socket;
        socket = null; // les callbacks de cette connexion seront ignorés (pas de notification fantôme)
        if (old != null) old.close(1000, "stop");
        try { getSystemService(ConnectivityManager.class).unregisterNetworkCallback(networkCallback); } catch (Exception ignored) {}
        CallNotifications.cancelIncoming(this);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
