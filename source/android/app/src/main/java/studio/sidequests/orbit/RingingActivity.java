package studio.sidequests.orbit;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * 0.74.0: a call ringing with the phone locked — who's calling, Answer and Decline, over the lock screen. Answer asks
 * to unlock first (Orbit itself never shows over the lock screen), then opens the chat.
 */
public class RingingActivity extends Activity {
    private static final long RING_MS = 60_000;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private String tag;
    private String scope;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        show(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        show(intent);
    }

    private void show(Intent intent) {
        tag = intent.getStringExtra("tag");
        scope = Notify.scope(intent.getStringExtra(Notify.EXTRA_SCOPE));
        String title = intent.getStringExtra("title");

        LinearLayout screen = new LinearLayout(this);
        screen.setOrientation(LinearLayout.VERTICAL);
        screen.setGravity(Gravity.CENTER);
        screen.setBackgroundColor(Color.rgb(11, 12, 15));
        screen.addView(label("Orbit call", 16, Color.rgb(160, 166, 178)));
        screen.addView(label(title == null ? "Someone" : title, 30, Color.WHITE));

        LinearLayout buttons = new LinearLayout(this);
        buttons.setGravity(Gravity.CENTER);
        buttons.setPadding(0, dp(64), 0, 0);
        buttons.addView(button("Decline", Color.rgb(214, 54, 78), this::decline));
        buttons.addView(button("Answer", Color.rgb(31, 170, 107), this::answer));
        screen.addView(buttons);
        setContentView(screen);

        handler.removeCallbacksAndMessages(null);
        handler.postDelayed(this::finish, RING_MS);
    }

    private void decline() {
        Notify.cancel(this, tag);
        finish();
    }

    private void answer() {
        Notify.cancel(this, tag);
        KeyguardManager keyguard = getSystemService(KeyguardManager.class);
        if (keyguard == null || !keyguard.isKeyguardLocked()) {
            openOrbit();
            return;
        }
        keyguard.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
            @Override
            public void onDismissSucceeded() {
                openOrbit();
            }
        });
    }

    private void openOrbit() {
        startActivity(new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(Notify.EXTRA_SCOPE, scope)
                .putExtra(Notify.EXTRA_ANSWERED, tag));
        finish();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    private TextView label(String text, int size, int color) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextColor(color);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, size);
        view.setGravity(Gravity.CENTER);
        view.setPadding(dp(24), dp(6), dp(24), dp(6));
        return view;
    }

    private Button button(String text, int color, Runnable action) {
        Button view = new Button(this);
        view.setText(text);
        view.setTextColor(Color.WHITE);
        view.setAllCaps(false);
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(36));
        view.setBackground(shape);
        LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(dp(132), dp(64));
        size.setMargins(dp(16), 0, dp(16), 0);
        view.setLayoutParams(size);
        view.setOnClickListener(clicked -> action.run());
        return view;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
