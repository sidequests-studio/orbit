// 0.80: the account, server and voice channel the iPhone app's simulator test signs in to
// (ios/OrbitUITests/OrbitUITests.swift), on the throwaway Orbit server GitHub's Mac starts for it
// (.github/workflows/apple.yml):  node scripts/seed-iphone-test.mjs http://127.0.0.1:4747
const origin = new URL(process.argv[2] ?? '');
if (!['127.0.0.1', 'localhost'].includes(origin.hostname)) throw new Error('Only a server on this machine');

let cookie = '';
async function call(method, path, body) {
  const response = await fetch(new URL(path, origin), {
    method,
    headers: {
      'Content-Type': 'application/json',
      Origin: origin.origin,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  const set = response.headers.getSetCookie();
  if (set.length) cookie = set.map((line) => line.split(';')[0]).join('; ');
  return response.json();
}

await call('POST', '/api/auth/register', {
  username: 'iphonetester',
  displayName: 'iPhone Tester',
  password: 'iphone-tester-password',
  birthDate: { day: 2, month: 2, year: 1991 },
});
const server = await call('POST', '/api/servers', { name: 'iPhone server' });
await call('POST', `/api/servers/${server.id}/channels`, { name: 'lounge', type: 'voice' });
console.log('Seeded the iPhone test account, "iPhone server" and its voice channel "lounge".');
