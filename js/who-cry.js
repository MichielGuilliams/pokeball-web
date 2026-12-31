// Plays a Pokémon's official cry from the website when it comes out of the
// Pokéball in "Who comes out?".
//
// Sources (~7-15 KB each, no API key):
// - PokéAPI cries (latest/{id}.ogg): exact numeric ID for all 1,025 Pokémon
//   (used first on Chrome/Edge/Firefox where OGG/Opus plays natively).
// - Pokémon Showdown cries ({cleanSlug}.mp3): MP3 fallback for Safari/iOS/Bluefy
//   where OGG isn't natively decoded (and fallback if OGG fails).
const KEY = 'pokeball.whoSound';
const POKEAPI_CRY = (id) => `https://raw.githubusercontent.com/PokeAPI/cries/main/cries/pokemon/latest/${id}.ogg`;
const SHOWDOWN_CRY = (slug) => `https://play.pokemonshowdown.com/audio/cries/${String(slug || '').toLowerCase().replace(/[^a-z0-9]/g, '')}.mp3`;

// Delay after the ball's "call" event so the ball's pop + spoken name finishes
// just as the cry rings out from the phone/TV speaker.
const CALL_DELAY_MS = 700;

let enabled = true;
try { enabled = localStorage.getItem(KEY) !== '0'; } catch { /* private mode */ }

const player = new Audio();
player.preload = 'auto';
const canPlayOgg = !!(player.canPlayType && (player.canPlayType('audio/ogg; codecs="opus"') || player.canPlayType('audio/ogg')));

let unlocked = false;
let pendingTimer = null;
const listeners = new Set();

export function whoSoundOn() { return enabled; }

export function setWhoSound(on) {
  enabled = !!on;
  try { localStorage.setItem(KEY, enabled ? '1' : '0'); } catch { /* private mode */ }
  if (!enabled) stopWhoCry();
  for (const fn of listeners) fn(enabled);
}

export function onWhoSoundChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Call on any user tap/click so mobile browsers allow playback when a BLE event arrives later.
export function unlockWhoAudio() {
  if (unlocked) return;
  unlocked = true;
  try {
    // Silent tiny WAV primes the shared <audio> element inside the user gesture
    player.muted = true;
    player.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
    const p = player.play();
    if (p && p.then) {
      p.then(() => { player.pause(); player.muted = false; }).catch(() => { unlocked = false; player.muted = false; });
    } else {
      player.pause();
      player.muted = false;
    }
  } catch {
    unlocked = false;
    player.muted = false;
  }
}

export function stopWhoCry() {
  clearTimeout(pendingTimer);
  pendingTimer = null;
  try { player.pause(); player.currentTime = 0; } catch { /* fine */ }
}

function playUrls(urls, idx = 0) {
  if (!enabled || idx >= urls.length) return;
  player.onerror = () => playUrls(urls, idx + 1);
  player.muted = false;
  player.volume = 0.85;
  player.src = urls[idx];
  const p = player.play();
  if (p && p.catch) p.catch(() => playUrls(urls, idx + 1));
}

export function playWhoCry(id, slug, delayMs = CALL_DELAY_MS) {
  if (!enabled) return;
  clearTimeout(pendingTimer);
  const urls = [];
  if (canPlayOgg && id) urls.push(POKEAPI_CRY(id));
  if (slug) urls.push(SHOWDOWN_CRY(slug));
  if (!canPlayOgg && id) urls.push(POKEAPI_CRY(id));
  if (!urls.length) return;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    playUrls(urls, 0);
  }, delayMs);
}
