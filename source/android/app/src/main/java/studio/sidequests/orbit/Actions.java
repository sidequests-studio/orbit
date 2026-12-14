package studio.sidequests.orbit;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 0.74.0: Decline on a ringing call's notification — it stops ringing (the caller sees it ring out). */
public class Actions extends BroadcastReceiver {
    static final String DECLINE = "studio.sidequests.orbit.DECLINE";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (DECLINE.equals(intent.getAction())) Notify.cancel(context, intent.getStringExtra("tag"));
    }
}
