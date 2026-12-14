import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bug, Compass, Download, Image as ImageIcon, ImageOff, ImagePlus, Keyboard, Trash2 } from 'lucide-react';
import { version } from '../package.json';
import type { ProblemReportSummary } from '../shared/types';
import { api, ApiError, post, remove } from './api';
import { commandKeyName } from './keybinds';
import { liveConnection, logProblem, problemLog } from './problemLog';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';
import { Textarea } from './ui/textarea';
import './problemReport.css';
import { onThisDevice } from './device';

/** 0.57.6 (Day 2 #1): "Report a problem" — what happened, a picture of the Orbit window and the recent log. */
const MAX_SIDE = 2560;
// The server takes PNGs up to 8 MB; base64 is 4/3 of that.
const MAX_DATA_URL = 10_500_000;

/** Any picture as a PNG data URL, made smaller until it fits. */
export async function asPng(source: Blob | string) {
  const url = typeof source === 'string' ? source : URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    let side = Math.min(MAX_SIDE, Math.max(image.naturalWidth, image.naturalHeight));
    for (;;) {
      const scale = side / Math.max(image.naturalWidth, image.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
      const png = canvas.toDataURL('image/png');
      if (png.length <= MAX_DATA_URL || side < 600) return png;
      side = Math.round(side * 0.7);
    }
  } finally {
    if (typeof source !== 'string') URL.revokeObjectURL(url);
  }
}

export function reportDetails(): Record<string, string> {
  const desktop = window.nexusDesktop;
  return {
    'Orbit version': version,
    App: desktop
      ? desktop.trustedRemoteInterface
        ? 'Desktop app, online server'
        : onThisDevice('Desktop app, server on this PC or nearby')
      : 'Browser',
    System: navigator.userAgent,
    Window: `${window.innerWidth} × ${window.innerHeight}, zoom ${Math.round(window.devicePixelRatio * 100)} %`,
    'PC online': navigator.onLine ? 'yes' : 'no',
    'Live connection': liveConnection(),
    Language: navigator.language,
  };
}

let show: ((picture: string | null) => void) | null = null;

/** Opens "Report a problem"; the desktop app first takes a picture of the Orbit window (never the rest of the screen). */
export async function openReportProblem() {
  // Whatever opened this (Settings) closes first, so the picture shows the problem itself.
  await new Promise((resolve) => setTimeout(resolve, 350));
  let picture: string | null = null;
  try {
    const shot = await window.nexusDesktop?.captureWindow?.();
    if (shot) picture = await asPng(shot);
  } catch (error) {
    logProblem('report', 'Could not take the picture', error);
  }
  show?.(picture);
}

/** The report window; mounted once, above the workspace (it also works on the "something went wrong" screen). */
export function ReportProblemHost() {
  // undefined = closed, null = open without a picture.
  const [picture, setPicture] = useState<string | null | undefined>(undefined);
  // 0.68.5: the desktop app's picture of the window is offered, not added: it shows what's on screen (encrypted chats
  // included), and others can read reports.
  const [offered, setOffered] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [sent, setSent] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    show = (shot) => {
      setPicture(null);
      setOffered(shot);
      setText('');
      setMessage('');
      setSent(false);
    };
    return () => {
      show = null;
    };
  }, []);
  const close = () => {
    setPicture(undefined);
    setOffered(null);
  };
  const addPicture = async (file: Blob | null | undefined) => {
    if (!file?.type.startsWith('image/')) return;
    try {
      setPicture(await asPng(file));
    } catch {
      setMessage('That picture could not be read.');
    }
  };
  const send = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      await post('/problem-reports', {
        text,
        details: reportDetails(),
        log: problemLog(),
        screenshot: picture ?? null,
      });
      setSent(true);
    } catch (error) {
      setMessage(
        error instanceof ApiError && error.status === 404
          ? "This server can't take reports yet: it needs the Orbit 0.576 server update."
          : error instanceof Error
            ? error.message
            : 'Could not send the report.',
      );
    } finally {
      setBusy(false);
    }
  };
  const extras = `${Object.entries(reportDetails())
    .map(([name, value]) => `${name}: ${value}`)
    .join('\n')}\n\nRecent log:\n${problemLog() || '(nothing)'}`;
  return (
    <Modal
      open={picture !== undefined}
      onOpenChange={(value) => !value && close()}
      title="Report a problem"
      className="report-problem-dialog"
    >
      {sent ? (
        <div className="modal-form">
          <p className="settings-help" role="status">
            Thanks! Your report was sent. The person who runs this server and people in its group chats can read
            it.
          </p>
          <div className="report-actions">
            <Button className="primary-button" onClick={close}>
              Done
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="modal-form"
          onSubmit={(event) => void send(event)}
          onPaste={(event) =>
            void addPicture(
              [...event.clipboardData.items].find((item) => item.type.startsWith('image/'))?.getAsFile(),
            )
          }
        >
          {picture ? (
            <figure className="report-picture">
              <img src={picture} alt="The picture of the Orbit window that will be sent" />
              <Button type="button" className="secondary-button" onClick={() => setPicture(null)}>
                <ImageOff size={16} /> Remove picture
              </Button>
            </figure>
          ) : offered ? (
            <figure className="report-picture report-picture-offered">
              <img src={offered} alt="A picture of the Orbit window you can add" />
              <p className="settings-help">
                It shows what's on your screen — chats included, even encrypted ones. The person who runs this
                server and people in its group chats can read reports.
              </p>
              <Button type="button" className="secondary-button" onClick={() => setPicture(offered)}>
                <ImagePlus size={16} /> Add this picture
              </Button>
            </figure>
          ) : (
            <div className="report-picture report-picture-empty">
              <p className="settings-help">
                No picture. Paste a screenshot here ({commandKeyName()}+V) or add one.
              </p>
              <Button type="button" className="secondary-button" onClick={() => fileInput.current?.click()}>
                <ImagePlus size={16} /> Add a picture
              </Button>
              <input
                ref={fileInput}
                type="file"
                accept="image/*"
                hidden
                onChange={(event) => {
                  void addPicture(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
            </div>
          )}
          <label className="field">
            <span>WHAT HAPPENED?</span>
            <Textarea
              value={text}
              maxLength={5000}
              rows={5}
              autoFocus
              placeholder="What were you doing, what went wrong, and what did you expect?"
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <details className="report-extras">
            <summary>What Orbit adds</summary>
            <p className="settings-help">
              These details and Orbit's recent error log. No passwords, sign-in codes or messages.
            </p>
            <pre>{extras}</pre>
          </details>
          {message && (
            <p className="settings-help" role="alert">
              {message}
            </p>
          )}
          <div className="report-actions">
            <Button type="button" className="secondary-button" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" className="primary-button" disabled={busy || !text.trim()}>
              {busy ? 'Sending…' : 'Send report'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Settings → Help: the report button, and for whoever runs the server the reports themselves. */
export function HelpSettings({
  onReport,
  onTour,
  onShortcuts,
}: {
  onReport: () => void;
  onTour: () => void;
  onShortcuts: () => void;
}) {
  return (
    <>
      <h3>Help</h3>
      <p className="settings-help">
        Something not working? Send a report. The person who runs this server and everyone in a group chat on it
        can read reports. The desktop app adds a picture of the Orbit window (you can remove it).
      </p>
      <div className="report-actions report-actions-start">
        <Button className="secondary-button" onClick={onReport}>
          <Bug size={16} /> Report a problem…
        </Button>
        {/* 0.65.1: the welcome tour, page by page. */}
        <Button className="secondary-button" onClick={onTour}>
          <Compass size={16} /> Take the tour again
        </Button>
        {/* 0.81 (Day 1, gap day): the list Ctrl+/ shows. */}
        <Button className="secondary-button" onClick={onShortcuts}>
          <Keyboard size={16} /> Keyboard shortcuts
        </Button>
      </div>
    </>
  );
}

/**
 * Day 2 #6: Settings → Server owner (it was under Help). 0.67.2: people in a group chat see the same list under Help
 * ("Reports from everyone"), without Delete. 0.67.4: publishers get Delete there too, and both get Delete all.
 */
export function ProblemReports({ owner, canDelete = owner }: { owner: boolean; canDelete?: boolean }) {
  const queryClient = useQueryClient();
  const reports = useQuery({
    queryKey: ['problem-reports'],
    queryFn: () => api<{ reports: ProblemReportSummary[] }>('/problem-reports'),
  });
  const [confirming, setConfirming] = useState('');
  const [failed, setFailed] = useState('');
  // `id` is a report's id, or 'all'. The first press asks, the second deletes.
  const removeReport = async (id: string) => {
    if (confirming !== id) return setConfirming(id);
    setConfirming('');
    setFailed('');
    try {
      await remove(id === 'all' ? '/problem-reports' : `/problem-reports/${id}`);
      await queryClient.invalidateQueries({ queryKey: ['problem-reports'] });
    } catch (error) {
      setFailed(error instanceof Error ? error.message : 'Could not delete the report.');
    }
  };
  return (
    <>
      <h3>{owner ? 'Problem reports' : 'Reports from everyone'}</h3>
      {/* 0.59 bugs (#13–#15): .txt downloads, numbered by when they were sent; all of them in one file. */}
      <p className="settings-help">
        {owner
          ? "You run this server, so everyone's reports come here."
          : canDelete
            ? "You publish app updates on this server, so you can read and delete everyone's problem reports."
            : "You're in a group chat on this server, so you can read everyone's problem reports."}{' '}
        Each one downloads as a .txt (open it in Notepad),
        numbered by when it was sent. Download all puts every report in one .txt, oldest first. A report's picture
        downloads on its own, named after the report's id.
      </p>
      {!!reports.data?.reports.length && (
        <div className="report-actions report-actions-start">
          <a className="secondary-button problem-report-all" href="/api/problem-reports/download" download>
            <Download size={16} /> Download all ({reports.data.reports.length})
          </a>
          {canDelete && (
            <Button
              className={confirming === 'all' ? 'danger-button' : 'secondary-button'}
              onClick={() => void removeReport('all')}
              onBlur={() => confirming === 'all' && setConfirming('')}
            >
              <Trash2 size={16} />{' '}
              {confirming === 'all'
                ? `Delete all ${reports.data.reports.length}? Click again`
                : `Delete all (${reports.data.reports.length})`}
            </Button>
          )}
        </div>
      )}
      {reports.isError && (
        <p className="settings-help" role="alert">
          Could not load the reports.
        </p>
      )}
      {failed && (
        <p className="settings-help" role="alert">
          {failed}
        </p>
      )}
      {reports.data?.reports.length === 0 && <p className="settings-help">No reports yet.</p>}
      <ul className="problem-report-list">
        {reports.data?.reports.map((report) => (
          <li key={report.id}>
            <div>
              <strong>{report.from.displayName}</strong>{' '}
              <span>
                @{report.from.username} · {new Date(report.createdAt).toLocaleString()}
                {report.picture ? ' · with picture' : ''}
              </span>
              <p>{report.text}</p>
            </div>
            <a className="secondary-button" href={`/api/problem-reports/${report.id}/download`} download>
              <Download size={16} /> Download
            </a>
            {report.picture && (
              <a
                className="secondary-button"
                href={`/api/problem-reports/${report.id}/picture`}
                download={`${report.id}.png`}
                title={`Download the picture (${report.id}.png)`}
              >
                <ImageIcon size={16} /> Picture
              </a>
            )}
            {canDelete && (
              <Button
                className="secondary-button"
                aria-label={`Delete the report from ${report.from.displayName}`}
                onClick={() => void removeReport(report.id)}
              >
                <Trash2 size={16} /> {confirming === report.id ? 'Delete?' : ''}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
