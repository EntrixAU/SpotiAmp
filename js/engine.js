// The audio-engine tab: hosts the Spotify Web Playback SDK so SpotiAmp can
// capture this tab's audio and process it (see js/audio/live.js).
import { getAccessToken } from './auth.js';
import { loadSdk, createSdkPlayer, connectSdkPlayer } from './players/spotify-player.js';

const statusEl = document.getElementById('status');
const startBtn = document.getElementById('start');
const engine = (window.spotiampEngine = { player: null, deviceId: null, error: null });
const setStatus = (msg, err = false) => { statusEl.textContent = msg; statusEl.classList.toggle('err', err); };

function shutdown() {
  try { engine.player?.disconnect(); } catch { /* ignore */ }
  window.close();
}

try {
  const bc = new BroadcastChannel('spotiamp-engine');
  bc.onmessage = (e) => { if (e.data === 'shutdown') shutdown(); };
} catch { /* unsupported */ }

// Close when SpotiAmp itself goes away, so music doesn't keep playing unprocessed.
setInterval(() => { if (!window.opener || window.opener.closed) shutdown(); }, 1000);

startBtn.addEventListener('click', async () => {
  startBtn.disabled = true;
  setStatus('Connecting to Spotify…');
  try {
    const Spotify = await loadSdk();
    const volume = Number(new URLSearchParams(location.search).get('v')) || 0.8;
    const player = createSdkPlayer(Spotify, () => getAccessToken(), volume);
    player.activateElement?.(); // we're inside the click, so audio is allowed to start
    const id = await connectSdkPlayer(player);
    engine.player = player;
    engine.deviceId = id;
    setStatus('✓ Engine running. Go back to SpotiAmp and press “2. Share engine audio”.');
    startBtn.textContent = 'Running';
  } catch (e) {
    engine.error = e.message || String(e);
    setStatus('Could not start: ' + engine.error, true);
    startBtn.disabled = false;
  }
});
