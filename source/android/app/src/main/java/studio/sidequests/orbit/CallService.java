package studio.sidequests.orbit;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

/**
 * 0.74.0 (feedback: "make calls work with phone screen locked … i can see it on the notification bar"): while you're
 * in a call, a foreground service keeps Orbit running with the screen off and shows the call in the notification bar,
 * with Mute and Hang up. The page tells it when a call starts, changes and ends (client/androidApp.ts).
 */
public class CallService extends Service {
    static final String MUTE = "studio.sidequests.orbit.MUTE";
    static final String HANG_UP = "studio.sidequests.orbit.HANG_UP";
    static final String STOP_SHARING = "studio.sidequests.orbit.STOP_SHARING";
    private static final long LONGEST_CALL_MS = 12 * 60 * 60 * 1000L;
    private static CallService running;

    private String title = "Call";
    private boolean muted;
    private long since;
    private boolean foreground;
    private PowerManager.WakeLock cpu;
    private WifiManager.WifiLock wifi;
    private ScreenCapture screen;
    private final Handler main = new Handler(Looper.getMainLooper());

    /** The page is in a call (or it changed): show it, starting the service the first time. */
    static void show(Context context, String title, boolean muted) {
        if (running != null) {
            running.update(title, muted);
            return;
        }
        Intent intent = new Intent(context, CallService.class).putExtra("title", title).putExtra("muted", muted);
        try {
            ContextCompat.startForegroundService(context, intent);
        } catch (RuntimeException refused) {
            // Android said no (started from the background, or no microphone permission yet): the call goes on, only
            // without staying alive once the screen locks.
        }
    }

    static void stop(Context context) {
        if (running != null) context.stopService(new Intent(context, CallService.class));
    }

    /**
     * 0.75.0: the person allowed sharing their screen (Android's own question, asked by MainActivity). Android wants the
     * capture inside a foreground service of its kind: this call's service takes that kind on too. False: not shared.
     */
    static boolean startScreen(Context context, String id, int result, Intent consent, int longestSide, int fps) {
        CallService service = running;
        return service != null && service.foreground && service.beginScreen(id, result, consent, longestSide, fps);
    }

    static void stopScreen() {
        if (running != null && running.screen != null) running.screen.stop();
    }

    private boolean beginScreen(String id, int result, Intent consent, int longestSide, int fps) {
        if (screen != null) screen.stop();
        try {
            ServiceCompat.startForeground(
                    this,
                    Notify.CALL_ID,
                    notification(),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            MediaProjection projection =
                    getSystemService(MediaProjectionManager.class).getMediaProjection(result, consent);
            if (projection == null) {
                screenEnded(null, id); // back to a call only
                return false;
            }
            ScreenCapture[] made = new ScreenCapture[1];
            made[0] = new ScreenCapture(
                    this,
                    projection,
                    longestSide,
                    fps,
                    MainActivity::toPageBytes,
                    () -> main.post(() -> screenEnded(made[0], id)));
            screen = made[0];
            screen.start();
        } catch (RuntimeException refused) {
            if (screen != null) screen.stop();
            else screenEnded(null, id);
            return false;
        }
        getSystemService(NotificationManager.class).notify(Notify.CALL_ID, notification());
        return true;
    }

    /** The share ended (stopped in Orbit, from the notification or by Android): the page stops showing it. */
    private void screenEnded(ScreenCapture which, String id) {
        if (which != null && which != screen) return; // an earlier share, ending after a newer one began
        screen = null;
        MainActivity.toPage("screen-ended", "id", id);
        if (running != this) return;
        try {
            // Back to a call only. Android may refuse from the background: then it stays, harmlessly, until the call ends.
            ServiceCompat.startForeground(
                    this, Notify.CALL_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
        } catch (RuntimeException refused) {
            getSystemService(NotificationManager.class).notify(Notify.CALL_ID, notification());
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
        since = System.currentTimeMillis();
        PowerManager power = getSystemService(PowerManager.class);
        cpu = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "orbit:call");
        cpu.setReferenceCounted(false);
        cpu.acquire(LONGEST_CALL_MS);
        WifiManager wifiManager = getApplicationContext().getSystemService(WifiManager.class);
        if (wifiManager != null) {
            int mode = Build.VERSION.SDK_INT >= 29
                    ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                    : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
            wifi = wifiManager.createWifiLock(mode, "orbit:call");
            wifi.setReferenceCounted(false);
            wifi.acquire();
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (MUTE.equals(action)) {
            MainActivity.toPage("mute");
        } else if (STOP_SHARING.equals(action)) {
            stopScreen();
        } else if (HANG_UP.equals(action)) {
            // Without the page there's no call left to hang up.
            if (!MainActivity.toPage("hangup")) stopSelf();
        } else if (intent != null) {
            String given = intent.getStringExtra("title");
            title = given == null || given.isEmpty() ? "Call" : given;
            muted = intent.getBooleanExtra("muted", false);
        }
        if (!foreground) {
            try {
                ServiceCompat.startForeground(
                        this, Notify.CALL_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
                foreground = true;
            } catch (RuntimeException refused) {
                stopSelf();
            }
        }
        return START_NOT_STICKY;
    }

    private void update(String title, boolean muted) {
        this.title = title == null || title.isEmpty() ? "Call" : title;
        this.muted = muted;
        if (foreground) getSystemService(NotificationManager.class).notify(Notify.CALL_ID, notification());
    }

    private Notification notification() {
        Person who = new Person.Builder().setName(title).setImportant(true).build();
        return new NotificationCompat.Builder(this, Notify.CALL)
                .setSmallIcon(R.drawable.ic_notification_icon)
                .setContentTitle(title)
                .setContentText(
                        screen != null
                                ? "Orbit call · sharing your screen"
                                : muted ? "Orbit call · your microphone is off" : "Orbit call")
                .setContentIntent(Notify.openApp(this, null, null))
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(true)
                .setWhen(since)
                .setUsesChronometer(true)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .setStyle(NotificationCompat.CallStyle.forOngoingCall(who, action(HANG_UP)))
                .addAction(new NotificationCompat.Action(0, muted ? "Unmute" : "Mute", action(MUTE)))
                .addAction(screen == null ? null : new NotificationCompat.Action(0, "Stop sharing", action(STOP_SHARING)))
                .build();
    }

    private PendingIntent action(String name) {
        return PendingIntent.getService(
                this,
                name.hashCode(),
                new Intent(this, CallService.class).setAction(name),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    @Override
    public void onDestroy() {
        if (screen != null) screen.stop();
        running = null;
        if (cpu != null && cpu.isHeld()) cpu.release();
        if (wifi != null && wifi.isHeld()) wifi.release();
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        MainActivity.callEnded();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
