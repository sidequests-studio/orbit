// 0.80.2: Orbit names the device it runs on — "this Mac", "this iPhone" — where it used to say "this PC" everywhere.
import { TOUCH_ONLY } from './touch';

export type Device = 'PC' | 'Mac' | 'iPhone' | 'iPad' | 'phone';

export function deviceOf({
  platform,
  touchOnly,
  touchPoints,
}: {
  platform: string;
  touchOnly: boolean;
  touchPoints: number;
}): Device {
  if (/iPhone|iPod/.test(platform)) return 'iPhone';
  // An iPad's Safari says it's a Mac; its touch screen gives it away.
  if (/iPad/.test(platform) || (/Mac/.test(platform) && touchOnly && touchPoints > 1)) return 'iPad';
  if (touchOnly) return 'phone';
  return /Mac/.test(platform) ? 'Mac' : 'PC';
}

export const DEVICE: Device = deviceOf({
  platform: typeof navigator === 'undefined' ? '' : (navigator.platform ?? ''),
  touchOnly: TOUCH_ONLY,
  touchPoints: typeof navigator === 'undefined' ? 0 : (navigator.maxTouchPoints ?? 0),
});

/** 1.1 (Linux app): a computer that runs Linux (Android phones say Linux too, but they're touch-only). */
export const isLinux = (platform: string, touchOnly: boolean) => !touchOnly && /Linux/.test(platform);
export const LINUX = isLinux(typeof navigator === 'undefined' ? '' : (navigator.platform ?? ''), TOUCH_ONLY);

/** "this PC" / "your PC" in English text, as this device. */
export const onThisDevice = (text: string, device: Device = DEVICE) =>
  device === 'PC' ? text : text.replace(/\b(this|This|your|Your) PC\b/g, `$1 ${device}`);

/** What a message blames when the system refuses (a camera it blocked, say). */
export const systemName = (device: Device = DEVICE, linux = LINUX) =>
  device === 'PC' ? (linux ? 'Linux' : 'Windows') : device === 'Mac' ? 'macOS' : `your ${device}`;
