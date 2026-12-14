import { useMemo } from 'react';
import { qrCode } from '../shared/qrCode';

/** The standard asks for 4 light modules around the code. */
const QUIET_ZONE = 4;

/**
 * 0.81 (release): a QR code drawn as SVG — black on white in every theme, because cameras need the contrast.
 * Used for the two-step sign-in key, so authenticator apps can scan it.
 */
export function QrCode({ text, label, size = 184 }: { text: string; label: string; size?: number }) {
  const path = useMemo(() => {
    const code = qrCode(text);
    let d = '';
    code.modules.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) d += `M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`;
      }),
    );
    return { d, width: code.size + QUIET_ZONE * 2 };
  }, [text]);
  return (
    <svg
      className="qr-code"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${path.width} ${path.width}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
    >
      <rect width={path.width} height={path.width} fill="#fff" />
      <path d={path.d} fill="#000" />
    </svg>
  );
}
