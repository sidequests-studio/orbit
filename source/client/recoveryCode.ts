export function newRecoveryCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const hex = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return 'NX-' + hex.match(/.{8}/g)!.join('-');
}

export async function recoveryProof(code: string) {
  const normalized = code.trim().toUpperCase().replace(/[\s-]/g, '');
  if (!/^NX[A-F0-9]{64}$/.test(normalized)) throw new Error('Enter the complete NX recovery code.');
  const input = new TextEncoder().encode('nexus-recovery-proof:v1\0' + normalized);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', input))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}
