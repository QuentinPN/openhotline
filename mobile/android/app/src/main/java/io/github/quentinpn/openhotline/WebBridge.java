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

    /**
     * Page de configuration : enregistre l'adresse du serveur. Renvoie un message d'erreur ou "".
     * Même règle que le bureau (desktop/src-tauri/src/lib.rs, normalize_server) : schéma sans casse,
     * https exigé sauf http pour localhost / 127.0.0.1, adresse enregistrée normalisée.
     */
    @JavascriptInterface
    public String setServer(String input) {
        String raw = input == null ? "" : input.trim();
        if (raw.isEmpty()) return "Indiquez l'adresse du serveur";
        if (!raw.contains("://")) raw = "https://" + raw;
        Uri url = Uri.parse(raw);
        if (url.getHost() == null || url.getHost().isEmpty()) return "Adresse invalide";
        boolean local = "localhost".equals(url.getHost()) || "127.0.0.1".equals(url.getHost());
        if (!"https".equalsIgnoreCase(url.getScheme()) && !local) return "L'adresse doit commencer par https://";
        Prefs.setServer(activity, url.normalizeScheme().toString());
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
        String c = activity.pendingClaim.getAndSet(null); // atomique : le thread UI peut écrire en même temps
        return c == null ? "" : c;
    }

    /** Plus d'appel en cours : l'appli ne s'affiche plus par-dessus l'écran verrouillé. */
    @JavascriptInterface
    public void onCallEnded() {
        activity.runOnUiThread(() -> activity.showOverLockScreen(false));
    }

    @JavascriptInterface
    public void changeServer() {
        onLogout(); // sinon le service resterait connecté à l'ancien serveur avec l'ancien jeton
        Prefs.setServer(activity, null);
        activity.runOnUiThread(activity::loadApp);
    }
}
