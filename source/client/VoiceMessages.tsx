// 0.59 (#3): voice messages — record from the box, send, and play back with a waveform. They travel as an
// ordinary audio file (older apps show a plain audio player); the length and the waveform ride in the name.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Mic, Pause, Play, Send, Square, Trash2 } from 'lucide-react';
import type { Attachment } from '../shared/types';
import { microphoneConstraints, readMediaPreferences } from './mediaPreferences';
import { Button } from './ui/button';
import { IconButton } from './ui/IconButton';

const MAX_SECONDS = 5 * 60;
const BARS = 40;
const PLAY_EVENT = 'orbit:video-play';
const VOICE_NAME = /^voice-message-(\d{1,4}(?:\.\d)?)s(?:-([0-9a-z]{1,64}))?\.(webm|ogg)$/;

export const isVoiceMessage = (file: Pick<Attachment, 'mime' | 'name'>) =>
  file.mime.startsWith('audio/') && VOICE_NAME.test(file.name);

/** "voice-message-12.3s-<40 levels as base-36 digits>.webm" → its length and waveform. */
export function readVoiceName(name: string) {
  const match = VOICE_NAME.exec(name);
  if (!match) return null;
  const peaks = [...(match[2] ?? '')].map((digit) => parseInt(digit, 36) / 35);
  return { seconds: Number(match[1]), peaks };
}
export function voiceName(seconds: number, peaks: number[], extension: 'webm' | 'ogg') {
  const digits = peaks.map((peak) => Math.max(0, Math.min(35, Math.round(peak * 35))).toString(36)).join('');
  return `voice-message-${Math.min(9999, Math.round(seconds * 10) / 10)}s-${digits}.${extension}`;
}
/** Squeezes a level-per-moment list into a fixed number of bars, loudest moment of each slice. */
export function squeeze(levels: number[], bars = BARS) {
  if (!levels.length) return Array.from({ length: bars }, () => 0.15);
  const top = Math.max(...levels, 0.01);
  return Array.from({ length: bars }, (_, index) => {
    const from = Math.floor((index * levels.length) / bars);
    const to = Math.max(from + 1, Math.floor(((index + 1) * levels.length) / bars));
    return Math.max(0.08, Math.max(...levels.slice(from, to)) / top);
  });
}
const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** Bars kept on screen while recording; the strip shows as many as fit and scrolls on (0.60 bugs #5). */
const LIVE_BARS = 120;

/** The microphone button in the message box, and the recording bar while it records. */
// 0.60 bugs (#5): pause and go on, or stop to listen first — then send it or throw it away. The bars keep
// scrolling while you talk, in a strip that never pushes the buttons.
export function VoiceRecorder({
  userId,
  disabled,
  onSend,
  notify,
}: {
  userId: string;
  disabled: boolean;
  onSend: (file: { name: string; mime: string; blob: Blob }) => void;
  notify: (text: string) => void;
}) {
  const [recording, setRecording] = useState<{ paused: boolean } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [live, setLive] = useState<{ from: number; levels: number[] }>({ from: 0, levels: [] });
  // How many bars fit in the strip (3px bars, 3px apart).
  const barsBox = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState(LIVE_BARS);
  const shown = live.levels.slice(-fit);
  const firstShown = live.from + live.levels.length - shown.length;
  useEffect(() => {
    const box = barsBox.current;
    if (!box) return;
    const measure = () => setFit(Math.max(8, Math.min(LIVE_BARS, Math.floor((box.clientWidth + 3) / 6))));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [recording]);
  const [preview, setPreview] = useState<{ file: Attachment; blob: Blob; levels: number[] } | null>(null);
  const session = useRef<{
    recorder: MediaRecorder;
    stream: MediaStream;
    context: AudioContext;
    chunks: Blob[];
    levels: number[];
    /** What happens when it stops: listen first, send straight away, or throw it away. */
    then: 'preview' | 'send' | 'discard';
    /** Stop was pressed; the recorder hands over the last piece before it's done (a second press does nothing). */
    stopping: boolean;
    timer: number;
    /** Recorded time so far, without pauses. */
    seconds: () => number;
    pause: () => void;
    resume: () => void;
  } | null>(null);
  // While the microphone is being asked for (a second click must not open a second one), and whether the
  // box is still on screen when it answers.
  const starting = useRef(false);
  const mounted = useRef(true);
  const previewRef = useRef(preview);
  previewRef.current = preview;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Leaving the chat throws an unfinished recording (and one waiting to be sent) away and lets go of the
      // microphone.
      const current = session.current;
      session.current = null;
      if (current) {
        current.then = 'discard';
        if (current.recorder.state !== 'inactive') current.recorder.stop();
      }
      if (previewRef.current) URL.revokeObjectURL(previewRef.current.file.url);
    };
  }, []);
  async function start() {
    if (session.current || starting.current || preview) return;
    starting.current = true;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: microphoneConstraints(readMediaPreferences(userId)),
      });
    } catch {
      notify('Orbit can’t use your microphone. Check it in Settings → Voice & video.');
      return;
    } finally {
      starting.current = false;
    }
    const release = () => {
      for (const track of stream.getTracks()) track.stop();
    };
    if (!mounted.current) return release();
    const type = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')
        ? 'audio/ogg;codecs=opus'
        : '';
    let recorder: MediaRecorder;
    let context: AudioContext | undefined;
    let analyser: AnalyserNode;
    try {
      recorder = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32_000 } : undefined);
      context = new AudioContext();
      analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(stream).connect(analyser);
    } catch {
      release();
      void context?.close().catch(() => {});
      notify('Orbit can’t record a voice message here.');
      return;
    }
    const samples = new Uint8Array(analyser.fftSize);
    const startedAt = Date.now();
    let pausedFor = 0;
    let pausedAt = 0;
    const current = {
      recorder,
      stream,
      context,
      chunks: [] as Blob[],
      levels: [] as number[],
      then: 'preview' as 'preview' | 'send' | 'discard',
      stopping: false,
      timer: 0,
      seconds: () => (Date.now() - startedAt - pausedFor - (pausedAt ? Date.now() - pausedAt : 0)) / 1000,
      pause: () => {
        if (recorder.state !== 'recording') return;
        recorder.pause();
        pausedAt = Date.now();
        setRecording({ paused: true });
      },
      resume: () => {
        if (recorder.state !== 'paused') return;
        recorder.resume();
        pausedFor += Date.now() - pausedAt;
        pausedAt = 0;
        setRecording({ paused: false });
      },
    };
    session.current = current;
    // Ten level readings a second: the waveform that goes with the message, and the bars you see now.
    current.timer = window.setInterval(() => {
      if (pausedAt) return;
      analyser.getByteTimeDomainData(samples);
      let peak = 0;
      for (const value of samples) peak = Math.max(peak, Math.abs(value - 128) / 128);
      current.levels.push(peak);
      const seconds = current.seconds();
      setElapsed(seconds);
      const from = Math.max(0, current.levels.length - LIVE_BARS);
      setLive({ from, levels: current.levels.slice(from) });
      if (seconds >= MAX_SECONDS) {
        notify('Voice messages can be 5 minutes long — listen to it and send it.');
        stop('preview');
      }
    }, 100);
    recorder.ondataavailable = (event) => {
      if (event.data.size) current.chunks.push(event.data);
    };
    recorder.onstop = () => {
      // The session ends only now, so a new recording can't start while this one is still finishing; and if the
      // recorder stopped by itself (the microphone was unplugged), the recording bar goes away too.
      if (session.current === current) session.current = null;
      if (mounted.current) {
        setRecording(null);
        setLive({ from: 0, levels: [] });
      }
      window.clearInterval(current.timer);
      for (const track of current.stream.getTracks()) track.stop();
      void current.context.close().catch(() => {});
      if (current.then === 'discard') return;
      const seconds = current.seconds();
      if (seconds < 0.5 || !current.chunks.length) {
        notify('That was too short to send.');
        return;
      }
      const ogg = recorder.mimeType.startsWith('audio/ogg');
      // The plain type (no ";codecs=…"), which is what the host accepts.
      const mime = ogg ? 'audio/ogg' : 'audio/webm';
      const name = voiceName(seconds, squeeze(current.levels), ogg ? 'ogg' : 'webm');
      const blob = new Blob(current.chunks, { type: mime });
      if (current.then === 'send') return onSend({ name, mime, blob });
      if (!mounted.current) return;
      const file: Attachment = {
        id: 'voice-preview',
        name,
        mime,
        size: blob.size,
        url: URL.createObjectURL(blob),
      };
      setPreview({ file, blob, levels: current.levels });
    };
    recorder.start(1000);
    setRecording({ paused: false });
    setElapsed(0);
    setLive({ from: 0, levels: [] });
  }
  function stop(then: 'preview' | 'send' | 'discard') {
    const current = session.current;
    if (!current || current.stopping) return;
    current.stopping = true;
    current.then = then;
    if (current.recorder.state !== 'inactive') current.recorder.stop();
    else current.recorder.onstop?.call(current.recorder, new Event('stop'));
    setRecording(null);
    setLive({ from: 0, levels: [] });
  }
  function closePreview(send: boolean) {
    if (!preview) return;
    URL.revokeObjectURL(preview.file.url);
    setPreview(null);
    if (send) onSend({ name: preview.file.name, mime: preview.file.mime, blob: preview.blob });
  }
  if (preview)
    return (
      <div className="voice-recording voice-preview" role="group" aria-label="Your voice message">
        <IconButton title="Throw it away" onClick={() => closePreview(false)}>
          <Trash2 size={17} />
        </IconButton>
        <VoicePlayer file={preview.file} levels={preview.levels} />
        <Button className="send-button" title="Send voice message" onClick={() => closePreview(true)}>
          <Send size={17} />
        </Button>
      </div>
    );
  if (!recording)
    return (
      <IconButton
        title="Record a voice message"
        className="voice-record-button"
        disabled={disabled || typeof MediaRecorder === 'undefined'}
        onClick={() => void start()}
      >
        <Mic size={20} />
      </IconButton>
    );
  return (
    <div
      className="voice-recording"
      data-paused={recording.paused || undefined}
      role="status"
      aria-label={recording.paused ? 'Voice message paused' : 'Recording a voice message'}
    >
      <span className="voice-recording-dot" aria-hidden="true" />
      <span className="voice-recording-time">{clock(elapsed)}</span>
      {/* As many bars as fit: the strip fills from the left, then slides on with the newest on the right. */}
      <span ref={barsBox} className="voice-recording-bars" aria-hidden="true">
        {shown.map((level, index) => (
          <i key={firstShown + index} style={{ height: `${Math.max(12, Math.min(100, level * 260))}%` }} />
        ))}
      </span>
      <IconButton title="Throw away" onClick={() => stop('discard')}>
        <Trash2 size={17} />
      </IconButton>
      {recording.paused ? (
        <IconButton title="Go on recording" onClick={() => session.current?.resume()}>
          <Mic size={17} />
        </IconButton>
      ) : (
        <IconButton title="Pause" onClick={() => session.current?.pause()}>
          <Pause size={17} />
        </IconButton>
      )}
      <IconButton title="Stop and listen" className="voice-stop" onClick={() => stop('preview')}>
        <Square size={15} />
      </IconButton>
      <Button className="send-button" title="Send voice message" onClick={() => stop('send')}>
        <Send size={17} />
      </Button>
    </div>
  );
}

/**
 * 0.63.2 (report 4): the recorded levels as `count` bars across the strip — the loudest of each slice when there are
 * more levels than bars, in between two levels when there are fewer.
 */
export function stretch(levels: number[], count: number) {
  if (!levels.length) return Array.from({ length: count }, () => 0);
  return Array.from({ length: count }, (_, index) => {
    if (levels.length >= count) {
      const from = Math.floor((index * levels.length) / count);
      return Math.max(...levels.slice(from, Math.max(from + 1, Math.floor(((index + 1) * levels.length) / count))));
    }
    const at = count > 1 ? (index * (levels.length - 1)) / (count - 1) : 0;
    const low = Math.floor(at);
    const high = Math.min(levels.length - 1, low + 1);
    return levels[low] + (levels[high] - levels[low]) * (at - low);
  });
}

/**
 * A voice message in the chat: play/pause, the waveform you can click to jump, length and speed.
 * 0.63.2 (report 4): with `levels` (your own, before sending) it draws the bars you saw while recording.
 */
export function VoicePlayer({ file, levels }: { file: Attachment; levels?: number[] }) {
  const info = useMemo(() => readVoiceName(file.name), [file.name]);
  const audio = useRef<HTMLAudioElement>(null);
  const wave = useRef<HTMLButtonElement>(null);
  const [playing, setPlaying] = useState(false);
  // 0.65.2: still fetching (pressed Play or jumped ahead and the sound hasn't arrived yet) — the button shows it.
  const [waiting, setWaiting] = useState(false);
  const [position, setPosition] = useState(0);
  const [speed, setSpeed] = useState(1);
  // As many 3 px bars (3 px apart) as fit, like the recording strip.
  const [fit, setFit] = useState(0);
  useEffect(() => {
    const box = wave.current;
    if (!levels || !box) return;
    const measure = () => setFit(Math.max(8, Math.floor((box.clientWidth + 3) / 6)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [levels]);
  const length = info?.seconds ?? 0;
  const live = levels && fit ? stretch(levels, fit) : null;
  const peaks = live ?? (info?.peaks.length ? info.peaks : squeeze([]));
  useEffect(() => {
    const other = (event: Event) => {
      if ((event as CustomEvent).detail !== audio.current) audio.current?.pause();
    };
    window.addEventListener(PLAY_EVENT, other);
    return () => window.removeEventListener(PLAY_EVENT, other);
  }, []);
  useEffect(() => {
    if (audio.current) audio.current.playbackRate = speed;
  }, [speed]);
  const progress = length ? Math.min(1, position / length) : 0;
  // 0.65.2: nothing is fetched until it's needed, but the whole message (they're small) is fetched as soon as the
  // pointer (or the keyboard) comes to it. Play then starts at once, and jumping ahead doesn't wait: a recorded
  // voice message has no index to jump with, so the player has to read everything before the place first.
  const warm = () => {
    const element = audio.current;
    if (element?.preload !== 'none' || !element.paused || element.readyState > 0) return;
    element.preload = 'auto';
    element.load();
  };
  return (
    <div
      className="voice-player"
      data-playing={playing || undefined}
      data-waiting={waiting || undefined}
      onPointerEnter={warm}
      onFocus={warm}
    >
      <audio
        ref={audio}
        src={file.url}
        preload="none"
        onPlay={() => {
          setPlaying(true);
          window.dispatchEvent(new CustomEvent(PLAY_EVENT, { detail: audio.current }));
        }}
        onPause={() => {
          setPlaying(false);
          setWaiting(false);
        }}
        onWaiting={() => setWaiting(true)}
        onPlaying={() => setWaiting(false)}
        onError={() => setWaiting(false)}
        onEnded={() => {
          setPlaying(false);
          setPosition(0);
        }}
        onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
      />
      <IconButton
        title={playing ? 'Pause' : 'Play voice message'}
        className="voice-play"
        onClick={() => {
          const element = audio.current;
          if (!element) return;
          if (element.paused) void element.play().catch(() => {});
          else element.pause();
        }}
      >
        {playing ? <Pause size={17} /> : <Play size={17} />}
      </IconButton>
      <button
        ref={wave}
        type="button"
        className="voice-wave"
        data-live={levels ? true : undefined}
        aria-label="Jump in the voice message"
        onClick={(event) => {
          const element = audio.current;
          if (!element || !length) return;
          const box = event.currentTarget.getBoundingClientRect();
          const at = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * length;
          element.currentTime = at;
          setPosition(at);
          if (element.paused) void element.play().catch(() => {});
        }}
      >
        {peaks.map((peak, index) => (
          <i
            key={index}
            data-played={index / peaks.length < progress || undefined}
            style={{ height: live ? `${Math.max(12, Math.min(100, peak * 260))}%` : `${Math.round(18 + peak * 82)}%` }}
          />
        ))}
      </button>
      <span className="voice-time">{clock(playing || position ? position : length)}</span>
      <button
        type="button"
        className="voice-speed"
        title="Playback speed"
        onClick={() => setSpeed((value) => (value === 1 ? 1.5 : value === 1.5 ? 2 : 1))}
      >
        {speed}×
      </button>
    </div>
  );
}
