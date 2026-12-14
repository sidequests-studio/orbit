// 0.40 (feedback 3): steady scrolling past pictures. Each picture's size is remembered (on this PC)
// so its space is reserved before it loads, and older pages wait for their pictures before showing.
import type { Message } from '../shared/types';

const KEY = 'nexus-image-sizes:v1';
const LIMIT = 800;
const sizes = new Map<string, { w: number; h: number }>();
try {
  const saved = JSON.parse(localStorage.getItem(KEY) ?? '[]') as [string, { w: number; h: number }][];
  if (Array.isArray(saved)) for (const [url, size] of saved.slice(-LIMIT)) sizes.set(url, size);
} catch {
  // Nothing remembered yet.
}
let saveTimer: ReturnType<typeof setTimeout> | undefined;
function remember(url: string, w: number, h: number) {
  if (!w || !h || sizes.get(url)?.w === w) return;
  sizes.delete(url);
  sizes.set(url, { w, h });
  while (sizes.size > LIMIT) sizes.delete(sizes.keys().next().value!);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      // An opened encrypted picture's blob: address lasts only until Orbit closes; it isn't kept.
      localStorage.setItem(KEY, JSON.stringify([...sizes.entries()].filter(([url]) => !url.startsWith('blob:'))));
    } catch {
      // Storage full: sizes still help for this session.
    }
  }, 1000);
}

/** The space a chat picture takes (at most 280 px tall, like the CSS), when its size is known. */
export const imageBox = (url: string, maxHeight = 280) => {
  const size = sizes.get(url);
  if (!size) return undefined;
  const width = size.h > maxHeight ? (maxHeight * size.w) / size.h : size.w;
  return { width: Math.round(width), aspectRatio: size.w / size.h };
};
export const rememberImage = (url: string, element: HTMLImageElement) =>
  remember(url, element.naturalWidth, element.naturalHeight);
/** 0.68.1: an encrypted picture's size, known from its message before it's opened. */
export const rememberImageSize = (url: string, width: number, height: number) => remember(url, width, height);

/** Loads the pictures of a page of messages (at most `timeoutMs`), so they appear already sized. */
export async function preloadImages(messages: Message[], timeoutMs = 1200) {
  const urls = messages.flatMap((message) =>
    message.attachments
      // 0.68.1: encrypted pictures are opened by the app (their size travels inside the message).
      .filter((file) => file.mime.startsWith('image/') && !file.sealedFile && !file.locked && !sizes.has(file.url))
      .map((file) => file.url),
  );
  if (!urls.length) return;
  const loads = urls.map(
    (url) =>
      new Promise<void>((resolve) => {
        const image = new Image();
        image.onload = () => {
          remember(url, image.naturalWidth, image.naturalHeight);
          resolve();
        };
        image.onerror = () => resolve();
        image.src = url;
      }),
  );
  await Promise.race([Promise.all(loads), new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
}
