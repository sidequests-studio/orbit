package studio.sidequests.orbit;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.webkit.Profile;
import androidx.webkit.ProfileStore;
import androidx.webkit.WebViewFeature;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * 0.77.0 (feedback: "Yes" to Switch account in the phone app): several accounts on the phone, as the PC app has
 * (client/accounts.tsx). Each one has its own WebView profile — its own cookies and storage, encryption keys
 * included — so all of them stay signed in. Slot 0 is the profile Orbit always used, so the account already signed in
 * keeps its place. Needs a WebView with profiles (2023 on); without one the page shows no switcher.
 */
final class Accounts {
    private static final String PREFS = "accounts";
    private static final int SLOTS = 10;

    private Accounts() {}

    static boolean supported() {
        return WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE);
    }

    static int active(Context context) {
        return supported() ? prefs(context).getInt("active", 0) : 0;
    }

    static String profile(int slot) {
        return slot == 0 ? Profile.DEFAULT_PROFILE_NAME : "account-" + slot;
    }

    /** {type: "accounts", accounts: [{url, slot, name, username}], active: {url, slot} | null} for the page. */
    static JSONObject list(Context context, String url) throws JSONException {
        JSONArray accounts = new JSONArray();
        JSONArray kept = kept(context);
        for (int i = 0; i < kept.length(); i++) accounts.put(new JSONObject(kept.getJSONObject(i).toString()).put("url", url));
        Object active = supported() ? new JSONObject().put("url", url).put("slot", active(context)) : JSONObject.NULL;
        return new JSONObject().put("type", "accounts").put("accounts", accounts).put("active", active);
    }

    /** The account signed in on the profile in use, first in the list. */
    static void remember(Context context, String name, String username) throws JSONException {
        if (!supported() || name.isEmpty()) return;
        int slot = active(context);
        JSONArray list = new JSONArray().put(new JSONObject()
                .put("slot", slot)
                .put("name", name.substring(0, Math.min(name.length(), 80)))
                .put("username", username.substring(0, Math.min(username.length(), 40))));
        JSONArray kept = kept(context);
        for (int i = 0; i < kept.length(); i++) if (kept.getJSONObject(i).optInt("slot") != slot) list.put(kept.get(i));
        prefs(context).edit().putString("list", list.toString()).apply();
    }

    static boolean known(Context context, int slot) throws JSONException {
        JSONArray kept = kept(context);
        for (int i = 0; i < kept.length(); i++) if (kept.getJSONObject(i).optInt("slot", -1) == slot) return true;
        return false;
    }

    /** A profile nobody uses, for a new account; -1 when all ten are taken. */
    static int free(Context context) throws JSONException {
        int active = active(context);
        for (int slot = 0; slot < SLOTS; slot++) if (slot != active && !known(context, slot)) return slot;
        return -1;
    }

    static void use(Context context, int slot) {
        prefs(context).edit().putInt("active", slot).commit(); // written before the screen starts again
    }

    /**
     * Takes an account off the phone: its profile's cookies and storage deleted, then out of the list — in that order,
     * so a profile that couldn't be emptied is never handed to a new account still signed in.
     */
    static void forget(Context context, int slot) throws JSONException {
        ProfileStore store = ProfileStore.getInstance();
        if (slot != 0) {
            store.deleteProfile(profile(slot));
        } else {
            // The first profile can't be deleted; it's emptied instead.
            Profile first = store.getOrCreateProfile(Profile.DEFAULT_PROFILE_NAME);
            first.getCookieManager().removeAllCookies(null);
            first.getWebStorage().deleteAllData();
        }
        JSONArray list = new JSONArray();
        JSONArray kept = kept(context);
        for (int i = 0; i < kept.length(); i++) if (kept.getJSONObject(i).optInt("slot") != slot) list.put(kept.get(i));
        prefs(context).edit().putString("list", list.toString()).apply();
    }

    private static JSONArray kept(Context context) throws JSONException {
        return new JSONArray(prefs(context).getString("list", "[]"));
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
