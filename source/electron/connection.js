const localButton = document.querySelector('#local');
const remoteForm = document.querySelector('#remote-form');
const remoteInput = document.querySelector('#remote-url');
const discoverButton = document.querySelector('#discover');
const nearbyStatus = document.querySelector('#nearby-status');
const nearbyList = document.querySelector('#nearby-list');
let nearbyFailed = false;
const status = document.querySelector('#status');
const error = document.querySelector('#error');

function setBusy(busy) {
  for (const button of document.querySelectorAll('button')) button.disabled = busy;
  status.textContent = busy ? 'Connecting…' : '';
}

async function connect(mode) {
  error.textContent = '';
  setBusy(true);
  try {
    const result =
      mode === 'local'
        ? await window.nexusConnection.chooseLocal()
        : await window.nexusConnection.chooseRemote(remoteInput.value);
    if (!result.ok) error.textContent = result.error || 'Could not connect.';
  } catch {
    error.textContent = 'Could not complete the connection. Try again.';
  } finally {
    setBusy(false);
  }
}

localButton.addEventListener('click', () => void connect('local'));
remoteForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void connect('remote');
});
discoverButton.addEventListener('click', async () => {
  nearbyFailed = false;
  nearbyList.replaceChildren();
  nearbyList.hidden = true;
  nearbyStatus.textContent = 'Searching nearby servers for 10 seconds…';
  discoverButton.disabled = true;
  try {
    const result = await window.nexusConnection.discover();
    if (!result.ok) {
      nearbyFailed = true;
      nearbyStatus.textContent = result.error;
      discoverButton.disabled = false;
    }
  } catch {
    nearbyFailed = true;
    nearbyStatus.textContent = 'Nearby search is unavailable. Enter the address above.';
    discoverButton.disabled = false;
  }
});
window.nexusConnection.onStartDiscovery(() => discoverButton.click());
window.nexusConnection.onNearby((servers) => {
  nearbyList.replaceChildren();
  for (const server of servers) {
    if (typeof server?.name !== 'string' || typeof server?.url !== 'string') continue;
    const item = document.createElement('li');
    const button = document.createElement('button');
    const label = document.createElement('span');
    const url = document.createElement('small');
    button.type = 'button';
    label.textContent = server.name;
    url.textContent = server.url;
    button.append(label, url);
    button.addEventListener('click', () => {
      remoteInput.value = server.url;
      remoteInput.focus();
      error.textContent = '';
      nearbyStatus.textContent = 'Review the address, then select Connect to server if you trust it.';
    });
    item.append(button);
    nearbyList.append(item);
  }
  nearbyList.hidden = nearbyList.childElementCount === 0;
  nearbyStatus.textContent = nearbyList.hidden
    ? 'No nearby Orbit servers found yet. You can enter an address above.'
    : 'Select a listing to fill the address. Review it before connecting.';
});
window.nexusConnection.onNearbyDone(() => {
  discoverButton.disabled = false;
  if (nearbyFailed) return;
  if (nearbyList.hidden) nearbyStatus.textContent = 'No nearby Orbit servers found. Enter an address above.';
});
window.nexusConnection.onNearbyError((message) => {
  nearbyFailed = true;
  nearbyStatus.textContent = message;
});
window.nexusConnection.onError((message) => {
  error.textContent = message;
});
void window.nexusConnection
  .state()
  .then(({ saved, active, branding }) => {
    if (branding) {
      document.title = `Connect to ${branding.name}`;
      document.querySelector('#brand-heading').textContent = `Connect to ${branding.name}`;
      document.querySelector('#brand-local-copy').textContent =
        `Run your own ${branding.name} server on this PC. Friends can join only if they can reach it.`;
      document.querySelector('#remote-title').textContent = `Another ${branding.name} server`;
      document.documentElement.style.setProperty('--brand-accent', branding.accent);
      const channels = [1, 3, 5].map((index) => {
        const value = parseInt(branding.accent.slice(index, index + 2), 16) / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
      document.documentElement.style.setProperty(
        '--brand-on-accent',
        1.05 / (luminance + 0.05) >= (luminance + 0.05) / 0.05 ? '#FFFFFF' : '#000000',
      );
    }
    if (saved?.mode === 'remote') remoteInput.value = saved.url;
    if (active?.mode === 'local') status.textContent = 'Currently using this computer.';
    if (active?.mode === 'remote') status.textContent = `Currently connected to ${active.url}.`;
  })
  .catch(() => {
    error.textContent = 'Could not read the saved connection.';
  });
