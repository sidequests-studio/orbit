import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Socket } from 'socket.io-client';
import { api } from './api';
import { createRecordingCapture, type RecordingInputs } from './recordingCapture';
import { chooseRecordingOutput, type RecordingOutput } from './recordingOutput';
import { SCREEN_PRESETS, type ScreenPreset } from './mediaPreferences';
import { useBranding } from './BrandingProvider';

type Scope = { type: 'channel' | 'conversation'; id: string };
type Notice = { userId: string; recordingId: string; startedAt: number; expiresAt: number };
type Session = {
  recorder: MediaRecorder;
  output: RecordingOutput;
  capture: ReturnType<typeof createRecordingCapture>;
  finished: Promise<void>;
  writes: Promise<void>;
  failure: Error | null;
  pending: number;
  timer: ReturnType<typeof setInterval>;
};
export function useCallRecording(
  scope: Scope,
  userId: string,
  socket: Socket | null,
  inputs: RecordingInputs,
  preset: ScreenPreset,
) {
  const client = useQueryClient();
  const branding = useBranding();
  const current = useRef(inputs);
  current.current = inputs;
  const session = useRef<Session | null>(null);
  const mounted = useRef(false);
  const generation = useRef(0);
  const starting = useRef<Promise<void> | null>(null);
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'stopping'>('idle');
  const [error, setError] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [bytes, setBytes] = useState(0);
  const [saved, setSaved] = useState<{
    name: string;
    path?: string;
    previousBackup?: string;
    reveal?: () => Promise<void>;
  } | null>(null);
  const path = `/call-recordings/${scope.type}/${scope.id}`;
  const key = ['recording-notices', scope.type, scope.id, userId];
  const notices = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api<Notice[]>(path, { signal, headers: { 'X-Nexus-Account': userId } }),
    refetchInterval: 5000,
  });
  const announce = (output: RecordingOutput, active: boolean) =>
    api(path, {
      method: 'POST',
      body: JSON.stringify({ active, recordingId: output.id }),
      signal: AbortSignal.timeout(5000),
      headers: { 'X-Nexus-Account': userId },
    });
  const stopActive = () => {
    const active = session.current;
    if (!active) return Promise.resolve();
    if (mounted.current) setPhase('stopping');
    if (active.recorder.state !== 'inactive') active.recorder.stop();
    return active.finished;
  };
  const stopRef = useRef<() => Promise<void>>(async () => {});
  stopRef.current = async () => {
    generation.current++;
    await starting.current;
    await stopActive();
  };
  /** `prepared`: the file already chosen (a browser's save dialog has to open straight after the click). */
  async function start(prepared?: RecordingOutput) {
    if (starting.current || session.current) {
      void prepared?.abort().catch(() => null);
      return;
    }
    const token = ++generation.current;
    setPhase('starting');
    setError('');
    setSaved(null);
    setBytes(0);
    setElapsed(0);
    const task = (async () => {
      let output: RecordingOutput | null = null;
      let capture: ReturnType<typeof createRecordingCapture> | null = null;
      let announced = false;
      try {
        const mimeType = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'].find(
          (type) => MediaRecorder.isTypeSupported(type),
        );
        if (!mimeType) throw new Error('WebM recording is unavailable on this device');
        capture = createRecordingCapture(() => current.current, SCREEN_PRESETS[preset]);
        let audioFailure: unknown;
        const resumed = capture.resumeAudio().catch((cause) => {
          audioFailure = cause;
        });
        output = prepared ?? (await chooseRecordingOutput(branding.name));
        if (!output) return;
        if (token !== generation.current || !mounted.current) return;
        await resumed;
        if (audioFailure) throw audioFailure;
        const recorder = new MediaRecorder(capture.stream, {
          mimeType,
          videoBitsPerSecond: SCREEN_PRESETS[preset].maxBitrate,
          audioBitsPerSecond: 128000,
        });
        await announce(output, true);
        announced = true;
        if (token !== generation.current || !mounted.current || !socket?.connected) return;
        const destination = output,
          media = capture;
        let finish: () => void;
        const finished = new Promise<void>((resolve) => {
          finish = resolve;
        });
        const startedAt = performance.now();
        let heartbeatBusy = false;
        let heartbeatAt = startedAt;
        const active: Session = {
          recorder,
          output,
          capture,
          finished,
          writes: Promise.resolve(),
          pending: 0,
          failure: null,
          timer: setInterval(() => {
            if (mounted.current) setElapsed(Math.floor((performance.now() - startedAt) / 1000));
            if (media.error && !active.failure) {
              active.failure = media.error;
              void stopActive();
            }
            if (
              !heartbeatBusy &&
              performance.now() - heartbeatAt >= 10000 &&
              recorder.state === 'recording'
            ) {
              heartbeatBusy = true;
              heartbeatAt = performance.now();
              void announce(destination, true)
                .catch((cause) => {
                  active.failure = new Error(
                    `Recording stopped because the participant notice could not be maintained. ${cause instanceof Error ? cause.message : ''}`,
                  );
                  void stopActive();
                })
                .finally(() => {
                  heartbeatBusy = false;
                });
            }
          }, 500),
        };
        session.current = active;
        recorder.ondataavailable = (event) => {
          if (!event.data.size || active.failure) return;
          if (active.pending + event.data.size > 16 * 1024 * 1024) {
            active.failure = new Error(
              'Recording stopped because saving could not keep up. Any written data will be preserved.',
            );
            void stopActive();
            return;
          }
          active.pending += event.data.size;
          active.writes = active.writes
            .then(async () => {
              if (!active.failure) {
                const written = await destination.write(event.data);
                if (mounted.current) setBytes(written);
              }
            })
            .catch((cause) => {
              active.failure = cause instanceof Error ? cause : new Error('Recording could not be saved');
              void stopActive();
            })
            .finally(() => {
              active.pending -= event.data.size;
            });
        };
        recorder.onerror = () => {
          active.failure = new Error('The media recorder failed');
          void stopActive();
        };
        recorder.onstop = () => {
          clearInterval(active.timer);
          media.close();
          void announce(destination, false).catch(() => {});
          void (async () => {
            try {
              await active.writes;
              if (active.failure) {
                const partial = await destination.abort();
                throw new Error(
                  `${active.failure.message}${partial ? ` A partial file was saved at ${partial}` : ''}`,
                );
              }
              const result = await destination.finish();
              if (mounted.current) setSaved({ ...result, reveal: destination.reveal });
            } catch (cause) {
              if (mounted.current)
                setError(cause instanceof Error ? cause.message : 'Recording could not finish');
            } finally {
              session.current = null;
              if (mounted.current) setPhase('idle');
              void client.invalidateQueries({ queryKey: key });
              finish!();
            }
          })();
        };
        try {
          recorder.start(1000);
        } catch (cause) {
          clearInterval(active.timer);
          session.current = null;
          finish!();
          throw cause;
        }
        output = null;
        capture = null;
        setPhase('recording');
        void client.invalidateQueries({ queryKey: key });
      } catch (cause) {
        if (mounted.current) setError(cause instanceof Error ? cause.message : 'Could not start recording');
      } finally {
        if (output) {
          if (announced) void announce(output, false).catch(() => {});
          await output.abort().catch(() => null);
        }
        capture?.close();
        if (!session.current && mounted.current) setPhase('idle');
      }
    })();
    starting.current = task;
    await task;
    if (starting.current === task) starting.current = null;
  }
  useEffect(() => {
    mounted.current = true;
    const native = window.nexusDesktop?.recordings;
    const removeStop = native?.onStopRequest(() => stopRef.current());
    const disconnected = () => void stopRef.current();
    socket?.on('disconnect', disconnected);
    const changed = (event: Scope) => {
      if (event.type === scope.type && event.id === scope.id)
        void client.invalidateQueries({ queryKey: ['recording-notices', scope.type, scope.id, userId] });
    };
    socket?.on('call:recording-changed', changed);
    const unload = (event: BeforeUnloadEvent) => {
      if (session.current || starting.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', unload);
    return () => {
      mounted.current = false;
      removeStop?.();
      socket?.off('disconnect', disconnected);
      socket?.off('call:recording-changed', changed);
      window.removeEventListener('beforeunload', unload);
      void stopRef.current();
    };
  }, [client, scope.type, scope.id, socket, userId]);
  return {
    phase,
    start,
    choose: () => chooseRecordingOutput(branding.name),
    stop: () => stopRef.current(),
    notices,
    error,
    elapsed,
    bytes,
    saved,
    supported:
      'MediaRecorder' in window &&
      (!!window.nexusDesktop?.recordings || (!window.nexusDesktop && !!window.showSaveFilePicker)),
  };
}
