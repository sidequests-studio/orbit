package studio.sidequests.orbit;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;
import android.util.Log;
import androidx.annotation.NonNull;
import com.google.firebase.messaging.FirebaseMessaging;
import com.google.firebase.messaging.RemoteMessage;
import com.google.firebase.messaging.FirebaseMessagingService;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.SecureRandom;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.function.Consumer;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * 0.74.0 (feedback: "Yes, use Firebase"): notifications with Orbit closed. The phone hands the page an address
 * "fcm:<token>" with its own keys, like a browser's push subscription (client/push.ts); the server seals each push
 * for those keys and sends it through Firebase (server/fcm.ts); this opens and shows it.
 */
public class PushService extends FirebaseMessagingService {
    private static final String TAG = "OrbitPush";
    private static final String PREFS = "push";
    private static final int B64 = Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING;

    @Override
    public void onNewToken(@NonNull String token) {
        // The page registers the new address the next time it checks (or now, if it's open).
        MainActivity.toPage("push-changed");
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        String sealed = message.getData().get("p");
        if (sealed == null) return;
        try {
            byte[] opened = WebPushCrypto.open(keys(this), auth(this), Base64.decode(sealed, B64));
            JSONObject push = new JSONObject(new String(opened, StandardCharsets.UTF_8));
            // Orbit open in front shows its own (as public/sw.js did in a browser).
            if (MainActivity.inFront) return;
            Notify.push(this, push);
        } catch (GeneralSecurityException | JSONException | IllegalArgumentException error) {
            Log.w(TAG, "A push could not be opened", error);
        }
    }

    /** {type: "push", subscription: {endpoint, keys} | null} for the page. Null without Firebase in this build. */
    static void subscription(Context context, Consumer<JSONObject> done) {
        FirebaseMessaging messaging;
        try {
            messaging = FirebaseMessaging.getInstance();
        } catch (IllegalStateException notSetUp) {
            done.accept(reply(null));
            return;
        }
        messaging.getToken().addOnCompleteListener(task -> {
            JSONObject subscription = null;
            if (task.isSuccessful() && task.getResult() != null) {
                try {
                    subscription = new JSONObject()
                            .put("endpoint", "fcm:" + task.getResult())
                            .put("keys", new JSONObject()
                                    .put("p256dh", encode(WebPushCrypto.point((ECPublicKey) keys(context).getPublic())))
                                    .put("auth", encode(auth(context))));
                } catch (JSONException | GeneralSecurityException error) {
                    Log.w(TAG, "No push address", error);
                }
            } else {
                Log.w(TAG, "No Firebase token", task.getException());
            }
            done.accept(reply(subscription));
        });
    }

    private static JSONObject reply(JSONObject subscription) {
        try {
            return new JSONObject().put("type", "push").put("subscription", subscription == null ? JSONObject.NULL : subscription);
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    /** This phone's push key pair (P-256), made once and kept in the app's private storage. */
    private static synchronized KeyPair keys(Context context) throws GeneralSecurityException {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String privateKey = prefs.getString("private", null);
        String publicKey = prefs.getString("public", null);
        KeyFactory factory = KeyFactory.getInstance("EC");
        if (privateKey != null && publicKey != null) {
            return new KeyPair(
                    factory.generatePublic(new X509EncodedKeySpec(Base64.decode(publicKey, Base64.NO_WRAP))),
                    factory.generatePrivate(new PKCS8EncodedKeySpec(Base64.decode(privateKey, Base64.NO_WRAP))));
        }
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        KeyPair made = generator.generateKeyPair();
        prefs.edit()
                .putString("private", Base64.encodeToString(made.getPrivate().getEncoded(), Base64.NO_WRAP))
                .putString("public", Base64.encodeToString(made.getPublic().getEncoded(), Base64.NO_WRAP))
                .apply();
        return made;
    }

    private static synchronized byte[] auth(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String kept = prefs.getString("auth", null);
        if (kept != null) return Base64.decode(kept, Base64.NO_WRAP);
        byte[] made = new byte[16];
        new SecureRandom().nextBytes(made);
        prefs.edit().putString("auth", Base64.encodeToString(made, Base64.NO_WRAP)).apply();
        return made;
    }

    private static String encode(byte[] bytes) {
        return Base64.encodeToString(bytes, B64);
    }
}
