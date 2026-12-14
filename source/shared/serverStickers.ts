// 0.81 (release): a server's own stickers. A message carries `<sticker:id>` inside its sealed text; readers' apps
// fetch the picture from the host (members of that server only), so a removed sticker reads "Sticker removed".
export const STICKER_LIMITS = {
  name: 30,
  perServer: 30,
  bytes: 512 * 1024,
  /** The largest picture side the host keeps (it shows at most 320 × 320). */
  side: 1024,
} as const;
/** PNG covers APNG (same signature). */
export const STICKER_MIMES = ['image/png', 'image/gif', 'image/webp'] as const;

export type ServerSticker = { id: string; name: string; url: string };

export const STICKER_TOKEN = /<sticker:([0-9a-f]{16})>/g;
export const stickerToken = (id: string) => `<sticker:${id}>`;
/** The sticker a message is, when its whole text is one sticker token. */
export const stickerIdOf = (body: string) => /^<sticker:([0-9a-f]{16})>$/.exec(body.trim())?.[1] ?? null;
