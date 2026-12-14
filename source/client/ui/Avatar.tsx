import { Users } from 'lucide-react';
import type { User } from '../../shared/types';
import { presenceLabel, type PresenceState } from '../overlays';

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join('');

export function Avatar({
  user,
  size = 'normal',
  presence,
  className = '',
}: {
  user: User;
  size?: 'normal' | 'small' | 'large' | 'xl';
  presence?: PresenceState;
  className?: string;
}) {
  const avatar = (
    <span
      className={`avatar avatar-${size} ${className}`.trim()}
      data-shape={user.avatarShape && user.avatarShape !== 'rounded' ? user.avatarShape : undefined}
      title={`${user.displayName} (@${user.username})`}
    >
      {user.avatarUrl ? <img src={user.avatarUrl} alt="" /> : initials(user.displayName)}
    </span>
  );
  if (!presence) return avatar;
  return (
    <span className={`avatar-with-presence presence-${presence}`}>
      {avatar}
      <i className="presence-dot" aria-hidden="true" title={presenceLabel[presence]} />
    </span>
  );
}

/** 0.40: a group chat's picture (set by its owner), or the group icon. */
export function GroupAvatar({ iconUrl, size = 15 }: { iconUrl?: string | null; size?: number }) {
  return (
    <span className={`group-avatar${iconUrl ? ' has-picture' : ''}`}>
      {iconUrl ? <img src={iconUrl} alt="" draggable={false} /> : <Users size={size} />}
    </span>
  );
}
