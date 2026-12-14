// 0.62 (Day 1 #23): several accounts on this PC — on any servers, several on one — and switching between them
// from your picture's menu (bottom left) or Settings. Desktop app, online servers. 0.77.0: also the phone app, on
// its own server (client/androidApp.ts).
import { useEffect, useState } from 'react';
import { LogIn, Plus, UserRound, X } from 'lucide-react';
import type { User } from '../shared/types';
import { appAccounts, inAndroidApp } from './androidApp';
import { confirmAction, type MenuItem } from './overlays';
import { dropAppPush } from './push';
import { iosAccounts, iosBridge } from './iosApp';
import { Button } from './ui/button';
import { DEVICE } from './device';

type Account = { url: string; slot: number; name: string; username?: string };
type AccountList = { accounts: Account[]; active: { url: string; slot: number } | null };
const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
const desktop = () =>
  window.nexusDesktop?.accounts ?? (inAndroidApp() ? appAccounts : iosBridge() ? iosAccounts : undefined);
const device = () => (inAndroidApp() ? 'phone' : DEVICE);
const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};
const isActive = (list: AccountList, account: Account) =>
  list.active?.url === account.url && list.active.slot === account.slot;

/** Remembers the account signed in here (none on the sign-in page), and keeps the list for the menu. */
export function useAccounts(me: User | null) {
  const [list, setList] = useState<AccountList | null>(null);
  useEffect(() => {
    const accounts = desktop();
    if (!accounts) return;
    let alive = true;
    void (me ? accounts.remember({ name: me.displayName, username: me.username }) : Promise.resolve(true))
      .then(() => accounts.list())
      .then((value) => alive && setList(value))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [me?.id, me?.displayName, me?.username]); // eslint-disable-line react-hooks/exhaustive-deps
  return list;
}

const switchTo = async (value: { url?: string; slot?: number; add?: boolean }) => {
  // The phone has one push address: notifications follow the account in use (signed out here: nothing to drop).
  if (inAndroidApp()) await dropAppPush().catch(() => undefined);
  return desktop()
    ?.switchTo(value)
    .catch((error: unknown) => notify(error instanceof Error ? error.message : 'Could not switch accounts'));
};

/** The switcher at the top of your own picture's menu. */
export function accountMenu(list: AccountList | null): MenuItem[] {
  if (!list?.active) return [];
  const others = list.accounts.filter((account) => !isActive(list, account));
  return [
    { type: 'label', label: 'Accounts' },
    ...others.map((account) => ({
      label: `${account.name} · ${host(account.url)}`,
      icon: <LogIn size={16} />,
      onSelect: () => void switchTo({ url: account.url, slot: account.slot }),
    })),
    { label: 'Add another account here…', icon: <Plus size={16} />, onSelect: () => void switchTo({ add: true }) },
    ...(window.nexusDesktop?.chooseConnection
      ? [
          {
            label: 'Sign in on another server…',
            icon: <UserRound size={16} />,
            onSelect: () => void window.nexusDesktop?.chooseConnection?.(),
          },
        ]
      : []),
    { type: 'separator' },
  ];
}

/** Settings → Accounts: the same list, and removing one from this PC. */
export function AccountsSettings({ me }: { me: User }) {
  const list = useAccounts(me);
  const [, refresh] = useState(0);
  if (!list?.active) return null;
  return (
    <section aria-label="Accounts" className="accounts-settings">
      <h3>Accounts on this {device()}</h3>
      <p className="settings-help">
        {inAndroidApp() || iosBridge()
          ? 'Every account here stays signed in, so you can switch in a tap (Switch account, beside Log out). Notifications come for the account you are using.'
          : 'Every account here stays signed in, so you can switch in a click (right-click your picture, bottom left). Another account on this server: Add another account. On another server: Choose connection.'}
      </p>
      <ul className="account-list">
        {list.accounts.map((account) => (
          <li key={`${account.url}#${account.slot}`} data-active={isActive(list, account) || undefined}>
            <strong>{account.name}</strong>
            <small>
              {account.username ? `@${account.username} · ` : ''}
              {host(account.url)}
            </small>
            {isActive(list, account) ? (
              <span className="settings-help">Using now</span>
            ) : (
              <>
                <Button onClick={() => void switchTo({ url: account.url, slot: account.slot })}>Switch</Button>
                <Button
                  aria-label={`Remove ${account.name} from this ${device()}`}
                  onClick={async () => {
                    if (
                      !(await confirmAction({
                        title: `Remove ${account.name} from this ${device()}?`,
                        body: 'It is signed out here. The account itself stays; sign in again any time.',
                        confirmLabel: 'Remove',
                        danger: true,
                      }))
                    )
                      return;
                    await desktop()
                      ?.forget({ url: account.url, slot: account.slot })
                      .catch((error: unknown) =>
                        notify(error instanceof Error ? error.message : 'Could not remove it'),
                      );
                    list.accounts = list.accounts.filter((item) => item !== account);
                    refresh((n) => n + 1);
                  }}
                >
                  <X size={14} />
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
      <Button className="secondary-button" onClick={() => void switchTo({ add: true })}>
        <Plus size={16} /> Add another account
      </Button>
    </section>
  );
}

/** 0.77.0: on the sign-in page, the other accounts on this device — one tap back (signed out ones ask again). */
export function SignedInHere() {
  const list = useAccounts(null);
  const others = list?.active ? list.accounts.filter((account) => !isActive(list, account)) : [];
  if (!others.length) return null;
  return (
    <p className="auth-foot">
      Other accounts here:{' '}
      {others.map((account) => (
        <Button
          key={`${account.url}#${account.slot}`}
          type="button"
          className="text-button"
          onClick={() => void switchTo({ url: account.url, slot: account.slot })}
        >
          {account.name}
        </Button>
      ))}
    </p>
  );
}
