// Types for updates.cjs (the server reuses its manifest check).
export type UpdatePayload = { version: string; sha256: string; size: number; notes: string };
export function compareVersions(left: string, right: string): number;
export function signedPayload(payload: unknown): Buffer;
export function verifyManifest(raw: unknown, keys: import('node:crypto').KeyObject[]): UpdatePayload;
export type PatchPayload = UpdatePayload & { shell: string };
export function signedPatchPayload(payload: unknown): Buffer;
export function verifyPatchManifest(raw: unknown, keys: import('node:crypto').KeyObject[]): PatchPayload;
declare const updates: {
  compareVersions: typeof compareVersions;
  signedPayload: typeof signedPayload;
  verifyManifest: typeof verifyManifest;
  signedPatchPayload: typeof signedPatchPayload;
  verifyPatchManifest: typeof verifyPatchManifest;
};
export default updates;
