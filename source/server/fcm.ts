// 0.74.0 (feedback: "Yes, use Firebase"): pushes to Orbit's Android app go through
// Firebase Cloud Messaging (its HTTP v1 API). What's sent is the same sealed push a browser gets (RFC 8291, sealed in
// server/push.ts for the phone's own keys): Google carries it but can't read it. The service account is a secret JSON
// file on the server (NEXUS_FIREBASE_SERVICE_ACCOUNT), never in the project; its key signs Orbit's own short-lived
// access tokens, so no Google library is needed.
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_LIFETIME_S = 3600;
const RENEW_BEFORE_MS = 5 * 60_000;
const TIMEOUT_MS = 10_000;

const accountSchema = z.object({
  project_id: z.string().regex(/^[a-z][a-z0-9-]{3,40}$/),
  client_email: z.string().email(),
  private_key: z.string().includes('PRIVATE KEY'),
  token_uri: z.string().url().default('https://oauth2.googleapis.com/token'),
});

export type FcmResult = 'sent' | 'gone' | 'failed';
export type FcmDelivery = { ttl: number; urgency: 'normal' | 'high'; topic: string };
/** Sends one sealed push to one phone's Firebase token. 'gone': the app was removed — forget the phone. */
export type FcmSender = (token: string, sealed: Buffer, delivery: FcmDelivery) => Promise<FcmResult>;

export function firebaseSender(accountJson: string, fetchImpl: typeof fetch = fetch): FcmSender {
  const account = accountSchema.parse(JSON.parse(accountJson));
  // A changed file must not send signed sign-ins anywhere but Google.
  if (new URL(account.token_uri).hostname !== 'oauth2.googleapis.com')
    throw new Error('The Firebase service account names an unexpected token address');
  let access: { token: string; until: number } | null = null;
  let pending: Promise<string> | null = null;

  const signIn = async () => {
    const now = Math.floor(Date.now() / 1000);
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
      iss: account.client_email,
      scope: SCOPE,
      aud: account.token_uri,
      iat: now,
      exp: now + TOKEN_LIFETIME_S,
    })}`;
    const signature = createSign('RSA-SHA256')
      .update(unsigned)
      .sign(account.private_key)
      .toString('base64url');
    const response = await fetchImpl(account.token_uri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${unsigned}.${signature}`,
      }).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Firebase refused the sign-in (${response.status})`);
    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== 'string') throw new Error('Firebase gave no access token');
    const seconds = typeof body.expires_in === 'number' ? body.expires_in : TOKEN_LIFETIME_S;
    access = { token: body.access_token, until: Date.now() + seconds * 1000 };
    return access.token;
  };
  const accessToken = () => {
    if (access && access.until - RENEW_BEFORE_MS > Date.now()) return Promise.resolve(access.token);
    // One sign-in at a time; pushes waiting for it share it.
    pending ??= signIn().finally(() => {
      pending = null;
    });
    return pending;
  };

  const endpoint = `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`;
  return async (token, sealed, delivery) => {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          token,
          data: { p: sealed.toString('base64url') },
          android: {
            priority: delivery.urgency === 'high' ? 'HIGH' : 'NORMAL',
            ttl: `${delivery.ttl}s`,
            collapse_key: delivery.topic,
          },
        },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) return 'sent';
    if (response.status === 401) access = null; // the token ran out early: a new one next time
    const text = await response.text().catch(() => '');
    // The app was uninstalled or its data cleared.
    return response.status === 404 || text.includes('UNREGISTERED') ? 'gone' : 'failed';
  };
}

/** The sender for the file NEXUS_FIREBASE_SERVICE_ACCOUNT names; none (and a note in the log) without a usable one. */
export function firebaseFromFile(file: string | undefined, log: FastifyBaseLogger): FcmSender | undefined {
  if (!file) return undefined;
  try {
    return firebaseSender(readFileSync(file, 'utf8'));
  } catch (error) {
    // Never the error's own text: a JSON error quotes the file, which holds the private key.
    const reason =
      error instanceof z.ZodError
        ? `missing or wrong: ${error.issues.map((issue) => issue.path.join('.')).join(', ')}`
        : error instanceof SyntaxError
          ? 'not JSON'
          : ((error as NodeJS.ErrnoException).code ??
            (error instanceof Error ? error.message : 'unreadable'));
    log.error({ reason }, 'The Firebase service account is unusable');
    return undefined;
  }
}
