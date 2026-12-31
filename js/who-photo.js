// Fullscreen "Team Photo" mode for "Who comes out?":
// Arranges all active Pokémon (up to 100) in a classic group-photo scene —
// tallest in the back, smallest in the front, scaled to their canonical
// Pokédex heights, adapting live to both landscape and portrait screens.
import { pokemonPic } from './who.js?v=f18cbc4a';
import { getLang, t } from './i18n.js?v=f18cbc4a';
import { whoSoundOn, setWhoSound, onWhoSoundChange, unlockWhoAudio } from './who-cry.js?v=f18cbc4a';

const HEIGHTS_URL = new URL('../data/pokemon-heights.json', import.meta.url);
let heightsPromise = null;
let heightsCache = null;

// Canonical heights in decimetres (index = Pokédex id - 1).
export function loadPokemonHeights() {
  heightsPromise ??= fetch(HEIGHTS_URL)
    .then((r) => (r.ok ? r.json() : null))
    .then((arr) => { heightsCache = Array.isArray(arr) ? arr : []; return heightsCache; })
    .catch(() => { heightsPromise = null; return []; });
  return heightsPromise;
}

export function pokemonHeightDm(id) {
  if (!heightsCache || !id || id < 1) return 10;
  return heightsCache[id - 1] || 10;
}

export function formatHeight(dm) {
  const locale = getLang() === 'nl' ? 'nl-BE' : 'en';
  if (dm < 10) return `${dm * 10} cm`;
  return `${(dm / 10).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} m`;
}

// Proportional visual height in arbitrary units from Pokédex height (decimetres):
// - 0.1 m .. 2.5 m: closely proportional (h^0.72) so Charizard (1.7 m) towers
//   clearly over Pikachu (0.4 m) and Joltik (0.1 m).
// - > 2.5 m: soft-knee compression so Gyarados (6.5 m) and Wailord (14.5 m)
//   look huge in the back row without shrinking small Pokémon into tiny dots.
function visualUnits(dm) {
  const m = Math.max(0.1, (dm || 10) / 10);
  if (m <= 2.5) return Math.pow(m, 0.72);
  return Math.pow(2.5, 0.72) + 0.85 * Math.pow(m - 2.5, 0.52);
}

// Reorder a row so the tallest members stand toward the center (classic team-photo arch).
function archOrder(row) {
  const sorted = [...row].sort((a, b) => (b.dm - a.dm) || (a.uid - b.uid));
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i % 2 === 0) out.push(sorted[i]);
    else out.unshift(sorted[i]);
  }
  return out;
}

// Packs items (sorted tallest -> shortest) into horizontal rows for the stage width.
function packRows(items, pxPerUnit, stageW, overlap, minPx) {
  const usableW = Math.max(200, stageW * 0.92);
  const rows = [];
  let row = [];
  let rowW = 0;
  for (const item of items) {
    const h = Math.max(minPx, item.units * pxPerUnit);
    // Official artwork is square; sprites have ~18% transparent padding on sides
    const effW = h * overlap;
    if (row.length > 0 && rowW + effW > usableW) {
      rows.push(row);
      row = [];
      rowW = 0;
    }
    row.push({ ...item, h, effW });
    rowW += effW;
  }
  if (row.length) rows.push(row);
  return rows;
}

// Computes exact (left, bottom, size, zIndex) for every Pokémon on the stage.
function computePhotoLayout(entries, stageW, stageH) {
  const n = entries.length;
  if (!n || stageW < 100 || stageH < 100) return [];

  // Sort tallest first (back rows -> front rows), stable by uid
  const sorted = entries
    .map((e) => ({ ...e, units: visualUnits(e.dm) }))
    .sort((a, b) => (b.dm - a.dm) || (a.uid - b.uid));

  const maxUnits = sorted[0].units;
  const portrait = stageH > stageW;
  const overlap = n <= 6 ? 0.84 : n <= 20 ? 0.74 : n <= 50 ? 0.64 : 0.56;
  const minPx = n <= 8 ? 52 : n <= 24 ? 42 : n <= 55 ? 34 : 28;

  // Pick the largest pxPerUnit that fits all rows vertically & horizontally cleanly.
  // Individual sprites still respect minPx, so tiny Pokémon (0.1 m) stay visible
  // without forcing giants like Wailord (14.5 m) to overflow the screen.
  const maxAllowedH = Math.min(stageH * (n === 1 ? 0.84 : n <= 4 ? 0.78 : n <= 16 ? 0.70 : 0.60), stageW * 0.84);
  const hiCap = Math.max(12, maxAllowedH / maxUnits);
  const loCap = 10;

  // Target depth band on the tall meadow (back row bottom% -> front row bottom%)
  const frontBottom = stageH * 0.03;
  const maxBackBottom = stageH * (portrait ? 0.58 : 0.54);

  const fits = (scale) => {
    const rows = packRows(sorted, scale, stageW, overlap, minPx);
    if (rows.length === 1) {
      const tallest = Math.max(...rows[0].map((x) => x.h));
      return frontBottom + tallest <= stageH * 0.95 && tallest <= stageW * 0.84;
    }
    const maxRows = portrait ? Math.min(12, Math.max(4, Math.ceil(n / 4))) : Math.min(8, Math.max(3, Math.ceil(n / 6)));
    if (rows.length > maxRows) return false;
    // Let the back row rise close to the top HUD so the full height is used
    const backTallest = Math.max(...rows[0].map((x) => x.h));
    const backBottom = Math.min(maxBackBottom, frontBottom + (rows.length - 1) * Math.max(28, stageH * 0.095));
    return backBottom + backTallest <= stageH * 0.95 && backTallest <= stageW * 0.84;
  };

  let lo = loCap, best = loCap;
  let upper = hiCap;
  for (let iter = 0; iter < 16; iter++) {
    const mid = (lo + upper) / 2;
    if (fits(mid)) { best = mid; lo = mid; }
    else upper = mid;
  }

  // Balance rows so the last row isn't a lone orphan when we have 2+ rows
  const rows = packRows(sorted, best, stageW, overlap, minPx);
  if (rows.length >= 2 && rows[rows.length - 1].length === 1 && rows[rows.length - 2].length >= 3) {
    rows[rows.length - 1].unshift(rows[rows.length - 2].pop());
  }

  const rowCount = rows.length;
  // Perspective ground-plane vertical spread: back rows rise high into the meadow
  const backTallest = Math.max(...rows[0].map((x) => Math.min(maxAllowedH, x.h * (rowCount === 1 ? 1 : 0.88))));
  const idealBack = rowCount === 1
    ? frontBottom + (n === 1 ? stageH * 0.03 : 0)
    : Math.min(maxBackBottom, frontBottom + (rowCount - 1) * Math.min(stageH * 0.16, Math.max(32, (stageH * 0.52) / rowCount)));
  const backBottom = rowCount === 1 ? idealBack : Math.max(frontBottom + 20, Math.min(idealBack, stageH * 0.95 - backTallest));

  const placed = [];
  for (let r = 0; r < rowCount; r++) {
    const tRow = rowCount === 1 ? 1 : r / (rowCount - 1);   // 0 = farthest back, 1 = front
    // Subtle perspective scale (back row 88%, front row 100%) makes depth pop
    const depthScale = rowCount === 1 ? 1 : 0.88 + 0.12 * tRow;
    const rowBottom = backBottom - tRow * (backBottom - frontBottom);
    const arched = archOrder(rows[r]);

    // Scale widths by depthScale and fit cleanly inside stageW
    const sizes = arched.map((item) => Math.min(maxAllowedH, Math.max(minPx, item.h * depthScale)));
    const widths = sizes.map((sz) => sz * overlap);
    let totalW = widths.reduce((a, b) => a + b, 0);
    const maxW = stageW * 0.92;
    const squeeze = totalW > maxW ? maxW / totalW : 1;
    totalW *= squeeze;

    // Slight stagger on alternating rows so back-row heads peek between front-row gaps
    const stagger = (rowCount > 1 && r % 2 === 1 && arched.length < 10)
      ? Math.min(18, (widths[0] || 40) * 0.18 * squeeze)
      : 0;
    let x = (stageW - totalW) / 2 + stagger;
    const padX = stageW * 0.03;
    if (x < padX) x = padX;
    if (x + totalW > stageW - padX) x = Math.max(padX, stageW - padX - totalW);

    for (let i = 0; i < arched.length; i++) {
      const item = arched[i];
      const size = sizes[i];
      const stepW = widths[i] * squeeze;
      let cx = x + stepW / 2;
      // Keep every Pokémon's visible artwork comfortably inside left/right edges
      const half = size * 0.42;
      if (cx < half) cx = half;
      if (cx > stageW - half) cx = stageW - half;
      // Tiny organic ground jitter (±3px) so rows feel like a real photo, not rigid shelves
      const jitter = rowCount > 1 ? (((item.uid * 37) % 7) - 3) : 0;
      placed.push({
        uid: item.uid,
        slug: item.slug,
        id: item.id,
        name: item.name,
        dm: item.dm,
        cx,
        bottom: Math.max(8, rowBottom + jitter),
        size,
        // Front rows always draw in front of back rows; within a row, shorter sits slightly ahead
        z: 10 + r * 120 + (100 - Math.min(99, Math.round(item.dm / 2))),
      });
      x += stepW;
    }
  }
  return placed;
}

export function createWhoPhoto({ getState, onSelect, onRecall, maxOut }) {
  const overlay = document.createElement('div');
  overlay.className = 'who-photo-fs';
  overlay.hidden = true;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');

  overlay.innerHTML = `
    <div class="wp-sky">
      <div class="wp-sun"></div>
      <div class="wp-cloud wp-cloud-1"></div>
      <div class="wp-cloud wp-cloud-2"></div>
      <div class="wp-hills"></div>
      <div class="wp-meadow"></div>
    </div>
    <header class="wp-hud">
      <div class="wp-hud-left">
        <span class="wp-title"></span>
        <span class="wp-pill" hidden></span>
      </div>
      <div class="wp-hud-right">
        <button type="button" class="wp-btn wp-sound-btn" aria-pressed="true">🔊</button>
        <button type="button" class="wp-btn wp-labels-btn" aria-pressed="false">Aa</button>
        <button type="button" class="wp-btn wp-recall-btn primary"></button>
        <button type="button" class="wp-btn wp-close-btn">✕</button>
      </div>
    </header>
    <div class="wp-banner" hidden aria-live="polite"></div>
    <div class="wp-stage">
      <div class="wp-empty" hidden></div>
    </div>
  `;
  document.body.appendChild(overlay);

  const stage = overlay.querySelector('.wp-stage');
  const titleEl = overlay.querySelector('.wp-title');
  const pillEl = overlay.querySelector('.wp-pill');
  const soundBtn = overlay.querySelector('.wp-sound-btn');
  const labelsBtn = overlay.querySelector('.wp-labels-btn');
  const recallBtn = overlay.querySelector('.wp-recall-btn');
  const closeBtn = overlay.querySelector('.wp-close-btn');
  const bannerEl = overlay.querySelector('.wp-banner');
  const emptyEl = overlay.querySelector('.wp-empty');

  let open = false;
  let showAllLabels = false;
  let bannerTimer = null;
  let bannerText = '';

  const showBanner = (text, ms = 3200) => {
    clearTimeout(bannerTimer);
    bannerText = text || '';
    bannerEl.textContent = bannerText;
    bannerEl.hidden = !bannerText;
    if (bannerText && ms > 0) {
      bannerTimer = setTimeout(() => { bannerEl.hidden = true; bannerText = ''; }, ms);
    }
  };

  const syncSoundBtn = () => {
    const on = whoSoundOn();
    soundBtn.textContent = on ? '🔊' : '🔇';
    soundBtn.classList.toggle('on', on);
    soundBtn.setAttribute('aria-pressed', String(on));
    soundBtn.title = t('who.soundToggle');
  };
  soundBtn.addEventListener('click', () => {
    unlockWhoAudio();
    setWhoSound(!whoSoundOn());
  });
  onWhoSoundChange(syncSoundBtn);
  syncSoundBtn();

  labelsBtn.addEventListener('click', () => {
    showAllLabels = !showAllLabels;
    labelsBtn.classList.toggle('on', showAllLabels);
    labelsBtn.setAttribute('aria-pressed', String(showAllLabels));
    overlay.classList.toggle('show-labels', showAllLabels);
  });
  recallBtn.addEventListener('click', () => onRecall?.());
  closeBtn.addEventListener('click', () => close());

  const onKey = (e) => { if (open && e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);

  // Reflow whenever viewport resizes or rotates between portrait and landscape
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (open) render(); }) : null;
  ro?.observe(stage);
  const onResize = () => { if (open) render(); };
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);

  // If the user exits browser fullscreen with ESC or back swipe, close overlay too
  document.addEventListener('fullscreenchange', () => {
    if (open && !document.fullscreenElement && overlay.dataset.enteredFs === '1') {
      overlay.dataset.enteredFs = '';
      close();
    } else if (open) {
      render();
    }
  });

  function evict(uid) {
    const el = stage.querySelector(`.wp-mon[data-uid="${uid}"]`);
    if (!el) return;
    el.classList.remove('in', 'selected', 'latest');
    el.classList.add('back');
    let gone = false;
    const finish = () => {
      if (gone) return;
      gone = true;
      el.remove();
      if (open) render();
    };
    const img = el.querySelector('img');
    if (img) img.addEventListener('animationend', finish, { once: true });
    setTimeout(finish, 800);
  }

  function clear() {
    for (const el of stage.querySelectorAll('.wp-mon')) el.remove();
  }

  function render() {
    if (!open) return;
    const { out, selectedUid, list, connected, msg } = getState();
    titleEl.textContent = t('who.title');
    closeBtn.setAttribute('aria-label', t('who.close'));
    closeBtn.title = t('who.close');
    labelsBtn.title = t('who.photoLabels');
    syncSoundBtn();

    const n = out.length;
    pillEl.hidden = n === 0;
    if (n > 0) pillEl.textContent = t('who.outCount', { n, max: maxOut });

    const latestUid = n ? out[n - 1].uid : null;
    const nextOut = selectedUid != null ? out.find((x) => x.uid === selectedUid) : (n ? out[n - 1] : null);
    const nameOf = (slug) => list?.find((p) => p.slug === slug)?.name || slug;
    recallBtn.disabled = !connected || !nextOut;
    recallBtn.textContent = nextOut ? t('who.recallName', { name: nameOf(nextOut.slug) }) : t('who.recall');

    emptyEl.hidden = n > 0;
    emptyEl.textContent = msg || t('who.hint');

    // Auto-show labels when the group is small (<= 10), otherwise show on selection/hover or Aa toggle
    overlay.classList.toggle('auto-labels', n <= 10);

    const rect = stage.getBoundingClientRect();
    const stageW = rect.width || window.innerWidth;
    const stageH = rect.height || window.innerHeight;

    const entries = out.map((item) => {
      const p = list?.find((x) => x.slug === item.slug);
      const id = p?.id || 0;
      return {
        uid: item.uid,
        slug: item.slug,
        id,
        name: p ? p.name : item.slug,
        dm: pokemonHeightDm(id),
      };
    });

    const placed = computePhotoLayout(entries, stageW, stageH);
    const alive = new Set(placed.map((p) => String(p.uid)));
    for (const node of stage.querySelectorAll('.wp-mon:not(.back)')) {
      if (!alive.has(node.dataset.uid)) node.remove();
    }

    for (const p of placed) {
      let node = stage.querySelector(`.wp-mon[data-uid="${p.uid}"]`);
      if (!node) {
        node = document.createElement('button');
        node.type = 'button';
        node.className = 'wp-mon in';
        node.dataset.uid = String(p.uid);
        node.addEventListener('click', () => onSelect?.(p.uid));

        const shadow = document.createElement('span');
        shadow.className = 'wp-shadow';
        const wrap = document.createElement('span');
        wrap.className = 'wp-art';
        if (p.id) wrap.appendChild(pokemonPic(p.id, p.name));
        const tag = document.createElement('span');
        tag.className = 'wp-tag';
        tag.textContent = `${p.name} · ${formatHeight(p.dm)}`;
        node.append(shadow, wrap, tag);
        stage.appendChild(node);
      } else {
        const wrap = node.querySelector('.wp-art');
        if (p.id && !wrap.querySelector('img')) wrap.replaceChildren(pokemonPic(p.id, p.name));
        node.querySelector('.wp-tag').textContent = `${p.name} · ${formatHeight(p.dm)}`;
      }
      const sel = p.uid === selectedUid;
      node.classList.toggle('selected', sel);
      node.classList.toggle('latest', !selectedUid && p.uid === latestUid);
      node.setAttribute('aria-pressed', String(sel));
      node.style.width = `${Math.round(p.size)}px`;
      node.style.height = `${Math.round(p.size)}px`;
      node.style.left = `${Math.round(p.cx - p.size / 2)}px`;
      node.style.bottom = `${Math.round(p.bottom)}px`;
      node.style.zIndex = String(sel ? 2000 : p.z);
    }
  }

  async function enter() {
    if (open) return;
    open = true;
    overlay.hidden = false;
    document.body.classList.add('who-photo-open');
    loadPokemonHeights().then(() => { if (open) render(); });
    // Request browser fullscreen WITHOUT locking orientation (supports portrait & landscape!)
    try {
      if (!document.fullscreenElement && overlay.requestFullscreen) {
        await overlay.requestFullscreen({ navigationUI: 'hide' });
        overlay.dataset.enteredFs = '1';
      }
    } catch { /* iOS/Bluefy or blocked: fixed fullscreen overlay still fills 100% viewport */ }
    requestAnimationFrame(() => render());
  }

  async function close() {
    if (!open) return;
    open = false;
    overlay.hidden = true;
    overlay.dataset.enteredFs = '';
    document.body.classList.remove('who-photo-open');
    clearTimeout(bannerTimer);
    bannerEl.hidden = true;
    try { if (document.fullscreenElement === overlay) await document.exitFullscreen(); } catch { /* fine */ }
  }

  function onCall(slug) {
    if (!open) return;
    const { list } = getState();
    const p = list?.find((x) => x.slug === slug);
    const name = p ? p.name : slug;
    const dm = pokemonHeightDm(p?.id || 0);
    showBanner(`✨ ${name}! · ${formatHeight(dm)}`, 3200);
  }

  function onAllOut() {
    if (open) showBanner(t('st.allout'), 3500);
  }

  return {
    isOpen: () => open,
    enter,
    close,
    render,
    evict,
    clear,
    onCall,
    onAllOut,
  };
}
