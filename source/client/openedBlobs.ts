// 0.68.1: files from encrypted chats are opened on this device into blob: addresses. Orbit's security rules don't let
// the page fetch those (connect-src: only the server), so code that needs a file's bytes again (copying a picture,
// a text file's preview, forwarding) takes them from here.
const blobs = new Map<string, Blob>();
export const rememberOpenedBlob = (url: string, blob: Blob) => void blobs.set(url, blob);
export const forgetOpenedBlob = (url: string) => void blobs.delete(url);
/** The opened file behind a blob: address made by Orbit, if it is one. */
export const openedBlob = (url: string) => blobs.get(url) ?? null;
