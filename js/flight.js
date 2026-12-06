// Sky Pilot: top-down flight shooter, steered with the ball. Catch the wild
// flying creatures and dragons with capture balls (original creatures).
//   tilt the ball = fly, hold the button = shoot (keyboard: arrows + space)
//
// The ball sends {"t":"pad","u":[x,y,z],"b":0|1}: "up" as the sensor sees it.
// The sensor can sit in the ball at any angle, so the player shows once which
// way is right (saved). Every game starts with "hold it comfortably and press":
// that position is the middle.
import { t, getLang } from './i18n.js?v=92783380';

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
  boss: { r: 62, hp: 45, points: 500, vy: 45 },
};
const PLAYER_SPEED = 330;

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
    const saved = JSON.parse(store.get(KEY_RIGHT) || 'null');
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
    this.canvas.style.width = `${W * this.zoom}px`;
    this.canvas.style.height = `${H * this.zoom}px`;
    this.canvas.width = Math.round(W * this.zoom * dpr);
    this.canvas.height = Math.round(H * this.zoom * dpr);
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
    this.score = 0;
    this.wave = 0;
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
    if (w % 5 === 0) {
      list.push('boss');
    } else {
      const n = Math.round((5 + w * 2) * (this.cfg.rate > 1 ? 1.2 : 1));
      for (let i = 0; i < n; i++) {
        const r = Math.random();
        list.push(w >= 4 && r < 0.12 ? 'bomber' : w >= 3 && r < 0.35 ? 'jet' : w >= 2 && r < 0.65 ? 'drone' : 'balloon');
      }
    }
    this.toSpawn = list;
    this.spawnIn = 0.6;
    this._say(w % 5 === 0 ? t('fl.boss') : t('fl.wave', { n: w }), W / 2, H * 0.36, 26, 1.8);
    if (w > 1) this.fx('wave');
  }

  _spawn(type) {
    const d = ENEMIES[type];
    const tough = 1 + Math.floor((this.wave - 1) / 5) * (type === 'boss' ? 0.5 : 0.34);
    this.enemies.push({
      type, r: d.r, x: type === 'boss' ? W / 2 : rnd(d.r + 8, W - d.r - 8), y: -d.r - 10,
      hp: Math.max(1, Math.round(d.hp * this.cfg.hp * tough)), max: Math.max(1, Math.round(d.hp * this.cfg.hp * tough)),
      vy: d.vy * this.cfg.speed * (1 + Math.min(this.wave, 20) * 0.025), vx: 0,
      age: 0, phase: rnd(0, 6.28), shotIn: rnd(1, 2.5), hit: 0, hue: rnd(0, 360),
    });
  }

  step(dt) {
    const me = this.me, cfg = this.cfg;
    // waves
    if (this.toSpawn.length) {
      this.spawnIn -= dt;
      if (this.spawnIn <= 0) {
        this._spawn(this.toSpawn.shift());
        this.spawnIn = rnd(0.55, 1.15) / cfg.rate / (1 + this.wave * 0.03);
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
    for (const b of this.enemyShots) { b.x += b.vx * dt; b.y += b.vy * dt; }
    for (const e of this.enemies) this._enemy(e, dt);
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
    this.enemies = this.enemies.filter((e) => !e.dead && e.y < H + e.r + 10);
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
    const me = this.me;
    if (e.type === 'boss') {
      if (e.y < 120) e.y += e.vy * dt;
      e.x = W / 2 + Math.sin(e.age * 0.8) * (W / 2 - e.r - 10);
    } else {
      e.y += e.vy * dt;
      if (e.type === 'balloon') e.x += Math.sin(e.age * 1.5 + e.phase) * 18 * dt;
      if (e.type === 'drone') e.x += Math.cos(e.age * 3 + e.phase) * 120 * dt;
      if (e.type === 'jet') {
        e.vx += (clamp((me.x - e.x) * 1.2, -90, 90) - e.vx) * Math.min(1, dt * 2);
        e.x += e.vx * dt;
      }
      e.x = clamp(e.x, e.r, W - e.r);
    }
    const shoots = { bomber: 1.8, boss: 1.1, jet: 3 }[e.type];
    if (!shoots || e.y < 20 || e.y > H * 0.6) return;
    e.shotIn -= dt * this.cfg.shots;
    if (e.shotIn > 0) return;
    e.shotIn = shoots * rnd(0.8, 1.3);
    const speed = 150 * this.cfg.speed;
    const aim = Math.atan2(me.y - e.y, me.x - e.x);
    const angles = e.type === 'boss' ? [-0.5, -0.25, 0, 0.25, 0.5] : [0];
    const fire = e.type !== 'jet';      // dragons breathe fire, the falcon makes gusts
    for (const a of angles) this.enemyShots.push({ x: e.x, y: e.y + e.r * 0.6, vx: Math.cos(aim + a) * speed, vy: Math.sin(aim + a) * speed, fire });
    this.sounds.enemyShot();
  }

  _damage(e, n) {
    e.hp -= n;
    e.hit = 0.09;
    if (e.hp > 0) { this.sounds.tick(); return; }
    e.dead = true;
    const pts = ENEMIES[e.type].points;
    this.score += pts;
    this._say(`+${pts}`, e.x, e.y, 15, 0.8);
    this._sparkle(e.x, e.y, e.type === 'boss' ? 60 : 14, e.r);
    this.catches.push({ x: e.x, y: e.y, left: 0.6 });
    if (e.type === 'boss' || Math.random() < 0.15) this._say(t('fl.caught'), e.x, e.y - e.r - 12, 17, 0.9);
    if (e.type === 'boss') {
      this.sounds.boom();
      this.fx('boom');
      this.shake = 0.6;
      for (const kind of ['heart', 'weapon', 'shield']) this.items.push({ kind, x: e.x + rnd(-50, 50), y: e.y, age: 0 });
      return;
    }
    this.sounds.pop();
    this.fx('kill');
    if (Math.random() < (e.type === 'bomber' ? 0.6 : 0.13)) {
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
    const g = this.g, k = this.canvas.width / W;
    g.setTransform(k, 0, 0, k, 0, 0);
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
    for (const b of this.enemyShots) {
      if (b.fire) {
        g.fillStyle = '#ffcf4d'; this._circle(b.x, b.y, 7);
        g.fillStyle = '#ff6a1f'; this._circle(b.x, b.y, 5);
        g.fillStyle = '#fff3c4'; this._circle(b.x - 1.5, b.y - 1.5, 2);
      } else {
        g.strokeStyle = '#ffffffcc';
        g.lineWidth = 2.5;
        g.beginPath(); g.arc(b.x, b.y, 6, 0.2, Math.PI - 0.2); g.stroke();
        g.beginPath(); g.arc(b.x, b.y - 4, 4, 0.3, Math.PI - 0.3); g.stroke();
      }
    }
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
    this._hud();
  }

  _circle(x, y, r) { this.g.beginPath(); this.g.arc(x, y, r, 0, 6.2832); this.g.fill(); }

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
      g.fillStyle = '#ff5a3c'; g.fillRect(40, 66, (W - 80) * Math.max(0, boss.hp / boss.max), 8);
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
    if (e.type === 'bomber' && e.hp < e.max) {
      g.fillStyle = '#0b2a42aa'; g.fillRect(e.x - 20, e.y - 38, 40, 4);
      g.fillStyle = '#ff5a3c'; g.fillRect(e.x - 20, e.y - 38, 40 * (e.hp / e.max), 4);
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
