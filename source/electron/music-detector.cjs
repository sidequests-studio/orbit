// 0.62 (Day 1 #5): what's playing in a music app on this PC — any app that shows in Windows' media controls
// (Spotify, a browser tab, Apple Music, VLC…). Every 10 s Windows' own PowerShell asks those controls for the
// current song; only its title and artist leave this module, and only while it is playing.

/** PowerShell that connects to Windows' media controls (`$manager`). */
const MUSIC_SETUP =
    `Add-Type -AssemblyName System.Runtime.WindowsRuntime; ` +
    `$as = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]; ` +
    `function Wait($op, $type) { $task = $as.MakeGenericMethod($type).Invoke($null, @($op)); [void]$task.Wait(5000); $task.Result }; ` +
    `$mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]; ` +
    `$propType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime]; ` +
    `$manager = Wait ($mgrType::RequestAsync()) $mgrType; `;
/** PowerShell that puts the playing song into `$out` (JSON `{ title, artist }`, or 'null'). */
const MUSIC_CHECK =
  `$out = 'null'; ` +
  `$session = $manager.GetCurrentSession(); ` +
  `if ($session -and $session.GetPlaybackInfo().PlaybackStatus -eq 'Playing') { ` +
  `$info = Wait ($session.TryGetMediaPropertiesAsync()) $propType; ` +
  `if ($info.Title) { $out = (@{ title = [string]$info.Title; artist = [string]$info.Artist } | ConvertTo-Json -Compress) } }; `;
/** Calls `onChange({ title, artist } | null)` when the song changes or stops; start()/stop() follow the switch. */
function createMusicDetector(onChange, helper) {
  let current = null;
  const handle = (line) => {
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      return;
    }
    const next =
      value && typeof value.title === 'string' && value.title.trim()
        ? { title: value.title.trim().slice(0, 200), artist: String(value.artist ?? '').trim().slice(0, 200) }
        : null;
    if (next?.title === current?.title && next?.artist === current?.artist) return;
    current = next;
    onChange(current);
  };
  // 0.63 (Day 3): the song comes from the one desktop helper (desktop-helper.cjs), shared with the game detector.
  const start = () => helper.use('music', handle);
  const stop = () => {
    helper.drop('music');
    if (current) {
      current = null;
      onChange(null);
    }
  };
  return { start, stop, current: () => current };
}

module.exports = { createMusicDetector, MUSIC_SETUP, MUSIC_CHECK };
