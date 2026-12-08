// Big screen mode for the games (📺 in the game's top bar): full screen in
// landscape, for showing the game on a TV (cast the phone or tab screen, an
// HDMI cable, GCast, ...). Sky Pilot then also fills the sides of a wide
// screen with large score / hearts / boss panels. The choice is remembered;
// full screen itself needs a tap (browser rule), so in big screen mode the
// first tap in the game asks for it again.
const KEY = 'pokeball.bigScreen';

export function bigScreen() {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

function save(on) {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* private mode */ }
}

async function enter(el) {
  try {
    if (!document.fullscreenElement) await el.requestFullscreen?.({ navigationUI: 'hide' });
    await screen.orientation?.lock?.('landscape');
  } catch { /* not allowed (no tap yet, desktop, iPhone): the layout still adapts */ }
}

async function leave() {
  try { screen.orientation?.unlock?.(); } catch { /* fine */ }
  try { if (document.fullscreenElement) await document.exitFullscreen(); } catch { /* fine */ }
}

// Wires the 📺 button of a game. onChange() runs after switching (relayout).
// Returns a cleanup function for when the game closes.
export function setupBigScreen(el, button, onChange, title) {
  const label = () => {
    const on = bigScreen();
    button.textContent = '📺';
    button.classList.toggle('on', on);
    button.title = title(on);
    button.setAttribute('aria-pressed', String(on));
  };
  button.addEventListener('click', async (e) => {
    e.stopPropagation();
    const on = !bigScreen();
    save(on);
    label();
    if (on) await enter(el); else await leave();
    onChange();
  });
  const tap = () => { if (bigScreen() && !document.fullscreenElement) enter(el); };
  el.addEventListener('pointerdown', tap);
  const fs = () => onChange();
  document.addEventListener('fullscreenchange', fs);
  label();
  if (bigScreen()) enter(el);
  return () => {
    document.removeEventListener('fullscreenchange', fs);
    if (document.fullscreenElement === el) leave();
  };
}
