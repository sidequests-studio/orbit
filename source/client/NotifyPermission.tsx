// 0.71.3 (the browser check-up): in a browser, the "Desktop notifications" switch could say on while the browser had
// never been asked, or blocks them. Under the switch: a button to ask, or how to allow them, and when they show.
import { useEffect, useState } from 'react';
import { notifyPermission } from './desktop';
import { pushSupported } from './push';
import { inIOSApp } from './iosApp';
import { Button } from './ui/button';

export function NotifyPermission({ enabled }: { enabled: boolean }) {
  const [permission, setPermission] = useState(notifyPermission);
  useEffect(() => {
    // The answer can come from the switch's own request or the browser's site settings while Settings is open.
    let status: PermissionStatus | undefined;
    let live = true;
    const update = () => setPermission(notifyPermission());
    void navigator.permissions
      ?.query({ name: 'notifications' })
      .then((result) => {
        if (!live) return;
        status = result;
        result.onchange = update;
      })
      .catch(() => {});
    return () => {
      live = false;
      if (status) status.onchange = null;
    };
  }, []);
  if (!enabled || window.nexusDesktop) return null;
  // 0.82.1: Apple only sends notifications to apps signed with a paid developer account; Safari's Home Screen app gets them.
  if (permission === 'unsupported' && inIOSApp())
    return (
      <p className="settings-help">
        The iPhone app can't get notifications. For them, open Orbit in Safari, tap Share, then Add to Home
        Screen, and turn notifications on in that one.
      </p>
    );
  if (permission === 'unsupported')
    return <p className="settings-help">This browser can't show notifications.</p>;
  if (permission === 'denied')
    return (
      <p className="settings-help">
        Your browser blocks Orbit's notifications. Allow them in the site settings (the icon left of the
        address), then reload.
      </p>
    );
  if (permission === 'default')
    return (
      <p className="settings-help">
        <Button
          className="secondary-button"
          onClick={() => void Notification.requestPermission().then(setPermission, () => {})}
        >
          Allow notifications
        </Button>
      </p>
    );
  // 0.72: with phone notifications (Web Push), also with Orbit closed.
  return (
    <p className="settings-help">
      {pushSupported()
        ? 'They come on this device even when Orbit is closed — not while you use Orbit elsewhere.'
        : 'They show while Orbit is open in a tab.'}
    </p>
  );
}
