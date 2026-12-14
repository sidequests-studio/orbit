// 0.53 (#42): text files sent in a chat can be read right there (like Discord) — the first lines show
// in a box you can open up, with the full text a click away — and downloaded as before.
import { useEffect, useState } from 'react';
import { ChevronDown, Download, FileText } from 'lucide-react';
import type { Attachment } from '../shared/types';
import { openedBlob } from './openedBlobs';

/** Read at most this much; bigger files show their beginning and say so. */
const MAX_PREVIEW_BYTES = 200_000;
const COLLAPSED_LINES = 8;
const TEXT_EXTENSIONS =
  /\.(txt|md|markdown|log|csv|tsv|json|jsonc|yaml|yml|toml|ini|cfg|conf|env\.example|xml|html|htm|css|scss|js|jsx|mjs|cjs|ts|tsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|bat|ps1|sql|lua|swift|r|srt|vtt)$/i;

/** Whether this attachment is a text file we can show. */
export function isTextAttachment(file: Pick<Attachment, 'mime' | 'name' | 'size'>) {
  if (file.size <= 0) return false;
  return (
    file.mime.startsWith('text/') ||
    ['application/json', 'application/xml', 'application/x-yaml', 'application/javascript'].includes(
      file.mime,
    ) ||
    TEXT_EXTENSIONS.test(file.name)
  );
}

export function TextFilePreview({ file }: { file: Attachment }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    // 0.68.1: a file from an encrypted chat is already opened on this device.
    const opened = openedBlob(file.url);
    void (
      opened
        ? opened.slice(0, MAX_PREVIEW_BYTES).arrayBuffer()
        : fetch(file.url, {
            credentials: 'include',
            signal: controller.signal,
            headers: { Range: `bytes=0-${MAX_PREVIEW_BYTES - 1}` },
          }).then((response) => {
            if (!response.ok && response.status !== 206) throw new Error('unavailable');
            return response.arrayBuffer();
          })
    )
      .then((buffer) => {
        if (controller.signal.aborted) return;
        const bytes = new Uint8Array(buffer).slice(0, MAX_PREVIEW_BYTES);
        const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        // Mostly unreadable characters: not really text, don't show it.
        // eslint-disable-next-line no-control-regex
        const unreadable = (decoded.match(/�|[\u0000-\u0008\u000E-\u001F]/g) ?? []).length;
        if (decoded.length && unreadable / decoded.length > 0.02) throw new Error('binary');
        setText(decoded);
      })
      .catch((error: unknown) => {
        if ((error as Error).name !== 'AbortError') setFailed(true);
      });
    return () => controller.abort();
  }, [file.url]);
  const lines = text?.split(/\r?\n/) ?? [];
  const long = lines.length > COLLAPSED_LINES;
  const shown = open ? text : lines.slice(0, COLLAPSED_LINES).join('\n');
  const truncated = file.size > MAX_PREVIEW_BYTES;
  return (
    <div className="text-file" data-open={open || undefined}>
      <div className="text-file-head">
        <FileText size={18} aria-hidden="true" />
        <span className="text-file-name">
          <span className="text-file-title" title={file.name}>
            {file.name}
          </span>
          <small>{file.size < 1024 ? `${file.size} B` : `${Math.ceil(file.size / 1024)} KB`}</small>
        </span>
        <a
          href={file.url}
          download={file.name}
          className="icon-button"
          aria-label={`Download ${file.name}`}
          title="Download"
        >
          <Download size={16} />
        </a>
      </div>
      {failed ? (
        <p className="text-file-note">This file can't be shown here — download it to read it.</p>
      ) : text === null ? (
        <p className="text-file-note">Loading…</p>
      ) : (
        <>
          <pre className="text-file-body" tabIndex={0} aria-label={`Contents of ${file.name}`}>
            {shown}
          </pre>
          {(long || truncated) && (
            <button
              type="button"
              className="text-file-toggle"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
            >
              <ChevronDown size={14} aria-hidden="true" />
              {open
                ? 'Show less'
                : `Show all${truncated ? ' (first 200 KB)' : ''} · ${lines.length.toLocaleString()} lines`}
            </button>
          )}
          {open && truncated && (
            <p className="text-file-note">
              Only the beginning is shown here. Download the file for all of it.
            </p>
          )}
        </>
      )}
    </div>
  );
}
