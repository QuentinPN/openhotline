package io.github.quentinpn.openhotline;

import android.content.Context;
import android.os.Build;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileWriter;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;

/**
 * Journal technique de la partie native (service d'appels, notifications) :
 * logcat + fichier local (files/logs/openhotline.log, 3 fichiers de 1 Mo)
 * + envoi au serveur (journal « applis » consultable dans Réglages > Journaux techniques).
 */
final class AppLog {
    private static final String TAG = "OpenHotline";
    private static final long MAX_FILE = 1_000_000;
    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");
    private static final OkHttpClient http = new OkHttpClient();
    private static final List<JSONObject> queue = new ArrayList<>();
    private static Context app;

    private AppLog() {}

    static void init(Context ctx) {
        if (app == null) app = ctx.getApplicationContext();
    }

    static void i(String msg) { write("info", msg, null); }
    static void w(String msg) { write("warn", msg, null); }
    static void e(String msg, Throwable t) { write("error", msg, t); }
    static void d(String msg) { write("debug", msg, null); }

    private static synchronized void write(String level, String msg, Throwable t) {
        String full = t != null ? msg + " : " + t : msg;
        switch (level) {
            case "error": Log.e(TAG, full, t); break;
            case "warn": Log.w(TAG, full); break;
            case "debug": Log.d(TAG, full); break;
            default: Log.i(TAG, full);
        }
        String now = iso(new Date());
        if (app != null) {
            try {
                File dir = new File(app.getFilesDir(), "logs");
                if (!dir.exists()) dir.mkdirs();
                File f = new File(dir, "openhotline.log");
                if (f.length() > MAX_FILE) {
                    new File(dir, "openhotline.2.log").delete();
                    new File(dir, "openhotline.1.log").renameTo(new File(dir, "openhotline.2.log"));
                    f.renameTo(new File(dir, "openhotline.1.log"));
                }
                try (FileWriter fw = new FileWriter(f, true)) {
                    fw.write(now + " " + level.toUpperCase(Locale.ROOT) + " " + full + "\n");
                }
            } catch (Exception ignored) {
                // pas de journal fichier : logcat suffit
            }
        }
        if ("debug".equals(level)) return;
        try {
            JSONObject e = new JSONObject().put("t", now).put("level", level).put("msg", "[natif] " + full);
            queue.add(e);
            if (queue.size() > 500) queue.remove(0);
        } catch (Exception ignored) {
        }
    }

    /** Envoie les événements en attente au serveur (appelé régulièrement par le service). */
    static void flush() {
        if (app == null) return;
        String api = Prefs.apiBase(app);
        String token = Prefs.token(app);
        List<JSONObject> batch;
        synchronized (AppLog.class) {
            if (api == null || token == null || queue.isEmpty()) return;
            batch = new ArrayList<>(queue);
            queue.clear();
        }
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject()
                        .put("source", "android")
                        .put("device", Build.MANUFACTURER + " " + Build.MODEL + " · Android " + Build.VERSION.RELEASE)
                        .put("entries", new JSONArray(batch));
                Request req = new Request.Builder()
                        .url(api + "/logs/client")
                        .header("Authorization", "Bearer " + token)
                        .post(RequestBody.create(body.toString(), JSON))
                        .build();
                try (okhttp3.Response res = http.newCall(req).execute()) {
                    if (!res.isSuccessful()) throw new IllegalStateException("HTTP " + res.code());
                }
            } catch (Exception ex) {
                synchronized (AppLog.class) {
                    queue.addAll(0, batch.subList(Math.max(0, batch.size() - 200), batch.size()));
                }
            }
        }).start();
    }

    private static String iso(Date d) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(d);
    }
}
