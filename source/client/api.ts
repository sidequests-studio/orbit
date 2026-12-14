import { logProblem } from './problemLog';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

// 0.68: end-to-end encryption opens encrypted messages in every answer before any screen sees it
// (client/e2ee.ts registers itself here, so api.ts doesn't load the crypto).
let openResponse: ((data: unknown) => Promise<void>) | null = null;
export function setResponseOpener(opener: (data: unknown) => Promise<void>) {
  openResponse = opener;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      credentials: 'include',
      ...init,
      headers:
        init.body === undefined || init.body instanceof FormData
          ? init.headers
          : { 'Content-Type': 'application/json', ...init.headers },
    });
  } catch {
    logProblem('request', `${init.method ?? 'GET'} ${path.split('?')[0]}: cannot reach the host`);
    throw new ApiError(0, 'Cannot reach the host');
  }
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    // 0.57.6: the path without its query (searches stay out of the log).
    logProblem('request', `${init.method ?? 'GET'} ${path.split('?')[0]}: ${response.status} ${data.error ?? ''}`);
    throw new ApiError(response.status, data.error ?? `Request failed (${response.status})`);
  }
  if (!openResponse) return response.json() as Promise<T>;
  const text = await response.text();
  const data = (text ? JSON.parse(text) : null) as T;
  if (text.includes('"e2ee":"e1.')) await openResponse(data);
  return data;
}

export function post<T>(path: string, body: unknown, headers?: Record<string, string>) {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body), headers });
}
export function patch<T>(path: string, body: unknown) {
  return api<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
}
export function put<T>(path: string, body: unknown) {
  return api<T>(path, { method: 'PUT', body: JSON.stringify(body) });
}
export function remove<T>(path: string) {
  return api<T>(path, { method: 'DELETE' });
}

/** 0.40: a file upload that reports how far it got and can be cancelled (AbortError). */
export function uploadFile<T>(
  form: FormData,
  options: {
    onProgress?: (fraction: number) => void;
    signal?: AbortSignal;
    headers?: Record<string, string>;
  } = {},
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(new DOMException('Upload cancelled', 'AbortError'));
    const request = new XMLHttpRequest();
    request.open('POST', '/api/uploads');
    request.withCredentials = true;
    for (const [name, value] of Object.entries(options.headers ?? {})) request.setRequestHeader(name, value);
    request.responseType = 'json';
    let best = 0;
    const report = (fraction: number) => {
      if (fraction <= best) return;
      best = fraction;
      options.onProgress?.(fraction);
    };
    // 0.53 (#18): through the desktop relay (online servers) the browser's own progress hits 100% at once
    // (the relay takes the whole file in first) and then hid the real progress the relay reports.
    const relayed = !!window.nexusDesktop?.trustedRemoteInterface;
    request.upload.onprogress = (event) => {
      if (!relayed && event.lengthComputable && event.total > 0) report(event.loaded / event.total);
    };
    // 0.50: through the desktop relay (online servers) the browser sees no progress, so the relay reports it.
    let total = 0;
    for (const value of form.values()) if (value instanceof Blob) total += value.size;
    const uploadId = crypto.randomUUID();
    const stopRelay = window.nexusDesktop?.onUploadProgress?.((value) => {
      if (value.id === uploadId && total > 0) report(Math.min(0.99, value.loaded / total));
    });
    if (stopRelay) request.setRequestHeader('X-Orbit-Upload', uploadId);
    const done = () => stopRelay?.();
    request.addEventListener('loadend', done);
    request.onload = () => {
      const data = (request.response ?? {}) as T & { error?: string };
      if (request.status >= 200 && request.status < 300) resolve(data);
      else reject(new ApiError(request.status, data?.error ?? `Request failed (${request.status})`));
    };
    request.onerror = () => reject(new ApiError(0, 'Cannot reach the host'));
    request.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    options.signal?.addEventListener('abort', () => request.abort(), { once: true });
    request.send(form);
  });
}
