package io.github.quentinpn.openhotline;

import android.content.Context;
import android.content.SharedPreferences;

/** Réglages locaux : adresse du serveur et session du service d'appels. */
final class Prefs {
    private static final String NAME = "openhotline";

    private Prefs() {}

    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences(NAME, Context.MODE_PRIVATE);
    }

    static String server(Context c) { return sp(c).getString("server", null); }
    static void setServer(Context c, String url) { sp(c).edit().putString("server", url).apply(); }

    /** URL de l'API (ex. https://hotline.exemple.fr/api), fournie par l'appli web après connexion. */
    static String apiBase(Context c) { return sp(c).getString("apiBase", null); }
    /** Jeton longue durée (30 jours) du service, renouvelé à chaque ouverture de l'appli. */
    static String token(Context c) { return sp(c).getString("token", null); }
    static int agentId(Context c) { return sp(c).getInt("agentId", -1); }

    static void setSession(Context c, String apiBase, String token, int agentId) {
        sp(c).edit().putString("apiBase", apiBase).putString("token", token).putInt("agentId", agentId).apply();
    }

    static void clearSession(Context c) {
        sp(c).edit().remove("apiBase").remove("token").remove("agentId").apply();
    }

    static boolean asked(Context c, String what) { return sp(c).getBoolean("asked." + what, false); }
    static void setAsked(Context c, String what) { sp(c).edit().putBoolean("asked." + what, true).apply(); }
}
