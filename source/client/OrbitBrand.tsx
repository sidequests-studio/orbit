// 0.50: the Orbit brand. The logo is a ringed planet (you) with a friend riding the ring; on the
// loading screen the friend travels round the planet, passing behind it. The wordmark draws the
// O of "Orbit" as a small ringed planet.
import { useId, type CSSProperties } from 'react';

const RING = 'M -44 0 A 44 14 0 1 0 44 0 A 44 14 0 1 0 -44 0';

export function OrbitLogo({
  size = 64,
  animated = false,
  className = '',
  style,
}: {
  size?: number;
  animated?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const id = useId().replace(/:/g, '');
  return (
    <svg
      className={`orbit-logo ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role="img"
      aria-label="Orbit"
      style={style}
    >
      <defs>
        <clipPath id={`${id}-back`} clipPathUnits="userSpaceOnUse">
          <rect x="-60" y="-30" width="120" height="30" />
        </clipPath>
        <clipPath id={`${id}-front`} clipPathUnits="userSpaceOnUse">
          <rect x="-60" y="0" width="120" height="30" />
        </clipPath>
      </defs>
      <g transform="translate(50 50) rotate(-22)">
        <path d="M -44 0 A 44 14 0 0 1 44 0" className="orbit-logo-ring" />
        {animated && (
          <circle r="6.5" className="orbit-logo-friend" clipPath={`url(#${id}-back)`}>
            <animateMotion dur="2.6s" repeatCount="indefinite" path={RING} />
          </circle>
        )}
      </g>
      <circle cx="50" cy="50" r="22" className="orbit-logo-planet" />
      <g transform="translate(50 50) rotate(-22)">
        <path d="M 44 0 A 44 14 0 0 1 -44 0" className="orbit-logo-ring" />
        {animated ? (
          <circle r="6.5" className="orbit-logo-friend" clipPath={`url(#${id}-front)`}>
            <animateMotion dur="2.6s" repeatCount="indefinite" path={RING} />
          </circle>
        ) : (
          <circle cx="36" cy="8" r="6.5" className="orbit-logo-friend" />
        )}
      </g>
    </svg>
  );
}

/** A small ringed planet that stands in for the letter O. */
/** Session-1 fix (#14): the loading screen's moving logo, small, in just the part that's loading. */
export function LoadingSpot({ label, compact = false }: { label: string; compact?: boolean }) {
  return (
    <div className={`loading-spot${compact ? ' compact' : ''}`} role="status" aria-label={label}>
      <OrbitLogo size={compact ? 28 : 44} animated />
    </div>
  );
}

export function RingedO() {
  return (
    <svg className="ringed-o" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12.5" r="7.2" className="ringed-o-letter" />
      <ellipse cx="12" cy="12.5" rx="11" ry="3.4" transform="rotate(-22 12 12.5)" className="ringed-o-ring" />
    </svg>
  );
}

/** The brand name; a name starting with O gets the ringed O. */
export function BrandName({ name, className = '' }: { name: string; className?: string }) {
  if (!/^o/i.test(name)) return <span className={className}>{name}</span>;
  return (
    <span className={`brand-wordmark ${className}`.trim()} aria-label={name} role="text">
      <span className="ringed-o-wrap" aria-hidden="true">
        <RingedO />
        <span className="ringed-o-text">{name[0]}</span>
      </span>
      <span aria-hidden="true">{name.slice(1)}</span>
    </span>
  );
}
