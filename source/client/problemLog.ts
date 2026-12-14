/**
 * 0.57.6 (Day 2 #1): Orbit's recent errors and warnings, kept in memory for "Report a problem". Only error text goes
 * in (never message text or objects), and anything that looks like a password, code or token is cut out first.
 */
const lines: string[] = [];
const MAX_LINES = 300;
let live = 'not connected yet';

export function redact(text: string) {
  return text
    .replace(
      /\b(password|passcode|pin|code|token|secret|cookie|authorization|session)\b(["'\s]*[:=]["'\s]*)[^\s"',;]+/gi,
      '$1$2[removed]',
    )
    .replace(/[A-Za-z0-9_\-+=]{32,}/g, '[removed]');
}

function describe(value: unknown) {
  if (value instanceof Error) return `${value.name}: ${value.message}${value.stack ? `\n${value.stack}` : ''}`;
  return typeof value === 'string' ? value : `(${typeof value})`;
}

export function logProblem(kind: string, ...values: unknown[]) {
  lines.push(`${new Date().toISOString()} ${kind}: ${redact(values.map(describe).join(' ')).slice(0, 2000)}`);
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
}

/** The live connection's state ("connected (websocket)", "disconnected: transport close", …). */
export function noteLiveConnection(state: string) {
  live = state;
  logProblem('live', state);
}

export const liveConnection = () => live;
export const problemLog = () => lines.join('\n');

let installed = false;
/** Starts collecting: page errors, unhandled promise failures, console errors and warnings. */
export function installProblemLog() {
  if (installed) return;
  installed = true;
  window.addEventListener('error', (event) => {
    // The message list measures rows before the screen is drawn (0.63.3); the browser then notes a harmless
    // "ResizeObserver loop" that isn't a problem.
    if (String(event.message).startsWith('ResizeObserver loop')) return;
    logProblem('error', event.error ?? event.message);
  });
  window.addEventListener('unhandledrejection', (event) => logProblem('unhandled', event.reason));
  for (const level of ['error', 'warn'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      logProblem(level, ...args);
      original(...args);
    };
  }
}
