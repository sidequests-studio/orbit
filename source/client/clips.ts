// 0.62 (Day 1 #3): "Clip the last 30 seconds" of any screen share you can see. With clips on (Voice & video
// settings), each share is recorded into memory as it plays, keeping only the last half minute; a clip is the
// recording's header plus everything from the first new cluster (they start on a key frame) of that half minute.
// 0.63.2: recorded as MP4 where the PC can (its fragments start on key frames the same way).
import { useEffect } from 'react';

type Chunk = { at: number; blob: Blob };
/** `first` holds the file's header (and maybe the start of the first cluster); `chunks` the last half minute after it. */
type Ring = { recorder: MediaRecorder; mime: string; first: Chunk | null; chunks: Chunk[] };
const rings = new Map<string, Ring>();
export const CLIP_SECONDS = 30;
// 0.63.2 (report 2): MP4 first (what other apps and phones play); WebM where a PC can't record MP4.
const MIMES = [
  'video/mp4;codecs=avc1.64001F,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=h264,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

/**
 * Chrome records MP4 as a header (ftyp + moov), then a fragment (moof + mdat) from each key frame. Where the first
 * fragment starts (a "moof" box whose first child is "mfhd"), or -1.
 */
export function fragmentStart(bytes: Uint8Array, from = 0) {
  const is = (at: number, type: string) => [...type].every((letter, index) => bytes[at + index] === letter.charCodeAt(0));
  for (let index = Math.max(from, 4); index + 12 <= bytes.length; index++)
    if (is(index, 'moof') && is(index + 8, 'mfhd')) return index - 4;
  return -1;
}

/** One MP4 file: the header, then the kept fragments, their times moved so the clip starts at 0:00. */
export function joinMp4Clip(header: Uint8Array, kept: Uint8Array) {
  const start = fragmentStart(kept);
  if (start < 0) return null;
  const clip = new Uint8Array(header.length + kept.length - start);
  clip.set(header);
  clip.set(kept.subarray(start), header.length);
  const view = new DataView(clip.buffer);
  const type = (at: number) => String.fromCharCode(...clip.subarray(at + 4, at + 8));
  const firstTime = new Map<number, bigint>();
  // Boxes: top level (moof, mdat …), then moof → traf → tfhd (track id) and tfdt (the fragment's start time).
  const walk = (from: number, to: number) => {
    let track = 0;
    for (let at = from; at + 8 <= to; ) {
      const size = view.getUint32(at);
      if (size < 8 || at + size > to) return;
      const kind = type(at);
      if (kind === 'moof' || kind === 'traf') walk(at + 8, at + size);
      if (kind === 'tfhd') track = view.getUint32(at + 12);
      if (kind === 'tfdt') {
        const wide = clip[at + 8] === 1;
        const time = wide ? view.getBigUint64(at + 12) : BigInt(view.getUint32(at + 12));
        if (!firstTime.has(track)) firstTime.set(track, time);
        const moved = time > firstTime.get(track)! ? time - firstTime.get(track)! : 0n;
        if (wide) view.setBigUint64(at + 12, moved);
        else view.setUint32(at + 12, Number(moved));
      }
      at += size;
    }
  };
  walk(header.length, clip.length);
  return clip;
}

const CLUSTER = [0x1f, 0x43, 0xb6, 0x75];
/** Where the first WebM cluster starts (its id, then its timestamp element 0xE7 within the next 12 bytes), or -1. */
export function clusterStart(bytes: Uint8Array, from = 0) {
  for (let index = from; index + 4 < bytes.length; index++) {
    if (bytes[index] !== CLUSTER[0] || bytes[index + 1] !== CLUSTER[1]) continue;
    if (bytes[index + 2] !== CLUSTER[2] || bytes[index + 3] !== CLUSTER[3]) continue;
    for (let next = index + 5; next < Math.min(bytes.length, index + 17); next++) if (bytes[next] === 0xe7) return index;
  }
  return -1;
}

/** One file: the header, then the kept bytes from their first whole cluster. Null when there is no whole cluster yet. */
export function joinClip(header: Uint8Array, kept: Uint8Array) {
  const start = clusterStart(kept);
  if (start < 0) return null;
  const clip = new Uint8Array(header.length + kept.length - start);
  clip.set(header);
  clip.set(kept.subarray(start), header.length);
  return clip;
}

function startRing(track: MediaStreamTrack, audio: MediaStreamTrack[]) {
  const mime = MIMES.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
  const options = {
    mimeType: mime,
    videoBitsPerSecond: 3_000_000,
    audioBitsPerSecond: 128_000,
    // A key frame every second, so a clip starts within a second of 30 s ago.
    videoKeyFrameIntervalDuration: 1000,
  } as MediaRecorderOptions;
  const recorder = new MediaRecorder(new MediaStream([track, ...audio]), options);
  const ring: Ring = { recorder, mime: recorder.mimeType || 'video/webm', first: null, chunks: [] };
  recorder.ondataavailable = (event) => {
    if (!event.data.size) return;
    const now = Date.now();
    if (!ring.first) {
      ring.first = { at: now, blob: event.data };
      return;
    }
    ring.chunks.push({ at: now, blob: event.data });
    while (ring.chunks.length && ring.chunks[0].at < now - (CLIP_SECONDS + 2) * 1000) ring.chunks.shift();
  };
  recorder.start(1000);
  return ring;
}

/** Keeps the last half minute of each of these screen shares while `enabled`. */
export function useClipRecorders(streams: (MediaStream | null)[], enabled: boolean) {
  const tracks = enabled
    ? streams.flatMap((stream) => stream?.getVideoTracks().filter((track) => track.readyState === 'live') ?? [])
    : [];
  const key = tracks.map((track) => track.id).join(',');
  useEffect(() => {
    if (typeof MediaRecorder !== 'function') return;
    for (const stream of streams) {
      const video = stream?.getVideoTracks().find((track) => track.readyState === 'live');
      if (!enabled || !video || rings.has(video.id)) continue;
      try {
        rings.set(video.id, startRing(video, stream!.getAudioTracks()));
      } catch {
        // This share can't be recorded here (no codec); its clip button says so.
      }
    }
    const wanted = new Set(key.split(','));
    for (const [id, ring] of rings)
      if (!wanted.has(id)) {
        if (ring.recorder.state !== 'inactive') ring.recorder.stop();
        rings.delete(id);
      }
    // Recorders follow the track list (the key); the streams themselves keep the same objects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  useEffect(
    () => () => {
      for (const ring of rings.values()) if (ring.recorder.state !== 'inactive') ring.recorder.stop();
      rings.clear();
    },
    [],
  );
}

/** The last half minute of this share as a video file, or null if it isn't being kept. */
export async function clipOf(stream: MediaStream | null): Promise<Blob | null> {
  const track = stream?.getVideoTracks().find((item) => rings.has(item.id));
  const ring = track ? rings.get(track.id) : undefined;
  if (!ring?.first) return null;
  if (ring.recorder.state === 'recording') ring.recorder.requestData();
  await new Promise((resolve) => window.setTimeout(resolve, 150));
  const since = Date.now() - CLIP_SECONDS * 1000;
  const mp4 = ring.mime.startsWith('video/mp4');
  const first = new Uint8Array(await ring.first.blob.arrayBuffer());
  const headerEnd = mp4 ? fragmentStart(first) : clusterStart(first);
  const header = headerEnd < 0 ? first : first.subarray(0, headerEnd);
  // Shared for under half a minute: the clip starts at the beginning.
  const kept = [
    ...(ring.first.at >= since && headerEnd >= 0 ? [new Blob([first.subarray(headerEnd)])] : []),
    ...ring.chunks.filter((chunk) => chunk.at >= since).map((chunk) => chunk.blob),
  ];
  const keptBytes = new Uint8Array(await new Blob(kept).arrayBuffer());
  const clip = mp4 ? joinMp4Clip(header, keptBytes) : joinClip(header, keptBytes);
  return clip ? new Blob([clip], { type: ring.mime.split(';')[0] }) : null;
}
