// The ⏰ tab: one timer or alarm on the ball (firmware 0.7.42+), and the break
// the ball can take after it. The ball does the work (also asleep or without
// this website); it sends {"t":"alarm","in":s,"break":min,"ring":bool,"left":s}
// when something changes, and the page counts down by itself in between.
import { t, getLang } from './i18n.js?v=1757f4cb';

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
const timeText = (d) => d.toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' });

// The next time the clock shows "19:30" (today or tomorrow)
export function nextTime(hhmm, now = new Date()) {
  const m = /^(\d\d?):(\d\d)/.exec(hhmm);
  if (!m) return null;
  const d = new Date(now);
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d;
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
    if (s.until && s.until <= now) { s.until = 0; this.render(); this.onChange(); }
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
    const d = new Date(Date.now() + s * 1000);
    const day = d.getDate() === new Date().getDate() ? 'al.today' : 'al.tomorrow';
    return t(this.choice.brk ? 'al.planBreak' : 'al.plan', { day: t(day), time: timeText(d), brk: minText(this.choice.brk) });
  }

  render() {
    this.big = this.when = null;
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
      this.box.replaceChildren(el('div', { className: 'al-now ring' }, el('div', { className: 'al-bell', textContent: '⏰' }),
        el('strong', { textContent: t('al.ringing') }), button('al.off', { cmd: 'alarm_off' }, 'primary big')));
      return;
    }
    if (s.until) {
      this.shown = 'break';
      this.big = el('div', { className: 'al-count' });
      const end = button('al.endBreak', { cmd: 'end_break' });
      end.disabled = locked;
      this.box.replaceChildren(el('div', { className: 'al-now' }, el('strong', { textContent: t('al.onBreak') }), this.big,
        el('p', { className: 'hint', textContent: t('al.onBreakHint') }), end), ...pin);
      this.tick();
      return;
    }
    if (s.at) {
      this.shown = 'set';
      this.big = el('div', { className: 'al-count' });
      const cancel = button('al.cancel', { cmd: 'cancel_alarm' }, 'danger');
      cancel.disabled = locked;
      const at = new Date(Date.now() + s.at - performance.now());
      this.box.replaceChildren(el('div', { className: 'al-now' }, el('strong', { textContent: t('al.goesOff', { time: timeText(at) }) }), this.big,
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
    const start = el('button', { type: 'button', className: 'primary big', textContent: t('al.start') });
    const update = () => { this.save(); this.when.textContent = this.whenText(); start.disabled = locked || !this.seconds(); };

    let pick;
    if (c.mode === 'timer') {
      const own = el('input', { type: 'number', min: 1, max: 1440, value: c.min, inputMode: 'numeric' });
      const quick = QUICK.map((m) => {
        const b = el('button', { type: 'button', textContent: minText(m) });
        b.addEventListener('click', () => { c.min = m; own.value = m; mark(); update(); });
        return b;
      });
      const mark = () => quick.forEach((b, i) => b.classList.toggle('active', QUICK[i] === c.min));
      own.addEventListener('input', () => { c.min = Number(own.value); mark(); update(); });
      mark();
      pick = el('div', {}, el('div', { className: 'score-tabs' }, ...quick), el('label', { className: 'al-field' }, t('al.minutes') + ' ', own));
    } else {
      const time = el('input', { type: 'time', value: c.time, required: true });
      time.addEventListener('input', () => { c.time = time.value; update(); });
      pick = el('label', { className: 'al-field' }, t('al.time') + ' ', time);
    }
    const brk = el('select');
    for (const m of BREAKS) brk.add(new Option(m ? minText(m) : t('al.breakNone'), m));
    brk.value = c.brk;
    if (brk.selectedIndex < 0) { brk.selectedIndex = 0; c.brk = 0; }
    brk.addEventListener('change', () => { c.brk = Number(brk.value); update(); });

    start.addEventListener('click', () => this.command({ cmd: 'set_alarm', in: this.seconds(), break: c.brk }));
    this.box.replaceChildren(el('div', { className: 'score-tabs', role: 'group' }, mode('timer', 'al.timer'), mode('alarm', 'al.alarm')), pick,
      el('label', { className: 'al-field' }, t('al.break') + ' ', brk), el('p', { className: 'hint', textContent: t('al.breakHint') }),
      this.when, ...pin, start);
    update();
  }

  pinForm() {
    const input = el('input', { type: 'password', inputMode: 'numeric', maxLength: 8, autocomplete: 'off', placeholder: t('lock.pin') });
    const f = el('form', { className: 'row al-pin' }, el('span', { textContent: t('al.pin') }), input, el('button', { type: 'submit', textContent: t('lock.unlock') }));
    f.addEventListener('submit', (e) => { e.preventDefault(); this.command({ cmd: 'unlock', pin: input.value }); input.value = ''; });
    return f;
  }
}
