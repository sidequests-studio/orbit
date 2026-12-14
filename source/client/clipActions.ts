// 0.62 (#3): what to do with a clip — save it on this PC, and/or send it to a chat.
import { sendTo } from './e2ee';
import { uploadAttachment } from './e2eeFiles';
import { saveFile } from './overlays';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));

export function saveClip(clip: Blob, name: string) {
  const url = URL.createObjectURL(clip);
  saveFile(url, name);
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function sendClip(
  clip: Blob,
  name: string,
  chat: { type: 'channel' | 'conversation'; id: string },
) {
  try {
    // 0.68.1: sealed first when the chat is encrypted.
    const { id } = await uploadAttachment(chat.type, clip, name, { mime: clip.type || 'video/webm' });
    await sendTo(chat, {
      body: '',
      attachmentIds: [id],
      mentionRefs: [],
      clientNonce: crypto.randomUUID(),
    });
    notify('Clip sent');
  } catch (error) {
    notify(error instanceof Error ? error.message : 'Could not send the clip');
  }
}
