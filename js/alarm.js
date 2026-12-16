// The ⏰ tab: one timer or alarm on the ball (firmware 0.7.42+), and the break
// the ball can take after it. The ball does the work (also asleep or without
// this website); it sends {"t":"alarm","in":s,"break":min,"ring":bool,"left":s}
// when something changes, and the page counts down by itself in between.
import { t } from './i18n.js?v=e95b2793';

const QUICK = [5, 10, 15, 20, 30, 45, 60, 90];
const BREAKS = [0, 5, 10, 15, 30, 60, 120, 180, 240, 480, 720];
const KEY = 'pokeball.alarm';

const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const pad = (n) => String(n).padStart(2, '0');
// 75 -> "1:15", 3700 -> "1:01:40"
export function clockText(s) {
  s = Math.max(0, Math.ceil(s));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
const minText = (m) => (m < 60 ? t('al.min', { n: m }) : m % 60 ? t('al.hmin', { h: Math.floor(m / 60), n: m % 60 }) : t('al.hour', { n: m / 60 }));
// (shown ring times get 2 s extra: whole seconds would turn 19:35 into 19:34)
const timeText = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;   // always 24 hours

// The next time the clock shows "19:30" (today or tomorrow)
export function nextTime(hhmm, now = new Date()) {
  const m = /^(\d\d?):(\d\d)/.exec(hhmm);
  if (!m) return null;
  const d = new Date(now);
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d;
}

// ---------------------------------------------------------------- clock face

const svg = (tag, attrs = {}, ...kids) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
const onCircle = (turn, r) => [100 + r * Math.sin(turn * 2 * Math.PI), 100 - r * Math.cos(turn * 2 * Math.PI)];

// A clock with hands. draw({ at, end, cls, seconds }): the hands show the Date
// at; with end (later) the coloured part is the time still to go, on the
// minute scale for the last hour, before that a dot at the hour it ends.
export function clockFace() {
  const part = svg('path', { class: 'ck-part' }), dot = svg('circle', { class: 'ck-dot', r: 8 });
  const hand = (cls, y) => svg('line', { class: cls, x1: 100, y1: 100, x2: 100, y2: y });
  const h = hand('ck-h', 54), m = hand('ck-m', 30), s = hand('ck-s', 24);
  const ticks = [], nums = [];
  for (let i = 0; i < 60; i++) {
    const [x1, y1] = onCircle(i / 60, 94), [x2, y2] = onCircle(i / 60, i % 5 ? 91 : 87);
    ticks.push(svg('line', { class: i % 5 ? 'ck-tick' : 'ck-tick five', x1, y1, x2, y2 }));
  }
  for (let i = 1; i <= 12; i++) {
    const [x, y] = onCircle(i / 12, 76);
    nums.push(svg('text', { class: 'ck-num', x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, String(i)));
  }
  const el = svg('svg', { class: 'clock', viewBox: '0 0 200 200', role: 'img' },
    svg('circle', { class: 'ck-face', cx: 100, cy: 100, r: 97 }), part, ...ticks, ...nums, dot, h, m, s, svg('circle', { class: 'ck-pin', cx: 100, cy: 100, r: 5 }));
  const draw = ({ at, end = null, cls = '', seconds = true }) => {
    const sec = at.getSeconds(), min = at.getMinutes() + sec / 60, hour = (at.getHours() % 12) + min / 60;
    h.setAttribute('transform', `rotate(${hour * 30} 100 100)`);
    m.setAttribute('transform', `rotate(${min * 6} 100 100)`);
    s.setAttribute('transform', `rotate(${sec * 6} 100 100)`);
    s.style.display = seconds ? '' : 'none';
    const left = end ? (end - at) / 3600000 : 0;      // hours
    let d = '';
    if (left > 0 && left < 0.9999) {
      const [x1, y1] = onCircle(min / 60, 94), [x2, y2] = onCircle(min / 60 + left, 94);
      d = `M100 100L${x1} ${y1}A94 94 0 ${left > 0.5 ? 1 : 0} 1 ${x2} ${y2}Z`;
    } else if (left >= 0.9999 && left < 1.0001) d = 'M100 6A94 94 0 1 1 99.9 6Z';
    part.setAttribute('d', d);
    dot.style.display = left > 1.0001 ? '' : 'none';
    if (left > 1.0001) {
      const [x, y] = onCircle(((end.getHours() % 12) + end.getMinutes() / 60) / 12, 60);
      dot.setAttribute('cx', x); dot.setAttribute('cy', y);
    }
    el.setAttribute('class', `clock ${cls}`);
    el.setAttribute('aria-label', timeText(at));
  };
  return { el, draw };
}

export class AlarmTab {
  // command(obj): sends to the ball (errors shown by the caller)
  // needsPin(): the ball has a parental PIN that wasn't given yet
  constructor(box, { command, needsPin, onChange }) {
    this.box = box;
    this.command = command;
    this.needsPin = needsPin;
    this.onChange = onChange;
    this.state = null;      // { at, break, ring, until } in performance.now() ms
    this.choice = { mode: 'timer', min: 30, time: '19:00', brk: 0 };
    try { Object.assign(this.choice, JSON.parse(localStorage.getItem(KEY))); } catch { /* first time */ }
    setInterval(() => this.tick(), 500);
  }

  get onBreak() { return !!this.state?.until && this.state.until > performance.now(); }
  get breakLeft() { return clockText((this.state.until - performance.now()) / 1000); }

  message(m) {
    const now = performance.now();
    this.state = {
      at: m.in >= 0 ? now + m.in * 1000 : 0, brk: m.break, ring: m.ring,
      until: m.left > 0 ? now + m.left * 1000 : 0,
    };
    this.render();
    this.onChange();
  }
  lost() { this.state = null; this.render(); this.onChange(); }

  tick() {
    const s = this.state;
    if (!s) return;
    const now = performance.now();
    if (this.big) {
      if (this.shown === 'set') this.big.textContent = clockText((s.at - now) / 1000);
      else if (this.shown === 'break') this.big.textContent = this.breakLeft;
    }
    if (this.when) this.when.textContent = this.whenText();
    this.drawClock();
    if (s.until && s.until <= now) { s.until = 0; this.render(); this.onChange(); }
  }

  drawClock() {
    if (!this.clock) return;
    const s = this.state, now = new Date(), later = (ms) => new Date(now.getTime() + ms - performance.now());
    if (this.shown === 'set') this.clock.draw({ at: now, end: later(s.at) });
    else if (this.shown === 'break') this.clock.draw({ at: now, end: later(s.until), cls: 'rest' });
    else if (this.choice.mode === 'timer') this.clock.draw({ at: now, end: new Date(now.getTime() + this.seconds() * 1000) });
    else this.clock.draw({ at: nextTime(this.choice.time) || now, seconds: false });     // the chosen time itself
  }

  save() { try { localStorage.setItem(KEY, JSON.stringify(this.choice)); } catch { /* private mode */ } }

  // What "Start" will do, in words
  seconds() {
    const c = this.choice;
    if (c.mode === 'timer') return c.min >= 1 && c.min <= 1440 ? Math.round(c.min * 60) : 0;
    const d = nextTime(c.time);
    return d ? Math.max(1, Math.round((d - Date.now()) / 1000)) : 0;
  }
  whenText() {
    const s = this.seconds();
    if (!s) return t('al.invalid');
    const d = new Date(Date.now() + s * 1000 + 2000);
    const day = d.getDate() === new Date().getDate() ? 'al.today' : 'al.tomorrow';
    return t(this.choice.brk ? 'al.planBreak' : 'al.plan', { day: t(day), time: timeText(d), brk: minText(this.choice.brk) });
  }

  render() {
    this.big = this.when = this.clock = null;
    this.shown = '';
    const s = this.state;
    if (!s) { this.box.replaceChildren(); return; }
    const button = (key, cmd, cls = '') => {
      const b = el('button', { type: 'button', className: cls, textContent: t(key) });
      b.addEventListener('click', () => this.command(cmd));
      return b;
    };
    const locked = this.needsPin();
    const pin = locked ? [this.pinForm()] : [];

    if (s.ring) {
      this.shown = 'ring';
      this.box.replaceChildren(el('div', { className: 'al-now al-card ring' }, el('div', { className: 'al-bell', textContent: '⏰' }),
        el('strong', { textContent: t('al.ringing') }), button('al.off', { cmd: 'alarm_off' }, 'primary big')));
      return;
    }
    if (s.until) {
      this.shown = 'break';
      this.big = el('div', { className: 'al-count' });
      this.clock = clockFace();
      const end = button('al.endBreak', { cmd: 'end_break' });
      end.disabled = locked;
      this.box.replaceChildren(el('div', { className: 'al-now al-card rest' }, el('strong', { textContent: t('al.onBreak') }), this.clock.el, this.big,
        el('p', { className: 'hint', textContent: t('al.onBreakHint') }), end), ...pin);
      this.tick();
      return;
    }
    if (s.at) {
      this.shown = 'set';
      this.big = el('div', { className: 'al-count' });
      this.clock = clockFace();
      const cancel = button('al.cancel', { cmd: 'cancel_alarm' }, 'danger');
      cancel.disabled = locked;
      const at = new Date(Date.now() + s.at - performance.now());
      this.box.replaceChildren(el('div', { className: 'al-now al-card active' }, el('strong', { textContent: t('al.goesOff', { time: timeText(new Date(at.getTime() + 2000)) }) }), this.clock.el, this.big,
        el('p', { className: 'hint', textContent: s.brk ? t('al.thenBreak', { brk: minText(s.brk) }) : t('al.noBreak') }), cancel), ...pin);
      this.tick();
      return;
    }

    // Nothing set: choose
    const c = this.choice;
    const mode = (m, key) => {
      const b = el('button', { type: 'button', textContent: t(key), className: c.mode === m ? 'active' : '' });
      b.setAttribute('aria-pressed', String(c.mode === m));
      b.addEventListener('click', () => { c.mode = m; this.save(); this.render(); });
      return b;
    };
    this.when = el('p', { className: 'al-plan' });
    const start = el('button', { type: 'button', className: 'primary big al-start', textContent: '▶ ' + t('al.start') });
    const update = () => { this.save(); this.when.textContent = this.whenText(); start.disabled = !this.seconds(); this.drawClock(); };
    this.clock = clockFace();

    let pick;
    if (c.mode === 'timer') {
      const own = el('input', { type: 'number', min: 1, max: 1440, value: c.min, inputMode: 'numeric' });
      const quick = QUICK.map((m) => {
        const b = el('button', { type: 'button', textContent: minText(m) });
        b.addEventListener('click', () => { c.min = m; own.value = m; mark(); update(); });
        return b;
      });
      const mark = () => quick.forEach((b, i) => b.classList.toggle('active', QUICK[i] === c.min));
      const bump = (dir) => {
        const cur = Number.isFinite(c.min) && c.min > 0 ? c.min : 0;
        const step = (dir < 0 ? cur <= 10 : cur < 10) ? 1 : 5;
        c.min = Math.max(1, Math.min(1440, cur + dir * step));
        own.value = c.min;
        mark();
        update();
      };
      const minus = el('button', { type: 'button', className: 'al-step', textContent: '−' });
      const plus = el('button', { type: 'button', className: 'al-step', textContent: '+' });
      minus.addEventListener('click', () => bump(-1));
      plus.addEventListener('click', () => bump(1));
      own.addEventListener('input', () => { c.min = Number(own.value); mark(); update(); });
      mark();
      const stepper = el('div', { className: 'al-stepper' }, minus, own, plus);
      pick = el('div', { className: 'al-pick' },
        el('div', { className: 'al-quick' }, ...quick),
        el('div', { className: 'al-row-box' }, el('span', { className: 'al-label', textContent: t('al.minutes') }), stepper));
    } else {
      // Own lists instead of a time field: that one shows AM/PM on some computers
      const [hh, mm] = /^\d\d:\d\d$/.test(c.time) ? c.time.split(':') : ['19', '00'];
      const list = (n, value, label) => {
        const l = el('select');
        for (let i = 0; i < n; i++) l.add(new Option(pad(i), pad(i)));
        l.value = value;
        l.setAttribute('aria-label', label);
        l.addEventListener('change', () => { c.time = `${h.value}:${m.value}`; update(); });
        return l;
      };
      const h = list(24, hh, t('al.hours')), m = list(60, mm, t('al.minutes'));
      pick = el('div', { className: 'al-row-box al-time' },
        el('span', { className: 'al-label', textContent: t('al.time') }),
        el('div', { className: 'al-time-pick' }, h, el('span', { className: 'al-colon', textContent: ':' }), m));
    }
    const brk = el('select');
    for (const m of BREAKS) brk.add(new Option(m ? minText(m) : t('al.breakNone'), m));
    brk.value = c.brk;
    if (brk.selectedIndex < 0) { brk.selectedIndex = 0; c.brk = 0; }
    brk.addEventListener('change', () => { c.brk = Number(brk.value); update(); });

    const brkBox = el('div', { className: 'al-break-box' },
      el('div', { className: 'al-row-inner' }, el('label', { className: 'al-label', textContent: t('al.break') }), brk),
      el('p', { className: 'hint', textContent: t('al.breakHint') }));

    start.addEventListener('click', () => this.command({ cmd: 'set_alarm', in: this.seconds(), break: c.brk }));

    const preview = el('div', { className: 'al-preview' },
      el('div', { className: 'al-mode', role: 'group' }, mode('timer', 'al.timer'), mode('alarm', 'al.alarm')),
      this.clock.el,
      this.when);
    const controls = el('div', { className: 'al-controls' },
      pick, brkBox,
      ...(locked ? [el('p', { className: 'al-pin-note', textContent: t('al.pinLater') })] : []),
      start);

    this.box.replaceChildren(el('div', { className: 'al-setup' }, preview, controls));
    update();
  }

  pinForm() {
    const input = el('input', { type: 'password', inputMode: 'numeric', maxLength: 8, autocomplete: 'off', placeholder: t('lock.pin') });
    const f = el('form', { className: 'row al-pin' }, el('span', { textContent: t('al.pin') }), input, el('button', { type: 'submit', textContent: t('lock.unlock') }));
    f.addEventListener('submit', (e) => { e.preventDefault(); this.command({ cmd: 'unlock', pin: input.value }); input.value = ''; });
    return f;
  }
}
