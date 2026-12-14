export type RecordingSource = {
  key: string;
  label: string;
  stream: MediaStream | null;
  local: boolean;
  screen: boolean;
};
export type RecordingInputs = {
  sources: RecordingSource[];
  muted: boolean;
  deafened: boolean;
  outputVolume: number;
};
export function createRecordingCapture(
  getInputs: () => RecordingInputs,
  quality: { width: number; height: number; frameRate: number },
) {
  const canvas = document.createElement('canvas');
  canvas.width = quality.width;
  canvas.height = quality.height;
  const drawing = canvas.getContext('2d');
  if (!drawing) throw new Error('This computer could not prepare recording video');
  const audio = new AudioContext();
  const destination = audio.createMediaStreamDestination();
  const compressor = audio.createDynamicsCompressor();
  compressor.threshold.value = -6;
  compressor.knee.value = 6;
  compressor.ratio.value = 8;
  compressor.connect(destination);
  // Keep an audio track present when microphones disappear or everyone is muted.
  const silence = audio.createConstantSource();
  silence.offset.value = 0;
  silence.connect(compressor);
  silence.start();
  const sounds = new Map<
    string,
    { track: MediaStreamTrack; node: MediaStreamAudioSourceNode; gain: GainNode }
  >();
  const videos = new Map<string, { track: MediaStreamTrack; element: HTMLVideoElement }>();
  function update() {
    const inputs = getInputs();
    const wantedSounds = new Set<string>();
    const wantedVideos = new Set<string>();
    for (const source of inputs.sources) {
      for (const track of source.stream?.getAudioTracks().filter((track) => track.readyState === 'live') ??
        []) {
        if (wantedSounds.has(track.id)) continue;
        wantedSounds.add(track.id);
        let sound = sounds.get(track.id);
        if (sound && sound.track !== track) {
          sound.node.disconnect();
          sound.gain.disconnect();
          sounds.delete(track.id);
          sound = undefined;
        }
        if (!sound) {
          const node = audio.createMediaStreamSource(new MediaStream([track]));
          const gain = audio.createGain();
          node.connect(gain);
          gain.connect(compressor);
          sound = { track, node, gain };
          sounds.set(track.id, sound);
        }
        sound.gain.gain.value = source.local
          ? source.screen || !inputs.muted
            ? 1
            : 0
          : inputs.deafened
            ? 0
            : inputs.outputVolume / 100;
      }
      const track = source.stream?.getVideoTracks().find((track) => track.readyState === 'live');
      if (!track) continue;
      wantedVideos.add(source.key);
      let video = videos.get(source.key);
      if (video && video.track !== track) {
        video.element.pause();
        video.element.srcObject = null;
        videos.delete(source.key);
        video = undefined;
      }
      if (!video) {
        const element = document.createElement('video');
        element.muted = true;
        element.playsInline = true;
        element.srcObject = new MediaStream([track]);
        void element.play().catch(() => {});
        videos.set(source.key, { track, element });
      }
    }
    for (const [id, sound] of sounds)
      if (!wantedSounds.has(id)) {
        sound.node.disconnect();
        sound.gain.disconnect();
        sounds.delete(id);
      }
    for (const [key, video] of videos)
      if (!wantedVideos.has(key)) {
        video.element.pause();
        video.element.srcObject = null;
        videos.delete(key);
      }
    drawing!.fillStyle = '#151623';
    drawing!.fillRect(0, 0, canvas.width, canvas.height);
    const sources = inputs.sources;
    const spotlight = sources.find((source) => source.screen && videos.has(source.key));
    const columns = Math.ceil(Math.sqrt(Math.max(1, sources.length)));
    const rows = Math.ceil(Math.max(1, sources.length) / columns);
    const paint = (source: RecordingSource, x: number, y: number, width: number, height: number) => {
      const video = videos.get(source.key)?.element;
      drawing!.fillStyle = '#252738';
      drawing!.fillRect(x + 4, y + 4, width - 8, height - 8);
      if (height > 42 && video && video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        const scale = Math.min((width - 8) / video.videoWidth, (height - 38) / video.videoHeight);
        const w = video.videoWidth * scale,
          h = video.videoHeight * scale;
        drawing!.drawImage(video, x + (width - w) / 2, y + 4 + (height - 38 - h) / 2, w, h);
      }
      drawing!.fillStyle = '#f1f1fa';
      drawing!.font = `${Math.max(14, Math.round(canvas.height / 45))}px sans-serif`;
      drawing!.fillText(source.label.slice(0, 80), x + 12, y + height - 14, width - 24);
    };
    if (spotlight && sources.length <= 7) {
      const rest = sources.filter((source) => source !== spotlight);
      const sidebar = rest.length ? Math.round(canvas.width / 5) : 0;
      paint(spotlight, 0, 0, canvas.width - sidebar, canvas.height);
      rest.forEach((source, index) =>
        paint(
          source,
          canvas.width - sidebar,
          (index * canvas.height) / rest.length,
          sidebar,
          canvas.height / rest.length,
        ),
      );
    } else
      sources.forEach((source, index) =>
        paint(
          source,
          ((index % columns) * canvas.width) / columns,
          (Math.floor(index / columns) * canvas.height) / rows,
          canvas.width / columns,
          canvas.height / rows,
        ),
      );
  }
  try {
    update();
  } catch (error) {
    void audio.close();
    throw error;
  }
  const video = canvas.captureStream(quality.frameRate);
  const stream = new MediaStream([...video.getVideoTracks(), ...destination.stream.getAudioTracks()]);
  let captureError: Error | null = null;
  let closed = false;
  const timer = setInterval(() => {
    try {
      update();
    } catch (error) {
      captureError = error instanceof Error ? error : new Error('Recording capture failed');
    }
  }, 1000 / quality.frameRate);
  return {
    stream,
    resumeAudio: async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          audio.resume(),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error('Recording audio could not start. Retry from the Record button.')),
              3000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    get error() {
      return captureError;
    },
    close: () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      for (const entry of videos.values()) {
        entry.element.pause();
        entry.element.srcObject = null;
      }
      for (const track of stream.getTracks()) track.stop();
      silence.stop();
      void audio.close().catch(() => {});
    },
  };
}
