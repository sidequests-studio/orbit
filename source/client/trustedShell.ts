export async function clearPreviousRemoteShells() {
  if (!window.nexusDesktop?.trustedRemoteInterface || !('caches' in globalThis)) return;
  if (window.nexusDesktop.needsTrustedShellReset && !(await window.nexusDesktop.needsTrustedShellReset()))
    return;
  // Cached scripts/HTML from older host-delivered clients must never become
  // the trusted client's offline fallback. Private account/media caches stay.
  for (const name of await caches.keys()) {
    if (!name.startsWith('nexus-shell-')) continue;
    await caches.delete(name);
    if (await caches.has(name)) throw new Error('An older interface cache could not be removed');
  }
  await window.nexusDesktop.completedTrustedShellReset?.();
}
