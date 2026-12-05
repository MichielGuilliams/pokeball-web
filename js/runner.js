// Trainer Run: a side-scrolling runner. A young trainer runs along a route;
// jump over rocks, logs, bushes and wild creatures, throw capture balls to
// catch the creatures (original creatures, no existing characters).
//   jump in real life with the ball = jump, ball button = throw
//   keyboard: space / up = jump, X / right = throw; touch: left half = jump,
//   right half = throw
//
// The ball sends {"t":"hop","j":jumps,"b":presses}: counters, so a lost
// notification only delays an action. It also comes 4 times a second as a
// sign of life.
import { t, getLang } from './i18n.js?v=ec0b22bd';

const W = 640, H = 360;               // game world; scaled to the screen
const GROUND = 300;                    // y of the path
const GRAVITY = 1500, JUMP_V = 600;    // ~0.8 s in the air, ~120 px high
const ME_X = 120;
const MAX_BALLS = 9;
const MAX_HEARTS = 5;                  // hearts picked up: up to this many
const KEY_LEVEL = 'pokeball-runner-level', KEY_BEST = 'pokeball-runner-best';
const KEY_MUTE = 'pokeball-flight-mute', KEY_NAME = 'pokeball-flight-name';   // shared with Sky Pilot

// The ball notices a jump ~60 ms after take-off (and Bluetooth adds a bit):
// slower levels leave more room for that
const LEVELS = {
  easy: { hearts: 3, speed: 190, accel: 2.5, gap: [2.2, 3.8], balls: 5, pairs: false },
  normal: { hearts: 2, speed: 230, accel: 4, gap: [1.5, 2.7], balls: 4, pairs: true },
  hard: { hearts: 1, speed: 270, accel: 6, gap: [1.1, 2.0], balls: 3, pairs: true },
};
// w/h: hit box. Creatures can be caught; scenery has to be jumped.
const THINGS = {
  rock: { w: 30, h: 24 },
  log: { w: 52, h: 22 },
  bush: { w: 32, h: 40 },
  hopper: { w: 30, h: 30, wild: true, run: 30, points: 100 },
  roller: { w: 30, h: 26, wild: true, run: 90, points: 150 },
};

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* not remembered */ } },
};
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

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

  tone(type, from, to, secs, vol, delay = 0) {
    if (this.muted) return;
    const c = this._ctx();
    if (!c) return;
    const o = c.createOscillator(), g = c.createGain(), now = c.currentTime + delay;
    o.type = type;
    o.frequency.setValueAtTime(from, now);
    o.frequency.exponentialRampToValueAtTime(to, now + secs);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + secs);
    o.connect(g).connect(c.destination);
    o.start(now);
    o.stop(now + secs);
  }

  jump() { this.tone('square', 320, 720, 0.14, 0.04); }
  throw() { this.tone('triangle', 900, 400, 0.12, 0.05); }
  item() { this.tone('triangle', 700, 1400, 0.1, 0.06); this.tone('triangle', 1000, 1800, 0.1, 0.05, 0.08); }
  bump() { this.tone('sawtooth', 180, 60, 0.3, 0.1); }
  caught() { for (const [i, f] of [523, 659, 784].entries()) this.tone('square', f, f, 0.09, 0.04, i * 0.09); }
  miss() { this.tone('triangle', 300, 120, 0.25, 0.06); }

  setMuted(m) { this.muted = m; store.set(KEY_MUTE, m ? '1' : '0'); }
  close() { this.ctx?.close().catch(() => {}); this.ctx = null; }
}

// ------------------------------------------------------------ the game

export class RunnerGame {
  // fx(name): sound on the ball. onExit(): the player wants to stop.
  // board (optional): { list(level), save({level, score, wave, name}), names() }
  constructor({ fx, onExit, board }) {
    this.fx = fx;
    this.onExit = onExit;
    this.board = board || null;
    this.sounds = new Sounds();
    this.level = LEVELS[store.get(KEY_LEVEL)] ? store.get(KEY_LEVEL) : 'easy';
    this.calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.counters = null;      // last {j, b} from the ball
    this.hopAt = 0;
    this._build();
    this._scenery();
    this._reset();
    this.setScreen('start');
    this.last = performance.now();
    this._frame = this._frame.bind(this);
    this.raf = requestAnimationFrame(this._frame);
    // The ball went quiet (out of reach, asleep): wait for it
    this.watch = setInterval(() => {
      if (this.counters && performance.now() - this.hopAt > 2000) this.lost();
    }, 300);
    this._wakeLock();
  }

  // ---------------------------------------------------------- page

  _build() {
    this.el = document.createElement('div');
    this.el.className = 'flight runner';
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
        <button class="fl-go primary"></button>
      </div>`;
    document.body.appendChild(this.el);
    this.canvas = this.el.querySelector('canvas');
    this.g = this.canvas.getContext('2d');
    const q = (s) => this.el.querySelector(s);
    this.panel = q('.fl-panel');
    q('.fl-exit').addEventListener('click', () => this.onExit());
    q('.fl-mute').addEventListener('click', () => { this.sounds.setMuted(!this.sounds.muted); this._labels(); });
    q('.fl-go').addEventListener('click', () => this._press());
    q('.fl-name').addEventListener('submit', (e) => { e.preventDefault(); this._saveName(); });
    q('.fl-skip').addEventListener('click', () => this.setScreen('over'));
    for (const id of Object.keys(LEVELS)) {
      const b = document.createElement('button');
      b.dataset.level = id;
      b.addEventListener('click', () => { this.level = id; store.set(KEY_LEVEL, id); this._labels(); });
      q('.fl-levels').appendChild(b);
    }
    this._onKey = (e) => {
      if (e.target.tagName === 'INPUT') return;        // typing a name
      if (e.key === 'Escape') { this.onExit(); return; }
      const k = { ' ': 'jump', ArrowUp: 'jump', w: 'jump', x: 'throw', ArrowRight: 'throw', d: 'throw' }[e.key];
      if (!k || e.repeat) return;
      if (e.target.closest?.('button') && e.key === ' ') return;     // the key presses that button
      e.preventDefault();
      if (k === 'jump') this._jumpInput(); else this._throwInput();
    };
    // Touch / click on the game: left half jumps, right half throws
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.screen !== 'play') return;
      e.preventDefault();
      const r = this.canvas.getBoundingClientRect();
      if (e.clientX - r.left < r.width / 2) this._jumpInput(); else this._throwInput();
    });
    this._onHide = () => { if (document.hidden) this.pause(); else this._wakeLock(); };
    this._onResize = () => this._resize();
    window.addEventListener('keydown', this._onKey);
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
    window.removeEventListener('resize', this._onResize);
    document.removeEventListener('visibilitychange', this._onHide);
    this.lock?.release?.().catch(() => {});
    this.sounds.close();
    this.el.remove();
  }

  // start | play | pause | name | over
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
      this.savedRank = await this.board.save({ level: this.level, score: this.score, wave: this.caught, name });
    } catch (e) {
      console.warn('score:', e);
      this.hint = t('fl.notSaved');
    } finally {
      this.saving = false;
    }
    this.setScreen('over');
  }

  _renderBoard() {
    const ol = this.el.querySelector('.fl-board');
    const show = !!this.board && (this.screen === 'over' || this.screen === 'start');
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

  scoresChanged() { if (this.screen === 'over' || this.screen === 'start') this._renderBoard(); }

  _labels() {
    const q = (x) => this.el.querySelector(x);
    const s = this.screen;
    this.panel.hidden = s === 'play';
    this.panel.classList.toggle('wide', s === 'over' || s === 'name' || s === 'start');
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
    q('h2').textContent = t(s === 'over' || s === 'name' ? 'tr.over' : s === 'pause' ? 'fl.pause' : 'tr.title');
    q('.fl-text').textContent = this.hint || t({ start: 'tr.start', pause: 'tr.resume', over: 'tr.again', name: 'fl.top10' }[s] || 'tr.start');
    const best = this._best();
    const n = (x) => x.toLocaleString(getLang());
    q('.fl-sub').textContent = s === 'over' || s === 'name'
      ? t(this.newBest ? 'tr.newBest' : 'tr.score', { n: n(this.score), best: n(best), caught: this.caught })
      : s === 'start' ? t('tr.how') + (best ? ' ' + t('fl.best', { best: n(best) }) : '') : '';
    q('.fl-levels').hidden = s !== 'start' && s !== 'over';
    for (const b of this.el.querySelectorAll('.fl-levels button')) {
      b.textContent = t('fl.' + b.dataset.level);
      b.classList.toggle('active', b.dataset.level === this.level);
      b.setAttribute('aria-pressed', String(b.dataset.level === this.level));
    }
    q('.fl-go').hidden = s === 'name' || s === 'play';
    q('.fl-go').textContent = t(s === 'pause' ? 'tr.go' : 'tr.play');
    q('.fl-mute').textContent = this.sounds.muted ? '🔇' : '🔊';
    q('.fl-mute').title = t('fl.mute');
    q('.fl-exit').title = t('fl.exit');
  }

  relabel() { this._labels(); }

  _bests() { try { return JSON.parse(store.get(KEY_BEST)) || {}; } catch { return {}; } }
  _best() {
    const top = this.board?.list(this.level)[0];
    return this.board ? top?.score || 0 : this._bests()[this.level] || 0;
  }

  // ---------------------------------------------------------- input

  // A {t:'hop'} message from the ball
  hop(m) {
    if (!Number.isFinite(m.j) || !Number.isFinite(m.b)) return;
    this.hopAt = performance.now();
    const was = this.counters;
    this.counters = { j: m.j, b: m.b };
    if (!was) return;                           // the first one only sets the counters
    if (m.j > was.j) this._jumpInput();
    if (m.b > was.b) this._throwInput();
  }

  lost() { this.counters = null; this.pause(); }

  _jumpInput() {
    if (this.screen === 'play') this._jump();
    else this._press();
  }

  _throwInput() {
    if (this.screen === 'play') this._throw();
    else this._press();
  }

  // Jump or button outside the game: start / go on
  _press() {
    this.hint = null;
    if (this.screen === 'start') this._start();
    else if (this.screen === 'pause') this.setScreen('play');
    else if (this.screen === 'over' && performance.now() - this.screenAt > 1500) this._start();
    else if (this.screen === 'name' && performance.now() - this.screenAt > 1500
      && this.el.querySelector('.fl-name input').value.trim()) this._saveName();
  }

  pause() { if (this.screen === 'play') this.setScreen('pause'); }

  _jump() {
    const me = this.me;
    if (me.y >= GROUND - 0.5) {
      me.vy = -JUMP_V;
      me.y = GROUND - 1;
      this.sounds.jump();
    } else {
      me.buffer = 0.18;      // jumped a bit early: jump again on landing
    }
  }

  _throw() {
    const me = this.me;
    if (me.balls <= 0) { this.sounds.miss(); this._say(t('tr.noBalls'), ME_X + 10, me.y - 70, 14, 1); return; }
    if (me.cool > 0) return;
    me.balls--;
    me.cool = 0.35;
    me.throwing = 0.25;
    // Always hits: the ball flies to the nearest wild creature ahead
    const target = this.things.filter((o) => THINGS[o.type].wild && !o.gone && !o.aimed && o.x > ME_X + 10)
      .sort((a, b) => a.x - b.x)[0] || null;
    if (target) target.aimed = true;
    this.shots.push({ x: ME_X + 14, y: me.y - 34, vx: 430, vy: -170, target });
    this.sounds.throw();
  }

  // ---------------------------------------------------------- rules

  _reset() {
    this.cfg = LEVELS[this.level];
    this.me = { y: GROUND, vy: 0, hearts: this.cfg.hearts, inv: 0, balls: this.cfg.balls, cool: 0, buffer: 0, throwing: 0, step: 0 };
    this.speed = this.cfg.speed;
    this.things = [];
    this.items = [];
    this.shots = [];
    this.catches = [];
    this.bits = [];
    this.texts = [];
    this.score = 0;
    this.dist = 0;
    this.lastMetres = 0;
    this.caught = 0;
    this.nextIn = 1.6;
    this.shake = 0;
    this.newBest = false;
  }

  _start() {
    this._reset();
    this.setScreen('play');
    this.fx('go');
  }

  // Time between obstacles: enough to land and jump again, also at speed
  _spawn() {
    const t = this.dist / 40;          // metres so far
    const kinds = ['rock', 'rock', 'log', 'hopper'];
    if (t > 60) kinds.push('bush', 'hopper');
    if (t > 150) kinds.push('roller', 'bush');
    if (t > 300) kinds.push('roller');
    const type = pick(kinds);
    const d = THINGS[type];
    this.things.push({ type, x: W + 40, w: d.w, h: d.h, age: 0, phase: rnd(0, 6) });
    // Sometimes two small ones close together (one long jump) once it gets going
    let gap = rnd(...this.cfg.gap);
    if (this.cfg.pairs && t > 100 && type === 'rock' && Math.random() < 0.25) {
      this.things.push({ type: 'rock', x: W + 40 + 44, w: 26, h: 20, age: 0, phase: 0 });
      gap += 0.25;
    }
    // A capture ball in the air, now and then
    // ...or a heart (an extra life) when one was lost
    const x = W + 40 + this.speed * gap * 0.5, y = GROUND - rnd(90, 125);
    if (this.me.hearts < MAX_HEARTS && Math.random() < 0.12) this.items.push({ x, y, age: 0, heart: true });
    else if (Math.random() < 0.3) this.items.push({ x, y, age: 0 });
    this.nextIn = gap;
  }

  step(dt) {
    const me = this.me;
    this.speed = Math.min(this.cfg.speed * 2.1, this.speed + this.cfg.accel * dt);
    const dx = this.speed * dt;
    this.dist += dx;
    const metres = Math.floor(this.dist / 40);
    if (metres > this.lastMetres) { this.score += metres - this.lastMetres; }
    this.lastMetres = metres;

    // trainer
    me.vy += GRAVITY * dt;
    me.y += me.vy * dt;
    if (me.y >= GROUND) {
      me.y = GROUND;
      me.vy = 0;
      if (me.buffer > 0) { me.buffer = 0; this._jump(); }
    }
    me.buffer = Math.max(0, me.buffer - dt);
    me.cool = Math.max(0, me.cool - dt);
    me.inv = Math.max(0, me.inv - dt);
    me.throwing = Math.max(0, me.throwing - dt);
    me.step += dx / 22;

    // obstacles and creatures
    this.nextIn -= dt;
    if (this.nextIn <= 0) this._spawn();
    const meBox = { x: ME_X - 9, y: me.y - 42, w: 18, h: 40 };
    for (const o of this.things) {
      const d = THINGS[o.type];
      o.age += dt;
      o.x -= dx + (d.run || 0) * dt;
      if (o.gone) continue;
      const box = { x: o.x - o.w / 2 + 4, y: GROUND - this._lift(o) - o.h + 4, w: o.w - 8, h: o.h - 4 };
      if (me.inv <= 0 && overlap(meBox, box)) this._ouch(o);
    }
    this.things = this.things.filter((o) => o.x > -80 && !o.done);

    // capture balls in the air
    for (const i of this.items) {
      i.x -= dx;
      i.age += dt;
      if (!i.taken && Math.abs(i.x - ME_X) < 20 && Math.abs(i.y - (me.y - 22)) < 30) {
        i.taken = true;
        this.score += 25;
        this.sounds.item();
        if (i.heart) {
          me.hearts = Math.min(MAX_HEARTS, me.hearts + 1);
          this.fx('power');
          this._say('+❤', i.x, i.y - 16, 16, 0.8);
        } else {
          me.balls = Math.min(MAX_BALLS, me.balls + 1);
          this._say('+1', i.x, i.y - 16, 16, 0.8);
        }
      }
    }
    this.items = this.items.filter((i) => i.x > -30 && !i.taken);

    // thrown balls
    for (const b of this.shots) {
      const o = b.target;
      if (o && !o.gone && !o.done) {
        // homing: straight to the creature (it moves too), a bit faster than it
        const tx = o.x, ty = GROUND - this._lift(o) - o.h / 2;
        const d = Math.hypot(tx - b.x, ty - b.y);
        if (d < 14) { b.hit = true; this._catch(o); continue; }
        const v = Math.max(520, this.speed + 300);
        b.x += (tx - b.x) / d * v * dt;
        b.y += (ty - b.y) / d * v * dt;
        continue;
      }
      b.vy += 600 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      for (const o of this.things) {
        if (o.gone) continue;
        const top = GROUND - this._lift(o) - o.h;
        if (b.x > o.x - o.w / 2 && b.x < o.x + o.w / 2 && b.y > top && b.y < GROUND) {
          b.hit = true;
          if (THINGS[o.type].wild) this._catch(o);
          else this._sparkle(b.x, b.y, 6, '#ffffff');
          break;
        }
      }
      if (b.y > GROUND) { b.hit = true; this._sparkle(b.x, GROUND, 4, '#ffffff'); }
    }
    this.shots = this.shots.filter((b) => !b.hit && b.x < W + 20);

    for (const c of this.catches) {
      c.left -= dt;
      c.x -= dx;
      if (c.left <= 0 && !c.done) {
        c.done = true;
        this._sparkle(c.x, c.y, 14, '#ffd84d');
      }
    }
    this.catches = this.catches.filter((c) => c.left > -0.3);
    this._moveBits(dt);
    this.shake = Math.max(0, this.shake - dt * 2);
  }

  // Hoppers hop
  _lift(o) { return o.type === 'hopper' && !o.gone ? Math.max(0, Math.sin(o.age * 5 + o.phase)) * 34 : 0; }

  _catch(o) {
    const d = THINGS[o.type];
    o.gone = true;
    o.done = true;
    this.caught++;
    this.score += d.points;
    this.catches.push({ x: o.x, y: GROUND - 10, left: 1.0, type: o.type });
    this.sounds.caught();
    this.fx('kill');
    this._say(`+${d.points}`, o.x, GROUND - 60, 18, 1);
  }

  _ouch(o) {
    const me = this.me;
    me.hearts--;
    me.inv = 1.5;
    this.shake = 0.5;
    this.sounds.bump();
    this._sparkle(ME_X + 10, me.y - 20, 10, '#ff6b7a');
    if (THINGS[o.type].wild) o.done = true;      // the creature runs off
    if (me.hearts > 0) { this.fx('hit'); return; }
    this.fx('over');
    const bests = this._bests();
    this.newBest = this.score > (this._best() || 0);
    if (!this.board && this.newBest) { bests[this.level] = this.score; store.set(KEY_BEST, JSON.stringify(bests)); }
    if (this.newBest) this.fx('record');
    this.savedRank = undefined;
    this.setScreen(this._qualifies() ? 'name' : 'over');
  }

  _say(text, x, y, size, secs) { this.texts.push({ text, x, y, size, secs, left: secs }); }

  _sparkle(x, y, n, color) {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, 6.28), v = rnd(40, 160);
      this.bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, life: 0.6, left: 0.6, size: rnd(1.5, 3.5), color });
    }
  }

  _moveBits(dt) {
    for (const b of this.bits) { b.left -= dt; b.vy += 300 * dt; b.x += b.vx * dt; b.y += b.vy * dt; }
    this.bits = this.bits.filter((b) => b.left > 0);
    for (const x of this.texts) { x.left -= dt; x.y -= 25 * dt; }
    this.texts = this.texts.filter((x) => x.left > 0);
  }

  // ---------------------------------------------------------- scenery

  _scenery() {
    this.clouds = Array.from({ length: 5 }, () => ({ x: rnd(0, W), y: rnd(20, 120), s: rnd(0.6, 1.2) }));
    this.hills = Array.from({ length: 6 }, (_, i) => ({ x: i * 150 + rnd(-30, 30), r: rnd(70, 120) }));
    this.trees = Array.from({ length: 7 }, (_, i) => ({ x: i * 110 + rnd(-20, 20), s: rnd(0.8, 1.2) }));
    this.tufts = Array.from({ length: 14 }, (_, i) => ({ x: i * 50 + rnd(-10, 10) }));
  }

  _moveScenery(dt) {
    const v = this.screen === 'play' ? this.speed : 40;
    const wrap = (list, k, span) => { for (const o of list) { o.x -= v * k * dt; if (o.x < -span) o.x += W + span * 2; } };
    wrap(this.clouds, 0.08, 80);
    wrap(this.hills, 0.2, 130);
    wrap(this.trees, 0.45, 60);
    wrap(this.tufts, 1, 30);
  }

  // ---------------------------------------------------------- drawing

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
    if (this.shake > 0 && !this.calm) g.translate(rnd(-1, 1) * this.shake * 8, rnd(-1, 1) * this.shake * 8);
    const sky = g.createLinearGradient(0, 0, 0, GROUND);
    sky.addColorStop(0, '#6ec6ff');
    sky.addColorStop(1, '#d6f0ff');
    g.fillStyle = sky;
    g.fillRect(-20, -20, W + 40, H + 40);
    for (const c of this.clouds) this._cloud(c);
    g.fillStyle = '#8fd17a';
    for (const h of this.hills) { g.beginPath(); g.ellipse(h.x, GROUND - 40, h.r * 1.4, h.r, 0, Math.PI, 0); g.fill(); }
    for (const tr of this.trees) this._tree(tr);
    // tall grass, then the path
    g.fillStyle = '#4caf50';
    g.fillRect(-20, GROUND - 46, W + 40, 50);
    g.fillStyle = '#3d9a42';
    for (const tf of this.tufts) this._poly('#3d9a42', [tf.x - 12, GROUND - 44, tf.x - 6, GROUND - 60, tf.x, GROUND - 44, tf.x + 5, GROUND - 58, tf.x + 11, GROUND - 44]);
    g.fillStyle = '#e2c290';
    g.fillRect(-20, GROUND - 6, W + 40, H - GROUND + 26);
    g.fillStyle = '#cfa96d';
    for (const tf of this.tufts) g.fillRect(tf.x, GROUND + 18, 14, 3);
    g.fillStyle = '#5fbf5f';
    g.fillRect(-20, GROUND - 8, W + 40, 4);

    for (const i of this.items) {
      const y = i.y + Math.sin(i.age * 4) * 4;
      if (i.heart) {
        this.g.fillStyle = '#ffffffcc'; this._circle(i.x, y, 13);
        this._heart(i.x, y + 1, 9, '#ff4a5a');
      } else this._ball(i.x, y, 9);
    }
    for (const o of this.things) if (!o.gone) this._thing(o);
    for (const c of this.catches) {
      // the ball wobbles three times, then it's caught
      const wob = c.left > 0 ? Math.sin(c.left * 18) * 0.35 * c.left : 0;
      g.save(); g.translate(c.x, c.y); g.rotate(wob); this._ball(0, 0, 10); g.restore();
    }
    for (const b of this.shots) this._ball(b.x, b.y, 7);
    if (!(this.me.inv > 0 && Math.floor(this.me.inv * 10) % 2)) this._trainer();
    for (const b of this.bits) {
      g.globalAlpha = b.left / b.life;
      g.fillStyle = b.color;
      this._circle(b.x, b.y, b.size);
    }
    g.globalAlpha = 1;
    g.textAlign = 'center';
    for (const x of this.texts) {
      g.globalAlpha = Math.min(1, x.left / (x.secs * 0.5));
      this._text(x.text, x.x, x.y, x.size);
    }
    g.globalAlpha = 1;
    this._hud();
  }

  _circle(x, y, r) { this.g.beginPath(); this.g.arc(x, y, r, 0, 6.2832); this.g.fill(); }

  _poly(color, pts) {
    const g = this.g;
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
    g.closePath();
    g.fill();
  }

  _text(s, x, y, size) {
    const g = this.g;
    g.font = `800 ${size}px system-ui, sans-serif`;
    g.lineWidth = size / 5;
    g.strokeStyle = '#1d3b1f';
    g.lineJoin = 'round';
    g.strokeText(s, x, y);
    g.fillStyle = '#ffffff';
    g.fillText(s, x, y);
  }

  _hud() {
    const me = this.me;
    this.g.textAlign = 'left';
    this._text(this.score.toLocaleString(getLang()), 14, 30, 22);
    let x = 14;
    for (let i = 0; i < me.hearts; i++) { this._heart(x + 8, 50, 8, '#ff4a5a'); x += 20; }
    this.g.textAlign = 'right';
    this._ball(W - 74, 24, 9);
    this._text(`× ${me.balls}`, W - 82 + 60, 31, 20);
    if (this.caught) { this.g.textAlign = 'right'; this._text(t('tr.caughtN', { n: this.caught }), W - 22, 56, 14); }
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

  _cloud(c) {
    const g = this.g;
    g.fillStyle = '#ffffffdd';
    for (const [dx, dy, r] of [[0, 0, 16], [16, -6, 20], [34, 0, 15], [16, 6, 14]]) this._circle(c.x + dx * c.s, c.y + dy * c.s, r * c.s);
    g.fillStyle = '#ffffff';
  }

  _tree(tr) {
    const g = this.g, s = tr.s, y = GROUND - 44;
    g.fillStyle = '#7a5230';
    g.fillRect(tr.x - 4 * s, y - 30 * s, 8 * s, 30 * s);
    g.fillStyle = '#2e8b3e';
    this._circle(tr.x, y - 42 * s, 22 * s);
    this._circle(tr.x - 14 * s, y - 32 * s, 15 * s);
    this._circle(tr.x + 14 * s, y - 32 * s, 15 * s);
  }

  // Red and white capture ball
  _ball(x, y, r) {
    const g = this.g;
    g.fillStyle = '#ffffff'; this._circle(x, y, r);
    g.fillStyle = '#e3350d';
    g.beginPath(); g.arc(x, y, r, Math.PI, 0); g.fill();
    g.fillStyle = '#1d1d1f'; g.fillRect(x - r, y - r * 0.09, r * 2, r * 0.18);
    g.fillStyle = '#ffffff'; this._circle(x, y, r * 0.32);
    g.strokeStyle = '#1d1d1f'; g.lineWidth = Math.max(0.8, r * 0.1);
    g.beginPath(); g.arc(x, y, r * 0.32, 0, 6.2832); g.stroke();
  }

  _eyes(dx, y, r) {
    const g = this.g;
    g.fillStyle = '#ffffff'; this._circle(-dx, y, r); this._circle(dx, y, r);
    g.fillStyle = '#1d1d1f'; this._circle(-dx + r * 0.3, y, r * 0.55); this._circle(dx + r * 0.3, y, r * 0.55);
  }

  // The trainer: cap, backpack, running legs (an original kid)
  _trainer() {
    const g = this.g, me = this.me;
    const air = me.y < GROUND - 1;
    const swing = air ? 0.6 : Math.sin(me.step * 3.2) * 0.8;
    g.save();
    g.translate(ME_X, me.y);
    const leg = (a, color) => {
      g.save(); g.translate(0, -16); g.rotate(a);
      g.fillStyle = color; g.fillRect(-3, 0, 6, 15);
      g.fillStyle = '#4a3a2a'; g.fillRect(-3, 13, 9, 4);      // shoe
      g.restore();
    };
    leg(-swing, '#2b4c8c');
    leg(swing, '#335aa8');
    g.fillStyle = '#4a7a3a'; g.fillRect(-14, -36, 9, 15);       // backpack
    g.fillStyle = '#f2a33a'; g.fillRect(-7, -38, 15, 22);       // shirt
    // throwing arm forward, otherwise swinging
    g.save(); g.translate(1, -34); g.rotate(me.throwing > 0 ? -1.9 : swing * 0.7 + 0.2);
    g.fillStyle = '#f2c9a0'; g.fillRect(-2.5, 0, 5, 14);
    g.restore();
    g.fillStyle = '#f2c9a0'; this._circle(1, -46, 9);           // head
    g.fillStyle = '#5a3a22'; g.beginPath(); g.arc(1, -48, 9, Math.PI * 0.95, Math.PI * 1.6); g.fill();   // hair
    g.fillStyle = '#2f9e6b';                                     // cap with the peak forward
    g.beginPath(); g.arc(1, -49, 9.5, Math.PI, 0); g.fill();
    g.fillRect(1, -51, 15, 3.5);
    g.fillStyle = '#ffd84d'; this._circle(1, -54, 2.5);
    g.fillStyle = '#1d1d1f'; this._circle(6, -46, 1.6);           // eye
    g.restore();
  }

  _thing(o) {
    const g = this.g;
    const y = GROUND - this._lift(o);
    g.save();
    g.translate(o.x, y);
    if (o.type === 'rock') {
      this._poly('#8a8f98', [-o.w / 2, 0, -o.w / 2 + 4, -o.h * 0.7, -2, -o.h, o.w / 2 - 4, -o.h * 0.8, o.w / 2, 0]);
      this._poly('#a9aeb6', [-o.w / 2 + 6, -o.h * 0.6, -2, -o.h + 3, 4, -o.h * 0.7]);
    } else if (o.type === 'log') {
      g.fillStyle = '#8b5a2b'; g.fillRect(-o.w / 2, -o.h, o.w, o.h);
      g.fillStyle = '#c8955a'; g.beginPath(); g.ellipse(o.w / 2, -o.h / 2, 6, o.h / 2, 0, 0, 6.2832); g.fill();
      g.strokeStyle = '#8b5a2b'; g.lineWidth = 1.5; g.beginPath(); g.ellipse(o.w / 2, -o.h / 2, 3, o.h / 4, 0, 0, 6.2832); g.stroke();
      g.fillStyle = '#6e4520'; g.fillRect(-o.w / 2 + 6, -o.h + 6, o.w - 16, 2);
    } else if (o.type === 'bush') {
      g.fillStyle = '#2f8f3a';
      this._circle(-8, -14, 13); this._circle(8, -14, 13); this._circle(0, -26, 14);
      g.fillStyle = '#e94a6a'; this._circle(-6, -24, 2.5); this._circle(7, -18, 2.5); this._circle(1, -32, 2.5);
    } else if (o.type === 'hopper') {
      // Bunbun: a round cream-coloured creature with long ears, hopping along
      const squash = this._lift(o) < 2 ? 0.85 : 1;
      g.scale(1, squash);
      this._poly('#f3e1c0', [-9, -24, -13, -46, -4, -26]);
      this._poly('#f3e1c0', [5, -25, 6, -47, 11, -24]);
      this._poly('#f7a8b8', [-9, -27, -11, -41, -6, -28]);
      g.fillStyle = '#f3e1c0'; this._circle(0, -15, 15);
      g.fillStyle = '#fff7e8'; this._circle(-3, -10, 8);
      g.save(); g.scale(-1, 1); this._eyes(5, -18, 3.4); g.restore();
      g.fillStyle = '#f7a8b8'; this._circle(-9, -12, 2.5);
    } else {
      // Shellroll: a little blue armoured creature that curls up and rolls
      // The shell spins around its own middle; the face stays upright on it
      g.translate(0, -13);
      g.save();
      g.rotate(-o.age * 12);
      g.fillStyle = '#3d6fd1'; this._circle(0, 0, 13);
      g.fillStyle = '#9cc1ff';
      for (let i = 0; i < 4; i++) { const a = i * 1.57; g.fillRect(Math.cos(a) * 6 - 2, Math.sin(a) * 6 - 2, 4, 4); }
      g.strokeStyle = '#24479a'; g.lineWidth = 2; g.beginPath(); g.arc(0, 0, 9, 0, 6.2832); g.stroke();
      g.restore();
      g.fillStyle = '#5b8be6'; g.beginPath(); g.ellipse(-4, -2, 7, 6, 0, 0, 6.2832); g.fill();   // face patch
      g.scale(-1, 1);
      this._eyes(3.5, -3, 2.6);
    }
    g.restore();
  }
}

function overlap(a, b) { return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y; }
