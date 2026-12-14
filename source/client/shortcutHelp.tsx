// 0.81 (Day 1, gap day): Ctrl+/ (Cmd+/ on a Mac) lists every keyboard shortcut, from keybinds.ts, with your own call
// shortcuts. Settings → Help opens it too.
import { Fragment, useEffect, useState } from 'react';
import { commandKey, SHORTCUT_GROUPS, shortcutList } from './keybinds';
import { useMediaPreferences } from './mediaPreferences';
import { Modal } from './ui/Modal';
import './reading081.css';

/** Settings → Help → "Keyboard shortcuts" asks for the list with this event. */
export const SHORTCUT_HELP_EVENT = 'orbit:shortcut-help';

export function ShortcutHelp({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const preferences = useMediaPreferences(userId);
  useEffect(() => {
    const show = () => setOpen(true);
    const onKey = (event: KeyboardEvent) => {
      if (!commandKey(event) || event.altKey || event.defaultPrevented) return;
      if (event.key !== '/' && event.code !== 'Slash') return;
      event.preventDefault();
      setOpen((shown) => !shown);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener(SHORTCUT_HELP_EVENT, show);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(SHORTCUT_HELP_EVENT, show);
    };
  }, []);
  const rows = shortcutList(preferences);
  return (
    <Modal open={open} onOpenChange={setOpen} title="Keyboard shortcuts" className="shortcut-help">
      {SHORTCUT_GROUPS.map((group) => {
        const inGroup = rows.filter((row) => row.group === group);
        if (!inGroup.length) return null;
        return (
          <section key={group} aria-label={group}>
            <h4>{group}</h4>
            <dl>
              {inGroup.map((row) => (
                <div key={row.action} className="shortcut-row">
                  <dt>{row.action}</dt>
                  <dd>
                    {row.keys.map((label, index) => (
                      <Fragment key={label}>
                        {index > 0 && ' or '}
                        <kbd>{label}</kbd>
                      </Fragment>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        );
      })}
      <p className="settings-help">Change the call shortcuts in Settings → Voice &amp; video → Shortcuts.</p>
    </Modal>
  );
}
