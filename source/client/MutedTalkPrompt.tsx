// 0.53 (#45): talking while muted? While you're muted in a call (not deafened), the microphone is
// listened to on this PC only — nothing is sent anywhere — and after a moment of steady talking a
// small prompt offers to unmute you. Dismissed, it stays away for a while.
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { MicOff, X } from 'lucide-react';
import { microphoneConstraints, readMediaPreferences } from './mediaPreferences';
import type { HybridCall } from './useHybridCall';

/** RMS of the noise-suppressed microphone that counts as talking. */
const TALK_LEVEL = 0.03;
/** How long you have to talk before the prompt shows. */
const TALK_MS = 1200;
/** After "No, I'm fine" (or unmuting) it stays quiet this long. */
const QUIET_AFTER_DISMISS_MS = 60_000;

export function MutedTalkPrompt({ call, meId }: { call: HybridCall; meId: string }) {
  const listening = !!call.room && call.muted && !call.deafened;
  const [shown, setShown] = useState(false);
  const quietUntil = useRef(0);
  useEffect(() => {
    if (!listening) {
      setShown(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext !== 'function') return;
    let stopped = false;
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    let timer = 0;
    void (async () => {
      try {
        const preferences = readMediaPreferences(meId);
        // Always with noise suppression, so a fan or a keyboard doesn't count as talking.
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { ...microphoneConstraints(preferences), noiseSuppression: true, echoCancellation: true },
          video: false,
        });
        if (stopped) return stream.getTracks().forEach((track) => track.stop());
        context = new AudioContext();
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        context.createMediaStreamSource(stream).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        let talking = 0;
        timer = window.setInterval(() => {
          analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          for (const sample of samples) sum += sample * sample;
          const level = Math.sqrt(sum / samples.length);
          talking = level > TALK_LEVEL ? talking + 100 : Math.max(0, talking - 150);
          if (talking >= TALK_MS && Date.now() >= quietUntil.current) setShown(true);
        }, 100);
      } catch {
        // No microphone access: no prompt.
      }
    })();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      stream?.getTracks().forEach((track) => track.stop());
      void context?.close().catch(() => undefined);
    };
  }, [listening, meId]);
  const dismiss = () => {
    quietUntil.current = Date.now() + QUIET_AFTER_DISMISS_MS;
    setShown(false);
  };
  return (
    <AnimatePresence>
      {shown && listening && (
        <motion.div
          className="muted-talk-prompt"
          role="alert"
          initial={{ opacity: 0, y: 16, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.96 }}
          transition={{ type: 'spring', stiffness: 420, damping: 30 }}
        >
          <span className="muted-talk-icon" aria-hidden="true">
            <MicOff size={18} />
          </span>
          <span className="muted-talk-copy">
            <strong>Are you talking?</strong>
            <span>You're muted — nobody can hear you.</span>
          </span>
          <button
            type="button"
            className="primary-button muted-talk-unmute"
            onClick={() => {
              dismiss();
              call.toggleMute();
            }}
          >
            Unmute
          </button>
          <button type="button" className="icon-button" aria-label="Dismiss" onClick={dismiss}>
            <X size={15} />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
