// 0.73 (Day 2 item 11, the welcome for new people): first steps on the empty home screen — add a friend, make or
// join a server, say hello — ticked off as they happen. Hidden for good with "Hide these steps"; when every step is
// done (or hidden) the usual empty screen shows.
import { useState, type ReactNode } from 'react';
import { Check, Rocket } from 'lucide-react';
import { t } from './i18n';
import { Button } from './ui/button';

export type GetStartedStep = {
  title: string;
  text: string;
  icon: ReactNode;
  action: string;
  done: boolean;
  run: () => void;
};

const key = (userId: string) => `orbit:get-started-hidden:${userId}`;
const readHidden = (userId: string) => {
  try {
    return localStorage.getItem(key(userId)) === '1';
  } catch {
    return false;
  }
};

export function GetStarted({
  userId,
  steps,
  onTour,
  fallback,
}: {
  userId: string;
  steps: GetStartedStep[];
  onTour: () => void;
  /** What shows instead once the steps are done or hidden. */
  fallback: ReactNode;
}) {
  const [hidden, setHidden] = useState(() => readHidden(userId));
  if (hidden || steps.every((step) => step.done)) return <>{fallback}</>;
  const hide = () => {
    try {
      localStorage.setItem(key(userId), '1');
    } catch {
      // Hidden for now; it may come back next time.
    }
    setHidden(true);
  };
  const left = steps.filter((step) => !step.done).length;
  return (
    <section className="empty-state get-started" aria-labelledby="get-started-title">
      <div className="empty-orb">
        <Rocket size={40} />
      </div>
      <h2 id="get-started-title">{t('Get started')}</h2>
      <p>
        {left === steps.length
          ? t('A few first steps, in any order.')
          : t('{count} to go.').replace('{count}', String(left))}
      </p>
      <ol className="get-started-steps">
        {steps.map((step) => (
          <li key={step.title} data-done={step.done || undefined}>
            <span className="get-started-mark" aria-hidden="true">
              {step.done ? <Check size={16} strokeWidth={2.6} /> : step.icon}
            </span>
            <span className="get-started-text">
              <strong>{t(step.title)}</strong>
              <small>{t(step.text)}</small>
            </span>
            {step.done ? (
              <span className="get-started-done">{t('Done')}</span>
            ) : (
              <Button className="secondary-button" onClick={step.run}>
                {t(step.action)}
              </Button>
            )}
          </li>
        ))}
      </ol>
      <div className="get-started-foot">
        <Button className="text-button" onClick={onTour}>
          {t('Take the tour')}
        </Button>
        <Button className="text-button" onClick={hide}>
          {t('Hide these steps')}
        </Button>
      </div>
    </section>
  );
}
