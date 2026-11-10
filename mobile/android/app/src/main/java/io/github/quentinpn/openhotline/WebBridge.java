package io.github.quentinpn.openhotline;

import android.net.Uri;
import android.webkit.JavascriptInterface;

/**
 * Fonctions appelées par l'appli web (window.OpenHotlineAndroid), cf. client/src/lib/native.ts.
 * Les appels arrivent sur un thread du WebView : tout ce qui touche l'interface repasse par runOnUiThread.
 */
final class WebBridge {
    private final MainActivity activity;

    WebBridge(MainActivity activity) {
        this.activity = activity;
    }

    /** Page de configuration : enregistre l'adresse du serveur. Renvoie un message d'erreur ou "". */
    @JavascriptInterface
    public String setServer(String input) {
        String raw = input == null ? "" : input.trim();
        if (raw.isEmpty()) return "Indiquez l'adresse du serveur";
        if (!raw.contains("://")) raw = "https://" + raw;
        Uri url = Uri.parse(raw);
        if (url.getHost() == null || url.getHost().isEmpty()) return "Adresse invalide";
        if (!"https".equals(url.getScheme())) return "L'adresse doit commencer par https://";
        Prefs.setServer(activity, raw);
        activity.runOnUiThread(activity::loadApp);
        return "";
    }

    /** Après connexion : le service garde le lien avec le serveur pour faire sonner le téléphone. */
    @JavascriptInterface
    public void onSession(String apiBase, String deviceToken, int agentId) {
        Prefs.setSession(activity, apiBase, deviceToken, agentId);
        CallService.start(activity);
        activity.runOnUiThread(activity::askBackgroundPermissions);
    }

    @JavascriptInterface
    public void onLogout() {
        Prefs.clearSession(activity);
        CallService.stop(activity);
    }

    /** Appel à prendre suite à "Décrocher" dans la notification (une seule fois), ou "" . */
    @JavascriptInterface
    public String takeClaim() {
        String c = activity.pendingClaim;
        activity.pendingClaim = null;
        return c == null ? "" : c;
    }

    /** Plus d'appel en cours : l'appli ne s'affiche plus par-dessus l'écran verrouillé. */
    @JavascriptInterface
    public void onCallEnded() {
        activity.runOnUiThread(() -> activity.showOverLockScreen(false));
    }

    @JavascriptInterface
    public void changeServer() {
        Prefs.setServer(activity, null);
        activity.runOnUiThread(activity::loadApp);
    }
}
