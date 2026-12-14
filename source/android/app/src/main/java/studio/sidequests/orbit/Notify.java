package studio.sidequests.orbit;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import java.util.Arrays;
import java.util.regex.Pattern;
import org.json.JSONObject;

/** 0.74.0: Orbit's notifications on the phone — messages, a ringing call, and the call in progress. */
final class Notify {
    static final String MESSAGES = "messages";
    static final String RINGING = "ringing";
    static final String CALL = "call";
    /** The call in progress (CallService); everything else is told apart by its tag. */
    static final int CALL_ID = 1;
    static final int TAGGED_ID = 2;
    static final String EXTRA_SCOPE = "scope";
    static final String EXTRA_ANSWERED = "answered";
    private static final Pattern SCOPE = Pattern.compile("^(channel|conversation):[A-Za-z0-9_-]{1,64}$");
    private static final long RING_MS = 60_000;

    private Notify() {}

    static void channels(Context context) {
        NotificationChannel messages =
                new NotificationChannel(MESSAGES, "Messages", NotificationManager.IMPORTANCE_HIGH);
        NotificationChannel ringing =
                new NotificationChannel(RINGING, "Incoming calls", NotificationManager.IMPORTANCE_HIGH);
        ringing.setSound(
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build());
        ringing.enableVibration(true);
        ringing.setVibrationPattern(new long[] {0, 1000, 1000});
        NotificationChannel call = new NotificationChannel(CALL, "Call in progress", NotificationManager.IMPORTANCE_LOW);
        context.getSystemService(NotificationManager.class)
                .createNotificationChannels(Arrays.asList(messages, ringing, call));
    }

    /** Opens Orbit (at a chat); `answered`: the ringing notification to take down, and the call to answer. */
    static PendingIntent openApp(Context context, String scope, String answered) {
        Intent intent = new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(EXTRA_SCOPE, scope)
                .putExtra(EXTRA_ANSWERED, answered);
        int code = (scope + "|" + answered).hashCode();
        return PendingIntent.getActivity(
                context, code, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** A push from the server, opened: as public/sw.js showed it in a browser. */
    static void push(Context context, JSONObject message) {
        String title = text(message, "title", 100, "Orbit");
        String body = text(message, "body", 200, "Something new in Orbit");
        String tag = text(message, "tag", 100, "orbit");
        String scope = scope(message.optString("scope"));
        if (message.optBoolean("requireInteraction")) ringing(context, title, body, tag, scope);
        else message(context, title, body, tag, scope, message.optBoolean("renotify"));
    }

    /** One the page asked for (client/desktop.ts), with the tags it would have used in a browser. */
    static void fromPage(Context context, JSONObject message) {
        String title = text(message, "title", 100, "Orbit");
        String body = text(message, "body", 200, "");
        String scope = scope(message.optString("scope"));
        if ("call".equals(message.optString("kind"))) ringing(context, title, body, "orbit-call", scope);
        else
            message(context, title, body, scope == null ? "orbit" : "orbit-chat-" + scope.replace(':', '-'), scope, true);
    }

    static void message(Context context, String title, String body, String tag, String scope, boolean alertAgain) {
        Notification notification = new NotificationCompat.Builder(context, MESSAGES)
                .setSmallIcon(R.drawable.ic_notification_icon)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setOnlyAlertOnce(!alertAgain)
                .setContentIntent(openApp(context, scope, null))
                .build();
        post(context, tag, notification);
    }

    /** A call ringing: the phone's call screen over the lock screen, ringing until answered, declined or a minute. */
    static void ringing(Context context, String title, String body, String tag, String scope) {
        Person caller = new Person.Builder().setName(title).setImportant(true).build();
        PendingIntent answer = openApp(context, scope, tag);
        PendingIntent decline = PendingIntent.getBroadcast(
                context,
                tag.hashCode(),
                new Intent(context, Actions.class).setAction(Actions.DECLINE).putExtra("tag", tag),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent screen = PendingIntent.getActivity(
                context,
                tag.hashCode(),
                new Intent(context, RingingActivity.class)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_USER_ACTION)
                        .putExtra("title", title)
                        .putExtra("tag", tag)
                        .putExtra(EXTRA_SCOPE, scope),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification notification = new NotificationCompat.Builder(context, RINGING)
                .setSmallIcon(R.drawable.ic_notification_icon)
                .setContentTitle(title)
                .setContentText(body)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setOngoing(true)
                .setTimeoutAfter(RING_MS)
                .setContentIntent(screen)
                .setFullScreenIntent(screen, true)
                .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer))
                .build();
        notification.flags |= Notification.FLAG_INSISTENT; // the ringtone repeats until it's taken down
        post(context, tag, notification);
    }

    static void cancel(Context context, String tag) {
        if (tag != null && !tag.isEmpty()) NotificationManagerCompat.from(context).cancel(tag, TAGGED_ID);
    }

    /** Orbit was opened from a ringing call's Answer: it stops ringing. */
    static void answered(Context context, Intent intent) {
        cancel(context, intent.getStringExtra(EXTRA_ANSWERED));
    }

    static boolean allowed(Context context) {
        return Build.VERSION.SDK_INT < 33
                || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        == PackageManager.PERMISSION_GRANTED;
    }

    private static void post(Context context, String tag, Notification notification) {
        if (allowed(context)) NotificationManagerCompat.from(context).notify(tag, TAGGED_ID, notification);
    }

    /** A chat a tap may open ("conversation:<id>"), or null. */
    static String scope(String value) {
        return value != null && SCOPE.matcher(value).matches() ? value : null;
    }

    private static String text(JSONObject message, String key, int length, String fallback) {
        String value = message.optString(key, "");
        if (value.isEmpty()) return fallback;
        return value.length() > length ? value.substring(0, length) : value;
    }
}
