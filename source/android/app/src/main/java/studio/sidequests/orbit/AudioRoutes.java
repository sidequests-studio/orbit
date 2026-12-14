package studio.sidequests.orbit;

import android.content.Context;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * 0.74.1 (feedback: "when i pick speaker the audio doesn't go to speaker"): where a call plays — the loudspeaker, the
 * earpiece, headphones or Bluetooth. A WebView can't pick it (Chrome's trick of picking a "Speakerphone" microphone
 * does nothing there), so the page's Audio button asks the app. Tells the page {type:'audio', routes, current}.
 */
final class AudioRoutes {
    private final AudioManager audio;
    private final Consumer<JSONObject> report;
    private final Context context;
    private Object listener; // AudioManager.OnCommunicationDeviceChangedListener on Android 12+
    private String wanted; // the route picked in Orbit; null: Android's choice
    private boolean running;

    AudioRoutes(Context context, Consumer<JSONObject> report) {
        this.context = context;
        this.audio = context.getSystemService(AudioManager.class);
        this.report = report;
    }

    /** A call started (again and again while it lasts: only the first time counts). */
    void start() {
        if (running) return;
        running = true;
        if (Build.VERSION.SDK_INT >= 31) {
            AudioManager.OnCommunicationDeviceChangedListener changed = device -> onChanged();
            audio.addOnCommunicationDeviceChangedListener(context.getMainExecutor(), changed);
            listener = changed;
        }
        send();
    }

    /** The call ended: the phone's audio goes back to how it was. */
    void stop() {
        if (!running) return;
        running = false;
        boolean wasPicked = wanted != null;
        wanted = null;
        if (Build.VERSION.SDK_INT >= 31) {
            audio.removeOnCommunicationDeviceChangedListener(
                    (AudioManager.OnCommunicationDeviceChangedListener) listener);
            listener = null;
            if (wasPicked) audio.clearCommunicationDevice();
        } else if (wasPicked) {
            setSpeakerphone(false);
        }
    }

    void choose(String id) {
        if (!running || id == null || id.isEmpty()) return;
        wanted = id;
        apply();
        send();
    }

    /** The routes and the current one, to the page. */
    void send() {
        try {
            JSONArray routes = new JSONArray();
            String current = null;
            if (Build.VERSION.SDK_INT >= 31) {
                AudioDeviceInfo now = audio.getCommunicationDevice();
                for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
                    String kind = kind(device.getType());
                    if (kind == null) continue;
                    String id = String.valueOf(device.getId());
                    routes.put(route(id, name(kind, device), kind));
                    if (now != null && now.getId() == device.getId()) current = id;
                }
            } else {
                // shortcut: Android 11 and older get speaker or phone only (Bluetooth there needs SCO set up by hand).
                routes.put(route("speaker", "Speaker", "speaker"));
                routes.put(route("earpiece", "Phone (earpiece)", "earpiece"));
                current = speakerphoneOn() ? "speaker" : "earpiece";
            }
            report.accept(new JSONObject().put("type", "audio").put("routes", routes).put("current", current));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private void onChanged() {
        // WebRTC sets the route again when the microphone restarts: what was picked here stays picked.
        if (wanted != null && !wanted.equals(currentId()) && available(wanted)) apply();
        send();
    }

    private void apply() {
        if (Build.VERSION.SDK_INT >= 31) {
            for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
                if (String.valueOf(device.getId()).equals(wanted)) {
                    audio.setCommunicationDevice(device);
                    return;
                }
            }
        } else {
            setSpeakerphone("speaker".equals(wanted));
        }
    }

    private String currentId() {
        if (Build.VERSION.SDK_INT < 31) return speakerphoneOn() ? "speaker" : "earpiece";
        AudioDeviceInfo now = audio.getCommunicationDevice();
        return now == null ? null : String.valueOf(now.getId());
    }

    private boolean available(String id) {
        if (Build.VERSION.SDK_INT < 31) return true;
        for (AudioDeviceInfo device : audio.getAvailableCommunicationDevices()) {
            if (String.valueOf(device.getId()).equals(id)) return true;
        }
        return false;
    }

    @SuppressWarnings("deprecation")
    private void setSpeakerphone(boolean on) {
        audio.setSpeakerphoneOn(on); // the call (WebRTC) has the phone in its call mode already
    }

    @SuppressWarnings("deprecation")
    private boolean speakerphoneOn() {
        return audio.isSpeakerphoneOn();
    }

    private static String kind(int type) {
        switch (type) {
            case AudioDeviceInfo.TYPE_BUILTIN_SPEAKER:
                return "speaker";
            case AudioDeviceInfo.TYPE_BUILTIN_EARPIECE:
                return "earpiece";
            case AudioDeviceInfo.TYPE_WIRED_HEADSET:
            case AudioDeviceInfo.TYPE_WIRED_HEADPHONES:
                return "headphones";
            case AudioDeviceInfo.TYPE_BLUETOOTH_SCO:
            case AudioDeviceInfo.TYPE_BLE_HEADSET:
            case AudioDeviceInfo.TYPE_BLE_SPEAKER:
                return "bluetooth";
            case AudioDeviceInfo.TYPE_USB_HEADSET:
            case AudioDeviceInfo.TYPE_USB_DEVICE:
                return "usb";
            case AudioDeviceInfo.TYPE_HEARING_AID:
                return "hearing-aid";
            default:
                return null;
        }
    }

    private static String name(String kind, AudioDeviceInfo device) {
        switch (kind) {
            case "speaker":
                return "Speaker";
            case "earpiece":
                return "Phone (earpiece)";
            case "headphones":
                return "Headphones";
            case "usb":
                return "USB";
            default:
                CharSequence product = device.getProductName();
                String label = "bluetooth".equals(kind) ? "Bluetooth" : "Hearing aid";
                return product == null || product.length() == 0 ? label : label + " · " + product;
        }
    }

    private static JSONObject route(String id, String name, String kind) throws JSONException {
        return new JSONObject().put("id", id).put("name", name).put("kind", kind);
    }
}
