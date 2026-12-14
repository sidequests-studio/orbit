// 0.68.1 (Day 2, 4 Dec 2026): showing files from end-to-end encrypted chats. A sealed file is downloaded and opened
// on this device (client/e2eeFiles.ts); until then a picture keeps its space (with a tiny blurred preview from the
// message) and bigger files wait for a click. Everything else shows exactly as a readable file would.
import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { Download, FileText, Film, Lock, Music, Play } from 'lucide-react';
import type { SealedFile } from '../shared/e2ee';
import type { Attachment } from '../shared/types';
import {
  isOpening,
  openFailure,
  openSealedFile,
  openedUrl,
  openingProgress,
  subscribeOpened,
} from './e2eeFiles';
import { saveFile } from './overlays';
import { isTextAttachment } from './TextFilePreview';
import { isVoiceMessage } from './VoiceMessages';

type Kind = 'image' | 'voice' | 'audio' | 'video' | 'text' | 'file';
const MIB = 1024 * 1024;
/** Opened by themselves when they're at most this big; bigger ones (and other files) wait for a click. */
const AUTO_OPEN: Record<Kind, number> = {
  image: 30 * MIB,
  voice: 30 * MIB,
  audio: 15 * MIB,
  video: 15 * MIB,
  text: 2 * MIB,
  file: 0,
};
function kindOf(file: Attachment): Kind {
  if (file.mime.startsWith('image/')) return 'image';
  if (isVoiceMessage(file)) return 'voice';
  if (file.mime.startsWith('audio/')) return 'audio';
  if (file.mime.startsWith('video/')) return 'video';
  if (isTextAttachment(file)) return 'text';
  return 'file';
}
export const sizeLabel = (bytes: number) =>
  bytes < MIB ? `${Math.max(1, Math.ceil(bytes / 1024))} KB` : `${(bytes / MIB).toFixed(1)} MB`;
const LOCKED_HINT = 'Unlock encryption on this device to open it.';

/** A file's address to show it by: its own for a readable file; for a sealed one, once it's opened here. */
export function useOpenedFile(file: Pick<Attachment, 'id' | 'url' | 'sealedFile'>, auto: boolean) {
  const { id, url, sealedFile } = file;
  const sealedId = sealedFile ? id : null;
  const snapshot = useSyncExternalStore(subscribeOpened, () =>
    sealedId
      ? `${openedUrl(sealedId) ?? ''}\n${openingProgress(sealedId) ?? ''}\n${openFailure(sealedId) ?? ''}`
      : '',
  );
  const [opened = '', progress = '', error = ''] = snapshot.split('\n');
  useEffect(() => {
    if (auto && sealedFile && !openedUrl(id) && !openFailure(id) && !isOpening(id))
      void openSealedFile({ id, url, sealedFile }).catch(() => {});
  }, [auto, id, url, sealedFile]);
  return {
    url: sealedId ? opened || null : url,
    progress: progress ? Number(progress) : null,
    error: error || null,
    open: () => openSealedFile({ id, url, sealedFile }),
  };
}

function boxOf(meta: SealedFile) {
  if (!meta.width || !meta.height) return { width: 240, aspectRatio: '4 / 3' };
  const width = meta.height > 280 ? (280 * meta.width) / meta.height : meta.width;
  return { width: Math.round(width), aspectRatio: `${meta.width} / ${meta.height}` };
}

function LockedFile({ file }: { file: Attachment }) {
  return (
    <span className="file-attachment sealed-file" data-locked="" title={LOCKED_HINT}>
      <Lock size={20} aria-hidden="true" />
      <span>
        Encrypted file
        <small>
          {sizeLabel(file.size)} · {LOCKED_HINT}
        </small>
      </span>
    </span>
  );
}

/**
 * One file of a message. `render` draws it as before — for a sealed file with its opened (blob:) address — and the
 * gate shows its place until then.
 */
export function SealedGate({ file, render }: { file: Attachment; render: (file: Attachment) => ReactNode }) {
  const kind = kindOf(file);
  const auto = !!file.sealedFile && file.size <= AUTO_OPEN[kind];
  const { url, progress, error, open } = useOpenedFile(file, auto);
  if (file.locked) return <LockedFile file={file} />;
  if (!file.sealedFile) return <>{render(file)}</>;
  if (url) return <>{render({ ...file, url })}</>;
  const percent = progress === null ? null : Math.round(progress * 100);
  const retry = () => void open().catch(() => {});
  if (kind === 'image' && auto)
    return (
      <div className="image-attachment-wrap">
        <div className="sealed-image" style={boxOf(file.sealedFile)} role="img" aria-label={file.name}>
          {file.sealedFile.thumb && (
            <div
              className="sealed-image-thumb"
              style={{ backgroundImage: `url("${file.sealedFile.thumb}")` }}
            />
          )}
          <span className="sealed-status" role={error ? 'alert' : undefined}>
            {error ? (
              <>
                {error}
                <button type="button" onClick={retry}>
                  Try again
                </button>
              </>
            ) : (
              <>
                <Lock size={12} aria-hidden="true" />
                {percent === null ? 'Opening…' : `${percent}%`}
              </>
            )}
          </span>
        </div>
      </div>
    );
  const media = kind === 'video' || kind === 'audio' || kind === 'voice';
  const Icon = kind === 'video' ? Film : media ? Music : FileText;
  return (
    <button
      type="button"
      className="file-attachment sealed-file"
      disabled={percent !== null}
      title={error ?? undefined}
      onClick={() =>
        void open()
          .then((opened) => {
            if (!media) saveFile(opened, file.name);
          })
          .catch(() => {})
      }
    >
      <Icon size={22} aria-hidden="true" />
      <span>
        {file.name}
        <small>
          {sizeLabel(file.size)} ·{' '}
          {error ??
            (percent !== null ? `Opening… ${percent}%` : `Encrypted — ${media ? 'play' : 'download'}`)}
        </small>
      </span>
      {media ? <Play size={17} aria-hidden="true" /> : <Download size={17} aria-hidden="true" />}
    </button>
  );
}

/** A file's name as a download link (search results, the shared files list). */
export function FileLink({
  file,
  className,
  title,
  children,
}: {
  file: Attachment;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  const { url, progress, error, open } = useOpenedFile(file, false);
  if (file.locked)
    return (
      <span className={className} title={LOCKED_HINT}>
        <Lock size={12} aria-hidden="true" /> Encrypted file
      </span>
    );
  if (url)
    return (
      <a className={className} href={url} download={file.name} title={title}>
        {children}
      </a>
    );
  return (
    <a
      className={className}
      href="#"
      title={error ?? title}
      aria-busy={progress !== null}
      onClick={(event) => {
        event.preventDefault();
        void open()
          .then((opened) => saveFile(opened, file.name))
          .catch(() => {});
      }}
    >
      {children}
      {progress !== null && <small> {Math.round(progress * 100)}%</small>}
    </a>
  );
}

/** A picture's small preview button (the shared files list). */
export function ImageThumb({
  file,
  label,
  onOpen,
}: {
  file: Attachment;
  label: string;
  onOpen: (url: string) => void;
}) {
  const { url } = useOpenedFile(file, !!file.sealedFile && file.size <= AUTO_OPEN.image);
  const src = url ?? file.sealedFile?.thumb;
  return (
    <button
      type="button"
      className="header-file-thumb"
      aria-label={label}
      disabled={!url}
      onClick={() => url && onOpen(url)}
    >
      {src ? <img src={src} alt="" loading="lazy" /> : <Lock size={16} aria-hidden="true" />}
    </button>
  );
}
