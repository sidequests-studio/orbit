// 0.51: Orbit's own video player for video attachments — big play button, seek bar with what's
// loaded, time, volume (remembered), speed, download and fullscreen, with keyboard shortcuts:
// Space/K play-pause, F fullscreen, M mute, ←/→ 5 s, ↑/↓ volume. Controls fade out while playing.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Download, Maximize, Minimize, Pause, Play, Volume1, Volume2, VolumeX } from 'lucide-react';

const VOLUME_KEY = 'orbit-video-volume';
const SPEEDS = [0.5, 1, 1.25, 1.5, 2];
/** Another player started: the others pause, so only one video talks at a time. */
const PLAY_EVENT = 'orbit:video-play';

export function formatVideoTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = String(whole % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}` : `${minutes}:${secs}`;
}

function savedVolume() {
  try {
    const value = Number(localStorage.getItem(VOLUME_KEY));
    return localStorage.getItem(VOLUME_KEY) !== null && value >= 0 && value <= 1 ? value : 1;
  } catch {
    return 1;
  }
}

export function VideoPlayer({ src, name }: { src: string; name: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const idleTimer = useRef(0);
  const id = useRef(Math.random().toString(36).slice(2));
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(savedVolume);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [idle, setIdle] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    element.volume = volume;
    element.muted = muted;
  }, [volume, muted]);
  useEffect(() => {
    if (video.current) video.current.playbackRate = speed;
  }, [speed]);
  useEffect(() => {
    const onFullscreen = () => setFullscreen(document.fullscreenElement === frame.current);
    const onOtherPlay = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id.current) video.current?.pause();
    };
    document.addEventListener('fullscreenchange', onFullscreen);
    window.addEventListener(PLAY_EVENT, onOtherPlay);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreen);
      window.removeEventListener(PLAY_EVENT, onOtherPlay);
      window.clearTimeout(idleTimer.current);
    };
  }, []);

  const wake = () => {
    setIdle(false);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setIdle(true), 2500);
  };
  const toggle = () => {
    const element = video.current;
    if (!element) return;
    if (element.paused || element.ended) void element.play().catch(() => setFailed(true));
    else element.pause();
  };
  const seek = (to: number) => {
    const element = video.current;
    if (!element || !Number.isFinite(element.duration)) return;
    element.currentTime = Math.min(Math.max(0, to), element.duration);
    setTime(element.currentTime);
  };
  const changeVolume = (value: number) => {
    const next = Math.min(1, Math.max(0, value));
    setVolume(next);
    setMuted(next === 0);
    try {
      localStorage.setItem(VOLUME_KEY, String(next));
    } catch {
      // Storage unavailable: the volume just isn't remembered.
    }
  };
  const toggleFullscreen = () => {
    if (document.fullscreenElement === frame.current) void document.exitFullscreen().catch(() => {});
    else void frame.current?.requestFullscreen().catch(() => {});
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (
      event.target instanceof HTMLInputElement &&
      event.target.type === 'range' &&
      event.key.startsWith('Arrow')
    )
      return;
    const key = event.key.toLowerCase();
    if (key === ' ' || key === 'k') toggle();
    else if (key === 'f') toggleFullscreen();
    else if (key === 'm') setMuted((value) => !value);
    else if (key === 'arrowright') seek(time + 5);
    else if (key === 'arrowleft') seek(time - 5);
    else if (key === 'arrowup') changeVolume(volume + 0.1);
    else if (key === 'arrowdown') changeVolume(volume - 0.1);
    else return;
    event.preventDefault();
    event.stopPropagation();
    wake();
  };

  if (failed && !started)
    return (
      <div className="video-player video-failed" role="group" aria-label={`Video ${name}`}>
        <span>This video can't be played here.</span>
        <a href={src} download={name}>
          <Download size={15} /> Download it
        </a>
      </div>
    );
  const progress = duration ? (time / duration) * 100 : 0;
  const loaded = duration ? (buffered / duration) * 100 : 0;
  const quiet = muted || volume === 0;
  return (
    <div
      ref={frame}
      className={`video-player${playing ? ' playing' : ''}${fullscreen ? ' fullscreen' : ''}${idle && playing ? ' idle' : ''}`}
      role="group"
      aria-label={`Video ${name}`}
      tabIndex={0}
      onKeyDown={onKey}
      onMouseMove={wake}
      onMouseLeave={() => playing && setIdle(true)}
    >
      <video
        ref={video}
        src={src}
        preload="metadata"
        playsInline
        onClick={toggle}
        onDoubleClick={toggleFullscreen}
        onPlay={() => {
          setPlaying(true);
          setStarted(true);
          wake();
          window.dispatchEvent(new CustomEvent(PLAY_EVENT, { detail: id.current }));
        }}
        onPause={() => {
          setPlaying(false);
          setIdle(false);
        }}
        onEnded={() => setPlaying(false)}
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        onDurationChange={(event) => setDuration(event.currentTarget.duration)}
        onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
        onProgress={(event) => {
          const ranges = event.currentTarget.buffered;
          if (ranges.length) setBuffered(ranges.end(ranges.length - 1));
        }}
        onError={() => setFailed(true)}
      />
      {!playing && (
        <button type="button" className="video-big-play" aria-label="Play video" onClick={toggle}>
          <Play size={30} fill="currentColor" />
        </button>
      )}
      <div className="video-controls" onDoubleClick={(event) => event.stopPropagation()}>
        <input
          className="video-seek"
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(time, duration || 0)}
          aria-label="Seek"
          aria-valuetext={`${formatVideoTime(time)} of ${formatVideoTime(duration)}`}
          style={{ ['--progress' as string]: `${progress}%`, ['--loaded' as string]: `${loaded}%` }}
          onChange={(event) => seek(Number(event.target.value))}
        />
        <div className="video-bar">
          <button
            type="button"
            aria-label={playing ? 'Pause' : 'Play'}
            title={playing ? 'Pause (K)' : 'Play (K)'}
            onClick={toggle}
          >
            {playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
          </button>
          <div className="video-volume">
            <button
              type="button"
              aria-label={quiet ? 'Unmute' : 'Mute'}
              title={quiet ? 'Unmute (M)' : 'Mute (M)'}
              onClick={() => (volume === 0 ? changeVolume(0.5) : setMuted((value) => !value))}
            >
              {quiet ? <VolumeX size={17} /> : volume < 0.5 ? <Volume1 size={17} /> : <Volume2 size={17} />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={quiet ? 0 : volume}
              aria-label="Volume"
              style={{ ['--progress' as string]: `${(quiet ? 0 : volume) * 100}%` }}
              onChange={(event) => changeVolume(Number(event.target.value))}
            />
          </div>
          <span className="video-time">
            {formatVideoTime(time)} / {formatVideoTime(duration)}
          </span>
          <span className="video-spacer" />
          <button
            type="button"
            className="video-speed"
            aria-label={`Playback speed ${speed}×`}
            title="Playback speed"
            onClick={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])}
          >
            {speed}×
          </button>
          <a href={src} download={name} aria-label="Download video" title="Download">
            <Download size={16} />
          </a>
          <button
            type="button"
            aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            title={fullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
            onClick={toggleFullscreen}
          >
            {fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
          </button>
        </div>
      </div>
    </div>
  );
}
