package io.github.quentinpn.openhotline;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.lang.ref.WeakReference;

/** Écran d'appel entrant plein écran, affiché par-dessus l'écran verrouillé. */
public class IncomingCallActivity extends Activity {
    static final String EXTRA_CALLER = "caller";
    static final String EXTRA_DETAIL = "detail";

    private static WeakReference<IncomingCallActivity> current = new WeakReference<>(null);

    static void closeIfOpen() {
        IncomingCallActivity a = current.get();
        if (a != null) a.runOnUiThread(a::finish);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        current = new WeakReference<>(this);
        bind(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        bind(intent); // nouvel appel : on réaffiche l'appelant et on vise le bon appel
    }

    /** Construit l'écran pour l'appel décrit par l'intent. */
    private void bind(Intent intent) {
        final String linkedId = intent.getStringExtra(MainActivity.EXTRA_CLAIM);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setBackgroundColor(Color.parseColor("#0F6E6E"));
        int pad = dp(32);
        root.setPadding(pad, dp(96), pad, dp(64));

        root.addView(text("Appel hotline", 16, 0xCCFFFFFF));
        root.addView(text(intent.getStringExtra(EXTRA_CALLER), 32, Color.WHITE));
        root.addView(text(intent.getStringExtra(EXTRA_DETAIL), 16, 0xCCFFFFFF));

        LinearLayout.LayoutParams spacer = new LinearLayout.LayoutParams(1, 0, 1f);
        root.addView(new TextView(this), spacer);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setGravity(Gravity.CENTER);
        buttons.addView(roundButton("Refuser", "#C8372D", v -> {
            CallNotifications.cancelIncoming(this);
            finish();
        }));
        TextView gap = new TextView(this);
        buttons.addView(gap, new LinearLayout.LayoutParams(dp(64), 1));
        buttons.addView(roundButton("Décrocher", "#16865A", v -> {
            startActivity(new Intent(this, MainActivity.class)
                    .setAction(MainActivity.ACTION_ANSWER)
                    .putExtra(MainActivity.EXTRA_CLAIM, linkedId)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
            finish();
        }));
        root.addView(buttons);
        setContentView(root);
    }

    @Override
    protected void onDestroy() {
        if (current.get() == this) current = new WeakReference<>(null);
        super.onDestroy();
    }

    private TextView text(String value, int sp, int color) {
        TextView t = new TextView(this);
        t.setText(value == null ? "" : value);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, dp(6), 0, dp(6));
        return t;
    }

    private Button roundButton(String label, String color, android.view.View.OnClickListener onClick) {
        Button b = new Button(this);
        b.setText(label);
        b.setTextColor(Color.WHITE);
        b.setAllCaps(false);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(Color.parseColor(color));
        b.setBackground(bg);
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(110), dp(110)));
        b.setContentDescription(label);
        b.setOnClickListener(onClick);
        return b;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
