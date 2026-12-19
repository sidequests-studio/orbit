// Types for updates.cjs (the server reuses its manifest check).
export type UpdatePayload = { version: string; sha256: string; size: number; notes: string };
export function compareVersions(left: string, right: string): number;
export function signedPayload(payload: unknown): Buffer;
export function verifyManifest(raw: unknown, keys: import('node:crypto').KeyObject[]): UpdatePayload;
export type PatchPayload = UpdatePayload & { shell: string };
export function signedPatchPayload(payload: unknown): Buffer;
export function verifyPatchManifest(raw: unknown, keys: import('node:crypto').KeyObject[]): PatchPayload;
export type LinuxPackage = 'appimage' | 'deb';
export const LINUX_KINDS: { appimage: 'linux-appimage'; deb: 'linux-deb' };
export function signedLinuxPayload(payload: unknown): Buffer;
export function verifyLinuxManifest(
  raw: unknown,
  keys: import('node:crypto').KeyObject[],
  linuxPackage: LinuxPackage,
): UpdatePayload;
declare const updates: {
  compareVersions: typeof compareVersions;
  signedPayload: typeof signedPayload;
  verifyManifest: typeof verifyManifest;
  signedPatchPayload: typeof signedPatchPayload;
  verifyPatchManifest: typeof verifyPatchManifest;
  LINUX_KINDS: typeof LINUX_KINDS;
  signedLinuxPayload: typeof signedLinuxPayload;
  verifyLinuxManifest: typeof verifyLinuxManifest;
};
export default updates;
