package io.github.quentinpn.openhotline;

import android.net.Uri;
import android.os.CancellationSignal;
import android.webkit.JavascriptInterface;

import androidx.credentials.CreateCredentialResponse;
import androidx.credentials.CreatePublicKeyCredentialRequest;
import androidx.credentials.CreatePublicKeyCredentialResponse;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.GetPublicKeyCredentialOption;
import androidx.credentials.PublicKeyCredential;
import androidx.credentials.exceptions.CreateCredentialCancellationException;
import androidx.credentials.exceptions.CreateCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Fonctions appelées par l'appli web (window.OpenHotlineAndroid), cf. client/src/lib/native.ts.
 * Les appels arrivent sur un thread du WebView : tout ce qui touche l'interface repasse par runOnUiThread.
 */
final class WebBridge {
    private final MainActivity activity;

    /** Dialogues Credential Manager en cours : annulés à la destruction de l'Activity. */
    private final java.util.Set<CancellationSignal> pending = java.util.concurrent.ConcurrentHashMap.newKeySet();

    WebBridge(MainActivity activity) {
        this.activity = activity;
    }

    /** Annule les dialogues passkey encore ouverts (appelé par MainActivity.onDestroy). */
    void cancelPending() {
        for (CancellationSignal s : pending) s.cancel();
        pending.clear();
    }

    private CancellationSignal newSignal() {
        CancellationSignal s = new CancellationSignal();
        pending.add(s);
        return s;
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

    // --- Passkeys (repli quand le WebView ne gère pas WebAuthn : client/src/lib/passkey.ts) ---

    /** true si les passkeys passent par ce pont (false : le WebView les gère lui-même). */
    @JavascriptInterface
    public boolean nativePasskeys() {
        return activity.passkeysViaBridge;
    }

    /** Création d'une passkey : le résultat revient par window.__openhotlinePasskeyResult(requestId, ok, json). */
    @JavascriptInterface
    public void passkeyCreate(String requestId, String optionsJson) {
        activity.runOnUiThread(() -> {
            try {
                CredentialManager.create(activity).createCredentialAsync(
                        activity, new CreatePublicKeyCredentialRequest(optionsJson), newSignal(),
                        activity.getMainExecutor(),
                        new CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException>() {
                            @Override public void onResult(CreateCredentialResponse r) {
                                passkeyResult(requestId, true, ((CreatePublicKeyCredentialResponse) r).getRegistrationResponseJson());
                            }
                            @Override public void onError(CreateCredentialException e) {
                                passkeyError(requestId, e instanceof CreateCredentialCancellationException, e);
                            }
                        });
            } catch (RuntimeException e) {
                passkeyError(requestId, false, e);
            }
        });
    }

    /** Connexion par passkey : même principe que passkeyCreate. */
    @JavascriptInterface
    public void passkeyGet(String requestId, String optionsJson) {
        activity.runOnUiThread(() -> {
            try {
                GetCredentialRequest req = new GetCredentialRequest.Builder()
                        .addCredentialOption(new GetPublicKeyCredentialOption(optionsJson)).build();
                CredentialManager.create(activity).getCredentialAsync(
                        activity, req, newSignal(), activity.getMainExecutor(),
                        new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                            @Override public void onResult(GetCredentialResponse r) {
                                Credential c = r.getCredential();
                                if (c instanceof PublicKeyCredential) {
                                    passkeyResult(requestId, true, ((PublicKeyCredential) c).getAuthenticationResponseJson());
                                } else {
                                    passkeyResult(requestId, false, errorJson("NotSupportedError", "Type d'identifiant non pris en charge"));
                                }
                            }
                            @Override public void onError(GetCredentialException e) {
                                passkeyError(requestId, e instanceof GetCredentialCancellationException, e);
                            }
                        });
            } catch (RuntimeException e) {
                passkeyError(requestId, false, e);
            }
        });
    }

    /** Erreur renvoyée au JS : l'annulation par l'utilisateur devient NotAllowedError (comme dans un navigateur). */
    private void passkeyError(String requestId, boolean cancelled, Exception e) {
        String msg = e.getMessage() == null ? "Échec de la passkey" : e.getMessage();
        passkeyResult(requestId, false, errorJson(cancelled ? "NotAllowedError" : "UnknownError", msg));
    }

    private static String errorJson(String name, String message) {
        try {
            return new JSONObject().put("name", name).put("message", message).toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    /** Appelle window.__openhotlinePasskeyResult(requestId, ok, "<json>") sur le thread UI ; JSONObject.quote échappe les chaînes. */
    private void passkeyResult(String requestId, boolean ok, String json) {
        String js = "window.__openhotlinePasskeyResult&&window.__openhotlinePasskeyResult("
                + JSONObject.quote(requestId) + "," + ok + "," + JSONObject.quote(json) + ")";
        activity.runOnUiThread(() -> activity.evalJs(js));
    }
}
