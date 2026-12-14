package studio.sidequests.orbit;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.text.InputType;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * 0.74.0: Orbit's one screen — the online server in a WebView (the interface still comes with the server), plus what
 * a browser did for it: microphone and camera permission, picking and saving files, links that leave Orbit, Back.
 * The page and the app talk through "OrbitAndroid", open to the server's own address only (client/androidApp.ts).
 */
public class MainActivity extends Activity {
    private static final int PICK_FILES = 1;
    private static final int SAVE_FILE = 2;
    private static final int MEDIA = 3;
    private static final int NOTIFICATIONS = 4;
    private static final int SCREEN = 5;
    private static final int BACKGROUND = 0xFF0B0C0F;
    private static final String ASKED_NOTIFICATIONS = "askedNotifications";

    /** The open screen, for the call service and pushes (null when there's none). */
    private static MainActivity current;
    /** Orbit is on screen: pushes are left to the page, as a browser tab in front did. */
    static volatile boolean inFront;

    /** 1.0.0: the Orbit server picked in the app ("Change server…"), kept over the one the app was built with. */
    private static final String SERVER = "server";

    /** The Orbit server this app opens; null until one is picked (an app built for no particular server). */
    private Uri origin;
    private WebView web;
    private JavaScriptReplyProxy page;
    private ValueCallback<Uri[]> picking;
    private PermissionRequest asking;
    private byte[] saving;
    private boolean inCall;
    private AudioRoutes routes;
    private int screenSide;
    private int screenFps;
    private String screenId;
    private boolean started;
    /** The chat whose ringing call Answer was tapped for, sent to the page when it's ready (0.81.1). */
    private String pendingAnswer;
    /** The cookies of the account in use (0.77.0: each account has its own, Accounts.java). */
    private CookieManager cookies;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        current = this;
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(BACKGROUND);
        web = new WebView(this);
        // 0.77.0: the account in use has its own profile (set before the WebView does anything else).
        int slot = Accounts.active(this);
        if (slot != 0) WebViewCompat.setProfile(web, Accounts.profile(slot));
        cookies = Accounts.supported() ? WebViewCompat.getProfile(web).getCookieManager() : CookieManager.getInstance();
        web.setBackgroundColor(BACKGROUND);
        root.addView(web);
        setContentView(root);
        // Edge to edge: the page keeps clear of the status bar, the navigation bar and the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout()
                    | WindowInsetsCompat.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setUserAgentString(settings.getUserAgentString() + " OrbitAndroid/" + BuildConfig.VERSION_NAME);
        cookies.setAcceptCookie(true);
        // A call keeps the page at full priority while the screen is off.
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        origin = server();
        if (origin != null && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                    web, "OrbitAndroid", Collections.singleton(originText()), this::onPageMessage);
        }
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener((url, agent, disposition, mime, length) -> download(url, disposition, mime));

        routes = new AudioRoutes(this, this::send);
        Notify.channels(this);
        if (state == null) askForNotifications();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher()
                    .registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        if (origin == null) askForServer(null);
        else open(getIntent(), true);
    }

    /** The server picked in the app, else the one it was built with (none: the person picks one). */
    private Uri server() {
        String picked = getSharedPreferences("app", MODE_PRIVATE).getString(SERVER, null);
        if (picked != null) return Uri.parse(picked);
        return BuildConfig.ORIGIN.isEmpty() ? null : Uri.parse(BuildConfig.ORIGIN);
    }

    /**
     * 1.0.0: which Orbit server to join — on the first start of an app built for no particular server, and from
     * "Change server…" on the sign-in screen. The page then asks to sign in or create an account, as in the PC app.
     */
    private void askForServer(String problem) {
        EditText field = new EditText(this);
        field.setSingleLine(true);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        field.setHint("chat.example.com");
        if (origin != null) field.setText(originText());
        int padding = Math.round(20 * getResources().getDisplayMetrics().density);
        FrameLayout box = new FrameLayout(this);
        box.setPadding(padding, padding / 2, padding, 0);
        box.addView(field);
        AlertDialog.Builder dialog = new AlertDialog.Builder(this)
                .setTitle("Your Orbit server")
                .setMessage(problem != null
                        ? problem
                        : "The address of the Orbit server you want to join. Next, you sign in or create an account.")
                .setView(box)
                .setCancelable(origin != null)
                .setPositiveButton("Connect", (shown, which) -> {
                    Uri chosen = typedServer(field.getText().toString());
                    if (chosen == null) {
                        askForServer("That isn't a server address. Type it like chat.example.com or "
                                + "https://chat.example.com.");
                    } else useServer(chosen);
                });
        if (origin != null) dialog.setNegativeButton("Cancel", null);
        dialog.show();
    }

    /** What someone typed ("chat.example.com" means https://chat.example.com) as a server address, or null. */
    static Uri typedServer(String text) {
        String value = text == null ? "" : text.trim();
        if (value.isEmpty()) return null;
        if (!value.contains("://")) value = "https://" + value;
        Uri typed = Uri.parse(value);
        String host = typed.getHost();
        if (host == null || host.isEmpty() || !"https".equalsIgnoreCase(typed.getScheme())) return null;
        return Uri.parse("https://" + host.toLowerCase() + (typed.getPort() > 0 ? ":" + typed.getPort() : ""));
    }

    /** Opens the chosen server from the start (the page, its bridge and its account list all belong to one server). */
    private void useServer(Uri chosen) {
        getSharedPreferences("app", MODE_PRIVATE).edit().putString(SERVER, chosen.toString()).apply();
        if (origin != null && chosen.toString().equals(originText())) return;
        if (origin != null) Accounts.use(this, 0); // the other server's accounts stay listed under its address
        recreate();
    }

    /**
     * 0.74.1 (feedback: "for people who don't have notifications enabled ask for permission to send notifications when
     * they open the app"): Android's own question while it still asks (it stops after two "Don't allow"s), then a
     * way to its notification settings for Orbit.
     */
    private void askForNotifications() {
        if (NotificationManagerCompat.from(this).areNotificationsEnabled()) return;
        SharedPreferences prefs = getSharedPreferences("app", MODE_PRIVATE);
        if (Build.VERSION.SDK_INT >= 33
                && !Notify.allowed(this)
                && (!prefs.getBoolean(ASKED_NOTIFICATIONS, false)
                        || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))) {
            prefs.edit().putBoolean(ASKED_NOTIFICATIONS, true).apply();
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATIONS);
            return;
        }
        new AlertDialog.Builder(this)
                .setTitle("Turn on notifications?")
                .setMessage("Orbit uses them to tell you about messages and calls, also when it's closed.")
                .setPositiveButton("Open settings", (dialog, which) -> openNotificationSettings())
                .setNegativeButton("Not now", null)
                .show();
    }

    private void openNotificationSettings() {
        try {
            startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
        } catch (ActivityNotFoundException none) {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (origin != null) open(intent, false); // with no server yet, the picker is already showing
    }

    /** At start: Orbit, an invite link, or the chat a notification is about. Later: the same, into the open page. */
    private void open(Intent intent, boolean first) {
        Notify.answered(this, intent);
        Uri link = intent.getData();
        String scope = Notify.scope(intent.getStringExtra(Notify.EXTRA_SCOPE));
        // Answer on a ringing call: the page answers it once it's open (0.74.1 — it used to only open the chat).
        boolean answer = intent.getStringExtra(Notify.EXTRA_ANSWERED) != null;
        String url = null;
        pendingAnswer = null;
        if (link != null && sameOrigin(link)) url = link.toString();
        else if (scope != null && page != null && !first) sendOpen(scope, answer);
        else if (scope != null) {
            // 0.81.1 (security): Answer goes over the bridge once the page says "ready", never in the address — any
            // link could carry an address, so the page answers only what this app tells it.
            url = originText() + "/?open=" + Uri.encode(scope);
            if (answer) pendingAnswer = scope;
        } else if (first) url = originText() + "/";
        if (url != null) web.loadUrl(url);
    }

    private void onPageMessage(
            WebView view, WebMessageCompat message, Uri source, boolean mainFrame, JavaScriptReplyProxy reply) {
        if (!mainFrame || message.getData() == null) return;
        page = reply;
        JSONObject data;
        try {
            data = new JSONObject(message.getData());
        } catch (JSONException notJson) {
            return;
        }
        switch (data.optString("type")) {
            case "hello":
                sendVisibility();
                break;
            case "ready": // the page listens (client/workspace/openRequests.ts): the call Answer was tapped for
                if (pendingAnswer != null) sendOpen(pendingAnswer, true);
                pendingAnswer = null;
                break;
            case "call":
                onCall(data.optBoolean("active"), data.optString("title", "Call"), data.optBoolean("muted"));
                break;
            case "push":
                PushService.subscription(this, this::send);
                break;
            case "notify":
                Notify.fromPage(this, data);
                break;
            case "notify-close":
                Notify.cancel(this, data.optString("tag"));
                break;
            case "screen-start":
                askToShareScreen(data.optString("id"), data.optInt("size", 1280), data.optInt("fps", 12));
                break;
            case "screen-stop":
                CallService.stopScreen();
                break;
            case "audio-routes":
                routes.send();
                break;
            case "audio-route":
                routes.choose(data.optString("id"));
                break;
            case "save":
                save(data);
                break;
            case "accounts":
            case "accounts-remember":
            case "accounts-switch":
            case "accounts-forget":
                accounts(data);
                break;
            case "server": // "Change server…" on the sign-in screen (client/AuthScreen.tsx)
                askForServer(null);
                break;
            default:
                break;
        }
    }

    /** 0.77.0: the page's account switcher (client/androidApp.ts) — the list, the account in use, switch, remove. */
    private void accounts(JSONObject data) {
        String type = data.optString("type");
        String id = data.optString("id"); // sent back, so each answer reaches the request that asked
        try {
            if (type.equals("accounts-remember")) {
                Accounts.remember(this, data.optString("name"), data.optString("username"));
            } else if (type.equals("accounts-switch")) {
                boolean add = data.optBoolean("add");
                int slot = add ? Accounts.free(this) : data.optInt("slot", -1);
                String refused = inCall
                        ? "Hang up first, then switch accounts."
                        : !Accounts.supported()
                                ? "This phone can't keep several accounts. Update Android System WebView."
                                : slot < 0 ? "This phone already has ten accounts in Orbit."
                                : !add && !Accounts.known(this, slot) ? "That account isn't on this phone any more."
                                : null;
                if (refused != null) {
                    accountsError(id, refused);
                    send("push-changed", null, null); // the page dropped its notifications for the switch: back on
                    return;
                }
                Accounts.use(this, slot);
                send(Accounts.list(this, originText()).put("id", id)); // the page's request is done
                NotificationManagerCompat.from(this).cancelAll(); // the last account's chats
                setIntent(new Intent(this, MainActivity.class)); // not the link or chat Orbit was opened at
                recreate(); // a new WebView, on that account's profile
                return;
            } else if (type.equals("accounts-forget")) {
                int slot = data.optInt("slot", -1);
                if (slot == Accounts.active(this) || !Accounts.known(this, slot)) {
                    accountsError(id, "Switch to another account first.");
                    return;
                }
                Accounts.forget(this, slot);
            }
            send(Accounts.list(this, originText()).put("id", id));
        } catch (JSONException | RuntimeException failed) {
            accountsError(id, type.equals("accounts-forget")
                    ? "Could not remove it. Try again in a moment."
                    : "Could not switch accounts");
        }
    }

    private void accountsError(String id, String message) {
        try {
            send(new JSONObject().put("type", "accounts-error").put("id", id).put("message", message));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private void onCall(boolean active, String title, boolean muted) {
        inCall = active;
        if (active) {
            CallService.show(this, title, muted);
            routes.start();
        } else {
            CallService.stop(this);
            routes.stop();
        }
    }

    /** The call service ended (hung up here or from the notification): rest the page if Orbit isn't on screen. */
    static void callEnded() {
        MainActivity screen = current;
        if (screen == null) return;
        screen.inCall = false;
        screen.routes.stop();
        if (!screen.started) screen.rest();
    }

    /** Tells the open page something ("mute", "hangup", "push-changed"); false when there's no page to tell. */
    static boolean toPage(String type) {
        return toPage(type, null, null);
    }

    static boolean toPage(String type, String key, String value) {
        MainActivity screen = current;
        if (screen == null || screen.page == null) return false;
        screen.send(type, key, value);
        return true;
    }

    /** 0.75.0: a frame of the shared screen, as a JPEG, to the page (client/androidApp.ts). */
    static void toPageBytes(byte[] jpeg) {
        MainActivity screen = current;
        if (screen == null) return;
        screen.runOnUiThread(() -> {
            if (screen.page != null) screen.page.postMessage(jpeg);
        });
    }

    /** 0.75.0: Share screen in a call — Android asks the person first (the whole screen or one app). */
    private void askToShareScreen(String id, int side, int fps) {
        screenId = id;
        if (!inCall || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) {
            screenAnswer("screen-refused", inCall ? "unsupported" : "no-call");
            return;
        }
        screenSide = Math.max(320, Math.min(side, 1920));
        screenFps = Math.max(1, Math.min(fps, 30));
        try {
            startActivityForResult(
                    getSystemService(MediaProjectionManager.class).createScreenCaptureIntent(), SCREEN);
        } catch (ActivityNotFoundException none) {
            screenAnswer("screen-refused", "unsupported");
        }
    }

    private void screenAnswer(String type, String reason) {
        try {
            JSONObject message = new JSONObject().put("type", type).put("id", screenId);
            if (reason != null) message.put("reason", reason);
            send(message);
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    void send(JSONObject message) {
        runOnUiThread(() -> {
            if (page != null) page.postMessage(message.toString());
        });
    }

    /** {type, key: value} to the page (no key: just {type}). */
    private void send(String type, String key, String value) {
        try {
            JSONObject message = new JSONObject().put("type", type);
            if (key != null) message.put(key, value);
            send(message);
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private void sendOpen(String scope, boolean answer) {
        try {
            send(new JSONObject().put("type", "open").put("scope", scope).put("answer", answer));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private void sendVisibility() {
        send("visibility", "state", started ? "visible" : "hidden");
    }

    @Override
    protected void onStart() {
        super.onStart();
        started = true;
        web.resumeTimers();
        web.onResume();
        sendVisibility();
    }

    @Override
    protected void onResume() {
        super.onResume();
        inFront = true;
    }

    @Override
    protected void onPause() {
        inFront = false;
        cookies.flush();
        super.onPause();
    }

    @Override
    protected void onStop() {
        started = false;
        sendVisibility();
        // In a call the page keeps running (the call service keeps Orbit alive); otherwise it rests like a
        // background tab, and the server sends notifications through Firebase.
        if (!inCall) rest();
        super.onStop();
    }

    private void rest() {
        web.onPause();
        web.pauseTimers();
    }

    @Override
    protected void onDestroy() {
        if (current == this) current = null;
        CallService.stop(this);
        routes.stop();
        web.destroy();
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        back(); // Android 12 and older; newer ones use the callback registered in onCreate
    }

    /** Back goes back in Orbit (it closes the newest thing you opened); at the start, Orbit goes to the background. */
    private void back() {
        if (web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    private boolean sameOrigin(Uri url) {
        return "https".equals(url.getScheme())
                && origin != null
                && origin.getHost() != null
                && origin.getHost().equalsIgnoreCase(url.getHost())
                && origin.getPort() == url.getPort();
    }

    private String originText() {
        return origin.getScheme() + "://" + origin.getAuthority();
    }

    // Microphone and camera: Android's own permission, then the page's request.
    private void media(PermissionRequest request) {
        if (!sameOrigin(request.getOrigin())) {
            request.deny();
            return;
        }
        List<String> missing = new ArrayList<>();
        for (String resource : request.getResources()) {
            String permission = permissionFor(resource);
            if (permission != null && checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED)
                missing.add(permission);
        }
        if (missing.isEmpty()) {
            grantAllowed(request);
            return;
        }
        if (asking != null) asking.deny();
        asking = request;
        requestPermissions(missing.toArray(new String[0]), MEDIA);
    }

    private static String permissionFor(String resource) {
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) return Manifest.permission.RECORD_AUDIO;
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) return Manifest.permission.CAMERA;
        return null;
    }

    private void grantAllowed(PermissionRequest request) {
        List<String> allowed = new ArrayList<>();
        for (String resource : request.getResources()) {
            String permission = permissionFor(resource);
            if (permission != null && checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED)
                allowed.add(resource);
        }
        if (allowed.isEmpty()) request.deny();
        else request.grant(allowed.toArray(new String[0]));
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == MEDIA && asking != null) {
            grantAllowed(asking);
            asking = null;
        }
    }

    // Saving a file the page made (a recovery key, a decrypted attachment): the phone's own "Save as".
    private void save(JSONObject data) {
        byte[] bytes;
        try {
            bytes = Base64.decode(data.optString("data"), Base64.DEFAULT);
        } catch (IllegalArgumentException notBase64) {
            return;
        }
        saving = bytes;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(data.optString("mime", "application/octet-stream"))
                .putExtra(Intent.EXTRA_TITLE, data.optString("name", "orbit-file"));
        try {
            startActivityForResult(intent, SAVE_FILE);
        } catch (ActivityNotFoundException none) {
            saving = null;
        }
    }

    // A file from the server (an attachment link): the phone's downloads, with this sign-in.
    private void download(String url, String disposition, String mime) {
        if (url.startsWith("blob:")) {
            // Made by the page itself: it hands the bytes over ("save" above).
            web.evaluateJavascript("window.orbitAndroidSave?.(" + JSONObject.quote(url) + ", "
                    + JSONObject.quote(URLUtil.guessFileName(url, disposition, mime)) + ")", null);
            return;
        }
        Uri uri = Uri.parse(url);
        if (!sameOrigin(uri)) {
            leave(uri);
            return;
        }
        String name = URLUtil.guessFileName(url, disposition, mime);
        DownloadManager.Request request = new DownloadManager.Request(uri)
                .addRequestHeader("Cookie", cookies.getCookie(url))
                .setMimeType(mime)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        if (Build.VERSION.SDK_INT >= 29) request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
        else request.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name);
        getSystemService(DownloadManager.class).enqueue(request);
    }

    private void leave(Uri url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException none) {
            // Nothing on the phone opens it.
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == PICK_FILES && picking != null) {
            Uri[] files = null;
            if (result == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null) {
                    files = new Uri[clip.getItemCount()];
                    for (int i = 0; i < files.length; i++) files[i] = clip.getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    files = new Uri[] {data.getData()};
                }
            }
            picking.onReceiveValue(files);
            picking = null;
        } else if (code == SCREEN) {
            if (result != RESULT_OK || data == null) screenAnswer("screen-refused", "cancelled");
            else if (CallService.startScreen(this, screenId, result, data, screenSide, screenFps))
                screenAnswer("screen-started", null);
            else screenAnswer("screen-refused", "failed");
        } else if (code == SAVE_FILE) {
            if (result == RESULT_OK && data != null && data.getData() != null && saving != null) {
                try (OutputStream out = getContentResolver().openOutputStream(data.getData())) {
                    if (out != null) out.write(saving);
                } catch (Exception failed) {
                    send("save-failed", "reason", String.valueOf(failed.getMessage()));
                }
            }
            saving = null;
        }
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            // Embedded players (a YouTube link's preview) load as usual; a link that leaves Orbit opens outside it.
            if (!request.isForMainFrame() || sameOrigin(request.getUrl())) return false;
            leave(request.getUrl());
            return true;
        }

        /** 1.0.0: the server didn't answer (a wrong address, or no connection): try again or pick another. */
        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame() || isFinishing() || origin == null) return;
            new AlertDialog.Builder(MainActivity.this)
                    .setTitle("Can't reach the server")
                    .setMessage(origin.getHost() + " didn't answer (" + error.getDescription()
                            + "). Check the address and your connection.")
                    .setPositiveButton("Try again", (shown, which) -> view.reload())
                    .setNegativeButton("Change server", (shown, which) -> askForServer(null))
                    .show();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // Android stopped the page (short of memory): start the screen again instead of closing Orbit.
            recreate();
            return true;
        }
    }

    private class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            runOnUiThread(() -> media(request));
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (asking == request) asking = null;
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (picking != null) picking.onReceiveValue(null);
            picking = callback;
            Intent intent = params.createIntent();
            if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE)
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try {
                startActivityForResult(intent, PICK_FILES);
            } catch (ActivityNotFoundException none) {
                picking = null;
                return false;
            }
            return true;
        }
    }
}
