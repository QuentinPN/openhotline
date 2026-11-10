package io.github.quentinpn.openhotline;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

/** Affiche l'appli web de la hotline et fait le lien avec le service d'appels. */
public class MainActivity extends Activity {
    static final String ACTION_ANSWER = "io.github.quentinpn.openhotline.ANSWER";
    static final String EXTRA_CLAIM = "claim";
    private static final int REQ_PERMS = 1;

    /** Vrai quand l'appli est à l'écran : c'est alors la page web qui sonne, pas la notification. */
    static volatile boolean inForeground;

    private WebView web;
    private WebBridge bridge;
    /** Passkeys : true = pont natif (CredentialManager) car le WebView ne gère pas WebAuthn lui-même */
    boolean passkeysViaBridge;
    private PermissionRequest pendingMicRequest;
    /** Appel à prendre (linkedid), après "Décrocher" dans la notification. Lu par l'appli web. */
    final AtomicReference<String> pendingClaim = new AtomicReference<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        AppLog.init(this);
        AppLog.i("Appli ouverte");
        CallNotifications.createChannels(this);

        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUserAgentString(s.getUserAgentString() + " OpenHotlineAndroid/0.2");
        // Passkeys : WebAuthn natif du WebView si possible, sinon repli par le pont (WebBridge.passkeyCreate / passkeyGet)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
            WebSettingsCompat.setWebAuthenticationSupport(s, WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP);
        } else {
            passkeysViaBridge = true;
        }
        bridge = new WebBridge(this);
        web.addJavascriptInterface(bridge, "OpenHotlineAndroid");

        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    } else {
                        if (pendingMicRequest != null) pendingMicRequest.deny(); // ne pas laisser la précédente sans réponse
                        pendingMicRequest = request;
                        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_PERMS);
                    }
                });
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                // Liens vers d'autres sites : navigateur du téléphone
                String server = Prefs.server(MainActivity.this);
                Uri url = req.getUrl();
                if (server != null && url.getHost() != null && url.getHost().equals(Uri.parse(server).getHost())) return false;
                if ("file".equals(url.getScheme()) && url.toString().startsWith("file:///android_asset/")) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (ActivityNotFoundException e) {
                    AppLog.w("Lien non ouvrable : " + url);
                }
                return true;
            }
        });

        handleIntent(getIntent());
        askBasicPermissions();
        loadApp();
    }

    /** Exécute du JavaScript dans la page (thread UI uniquement). */
    void evalJs(String js) {
        web.evaluateJavascript(js, null);
    }

    void loadApp() {
        String server = Prefs.server(this);
        web.loadUrl(server != null ? server : "file:///android_asset/setup.html");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleIntent(intent);
        // L'appli tournait déjà : on la prévient qu'un appel est à prendre
        if (pendingClaim.get() != null) web.evaluateJavascript("window.dispatchEvent(new Event('openhotline-claim'))", null);
    }

    private void handleIntent(Intent intent) {
        if (intent != null && ACTION_ANSWER.equals(intent.getAction())) {
            String claim = intent.getStringExtra(EXTRA_CLAIM);
            pendingClaim.set(claim);
            AppLog.i("Décrocher depuis la notification : appel " + claim);
            CallNotifications.cancelIncoming(this);
            // Décroché depuis l'écran verrouillé : on s'affiche par-dessus jusqu'à la fin de l'appel (WebBridge.onCallEnded)
            showOverLockScreen(true);
        }
    }

    void showOverLockScreen(boolean show) {
        setShowWhenLocked(show);
        setTurnScreenOn(show);
    }

    private void askBasicPermissions() {
        List<String> perms = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            perms.add(Manifest.permission.RECORD_AUDIO);
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            perms.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (!perms.isEmpty()) requestPermissions(perms.toArray(new String[0]), REQ_PERMS);
    }

    /**
     * Réglages indispensables pour sonner téléphone verrouillé, demandés une fois chacun
     * après la première connexion : économie de batterie, puis notifications plein écran.
     */
    void askBackgroundPermissions() {
        PowerManager pm = getSystemService(PowerManager.class);
        AppLog.i("Batterie non restreinte : " + pm.isIgnoringBatteryOptimizations(getPackageName())
                + (Build.VERSION.SDK_INT >= 34 ? ", plein écran autorisé : " + getSystemService(NotificationManager.class).canUseFullScreenIntent() : ""));
        if (!pm.isIgnoringBatteryOptimizations(getPackageName()) && !Prefs.asked(this, "battery")) {
            Prefs.setAsked(this, "battery");
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
            return;
        }
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 34 && !nm.canUseFullScreenIntent() && !Prefs.asked(this, "fullscreen")) {
            Prefs.setAsked(this, "fullscreen");
            startActivity(new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:" + getPackageName())));
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        if (pendingMicRequest != null) {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                pendingMicRequest.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else {
                pendingMicRequest.deny();
            }
            pendingMicRequest = null;
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        inForeground = true;
        CallNotifications.cancelIncoming(this);
    }

    @Override
    protected void onStop() {
        // onStop (et non onPause) : un dialogue ou le multi-fenêtre met en pause sans cacher l'appli
        inForeground = false;
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        if (bridge != null) bridge.cancelPending();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else moveTaskToBack(true); // ne ferme pas l'appli : elle reste prête
    }
}
