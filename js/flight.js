// Sky Pilot: top-down flight shooter, steered with the ball. Catch the wild
// flying creatures and dragons with capture balls (original creatures).
//   tilt the ball = fly, hold the button = shoot (keyboard: arrows + space)
//
// The ball sends {"t":"pad","u":[x,y,z],"b":0|1}: "up" as the sensor sees it.
// The sensor can sit in the ball at any angle, so the player shows once which
// way is right (saved). Every game starts with "hold it comfortably and press":
// that position is the middle.
import { t, getLang } from './i18n.js?v=20193ffe';
import { bigScreen, setupBigScreen } from './bigscreen.js?v=20193ffe';

const W = 360, H = 640;                 // game world; scaled to the screen
const FULL_TILT = 22 * Math.PI / 180;   // this much tilt = full speed
const DEAD_TILT = 2.5 * Math.PI / 180;
const KEY_RIGHT = 'pokeball-flight-right', KEY_LEVEL = 'pokeball-flight-level', KEY_BEST = 'pokeball-flight-best';
const KEY_MUTE = 'pokeball-flight-mute', KEY_NAME = 'pokeball-flight-name';

const LEVELS = {
  easy: { hearts: 5, speed: 0.75, rate: 0.75, shots: 0.35, hp: 0.75 },
  normal: { hearts: 4, speed: 1, rate: 1, shots: 1, hp: 1 },
  hard: { hearts: 3, speed: 1.25, rate: 1.3, shots: 1.6, hp: 1.25 },
};
const ENEMIES = {
  balloon: { r: 17, hp: 1, points: 10, vy: 55 },
  drone: { r: 14, hp: 1, points: 20, vy: 90 },
  jet: { r: 15, hp: 2, points: 30, vy: 150 },
  bomber: { r: 26, hp: 6, points: 60, vy: 40 },
  wisp: { r: 15, hp: 2, points: 35, vy: 55 },       // spirals down, puffs a ring of gusts
  stinger: { r: 13, hp: 2, points: 40, vy: 130 },   // hovers, then dashes at the plane
  blob: { r: 22, hp: 4, points: 50, vy: 42 },       // splits in two when caught
  blobling: { r: 11, hp: 1, points: 15, vy: 85 },
  owl: { r: 17, hp: 3, points: 45, vy: 120 },       // stops, fires bursts, flies off
  boss: { r: 62, hp: 45, points: 500, vy: 45 },
};
// Every 5th wave a boss, in this order (then round again, tougher)
const BOSSES = ['skyrex', 'storm', 'hive', 'frost'];
const BOSS_HP = { skyrex: 1, storm: 0.9, hive: 1, frost: 1.1 };
const PLAYER_SPEED = 330;
// ?debug&wave=10 starts at that wave (to try the bosses)
const PARAMS = new URLSearchParams(location.search);
const START_WAVE = PARAMS.has('debug') ? Math.max(0, (parseInt(PARAMS.get('wave'), 10) || 1) - 1) : 0;

// ------------------------------------------------------------ small helpers

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* not remembered */ } },
};
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const isVec = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);

// Part of v at right angles to the unit vector n, length 1 (null when v points along n)
function across(v, n, least) {
  const p = [0, 1, 2].map((i) => v[i] - dot(v, n) * n[i]);
  const l = len(p);
  return l < least ? null : scale(p, 1 / l);
}

// ------------------------------------------------------------ steering

// Turns "up" vectors into steering -1..1 (x: right, y: forward)
export class Tilt {
  constructor() {
    this.center = null;
    this.right = null;         // which way "up" moves when tilting right
    let saved = null;
    try { saved = JSON.parse(store.get(KEY_RIGHT) || 'null'); } catch { /* ignore corrupted value */ }
    this.savedRight = isVec(saved) ? saved : null;
  }

  // False when the direction has to be shown (again)
  setCenter(u) {
    this.center = scale(u, 1 / (len(u) || 1));
    this.right = this.savedRight && across(this.savedRight, this.center, 0.5);
    return !!this.right;
  }

  // u: the ball tilted to the right. False when it isn't tilted enough.
  setRight(u) {
    const r = across(u, this.center, Math.sin(12 * Math.PI / 180));
    if (!r) return false;
    this.right = this.savedRight = r;
    store.set(KEY_RIGHT, JSON.stringify(r));
    return true;
  }

  read(u) {
    if (!this.center || !this.right) return { x: 0, y: 0 };
    const fwd = cross(this.center, this.right);
    const axis = (d) => {
      const a = Math.asin(clamp(dot(u, d), -1, 1));
      const m = clamp((Math.abs(a) - DEAD_TILT) / (FULL_TILT - DEAD_TILT), 0, 1);
      return Math.sign(a) * m ** 1.3;     // finer near the middle
    };
    return { x: axis(this.right), y: axis(fwd) };
  }
}

// ------------------------------------------------------------ sounds (website)

class Sounds {
  constructor() { this.muted = store.get(KEY_MUTE) === '1'; }

  _ctx() {
    if (!this.ctx) {
      const A = window.AudioContext || window.webkitAudioContext;
      if (!A) return null;
      this.ctx = new A();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx.state === 'running' ? this.ctx : null;
  }

  tone(type, from, to, secs, vol) {
    if (this.muted) return;
    const c = this._ctx();
    if (!c) return;
    const o = c.createOscillator(), g = c.createGain(), now = c.currentTime;
    o.type = type;
    o.frequency.setValueAtTime(from, now);
    o.frequency.exponentialRampToValueAtTime(to, now + secs);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + secs);
    o.connect(g).connect(c.destination);
    o.start(now);
    o.stop(now + secs);
  }

  shot() { this.tone('square', 900, 300, 0.08, 0.03); }
  enemyShot() { this.tone('triangle', 300, 160, 0.12, 0.05); }
  tick() { this.tone('square', 500, 420, 0.04, 0.03); }
  pop() { this.tone('sawtooth', 260, 50, 0.25, 0.09); }
  boom() { this.tone('sawtooth', 140, 30, 0.7, 0.16); }
  power() { this.tone('triangle', 500, 1300, 0.25, 0.12); }
  zap() { this.tone('sawtooth', 1800, 90, 0.3, 0.07); }
  dash() { this.tone('square', 220, 900, 0.18, 0.04); }

  setMuted(m) { this.muted = m; store.set(KEY_MUTE, m ? '1' : '0'); }
  close() { this.ctx?.close().catch(() => {}); this.ctx = null; }
}

// ------------------------------------------------------------ the game

export class FlightGame {
  // fx(name): sound on the ball. onExit(): the player wants to stop.
  // board (optional, firmware 0.7.16+): { list(level), save({level, score, wave, name}), names() }
  constructor({ fx, onExit, board }) {
    this.fx = fx;
    this.onExit = onExit;
    this.board = board || null;
    this.tilt = new Tilt();
    this.sounds = new Sounds();
    this.up = null;
    this.button = false;
    this.padAt = 0;
    this.keys = new Set();
    this.level = LEVELS[store.get(KEY_LEVEL)] ? store.get(KEY_LEVEL) : 'easy';
    this.calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this._build();
    this._scenery();
    this._reset();
    this.setScreen('center');
    this.last = performance.now();
    this._frame = this._frame.bind(this);
    this.raf = requestAnimationFrame(this._frame);
    // The ball went quiet (out of reach, asleep): wait for it
    this.watch = setInterval(() => { if (this.up && performance.now() - this.padAt > 1500) this.lost(); }, 300);
    this._wakeLock();
  }

  // ---------------------------------------------------------- page

  _build() {
    this.el = document.createElement('div');
    this.el.className = 'flight';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.innerHTML = `
      <canvas></canvas>
      <div class="fl-top">
        <button class="fl-big icon-btn"></button>
        <button class="fl-mute icon-btn"></button>
        <button class="fl-exit icon-btn">✕</button>
      </div>
      <div class="fl-panel">
        <h2></h2>
        <p class="fl-text"></p>
        <p class="fl-sub"></p>
        <form class="fl-name" hidden>
          <label><span></span><input maxlength="16" autocomplete="off" enterkeyhint="done"></label>
          <div class="fl-who"></div>
          <div class="fl-buttons"><button type="submit" class="primary"></button><button type="button" class="fl-skip"></button></div>
        </form>
        <ol class="fl-board"></ol>
        <div class="fl-levels"></div>
        <button class="fl-redo"></button>
      </div>`;
    document.body.appendChild(this.el);
    this.canvas = this.el.querySelector('canvas');
    this.g = this.canvas.getContext('2d');
    const q = (s) => this.el.querySelector(s);
    this.panel = q('.fl-panel');
    q('.fl-exit').addEventListener('click', () => this.onExit());
    q('.fl-mute').addEventListener('click', () => { this.sounds.setMuted(!this.sounds.muted); this._labels(); });
    q('.fl-redo').addEventListener('click', () => {
      this.tilt.savedRight = null;
      this.redo = true;
      this.setScreen('center');
    });
    q('.fl-name').addEventListener('submit', (e) => { e.preventDefault(); this._saveName(); });
    q('.fl-skip').addEventListener('click', () => this.setScreen('over'));
    for (const id of Object.keys(LEVELS)) {
      const b = document.createElement('button');
      b.dataset.level = id;
      b.addEventListener('click', () => { this.level = id; store.set(KEY_LEVEL, id); this._labels(); });
      q('.fl-levels').appendChild(b);
    }
    this._onKey = (e) => {
      const k = { ArrowLeft: 'l', a: 'l', ArrowRight: 'r', d: 'r', ArrowUp: 'u', w: 'u', ArrowDown: 'd', s: 'd', ' ': 'fire' }[e.key];
      if (e.target.tagName === 'INPUT') return;        // typing a name
      if (e.key === 'Escape' && e.type === 'keydown') { this.onExit(); return; }
      if (!k) return;
      if (e.target.closest?.('button') && k === 'fire') return;      // the key presses that button
      e.preventDefault();
      if (e.type === 'keydown') {
        this.keys.add(k);
        if (k === 'fire' && !e.repeat) this._press(true);
      } else this.keys.delete(k);
    };
    this._onHide = () => { if (document.hidden) this.pause(); else this._wakeLock(); };
    this._onResize = () => this._resize();
    this._unBig = setupBigScreen(this.el, q('.fl-big'), () => requestAnimationFrame(() => this._resize()), (on) => t(on ? 'fl.bigOff' : 'fl.bigOn'));
    window.addEventListener('keydown', this._onKey);
    window.addEventListener('keyup', this._onKey);
    window.addEventListener('resize', this._onResize);
    document.addEventListener('visibilitychange', this._onHide);
    this._resize();
  }

  _resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.el.clientWidth, h = this.el.clientHeight;
    this.zoom = Math.min(w / W, h / H);
    // Big screen mode on a wide screen: the canvas fills the width; the sea
    // goes on at the sides with large score / boss panels (ox: world units
    // left and right of the playing field)
    const wide = bigScreen() && w > h * 1.1;
    const cw = wide ? w : W * this.zoom, ch = H * this.zoom;
    this.ox = wide ? (cw / this.zoom - W) / 2 : 0;
    this.canvas.style.width = `${cw}px`;
    this.canvas.style.height = `${ch}px`;
    this.canvas.width = Math.round(cw * dpr);
    this.canvas.height = Math.round(ch * dpr);
  }

  async _wakeLock() {
    try { this.lock = await navigator.wakeLock?.request('screen'); } catch { /* not allowed: fine */ }
  }

  close() {
    this.closed = true;
    cancelAnimationFrame(this.raf);
    clearInterval(this.watch);
    window.removeEventListener('keydown', this._onKey);
    window.removeEventListener('keyup', this._onKey);
    window.removeEventListener('resize', this._onResize);
    document.removeEventListener('visibilitychange', this._onHide);
    this._unBig?.();
    this.lock?.release?.().catch(() => {});
    this.sounds.close();
    this.el.remove();
  }

  // center | right | play | pause | name | over
  setScreen(s) {
    this.screen = s;
    this.screenAt = performance.now();
    this._labels();
    if (s === 'name') {
      const input = this.el.querySelector('.fl-name input');
      input.value = store.get(KEY_NAME) || '';
      setTimeout(() => { input.focus(); input.select(); }, 50);
    }
  }

  // Would this score make the top 10 of its level?
  _qualifies() {
    if (!this.board || this.score <= 0) return false;
    const list = this.board.list(this.level);
    return list.length < 10 || this.score > list[list.length - 1].score;
  }

  async _saveName() {
    const input = this.el.querySelector('.fl-name input');
    const name = input.value.trim().slice(0, 16);
    if (!name) { input.focus(); return; }
    if (this.saving) return;
    store.set(KEY_NAME, name);
    this.saving = true;
    try {
      this.savedRank = await this.board.save({ level: this.level, score: this.score, wave: this.wave, name });
    } catch (e) {
      console.warn('score:', e);
      this.hint = t('fl.notSaved');
    } finally {
      this.saving = false;
    }
    this.setScreen('over');
  }

  // The top 10 of this level (the leaderboard comes from the ball)
  _renderBoard() {
    const ol = this.el.querySelector('.fl-board');
    const show = !!this.board && (this.screen === 'over' || this.screen === 'center');
    const list = show ? this.board.list(this.level) : [];
    ol.hidden = !list.length;
    ol.replaceChildren(...list.map((s) => {
      const li = document.createElement('li');
      li.classList.toggle('new', this.screen === 'over' && s.rank === this.savedRank);
      for (const [cls, text] of [['r', ['🥇', '🥈', '🥉'][s.rank] || `${s.rank + 1}`], ['n', s.names || '?'], ['s', s.score.toLocaleString(getLang())]]) {
        const span = document.createElement('span');
        span.className = cls;
        span.textContent = text;
        li.appendChild(span);
      }
      return li;
    }));
  }

  // The ball's leaderboard changed (or arrived)
  scoresChanged() { if (this.screen === 'over' || this.screen === 'center') this._renderBoard(); }

  _labels() {
    const q = (x) => this.el.querySelector(x);
    const s = this.screen;
    this.panel.hidden = s === 'play';
    this.panel.classList.toggle('wide', s === 'over' || s === 'name' || s === 'center');
    const form = q('.fl-name');
    form.hidden = s !== 'name';
    if (s === 'name') {
      q('.fl-name label span').textContent = t('fl.yourName');
      q('.fl-name button[type=submit]').textContent = t('fl.save');
      q('.fl-skip').textContent = t('fl.skip');
      q('.fl-who').replaceChildren(...(this.board?.names() || []).map((n) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = n;
        b.addEventListener('click', () => { q('.fl-name input').value = n; this._saveName(); });
        return b;
      }));
    }
    this._renderBoard();
    q('h2').textContent = t(s === 'over' || s === 'name' ? 'fl.over' : s === 'pause' ? 'fl.pause' : 'fl.title');
    q('.fl-text').textContent = this.hint || t({
      center: this.redo || !this.tilt.savedRight ? 'fl.center1' : 'fl.center', right: 'fl.right', pause: 'fl.resume', over: 'fl.again', name: 'fl.top10',
    }[s] || 'fl.center');
    const best = this._best();
    q('.fl-sub').textContent = s === 'over' || s === 'name'
      ? t(this.newBest ? 'fl.newBest' : 'fl.score', { n: this.score.toLocaleString(getLang()), best: best.toLocaleString(getLang()), wave: this.wave })
      : s === 'center' && best ? t('fl.best', { best }) : '';
    q('.fl-levels').hidden = s !== 'center' && s !== 'over';
    for (const b of this.el.querySelectorAll('.fl-levels button')) {
      b.textContent = t('fl.' + b.dataset.level);
      b.classList.toggle('active', b.dataset.level === this.level);
      b.setAttribute('aria-pressed', String(b.dataset.level === this.level));
    }
    q('.fl-redo').textContent = t('fl.redo');
    q('.fl-redo').hidden = !((s === 'center' && this.tilt.savedRight) || s === 'pause' || s === 'over');
    q('.fl-mute').textContent = this.sounds.muted ? '🔇' : '🔊';
    q('.fl-mute').title = t('fl.mute');
    q('.fl-exit').title = t('fl.exit');
  }

  relabel() { this._labels(); }

  _bests() { try { return JSON.parse(store.get(KEY_BEST)) || {}; } catch { return {}; } }
  // The best score of this level: from the ball's leaderboard when there is one
  _best() {
    const top = this.board?.list(this.level)[0];
    return this.board ? top?.score || 0 : this._bests()[this.level] || 0;
  }

  // ---------------------------------------------------------- input

  // A {t:'pad'} message
  pad(m) {
    if (!isVec(m.u)) return;
    this.up = m.u;
    this.padAt = performance.now();
    const b = !!m.b;
    if (b && !this.button) this._press(false);
    this.button = b;
  }

  lost() { this.up = null; this.button = false; this.pause(); }

  _press(keyboard) {
    this.hint = null;
    const u = this.up;
    switch (this.screen) {
      case 'center':
        if (!u) { if (keyboard) this._start(); return; }   // without a ball: keyboard only
        if (this.tilt.setCenter(u)) this._start();
        else this.setScreen('right');
        break;
      case 'right':
        if (u && this.tilt.setRight(u)) { this.redo = false; this._start(); } else { this.hint = t('fl.more'); this._labels(); }
        break;
      case 'pause':
        this.setScreen('play');
        break;
      case 'name':
        // The ball's button saves the name that is filled in
        if (performance.now() - this.screenAt > 1200 && this.el.querySelector('.fl-name input').value.trim()) this._saveName();
        break;
      case 'over':
        // Not by the last shots: a moment to see the score first
        if (performance.now() - this.screenAt > 1200) {
          if (u && !this.tilt.setCenter(u)) this.setScreen('right'); else this._start();
        }
        break;
      default:
    }
  }

  pause() { if (this.screen === 'play') this.setScreen('pause'); }

  _steer() {
    let { x, y } = this.up ? this.tilt.read(this.up) : { x: 0, y: 0 };
    if (this.keys.has('l')) x = -1;
    if (this.keys.has('r')) x = 1;
    if (this.keys.has('u')) y = 1;
    if (this.keys.has('d')) y = -1;
    return { x, y };
  }

  // ---------------------------------------------------------- rules

  _reset() {
    this.cfg = LEVELS[this.level];
    this.me = { x: W / 2, y: H - 110, vx: 0, vy: 0, r: 11, hearts: this.cfg.hearts, inv: 2, shield: 0, weapon: 1, rapid: 0, cool: 0 };
    this.shots = [];
    this.enemyShots = [];
    this.enemies = [];
    this.items = [];
    this.bits = [];
    this.texts = [];
    this.catches = [];     // little balls closing where something was caught
    this.zaps = [];        // lightning columns: a warning first, then the strike
    this.score = 0;
    this.wave = START_WAVE;
    this.toSpawn = [];
    this.spawnIn = 0;
    this.waveIn = 1.2;
    this.shake = 0;
    this.newBest = false;
  }

  _start() {
    this._reset();
    this.setScreen('play');
    this.fx('go');
  }

  _nextWave() {
    this.wave++;
    const w = this.wave, list = [];
    const boss = BOSSES[(w / 5 - 1) % BOSSES.length];
    if (w % 5 === 0) {
      list.push({ type: 'boss', kind: boss });
    } else {
      // Which creatures can come: more kinds the further you get
      const pool = [['balloon', Math.max(0.8, 4 - w * 0.3)]];
      if (w >= 2) pool.push(['drone', 3]);
      if (w >= 3) pool.push(['jet', 2.5], ['wisp', 1.5]);
      if (w >= 4) pool.push(['bomber', 1], ['stinger', 1.5]);
      if (w >= 6) pool.push(['blob', 1.2]);
      if (w >= 7) pool.push(['owl', 1.3]);
      const total = pool.reduce((s, p) => s + p[1], 0);
      const pick = () => {
        let r = Math.random() * total;
        for (const [type, n] of pool) { r -= n; if (r <= 0) return type; }
        return pool[0][0];
      };
      const n = Math.round((5 + w * 2) * (this.cfg.rate > 1 ? 1.2 : 1));
      for (let i = 0; i < n; i++) list.push({ type: pick() });
      // Now and then a flock flying in formation
      if (w >= 3 && Math.random() < 0.6) {
        const v = Math.random() < 0.5;
        const type = v ? (w >= 5 ? 'jet' : 'balloon') : (w >= 6 ? 'wisp' : 'drone');
        const flock = [0, 1, 2, 3, 4].map((i) => (v
          ? { type, x: W / 2 + (i - 2) * 48, y: -30 - Math.abs(i - 2) * 34, gap: 0 }
          : { type, x: 50 + i * 65, y: -30, gap: 0 }));
        flock[4].gap = 1.4;
        list.splice(Math.floor(Math.random() * list.length), 0, ...flock);
      }
    }
    this.toSpawn = list;
    this.spawnIn = 0.6;
    const text = w % 5 === 0 ? t(boss === 'skyrex' ? 'fl.boss' : 'fl.boss.' + boss) : t('fl.wave', { n: w });
    this._say(text, W / 2, H * 0.36, Math.min(26, Math.floor(560 / text.length)), 1.8);
    if (w > 1) this.fx('wave');
  }

  // o: { kind (bosses), x, y } to place it; returns the new creature
  _spawn(type, o = {}) {
    const d = ENEMIES[type];
    const tough = 1 + Math.floor((this.wave - 1) / 5) * (type === 'boss' ? 0.5 : 0.34);
    const hp = Math.max(1, Math.round(d.hp * this.cfg.hp * tough * (type === 'boss' ? BOSS_HP[o.kind] : 1)));
    const e = {
      type, kind: o.kind, r: d.r, hp, max: hp,
      x: o.x ?? (type === 'boss' ? W / 2 : type === 'wisp' ? rnd(65, W - 65) : rnd(d.r + 8, W - d.r - 8)),
      y: o.y ?? -d.r - 10,
      vy: d.vy * this.cfg.speed * (1 + Math.min(this.wave, 20) * 0.025), vx: 0,
      age: 0, phase: rnd(0, 6.28), shotIn: rnd(1, 2.5), hit: 0, hue: rnd(0, 360),
      mode: 0, stopY: rnd(90, 230), attack: 0,
      points: type === 'boss' ? 500 + 250 * Math.max(0, this.wave / 5 - 1) : d.points,
    };
    e.bx = e.x;
    if (type === 'boss') { e.shotIn = 1.2; e.tx = W / 2; e.moveIn = 1; }
    this.enemies.push(e);
    return e;
  }

  // A helper creature called in by a boss (not too many at a time)
  _summon(type, x, y) {
    if (this.enemies.filter((e) => e.type !== 'boss').length >= 6) return null;
    const e = this._spawn(type, { x: clamp(x, 20, W - 20), y });
    e.stopY = Math.max(y + 50, rnd(170, 280));
    return e;
  }

  step(dt) {
    const me = this.me, cfg = this.cfg;
    // waves
    if (this.toSpawn.length) {
      this.spawnIn -= dt;
      if (this.spawnIn <= 0) {
        const next = this.toSpawn.shift();
        this._spawn(next.type, next);
        this.spawnIn = next.gap ?? rnd(0.55, 1.15) / cfg.rate / (1 + this.wave * 0.03);
      }
    } else if (!this.enemies.length) {
      this.waveIn -= dt;
      if (this.waveIn <= 0) { this.waveIn = 1.5; this._nextWave(); }
    }

    // plane
    const s = this._steer();
    const ease = 1 - Math.exp(-dt * 12);
    me.vx += (s.x * PLAYER_SPEED - me.vx) * ease;
    me.vy += (-s.y * PLAYER_SPEED - me.vy) * ease;
    me.x = clamp(me.x + me.vx * dt, 20, W - 20);
    me.y = clamp(me.y + me.vy * dt, 70, H - 30);
    me.inv = Math.max(0, me.inv - dt);
    me.shield = Math.max(0, me.shield - dt);
    me.rapid = Math.max(0, me.rapid - dt);
    me.cool -= dt;
    if ((this.button || this.keys.has('fire')) && me.cool <= 0) this._fire();

    for (const b of this.shots) { b.x += b.vx * dt; b.y += b.vy * dt; }
    const shards = [];
    for (const b of this.enemyShots) {
      b.age += dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      // ice shards burst into three after a moment
      if (b.split && b.age >= b.split) {
        b.gone = true;
        const a = Math.atan2(b.vy, b.vx), v = Math.hypot(b.vx, b.vy) / this.cfg.speed;
        for (const d of [-0.55, 0, 0.55]) shards.push([b.x, b.y, a + d, v * 1.1]);
      }
    }
    for (const [x, y, a, v] of shards) this._shoot(x, y, a, v, 'ice');
    for (const e of this.enemies.slice()) this._enemy(e, dt);
    // lightning: warn, then strike down the whole column
    for (const z of this.zaps) {
      z.warn -= dt;
      if (z.warn > 0) continue;
      if (!z.struck) { z.struck = true; this.sounds.zap(); this.shake = Math.max(this.shake, 0.15); }
      z.strike -= dt;
      if (z.strike > 0 && Math.abs(me.x - z.x) < 15) this._ouch();
    }
    this.zaps = this.zaps.filter((z) => z.warn > 0 || z.strike > 0);
    for (const i of this.items) { i.y += 75 * dt; i.x += Math.sin(i.age * 3) * 25 * dt; i.age += dt; }

    // hits
    for (const b of this.shots) {
      for (const e of this.enemies) {
        if (e.dead || b.gone || e.y < -e.r * 0.5) continue;
        if (Math.hypot(b.x - e.x, b.y - e.y) < e.r + 5) { b.gone = true; this._damage(e, 1); }
      }
    }
    for (const b of this.enemyShots) {
      if (Math.hypot(b.x - me.x, b.y - me.y) < me.r + 4) { b.gone = true; this._ouch(); }
    }
    for (const e of this.enemies) {
      if (!e.dead && Math.hypot(e.x - me.x, e.y - me.y) < e.r * 0.85 + me.r) {
        if (e.type !== 'boss') this._damage(e, 99);
        this._ouch();
      }
    }
    for (const i of this.items) {
      if (Math.hypot(i.x - me.x, i.y - me.y) < 14 + me.r + 8) { i.gone = true; this._take(i); }
    }

    this.shots = this.shots.filter((b) => !b.gone && b.y > -20 && b.x > -20 && b.x < W + 20);
    this.enemyShots = this.enemyShots.filter((b) => !b.gone && b.y < H + 20 && b.y > -20 && b.x > -20 && b.x < W + 20);
    this.enemies = this.enemies.filter((e) => !e.dead && e.y < H + e.r + 10 && e.y > -e.r - 150 && e.x > -e.r - 30 && e.x < W + e.r + 30);
    this.items = this.items.filter((i) => !i.gone && i.y < H + 20);
  }

  _fire() {
    const me = this.me;
    me.cool = me.rapid > 0 ? 0.1 : 0.19;
    const shot = (dx, vx) => this.shots.push({ x: me.x + dx, y: me.y - 20, vx, vy: -560 });
    if (me.weapon === 1) shot(0, 0);
    else { shot(-7, 0); shot(7, 0); }
    if (me.weapon === 3) { shot(-10, -120); shot(10, 120); }
    this.sounds.shot();
  }

  _enemy(e, dt) {
    e.age += dt;
    e.hit = Math.max(0, e.hit - dt);
    if (e.type === 'boss') { this._boss(e, dt); return; }
    const me = this.me;
    switch (e.type) {
      case 'balloon': e.y += e.vy * dt; e.x += Math.sin(e.age * 1.5 + e.phase) * 18 * dt; break;
      case 'drone': e.y += e.vy * dt; e.x += Math.cos(e.age * 3 + e.phase) * 120 * dt; break;
      case 'jet':
        e.y += e.vy * dt;
        e.vx += (clamp((me.x - e.x) * 1.2, -90, 90) - e.vx) * Math.min(1, dt * 2);
        e.x += e.vx * dt;
        break;
      case 'wisp': e.y += e.vy * dt; e.x = e.bx + Math.sin(e.age * 2.4 + e.phase) * 42; break;
      case 'blob': e.y += e.vy * dt; e.x += Math.sin(e.age * 0.9 + e.phase) * 30 * dt; break;
      case 'blobling':
        e.y += e.vy * dt;
        e.x += e.vx * dt;
        if ((e.x < e.r && e.vx < 0) || (e.x > W - e.r && e.vx > 0)) e.vx = -e.vx;
        break;
      case 'stinger':
        // come in, hover and buzz (a warning), then dash where the plane was
        if (e.mode === 0) {
          e.y += e.vy * dt;
          if (e.y >= e.stopY) { e.mode = 1; e.wait = 0.85; }
        } else if (e.mode === 1) {
          e.wait -= dt;
          if (e.wait <= 0) {
            const a = Math.atan2(me.y - e.y, me.x - e.x), v = 360 * this.cfg.speed;
            e.vx = Math.cos(a) * v;
            e.dvy = Math.sin(a) * v;
            e.mode = 2;
            this.sounds.dash();
          }
        } else { e.x += e.vx * dt; e.y += e.dvy * dt; }
        return;
      case 'owl':
        // fly in, stay a while firing bursts, then fly off to the side
        if (e.mode === 0) {
          e.y += e.vy * dt;
          if (e.y >= Math.min(e.stopY, 190)) { e.mode = 1; e.wait = 2.8; e.shotIn = 0.5; }
        } else if (e.mode === 1) {
          e.wait -= dt;
          e.x += Math.sin(e.age * 2) * 25 * dt;
          if (e.wait <= 0) { e.mode = 2; e.vx = e.x < W / 2 ? -170 : 170; }
        } else { e.x += e.vx * dt; e.y -= 40 * dt; return; }
        break;
      default: e.y += e.vy * dt;    // bomber
    }
    e.x = clamp(e.x, e.r, W - e.r);
    const every = { bomber: 1.8, jet: 3, wisp: 3.2, owl: 0.9 }[e.type];
    if (!every || e.y < 20 || e.y > H * 0.6 || (e.type === 'owl' && e.mode !== 1)) return;
    e.shotIn -= dt * this.cfg.shots;
    if (e.shotIn > 0) return;
    e.shotIn = every * rnd(0.8, 1.3);
    const aim = this._aim(e);
    if (e.type === 'wisp') this._ring(e.x, e.y, 6, 100, 'gust', e.age);
    else if (e.type === 'owl') for (const d of [-0.14, 0, 0.14]) this._shoot(e.x, e.y + 10, aim + d, 190, 'feather');
    else this._shoot(e.x, e.y + e.r * 0.6, aim, 150, e.type === 'jet' ? 'gust' : 'fire');   // dragons breathe fire, the falcon makes gusts
    this.sounds.enemyShot();
  }

  _aim(e) { return Math.atan2(this.me.y - e.y, this.me.x - e.x); }

  // One enemy shot: angle a, speed in px/s (scaled by the level)
  _shoot(x, y, a, speed, kind, more) {
    const v = speed * this.cfg.speed;
    this.enemyShots.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, kind, age: 0, ...more });
  }

  _ring(x, y, n, speed, kind, turn = 0) {
    for (let i = 0; i < n; i++) this._shoot(x, y, turn + (i / n) * 6.2832, speed, kind);
  }

  _fan(e, n, step, speed, kind, more) {
    const aim = this._aim(e);
    for (let i = 0; i < n; i++) this._shoot(e.x, e.y + e.r * 0.6, aim + (i - (n - 1) / 2) * step, speed, kind, more);
  }

  // Bosses: each has its own way of moving and its own attacks. Below half
  // health they get angry: faster, with an extra attack.
  _boss(e, dt) {
    const me = this.me, angry = e.hp <= e.max / 2;
    if (angry && !e.angry) {
      e.angry = true;
      this._say('!!', e.x, e.y - e.r, 28, 0.9);
      this.shake = Math.max(this.shake, 0.3);
    }
    const span = W / 2 - e.r - 10;
    // coming in from the top
    if (!e.inPlace) {
      e.y += e.vy * dt;
      if (e.y >= 120) { e.inPlace = true; e.t0 = e.age; }
      return;
    }
    const t = e.age - e.t0;
    if (e.kind === 'storm') {
      // darts to a new spot, waits, darts again
      e.moveIn -= dt;
      if (e.moveIn <= 0) { e.tx = rnd(e.r, W - e.r); e.moveIn = rnd(1.2, 2.2) / (angry ? 1.5 : 1); }
      e.x += (e.tx - e.x) * Math.min(1, dt * 4);
      e.y = 120 + Math.sin(t * 3) * 6;
    } else if (e.kind === 'hive') {
      e.x = W / 2 + Math.sin(t * 0.6) * span;        // a figure eight
      e.y = 120 + Math.sin(t * 1.2) * 25;
    } else if (e.kind === 'frost') {
      e.x = W / 2 + Math.sin(t * 0.5) * span;
      e.y = 120 + (1 - Math.cos(t * 0.4)) * 50;      // swoops down now and then
    } else {
      e.x = W / 2 + Math.sin(t * (angry ? 1.1 : 0.8)) * span;
    }

    // a stream of shots that keeps turning (hive) or icicles falling (frost)
    if (e.stream) {
      const s = e.stream;
      s.left -= dt;
      s.t -= dt;
      while (s.t <= 0 && s.left > 0) {
        s.t += s.every;
        if (s.kind === 'icicle') this._shoot(rnd(12, W - 12), -10, Math.PI / 2, 230, 'icicle');
        else for (let k = 0; k < s.arms; k++) this._shoot(e.x, e.y + 20, s.a + (k * 6.2832) / s.arms, 150, 'sting');
        s.a += s.step;
      }
      if (s.left <= 0) e.stream = null;
    }

    e.shotIn -= dt * (0.5 + 0.5 * this.cfg.shots) * (angry ? 1.3 : 1);
    if (e.shotIn > 0) return;
    const n = angry ? 4 : 3;
    const p = e.attack++ % n;
    let wait = 1.2;
    if (e.kind === 'skyrex') {
      // fire fans at the plane, a wide rain of fire, and when angry a ring + helpers
      if (p < 2) { this._fan(e, 5, 0.25, 150, 'fire'); wait = 1.1; } else if (p === 2) {
        for (let i = 0; i < 9; i++) this._shoot(e.x, e.y + 40, Math.PI / 2 + (i - 4) * 0.24, 120, 'fire');
        wait = 1.6;
      } else {
        this._ring(e.x, e.y, 14, 110, 'fire', e.age);
        if (!e.called) { e.called = true; this._summon('bomber', 40, -30); this._summon('bomber', W - 40, -30); }
        wait = 1.8;
      }
    } else if (e.kind === 'storm') {
      // lightning columns (one where the plane is), bolt volleys, and when angry: bats + more lightning
      if (p === 0) {
        const xs = [me.x];
        for (let tries = 0; tries < 40 && xs.length < (angry ? 4 : 3); tries++) {
          const x = rnd(20, W - 20);
          if (xs.every((o) => Math.abs(o - x) > 50)) xs.push(x);
        }
        for (const x of xs) this.zaps.push({ x, warn: 1.0 / this.cfg.speed, strike: 0.3, struck: false });
        wait = 1.9;
      } else if (p === 1) {
        for (const d of [-30, 0, 30]) this._shoot(e.x + d, e.y + 30, Math.PI / 2, 260, 'bolt');
        wait = 0.9;
      } else if (p === 2) {
        this._fan(e, 3, 0.18, 240, 'bolt');
        wait = 1.2;
      } else {
        for (let i = 0; i < 3; i++) this._summon('drone', 60 + i * 120, -20 - i * 25);
        this.zaps.push({ x: me.x, warn: 0.9 / this.cfg.speed, strike: 0.3, struck: false });
        wait = 1.6;
      }
    } else if (e.kind === 'hive') {
      // a turning spiral of stingers, calling in stingers, a wide fan
      if (p === 0) {
        e.stream = { left: angry ? 2 : 1.4, every: 0.08, t: 0, a: e.age, step: 0.42, arms: angry ? 2 : 1 };
        wait = 2.4;
      } else if (p === 1) {
        this._summon('stinger', e.x - e.r, e.y);
        this._summon('stinger', e.x + e.r, e.y);
        wait = 1.3;
      } else if (p === 2) {
        this._fan(e, 7, 0.16, 170, 'sting');
        wait = 1.4;
      } else {
        this._ring(e.x, e.y, 16, 120, 'sting', e.age);
        this._summon('stinger', e.x, e.y + 30);
        wait = 1.6;
      }
    } else {
      // ice shards that burst, falling icicles, frost rings
      if (p === 0) { this._fan(e, 3, 0.35, 140, 'ice', { split: 0.7 }); wait = 1.6; } else if (p === 1) {
        e.stream = { kind: 'icicle', left: 2, every: angry ? 0.12 : 0.18, t: 0, a: 0, step: 0 };
        wait = 2.6;
      } else if (p === 2) {
        this._ring(e.x, e.y, 12, 100, 'ice', e.age);
        wait = 1.5;
      } else {
        this._ring(e.x, e.y, 12, 100, 'ice', e.age);
        this._ring(e.x, e.y, 12, 70, 'ice', e.age + 0.26);
        this._fan(e, 1, 0, 140, 'ice', { split: 0.6 });
        wait = 1.8;
      }
    }
    e.shotIn = wait;
    this.sounds.enemyShot();
  }

  _damage(e, n) {
    e.hp -= n;
    e.hit = 0.09;
    if (e.hp > 0) { this.sounds.tick(); return; }
    e.dead = true;
    const pts = e.points;
    this.score += pts;
    this._say(`+${pts}`, e.x, e.y, 15, 0.8);
    this._sparkle(e.x, e.y, e.type === 'boss' ? 60 : 14, e.r);
    this.catches.push({ x: e.x, y: e.y, left: 0.6 });
    if (e.type === 'boss' || Math.random() < 0.15) this._say(t('fl.caught'), e.x, e.y - e.r - 12, 17, 0.9);
    if (e.type === 'boss') {
      this.sounds.boom();
      this.fx('boom');
      this.shake = 0.6;
      // its shots and lightning vanish with it
      for (const b of this.enemyShots) this._sparkle(b.x, b.y, 2, 4);
      this.enemyShots = [];
      this.zaps = [];
      for (const kind of ['heart', 'weapon', 'shield']) this.items.push({ kind, x: e.x + rnd(-50, 50), y: e.y, age: 0 });
      return;
    }
    this.sounds.pop();
    this.fx('kill');
    if (e.type === 'blob') {
      // two little ones pop out
      for (const s of [-1, 1]) {
        const b = this._spawn('blobling', { x: clamp(e.x + s * 10, 12, W - 12), y: e.y });
        b.vx = s * 85 * this.cfg.speed;
      }
    }
    if (Math.random() < ({ bomber: 0.6, owl: 0.3, blob: 0.3 }[e.type] || 0.13)) {
      const r = Math.random();
      this.items.push({ kind: r < 0.35 ? 'weapon' : r < 0.6 ? 'rapid' : r < 0.82 ? 'shield' : 'heart', x: e.x, y: e.y, age: 0 });
    }
  }

  _ouch() {
    const me = this.me;
    if (me.inv > 0 || this.screen !== 'play') return;
    this._explode(me.x, me.y, 12, 12);
    if (me.shield > 0) {
      me.shield = 0;
      me.inv = 1;
      this.sounds.pop();
      this.fx('hit');
      return;
    }
    me.hearts--;
    me.inv = 2;
    me.weapon = Math.max(1, me.weapon - 1);
    this.shake = 0.35;
    this.sounds.boom();
    if (me.hearts > 0) { this.fx('hit'); return; }
    this._explode(me.x, me.y, 50, 30);
    const bests = this._bests();
    this.newBest = this.score > this._best();
    if (this.newBest) { bests[this.level] = this.score; store.set(KEY_BEST, JSON.stringify(bests)); }
    this.fx(this.newBest ? 'record' : 'over');
    this.savedRank = null;
    this.setScreen(this._qualifies() ? 'name' : 'over');
  }

  _take(i) {
    const me = this.me;
    if (i.kind === 'weapon') me.weapon = Math.min(3, me.weapon + 1);
    if (i.kind === 'rapid') me.rapid = 8;
    if (i.kind === 'shield') me.shield = 12;
    if (i.kind === 'heart') me.hearts = Math.min(this.cfg.hearts + 2, me.hearts + 1);
    this.score += 5;
    this._say(t('fl.item.' + i.kind), i.x, i.y - 10, 15, 1);
    this.sounds.power();
    this.fx('power');
  }

  _say(text, x, y, size, secs) { this.texts.push({ text, x, y, size, left: secs, secs }); }

  _sparkle(x, y, n, r) {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, 6.28), v = rnd(30, 70 + r * 3), life = rnd(0.3, 0.8);
      this.bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, left: life, life, size: rnd(1.5, 3.5), color: ['#ffffff', '#fff3a0', '#ffd34d', '#ffe9f0'][i % 4] });
    }
  }

  _explode(x, y, n, r) {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, 6.28), v = rnd(20, 60 + r * 4), life = rnd(0.25, 0.7);
      this.bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, left: life, life, size: rnd(2, 5), color: ['#ffd34d', '#ff8a2a', '#ff4a2a', '#fff3c4'][i % 4] });
    }
  }

  // ---------------------------------------------------------- drawing

  _scenery() {
    const islands = [], clouds = [];
    for (let i = 0; i < 4; i++) islands.push(this._island(i * 230 - 100));
    for (let i = 0; i < 6; i++) clouds.push({ x: rnd(0, W), y: rnd(-100, H), s: rnd(0.6, 1.5) });
    const glints = Array.from({ length: 40 }, () => ({ x: rnd(0, W), y: rnd(0, H), w: rnd(6, 18) }));
    this.sky = { islands, clouds, glints };
  }

  _island(y) {
    const r = rnd(28, 70);
    const shape = Array.from({ length: 11 }, () => rnd(0.75, 1.15));
    const trees = Array.from({ length: Math.round(r / 7) }, () => [rnd(-0.5, 0.5) * r, rnd(-0.5, 0.5) * r, rnd(3, 6)]);
    return { x: rnd(0, W), y, r, shape, trees };
  }

  _moveScenery(dt) {
    const { islands, clouds, glints } = this.sky;
    for (let i = 0; i < islands.length; i++) {
      islands[i].y += 38 * dt;
      if (islands[i].y > H + 90) islands[i] = this._island(-110 - rnd(0, 120));
    }
    for (const c of clouds) {
      c.y += 70 * c.s * dt;
      if (c.y > H + 70) { c.y = -80; c.x = rnd(0, W); }
    }
    for (const w of glints) { w.y += 38 * dt; if (w.y > H) { w.y = 0; w.x = rnd(0, W); } }
    for (const b of this.bits) { b.x += b.vx * dt; b.y += b.vy * dt; b.left -= dt; }
    for (const x of this.texts) { x.left -= dt; x.y -= 18 * dt; }
    this.bits = this.bits.filter((b) => b.left > 0);
    for (const c of this.catches) { c.left -= dt; c.y += 20 * dt; }
    this.catches = this.catches.filter((c) => c.left > 0);
    this.texts = this.texts.filter((x) => x.left > 0);
    this.shake = Math.max(0, this.shake - dt);
  }

  _frame(now) {
    if (this.closed) return;
    this.raf = requestAnimationFrame(this._frame);
    const dt = Math.min(0.033, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (this.screen === 'play') this.step(dt);
    if (this.screen !== 'pause') this._moveScenery(dt);
    this.draw();
  }

  draw() {
    const g = this.g, k = this.canvas.height / H, ox = this.ox || 0;
    if (ox) {   // big screen: the sides
      g.setTransform(k, 0, 0, k, 0, 0);
      const side = g.createLinearGradient(0, 0, 0, H);
      side.addColorStop(0, '#1f6a9e');
      side.addColorStop(1, '#134a75');
      g.fillStyle = side;
      g.fillRect(0, 0, W + 2 * ox, H);
    }
    g.setTransform(k, 0, 0, k, ox * k, 0);
    g.save();
    if (ox) { g.beginPath(); g.rect(0, 0, W, H); g.clip(); }
    if (this.shake > 0 && !this.calm) g.translate(rnd(-1, 1) * this.shake * 12, rnd(-1, 1) * this.shake * 12);
    const sea = g.createLinearGradient(0, 0, 0, H);
    sea.addColorStop(0, '#2c7fb8');
    sea.addColorStop(1, '#1b5f94');
    g.fillStyle = sea;
    g.fillRect(-20, -20, W + 40, H + 40);
    g.fillStyle = '#ffffff22';
    for (const w of this.sky.glints) g.fillRect(w.x, w.y, w.w, 1.5);
    for (const i of this.sky.islands) this._drawIsland(i);
    for (const i of this.items) this._drawItem(i);
    for (const e of this.enemies) this._drawEnemy(e);
    for (const b of this.shots) this._ball(b.x, b.y, 4.5);
    for (const z of this.zaps) this._drawZap(z);
    for (const b of this.enemyShots) this._drawShot(b);
    if (this.screen !== 'over') this._drawMe();
    for (const b of this.bits) {
      g.globalAlpha = b.left / b.life;
      g.fillStyle = b.color;
      this._circle(b.x, b.y, b.size);
    }
    for (const c of this.catches) {
      g.globalAlpha = Math.min(1, c.left * 3);
      this._ball(c.x, c.y, 7 + (0.6 - c.left) * 6);
    }
    g.globalAlpha = 1;
    for (const c of this.sky.clouds) this._drawCloud(c);
    g.textAlign = 'center';
    for (const x of this.texts) {
      g.globalAlpha = Math.min(1, x.left / (x.secs * 0.5));
      this._text(x.text, x.x, x.y, x.size);
    }
    g.globalAlpha = 1;
    g.restore();
    if (ox >= 90) this._sideHud(ox); else this._hud();
  }

  // Big screen: score and hearts in the left panel, the boss in the right one
  _sideHud(ox) {
    const g = this.g, me = this.me;
    const lx = -ox / 2, rx = W + ox / 2;
    const s = Math.min(1.6, ox / 110);   // text size factor
    g.fillStyle = '#0b2a4255';
    g.fillRect(-ox, 0, ox - 6, H);
    g.fillRect(W + 6, 0, ox - 6, H);
    g.fillStyle = '#ffffff33';
    g.fillRect(-2, 0, 2, H);
    g.fillRect(W, 0, 2, H);
    g.textAlign = 'center';
    this._text(t('fl.points'), lx, 70, 14 * s);
    this._text(this.score.toLocaleString(getLang()), lx, 70 + 34 * s, 30 * s);
    const r = 9 * s, gap = r * 2.6, per = Math.max(1, Math.floor((ox - 24) / gap));
    for (let i = 0; i < me.hearts; i++) {
      const row = Math.floor(i / per), col = i % per, n = Math.min(per, me.hearts - row * per);
      this._heart(lx + (col - (n - 1) / 2) * gap, 70 + 70 * s + row * gap, r, '#ff4a5a');
    }
    const boss = this.enemies.find((e) => e.type === 'boss');
    if (boss) {
      const bw = 22 * s, top = 110, bh = H - 2 * top;
      this._text(t('fl.name.' + boss.kind), rx, top - 24, 14 * s);
      g.fillStyle = '#0b2a42aa'; g.fillRect(rx - bw / 2, top, bw, bh);
      const f = Math.max(0, boss.hp / boss.max);
      g.fillStyle = boss.angry ? '#ff2a5a' : '#ff5a3c'; g.fillRect(rx - bw / 2, top + bh * (1 - f), bw, bh * f);
    }
  }

  _circle(x, y, r) { this.g.beginPath(); this.g.arc(x, y, r, 0, 6.2832); this.g.fill(); }

  _drawShot(b) {
    const g = this.g;
    if (b.kind === 'fire') {
      g.fillStyle = '#ffcf4d'; this._circle(b.x, b.y, 7);
      g.fillStyle = '#ff6a1f'; this._circle(b.x, b.y, 5);
      g.fillStyle = '#fff3c4'; this._circle(b.x - 1.5, b.y - 1.5, 2);
      return;
    }
    if (b.kind === 'gust') {
      g.strokeStyle = '#ffffffcc';
      g.lineWidth = 2.5;
      g.beginPath(); g.arc(b.x, b.y, 6, 0.2, Math.PI - 0.2); g.stroke();
      g.beginPath(); g.arc(b.x, b.y - 4, 4, 0.3, Math.PI - 0.3); g.stroke();
      return;
    }
    // the rest point the way they fly
    g.save();
    g.translate(b.x, b.y);
    g.rotate(Math.atan2(b.vy, b.vx) - Math.PI / 2);
    if (b.kind === 'bolt') {
      g.strokeStyle = '#fff36b'; g.lineWidth = 3.5; g.lineJoin = 'round';
      g.beginPath(); g.moveTo(0, -9); g.lineTo(-4, -2); g.lineTo(3, 1); g.lineTo(0, 10); g.stroke();
      g.strokeStyle = '#ffffff'; g.lineWidth = 1.2; g.stroke();
    } else if (b.kind === 'ice') {
      this._poly(b.split ? '#bfe9ff' : '#9fdcff', [0, 9, 5, 0, 0, -7, -5, 0]);
      this._poly('#ffffff', [0, 5, 2, 0, 0, -3, -2, 0]);
      if (b.split && b.split - b.age < 0.25) { g.strokeStyle = '#ffffff'; g.lineWidth = 1.5; g.beginPath(); g.arc(0, 0, 9, 0, 6.2832); g.stroke(); }
    } else if (b.kind === 'icicle') {
      this._poly('#dff4ff', [0, 14, 4.5, -10, -4.5, -10]);
      this._poly('#8fd0f5', [0, 14, 1.5, -10, -1.5, -10]);
    } else if (b.kind === 'sting') {
      this._poly('#3a2a12', [0, 8, 2, -2, 0, -6, -2, -2]);
      this._poly('#ffcf33', [0, -2, 2, -2, 0, -6, -2, -2]);
    } else {      // feather
      g.fillStyle = '#e8d6b8'; g.beginPath(); g.ellipse(0, 0, 3.2, 8, 0, 0, 6.2832); g.fill();
      g.strokeStyle = '#8a6a44'; g.lineWidth = 1; g.beginPath(); g.moveTo(0, -8); g.lineTo(0, 9); g.stroke();
    }
    g.restore();
  }

  // Lightning: a flickering stripe as a warning, then the bolt
  _drawZap(z) {
    const g = this.g;
    if (z.warn > 0) {
      g.fillStyle = Math.floor(z.warn * 12) % 2 ? '#fff36b38' : '#fff36b1c';
      g.fillRect(z.x - 15, 0, 30, H);
      g.strokeStyle = '#fff36b88'; g.lineWidth = 1.5;
      g.setLineDash([8, 8]);
      g.beginPath(); g.moveTo(z.x - 15, 0); g.lineTo(z.x - 15, H); g.moveTo(z.x + 15, 0); g.lineTo(z.x + 15, H); g.stroke();
      g.setLineDash([]);
      return;
    }
    const pts = [];
    for (let y = 0; y <= H; y += 32) pts.push(z.x + rnd(-9, 9), y);
    for (const [w, c] of [[12, '#fff36b55'], [6, '#fff36b'], [2.5, '#ffffff']]) {
      g.strokeStyle = c; g.lineWidth = w; g.lineJoin = 'round';
      g.beginPath();
      for (let i = 0; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
      g.stroke();
    }
  }

  _text(s, x, y, size) {
    const g = this.g;
    g.font = `800 ${size}px system-ui, sans-serif`;
    g.lineWidth = size / 5;
    g.strokeStyle = '#0b2a42';
    g.lineJoin = 'round';
    g.strokeText(s, x, y);
    g.fillStyle = '#ffffff';
    g.fillText(s, x, y);
  }

  _hud() {
    const g = this.g, me = this.me;
    g.textAlign = 'left';
    this._text(this.score.toLocaleString(getLang()), 12, 30, 20);
    let x = 12;
    for (let i = 0; i < me.hearts; i++) { this._heart(x + 8, 48, 8, '#ff4a5a'); x += 20; }
    const boss = this.enemies.find((e) => e.type === 'boss');
    if (boss) {
      g.fillStyle = '#0b2a42aa'; g.fillRect(40, 66, W - 80, 8);
      g.fillStyle = boss.angry ? '#ff2a5a' : '#ff5a3c'; g.fillRect(40, 66, (W - 80) * Math.max(0, boss.hp / boss.max), 8);
      g.textAlign = 'center';
      this._text(t('fl.name.' + boss.kind), W / 2, 61, 12);
    }
  }

  _heart(x, y, r, color) {
    const g = this.g;
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(x, y + r);
    g.bezierCurveTo(x - r * 1.6, y - r * 0.2, x - r * 0.7, y - r * 1.3, x, y - r * 0.35);
    g.bezierCurveTo(x + r * 0.7, y - r * 1.3, x + r * 1.6, y - r * 0.2, x, y + r);
    g.fill();
  }

  _drawIsland(i) {
    const g = this.g;
    const blob = (k, color) => {
      g.fillStyle = color;
      g.beginPath();
      const n = i.shape.length;
      for (let j = 0; j <= n; j++) {
        const a = (j / n) * 6.2832, r = i.r * k * i.shape[j % n];
        g.lineTo(i.x + Math.cos(a) * r, i.y + Math.sin(a) * r);
      }
      g.fill();
    };
    blob(1.15, '#5fb3d9');
    blob(1, '#ecd9a0');
    blob(0.78, '#5fa64f');
    g.fillStyle = '#3c7f38';
    for (const [x, y, r] of i.trees) this._circle(i.x + x, i.y + y, r);
  }

  _drawCloud(c) {
    const g = this.g;
    g.fillStyle = '#ffffff55';
    g.beginPath();
    for (const [dx, dy, r] of [[-22, 4, 16], [0, -4, 22], [22, 4, 15]]) {
      g.moveTo(c.x + dx * c.s + r * c.s, c.y + dy * c.s);
      g.arc(c.x + dx * c.s, c.y + dy * c.s, r * c.s, 0, 6.2832);
    }
    g.fill();
  }

  // A polygon given as a flat list of x, y
  _poly(color, pts) {
    const g = this.g;
    g.fillStyle = color;
    g.beginPath();
    for (let i = 0; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
    g.closePath();
    g.fill();
  }

  _drawMe() {
    const g = this.g, me = this.me;
    if (me.inv > 0 && this.screen === 'play' && Math.floor(me.inv * 10) % 2) return;   // blinks
    const bank = clamp(me.vx / PLAYER_SPEED, -1, 1);
    g.save();
    g.translate(me.x + 8, me.y + 12);       // shadow on the sea
    g.globalAlpha = 0.2;
    this._poly('#000', [0, -20, 24 - Math.abs(bank) * 8, 4, 0, 18, -24 + Math.abs(bank) * 8, 4]);
    g.restore();
    g.save();
    g.translate(me.x, me.y);
    g.scale(1 - Math.abs(bank) * 0.25, 1);
    g.rotate(bank * 0.18);
    this._poly('#ffb02e', [-3, 18, 3, 18, 0, 24 + Math.random() * 7]);          // flame
    this._poly('#d8dee6', [-26, 6, -4, -8, 4, -8, 26, 6, 26, 10, 0, 6, -26, 10]);   // wings
    this._poly('#e3350d', [-26, 6, -18, 1, -18, 8, -26, 10]);
    this._poly('#e3350d', [26, 6, 18, 1, 18, 8, 26, 10]);
    this._poly('#c3cbd6', [-11, 18, 0, 11, 11, 18, 11, 21, -11, 21]);           // tail
    this._poly('#f7f9fb', [0, -24, 5, -10, 5, 18, -5, 18, -5, -10]);            // body
    this._poly('#e3350d', [0, -24, 5, -10, -5, -10]);                           // red nose
    this._poly('#1f3f66', [0, -14, 3.2, -6, 0, 1, -3.2, -6]);                   // cockpit
    g.restore();
    if (me.shield > 0 && (me.shield > 2 || Math.floor(me.shield * 8) % 2)) {
      g.strokeStyle = '#7fe3ff';
      g.lineWidth = 3;
      g.beginPath();
      g.arc(me.x, me.y, 32, 0, 6.2832);
      g.stroke();
    }
  }

  // Eyes looking down at the plane
  _eyes(dx, y, r, angry) {
    const g = this.g;
    for (const x of [-dx, dx]) {
      g.fillStyle = '#fff'; this._circle(x, y, r);
      g.fillStyle = '#1b1b24'; this._circle(x, y + r * 0.3, r * 0.55);
      g.fillStyle = '#fff'; this._circle(x - r * 0.2, y + r * 0.05, r * 0.2);
    }
    if (!angry) return;
    g.strokeStyle = '#1b1b24';
    g.lineWidth = r * 0.45;
    g.beginPath();
    g.moveTo(-dx - r, y - r * 1.1); g.lineTo(-dx + r * 0.6, y - r * 0.5);
    g.moveTo(dx + r, y - r * 1.1); g.lineTo(dx - r * 0.6, y - r * 0.5);
    g.stroke();
  }

  // A wing from (0,0) out to one side; flap 0..1
  _wing(side, span, flap, color, tip) {
    const g = this.g, f = 0.55 + 0.45 * Math.sin(flap);
    this._poly(color, [0, -4, side * span * 0.55, -span * 0.45 * f, side * span, -span * 0.25 * f + 2, side * span * 0.8, 6, side * span * 0.35, 8]);
    if (tip) this._poly(tip, [side * span, -span * 0.25 * f + 2, side * span * 0.8, 6, side * span * 0.88, -span * 0.12 * f + 3]);
    g.fillStyle = color;
  }

  // Original creatures: flying and dragon types (not existing characters)
  _drawEnemy(e) {
    const g = this.g;
    g.save();
    g.translate(e.x, e.y);
    const c = (normal) => (e.hit > 0 ? '#ffffff' : normal);
    const flap = e.age * (e.type === 'boss' ? 4 : 10) + e.phase;
    if (e.type === 'balloon') {
      // Puffling: a round fluffy bird that drifts along
      this._wing(-1, 18, flap, c('#9fd3ff'), '#ffffff');
      this._wing(1, 18, flap, c('#9fd3ff'), '#ffffff');
      g.fillStyle = c('#6db8f2'); this._circle(0, 0, e.r);
      g.fillStyle = c('#eaf6ff'); this._circle(0, 5, e.r * 0.62);
      this._poly(c('#6db8f2'), [-4, -e.r + 2, 0, -e.r - 9, 4, -e.r + 2]);          // tuft
      this._eyes(6, -3, 4, false);
      this._poly('#ffb02e', [-3.5, 4, 3.5, 4, 0, 10]);                                // beak
    } else if (e.type === 'drone') {
      // Zubbat-free bat: big ears, leathery wings, zigzags
      g.fillStyle = c('#7a4fc2');
      this._poly(c('#5b3a96'), [-20, -6, -10, -2, -14, 10, -8, 4, -6, 9, 0, 2, 6, 9, 8, 4, 14, 10, 10, -2, 20, -6, 8, -8, 0, -4, -8, -8]);
      g.save(); g.scale(1, 0.75 + 0.25 * Math.sin(flap)); this._poly(c('#5b3a96'), [-24, -10, -8, -4, -22, 6]); this._poly(c('#5b3a96'), [24, -10, 8, -4, 22, 6]); g.restore();
      g.fillStyle = c('#8d63d6'); this._circle(0, 0, e.r * 0.72);
      this._poly(c('#8d63d6'), [-8, -6, -6, -18, -2, -7]);
      this._poly(c('#8d63d6'), [8, -6, 6, -18, 2, -7]);
      this._eyes(4, -1, 3, true);
      this._poly('#ffffff', [-3, 5, -1.5, 9, 0, 5, 1.5, 9, 3, 5]);                      // fangs
    } else if (e.type === 'jet') {
      // Swoopling: a falcon diving at the plane
      g.rotate(-e.vx * 0.003);
      this._wing(-1, 22, flap * 0.6, c('#b8632b'), '#5a2e12');
      this._wing(1, 22, flap * 0.6, c('#b8632b'), '#5a2e12');
      this._poly(c('#8a4a20'), [0, -16, 9, -2, 6, 14, 0, 20, -6, 14, -9, -2]);
      this._poly(c('#f1d3a8'), [0, -6, 5, 2, 3, 12, 0, 15, -3, 12, -5, 2]);
      this._poly(c('#5a2e12'), [-5, -16, 0, -22, 5, -16, 0, -12]);                    // crest
      this._eyes(4, -8, 2.8, true);
      this._poly('#ffcf4d', [-2.5, -2, 2.5, -2, 0, 4]);
    } else if (e.type === 'bomber') {
      // Drakelet: a young dragon breathing fireballs
      this._wing(-1, 30, flap * 0.5, c('#2f9e73'), '#1d6b4c');
      this._wing(1, 30, flap * 0.5, c('#2f9e73'), '#1d6b4c');
      this._poly(c('#3fb889'), [0, -26, 6, -12, 0, -16, -6, -12]);                     // tail (up: it flies down)
      g.fillStyle = c('#3fb889'); g.beginPath(); g.ellipse(0, -2, 15, 19, 0, 0, 6.2832); g.fill();
      g.fillStyle = c('#f2e6a6'); g.beginPath(); g.ellipse(0, 2, 8, 13, 0, 0, 6.2832); g.fill();
      g.fillStyle = c('#3fb889'); this._circle(0, 14, 11);                             // head
      this._poly('#f2e6a6', [-8, 8, -11, 0, -5, 6]);
      this._poly('#f2e6a6', [8, 8, 11, 0, 5, 6]);                                      // horns
      this._eyes(4.5, 13, 3, true);
      g.fillStyle = '#1d6b4c'; this._circle(-2.5, 21, 1.2); this._circle(2.5, 21, 1.2);
    } else if (e.type === 'wisp') {
      // Whirlwisp: a little whirlwind sprite, puffs spinning around it
      g.fillStyle = c('#c9f3ec');
      for (let i = 0; i < 5; i++) {
        const a = e.age * 5 + i * 1.2566;
        this._circle(Math.cos(a) * 11, Math.sin(a) * 11 * 0.7, 6.5);
      }
      g.fillStyle = c('#8fe0d2'); this._circle(0, 0, 10.5);
      g.strokeStyle = '#ffffffaa'; g.lineWidth = 1.6;
      g.beginPath(); g.arc(0, 0, 6, e.age * 6, e.age * 6 + 4); g.stroke();
      this._eyes(3.6, -1, 2.6, false);
    } else if (e.type === 'stinger') {
      // Stingdart: a hornet; glows red while it takes aim
      if (e.mode === 1) { g.fillStyle = '#ff3a3a55'; this._circle(0, 0, 20 + Math.sin(e.age * 40) * 2); g.translate(rnd(-1.2, 1.2), 0); }
      if (e.mode === 2) g.rotate(Math.atan2(e.dvy, e.vx) - Math.PI / 2);
      g.fillStyle = '#ffffffaa';
      const buzz = 0.6 + 0.4 * Math.sin(e.age * 60);
      g.beginPath(); g.ellipse(-9, -4, 9 * buzz, 4, -0.4, 0, 6.2832); g.ellipse(9, -4, 9 * buzz, 4, 0.4, 0, 6.2832); g.fill();
      g.fillStyle = c('#ffcf33'); g.beginPath(); g.ellipse(0, 0, 7, 12, 0, 0, 6.2832); g.fill();
      g.fillStyle = '#2b2116'; g.fillRect(-7, -3, 14, 2.5); g.fillRect(-6.5, 3, 13, 2.5);
      this._poly('#2b2116', [-2, 11, 2, 11, 0, 17]);                                  // the sting
      g.fillStyle = c('#2b2116'); this._circle(0, -12, 6);
      g.fillStyle = '#ff5050'; this._circle(-2.5, -11, 1.8); this._circle(2.5, -11, 1.8);
    } else if (e.type === 'blob' || e.type === 'blobling') {
      // Bubblob: a wobbly cloud jelly (the little ones are Bubblets)
      const wob = Math.sin(e.age * 4 + e.phase) * 0.08;
      g.fillStyle = c('#e7a6f0');
      g.beginPath(); g.ellipse(0, 0, e.r * (1 + wob), e.r * (1 - wob) * 0.9, 0, 0, 6.2832); g.fill();
      g.fillStyle = c('#f6d4fa'); g.beginPath(); g.ellipse(-e.r * 0.3, -e.r * 0.3, e.r * 0.35, e.r * 0.22, -0.5, 0, 6.2832); g.fill();
      g.fillStyle = c('#e7a6f0');
      for (let i = -1; i <= 1; i++) this._circle(i * e.r * 0.55, e.r * 0.75, e.r * 0.25);   // drips
      this._eyes(e.r * 0.32, 0, e.r * 0.2, false);
    } else if (e.type === 'owl') {
      // Hootlet: a round owl that stops to fire feathers
      const f = e.mode === 1 ? flap * 0.4 : flap;
      this._wing(-1, 20, f, c('#9a8468'), '#6b5a44');
      this._wing(1, 20, f, c('#9a8468'), '#6b5a44');
      g.fillStyle = c('#a8916f'); this._circle(0, 0, e.r);
      g.fillStyle = c('#e8d6b8'); this._circle(0, 4, e.r * 0.6);
      this._poly(c('#a8916f'), [-12, -10, -10, -22, -4, -13]);
      this._poly(c('#a8916f'), [12, -10, 10, -22, 4, -13]);                           // ear tufts
      g.fillStyle = '#f4e9c8'; this._circle(-6, -3, 6); this._circle(6, -3, 6);
      this._eyes(6, -3, 4, e.mode === 1);
      this._poly('#ffb02e', [-2.5, 3, 2.5, 3, 0, 8]);
    } else if (e.kind === 'storm') {
      // Stormwing: a thunderbird, sparks crackling on its wings
      this._wing(-1, 72, flap * 0.7, c('#3d6fd1'), '#ffe24a');
      this._wing(1, 72, flap * 0.7, c('#3d6fd1'), '#ffe24a');
      this._poly(c('#2a4f9e'), [-14, -30, 0, -66, 14, -30, 6, -44, 0, -36, -6, -44]); // tail
      g.fillStyle = c('#4a80e6'); g.beginPath(); g.ellipse(0, -4, 28, 36, 0, 0, 6.2832); g.fill();
      g.fillStyle = c('#ffe24a'); this._poly(c('#ffe24a'), [-6, -24, 8, -6, -2, -4, 6, 18, -8, -2, 2, -4]);   // lightning mark
      g.fillStyle = c('#4a80e6'); this._circle(0, 30, 19);
      this._poly('#ffe24a', [-8, 16, -14, -2, -2, 12, 0, -6, 2, 12, 14, -2, 8, 16]);   // zigzag crest
      this._eyes(7, 29, 4.5, true);
      this._poly('#ffb02e', [-5, 38, 5, 38, 0, 50]);                                    // beak
      if (Math.random() < 0.5) {
        g.strokeStyle = '#fff36b'; g.lineWidth = 2;
        const s = Math.random() < 0.5 ? -1 : 1, x = s * rnd(30, 70);
        g.beginPath(); g.moveTo(x, -10); g.lineTo(x + 6, 0); g.lineTo(x - 4, 6); g.lineTo(x + 3, 16); g.stroke();
      }
    } else if (e.kind === 'hive') {
      // Hive Queen: a big royal bee with a crown
      g.fillStyle = '#ffffff99';
      const buzz = 0.7 + 0.3 * Math.sin(e.age * 50);
      for (const s of [-1, 1]) {
        g.beginPath(); g.ellipse(s * 40, -16, 38 * buzz, 16, s * 0.5, 0, 6.2832); g.fill();
        g.beginPath(); g.ellipse(s * 34, 6, 26 * buzz, 11, s * -0.2, 0, 6.2832); g.fill();
      }
      g.fillStyle = c('#ffcf33'); g.beginPath(); g.ellipse(0, -18, 30, 40, 0, 0, 6.2832); g.fill();   // body (up: it flies down)
      g.fillStyle = '#3a2a12';
      for (const y of [-40, -24, -8]) { g.beginPath(); g.ellipse(0, y, 29 - Math.abs(y + 18) * 0.25, 5, 0, 0, 6.2832); g.fill(); }
      this._poly('#3a2a12', [-5, -56, 5, -56, 0, -70]);
      g.fillStyle = c('#3a2a12'); this._circle(0, 26, 20);                                       // head
      this._poly('#ffd84d', [-14, 12, -14, 2, -7, 8, 0, -2, 7, 8, 14, 2, 14, 12]);              // crown
      g.fillStyle = '#ff5a8a'; this._circle(0, 4, 2.5);
      this._eyes(7, 28, 4.5, true);
      g.strokeStyle = '#3a2a12'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(-6, 44); g.lineTo(-10, 54); g.moveTo(6, 44); g.lineTo(10, 54); g.stroke();
    } else if (e.kind === 'frost') {
      // Frostwyrm: an ice dragon with crystal spikes
      this._wing(-1, 72, flap * 0.45, c('#7fc8ee'), '#e8f8ff');
      this._wing(1, 72, flap * 0.45, c('#7fc8ee'), '#e8f8ff');
      this._poly(c('#5aaedb'), [0, -74, 10, -40, 0, -46, -10, -40]);
      g.fillStyle = c('#5aaedb'); g.beginPath(); g.ellipse(0, -8, 32, 42, 0, 0, 6.2832); g.fill();
      for (const y of [-40, -26, -12]) this._poly('#e8f8ff', [-6, y, 0, y - 14, 6, y]);   // spikes along the back
      g.fillStyle = c('#dff4ff'); g.beginPath(); g.ellipse(0, 4, 16, 26, 0, 0, 6.2832); g.fill();
      g.fillStyle = c('#5aaedb'); this._circle(0, 34, 21);
      this._poly('#ffffff', [-12, 24, -26, 2, -14, 8, -20, -6, -7, 18]);
      this._poly('#ffffff', [12, 24, 26, 2, 14, 8, 20, -6, 7, 18]);                     // crystal horns
      this._eyes(8, 32, 5, true);
      g.fillStyle = '#2a6f99'; this._circle(-5, 48, 2); this._circle(5, 48, 2);
      if (e.shotIn < 0.4) { g.fillStyle = '#dff4ffcc'; this._circle(0, 56, 6 + Math.random() * 3); }   // cold breath
    } else {
      // Skyrex: the big dragon (boss)
      this._wing(-1, 75, flap * 0.5, c('#d4532b'), '#8f2f14');
      this._wing(1, 75, flap * 0.5, c('#d4532b'), '#8f2f14');
      this._poly(c('#e8683a'), [0, -70, 12, -40, 0, -48, -12, -40]);
      g.fillStyle = c('#e8683a'); g.beginPath(); g.ellipse(0, -8, 34, 42, 0, 0, 6.2832); g.fill();
      g.fillStyle = c('#ffd98a'); g.beginPath(); g.ellipse(0, 0, 18, 30, 0, 0, 6.2832); g.fill();
      for (const y of [-12, -2, 8, 18]) { g.fillStyle = '#e9b765'; g.fillRect(-14, y, 28, 2); }
      g.fillStyle = c('#e8683a'); this._circle(0, 34, 22);
      this._poly('#fff2c8', [-14, 24, -24, 6, -9, 18]);
      this._poly('#fff2c8', [14, 24, 24, 6, 9, 18]);
      this._eyes(8, 32, 5, true);
      g.fillStyle = '#8f2f14'; this._circle(-5, 48, 2); this._circle(5, 48, 2);
      if (e.shotIn < 0.4) { g.fillStyle = '#ffb02e'; this._circle(0, 56, 6 + Math.random() * 3); }   // about to breathe fire
    }
    g.restore();
    if (e.max >= 3 && e.type !== 'boss' && e.hp < e.max) {
      const y = e.y - e.r - 12;
      g.fillStyle = '#0b2a42aa'; g.fillRect(e.x - 20, y, 40, 4);
      g.fillStyle = '#ff5a3c'; g.fillRect(e.x - 20, y, 40 * (e.hp / e.max), 4);
    }
  }

  // Red and white capture ball
  _ball(x, y, r) {
    const g = this.g;
    g.fillStyle = '#ffffff'; this._circle(x, y, r);
    g.fillStyle = '#e3350d';
    g.beginPath(); g.arc(x, y, r, Math.PI, 0); g.fill();
    g.fillStyle = '#1d1d1f'; g.fillRect(x - r, y - 0.8, r * 2, 1.6);
    g.fillStyle = '#ffffff'; this._circle(x, y, r * 0.32);
  }

  _drawItem(i) {
    const g = this.g;
    const color = { weapon: '#ff9c2a', rapid: '#ffd84d', shield: '#4dc3ff', heart: '#ff6b7a' }[i.kind];
    g.fillStyle = '#ffffff';
    this._circle(i.x, i.y, 15);
    g.fillStyle = color;
    this._circle(i.x, i.y, 12.5);
    g.save();
    g.translate(i.x, i.y);
    if (i.kind === 'heart') this._heart(0, 1, 6.5, '#fff');
    if (i.kind === 'weapon') for (const x of [-5, 0, 5]) this._poly('#fff', [x - 1.6, 6, x - 1.6, -4, x, -8, x + 1.6, -4, x + 1.6, 6]);
    if (i.kind === 'rapid') this._poly('#fff', [2, -8, -5, 2, -0.5, 2, -2, 8, 5, -2, 0.5, -2]);
    if (i.kind === 'shield') this._poly('#fff', [0, -8, 7, -5, 6, 2, 0, 8, -6, 2, -7, -5]);
    g.restore();
  }
}
