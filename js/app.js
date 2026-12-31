import { PokeballBLE } from './pokeball-ble.js?v=f18cbc4a';
import { VoiceRecorder, playPcm } from './recorder.js?v=f18cbc4a';
import { t, tErr, gameName, gameDesc, getLang, setLang, applyStatic } from './i18n.js?v=f18cbc4a';
import { Pokedex } from './pokedex.js?v=f18cbc4a';
import { allSpecies } from './pokedex-brain.js?v=f18cbc4a';
import { matchGame } from './voice-games.js?v=f18cbc4a';
import { setVoiceFx, VOICE_FX_DEFAULTS, VOICE_PRESETS, presetOf } from './pokedex-speech.js?v=f18cbc4a';
import { FlightGame } from './flight.js?v=f18cbc4a';
import { RunnerGame } from './runner.js?v=f18cbc4a';
import { AlarmTab } from './alarm.js?v=f18cbc4a';
import { chosenPokemon, openPicker, pokemonList, pokemonPic } from './who.js?v=f18cbc4a';
import { createWhoPhoto, loadPokemonHeights } from './who-photo.js?v=f18cbc4a';
import { whoSoundOn, setWhoSound, onWhoSoundChange, unlockWhoAudio, playWhoCry, stopWhoCry } from './who-cry.js?v=f18cbc4a';
import { openGameHelp } from './game-help.js?v=f18cbc4a';

const $ = (s) => document.querySelector(s);
const ble = new PokeballBLE();

const state = {
  info: null,
  games: [],
  players: [],          // {id, name, color, clip, active, pcm?}
  playersDirty: false,
  current: null,
  manifest: null,
  sd: false,
  tracks: [],           // {i, name, size}
  scores: [],           // {i, game, players?, rank, score, time?, names}
  scoreGame: 'pass_to', // leaderboard shown
  scoreTab: null,       // number of players shown; null = the players ticked now
  lastResult: null,     // the last {t:'result'} message
  space: null,          // {freeMB, totalMB}
  playingTrack: null,   // index while the music player runs
  uploading: false,
  conn: 'none',         // none | connecting | connected
  lastGameMsg: null,    // last {t:'game'} message, for the "now playing" line
  banner: null,         // {key, vars} of the "no Bluetooth" banner
};

const DEFAULT_COLORS = ['#ff0000', '#0050ff', '#00c000', '#ffb000', '#a000ff', '#ff40a0', '#00d0d0', '#ffffff'];
// Pass To... level defaults [max, min] seconds; keep in sync with games/pass_to.c
const PASS_TO_TIMES = { 1: [20, 10], 2: [12, 6], 3: [7, 3] };
const ENDLESS = 4;     // Pass To... level; scores go on the leaderboard (firmware 0.7.9)
const hasEndless = () => !!state.info && cmpVersion(state.info.fw, '0.7.9') >= 0;
const hasFails = () => !!state.info && cmpVersion(state.info.fw, '0.7.13') >= 0;
const gameOpts = {};   // game id -> { fieldClass: value }, survives re-renders

const statusText = (msg) => (msg && t('st.' + msg) !== 'st.' + msg ? t('st.' + msg) : '');

// ------------------------------------------------------------ helpers

function toast(text, ms = 2500) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

function newId() {
  const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 8; i++) s += a[Math.floor(Math.random() * a.length)];
  return s;
}

function cmpVersion(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

// Transfer details (speed, mode, write timing, the ball's side) only with
// ?debug in the address, e.g. http://localhost:8321/?debug
const DEBUG = new URLSearchParams(location.search).has('debug');
function transferDebug(bytesPerSec) {
  if (!DEBUG) return '';
  return `\n${(bytesPerSec / 1024).toFixed(1)} KB/s · ${ble.lastTransferMode || ''}\n${ble.transferStats?.() || ''}`;
}

async function safe(fn) {
  try { await fn(); } catch (e) { console.error(e); toast(tErr(e.message || String(e)), 4000); }
}

// ------------------------------------------------------------ connection

function renderConn() {
  $('#btn-connect').textContent = t(state.conn === 'connected' ? 'btn.disconnect' : 'btn.connect');
  $('#btn-gate').disabled = state.conn === 'connecting' || !PokeballBLE.supported();
  $('#gate-status').textContent = state.conn === 'connecting' ? t('status.connecting') : '';
  for (const b of document.querySelectorAll('.gate-lang button')) b.classList.toggle('active', b.dataset.lang === getLang());
  if (state.conn === 'connected' && state.info) { renderInfo(); return; }
  $('#status-line').textContent = t(state.conn === 'connecting' ? 'status.connecting'
    : state.conn === 'connected' ? 'status.connected' : 'status.notConnected');
  renderBattery();
}

// The connect screen (shown until a ball is connected)
$('#btn-gate').addEventListener('click', () => { if (!ble.connected) $('#btn-connect').click(); });
for (const b of document.querySelectorAll('.gate-lang button')) {
  b.addEventListener('click', () => {
    $('#lang').value = b.dataset.lang;
    $('#lang').dispatchEvent(new Event('change'));
  });
}

$('#btn-connect').addEventListener('click', () => safe(async () => {
  if (ble.connected) { ble.disconnect(); return; }
  state.conn = 'connecting';
  renderConn();
  try { await ble.connect(); } catch (e) { if (!ble.connected) { state.conn = 'none'; renderConn(); } throw e; }
}));

ble.addEventListener('connected', () => {
  document.body.classList.add('connected');
  state.conn = 'connected';
  renderConn();
  renderLock();
});

ble.addEventListener('disconnected', () => {
  document.body.classList.remove('connected');
  state.conn = 'none';
  state.info = null;
  state.current = null;
  state.paused = false;
  state.motionLog = false;
  state.lock = null;
  lowBatteryShown = false;
  renderLock();
  who.run?.abort.abort();
  stopWhoCry();
  clearWhoOut();
  whoPhoto?.close();
  alarm.lost();
  closeFlight();
  closeRunner();
  $('#btn-menu').classList.remove('has-update');
  for (const id of ['#sum-sound', '#sum-device']) $(id).textContent = '';
  $('#sum-device').classList.remove('alert');
  renderMotion();
  renderTemp();
  dex.sets = null; dex.failed = false;
  renderDex();
  renderUsb();
  renderConn();
});

ble.addEventListener('message', (e) => handleMessage(e.detail));

function handleMessage(m) {
  switch (m.t) {
    case 'info':
      if (!state.info && m.mic) setTimeout(() => autoPrepare(), 0);   // voice commands + Pokédex ready sooner
      state.info = m;
      state.current = m.game;
      state.paused = !!m.paused;
      renderInfo();
      renderGames();
      renderFx();     // texts depend on the firmware (ball adds the voice effects)
      renderDex();
      checkFirmware();
      syncFlight();
      break;
    case 'pad':
      flight?.pad(m);
      break;
    case 'hop':
      runner?.hop(m);
      break;
    case 'sleeping':   // the ball goes to sleep (no activity, or the sleep button) and drops the connection
      toast(t(m.why === 'battery' ? 'battery.empty' : 'sleep.going'), m.why === 'battery' ? 20000 : 8000);
      break;
    case 'sensors':   // every 10 s: temperature and battery (fields only when measured)
      if (state.info) {
        for (const k of ['temp', 'g', 'bat', 'mv', 'chg', 'ma']) {
          if (k in m) state.info[k] = m[k]; else delete state.info[k];
        }
        renderTemp();
        renderBattery();
        renderMotion();
      }
      break;
    case 'games':
      state.games = new Array(m.count);
      break;
    case 'gamedef':
      state.games[m.i] = m;
      if (state.games.every(Boolean)) renderGames();
      break;
    case 'players':
      if (!state.playersDirty) state.players = new Array(m.count).fill(null);
      if (m.count === 0 && !state.playersDirty) renderPlayers();
      break;
    case 'player':
      if (state.playersDirty) break;
      state.players[m.i] = { id: m.id, name: m.name, color: m.color, clip: m.clip, active: m.active !== false };
      if (state.players.every(Boolean)) renderPlayers();
      break;
    case 'game': {
      if (m.msg === 'started' || m.msg === 'stopped') state.current = m.game;
      if (m.msg === 'started' && m.game === 'pokedex') autoPrepare();   // also when started on the ball
      if (m.msg === 'track') { state.current = 'music'; state.playingTrack = m.i; }
      if (state.current !== 'music') state.playingTrack = null;
      if (m.msg === 'paused' || m.msg === 'resumed') state.paused = m.msg === 'paused';
      else if (m.msg === 'track' || m.msg === 'started' || m.msg === 'stopped') state.paused = false;
      state.lastGameMsg = m;
      renderNowPlaying();
      renderGames();
      renderTracks();
      renderPokedex();
      whoMessage(m);
      syncFlight();
      break;
    }
    case 'tracks':
      state.sd = m.sd;
      renderDex();
      state.space = { freeMB: m.freeMB, totalMB: m.totalMB };
      state.tracks = new Array(m.count);
      if (m.count === 0) { renderTracks(); renderGames(); }
      break;
    case 'track':
      state.tracks[m.i] = m;
      if (state.tracks.every(Boolean)) renderTracks();
      if (!state.tracks.includes(undefined)) renderGames();   // songs for Freeze Dance
      break;
    case 'scores':
      state.scores = new Array(m.count);
      if (m.count === 0) renderScores();
      break;
    case 'score':
      state.scores[m.i] = m;
      if (!state.scores.includes(undefined)) { renderScores(); flight?.scoresChanged(); runner?.scoresChanged(); }
      break;
    case 'result':
      showResult(m);
      break;
    case 'alarm':
      alarm.message(m);
      break;
    case 'lock':
      state.lock = m;
      alarm.render();     // asks for the PIN or not
      renderLock();
      renderGames();
      break;
    case 'motionlog':
      state.motionLog = m.on;
      $('#btn-motion-log').textContent = t(m.on ? 'motion.stop' : 'motion.record');
      if (m.on) toast(t('motion.busy'), 4000);
      else toast(m.ok ? t('motion.saved', { s: m.s }) : t('motion.failed'), 8000);
      break;
    case 'calib':
      if (m.ok) {
        if (state.info) Object.assign(state.info, { imuCal: true, calBefore: m.before });
        renderMotion();
        toast(t('calib.done', { g: fmtG(m.before), dps: m.gyro.toFixed(1) }), 8000);
      } else {
        toast(t(m.msg === 'moved' ? 'calib.moved' : 'calib.failed'), 5000);
      }
      break;
    case 'error':
      toast(t('ballSays', { msg: tErr(m.msg) }), 4000);
      break;
  }
}

function renderNowPlaying() {
  const np = $('#now-playing');
  const m = state.lastGameMsg;
  const g = state.games.find((x) => x && x.id === state.current);
  $('#btn-stop').disabled = !g;
  if (!g) {
    np.classList.remove('playing');
    np.style.removeProperty('--game-color');
    np.textContent = t('play.nothing');
    return;
  }
  np.classList.add('playing');
  np.style.setProperty('--game-color', g.color || 'var(--red)');
  let txt = !m ? '' : m.msg === 'track' ? '♪ ' + songTitle(m.name) : m.msg === 'call' ? whoName(m.name) + '!' : statusText(m.msg);
  if (m && typeof m.score === 'number') {
    const sk = m.msg === 'catch' ? 'play.catches'
      : g.id === 'ball_says' ? 'play.streak'
      : g.id === 'freeze_dance' ? (m.score === 1 ? 'play.fail' : 'play.fails')
      : g.id === 'hide_seek' ? 'play.secs'
      : g.id === 'jump_challenge' ? 'play.jumps'
      : 'play.score';
    txt += ' ' + t(sk, { n: m.score });
  }
  np.textContent = `${gameName(g)}${txt ? ' — ' + txt : ''}`;
}

function renderInfo() {
  const i = state.info;
  $('#status-line').textContent = t('status.info', { fw: i.fw, imu: i.imu ? '✓' : '✗' });
  $('#volume').value = i.vol;
  $('#volume-val').textContent = i.vol;
  $('#sum-sound').textContent = `${i.vol}%`;
  const facts = [
    ['device.fw', i.fw],
    ['device.idf', i.idf],
    ['device.audio', t(i.audio ? 'word.ok' : 'word.notFound')],
    ['device.mic', t(i.mic ? 'word.ok' : 'word.notFound')],
    ['device.storage', t(i.storage ? 'word.ok' : 'word.notMounted')],
    ['device.sd', t(i.sd ? 'word.ok' : 'word.notFound')],
    ['device.imu', t(i.imu ? 'word.ok' : 'word.notConnected')],
  ];
  $('#device-info').replaceChildren(...facts.flatMap(([key, val]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = t(key);
    dd.textContent = val;
    return [dt, dd];
  }));
  renderMotion();
  renderTemp();
  renderBattery();
  renderUsb();
}

// USB drive (firmware 0.7.31+): the SD card shows up on a computer connected by USB
let usbBusy = false;
function renderUsb() {
  const i = state.conn === 'connected' ? state.info : null;
  const group = $('#usb-group');
  group.hidden = !i || cmpVersion(i.fw, '0.7.31') < 0 || !(i.sd || i.usbDrive);
  if (group.hidden) return;
  const box = $('#usb-drive');
  if (!usbBusy) box.checked = !!i.usbDrive;
  box.disabled = usbBusy;
  const key = usbBusy ? 'usb.s.busy' : !i.usbDrive ? 'usb.s.off' : i.usbPc ? 'usb.s.pc' : 'usb.s.waiting';
  $('#usb-state').textContent = t(key);
  $('#sum-usb').textContent = i.usbDrive ? (i.usbPc ? '💻' : '✓') : '';
}
$('#usb-drive').addEventListener('change', (e) => safe(async () => {
  const on = e.target.checked;
  if (!on && !confirm(t('usb.offConfirm'))) { e.target.checked = true; return; }
  usbBusy = true;
  renderUsb();
  try {
    await ble.command({ cmd: 'usb_drive', on });
    if (!on) toast(t('usb.restarting'), 6000);
  } finally {
    setTimeout(() => { usbBusy = false; if (state.info) renderUsb(); }, on ? 1500 : 0);
  }
}));

// Battery: header icon + line in the settings menu (only when the ball measures it)
let lowBatteryShown = false;
function renderBattery() {
  const sl = state.conn === 'connected' ? state.info?.slept : null;
  for (const el of document.querySelectorAll('.sleep-row')) el.hidden = !sl;
  $('#sleep-line').textContent = sl ? t('battery.slept', {
    h: Math.floor(sl.min / 60), m: sl.min % 60,
    from: sl.from, to: sl.to, v1: (sl.fromMv / 1000).toFixed(2), v2: (sl.toMv / 1000).toFixed(2),
  }) : '';
  const i = state.conn === 'connected' ? state.info : null;
  const has = !!i && typeof i.bat === 'number';
  const box = $('#battery');
  box.hidden = !has;
  if (!has) {
    $('#battery-line').textContent = i ? t('battery.none') : '–';
    $('#sum-power').textContent = '';
    return;
  }
  const pct = Math.max(0, Math.min(100, Math.round(i.bat)));
  box.querySelector('.bat-fill').style.width = `${pct}%`;
  box.querySelector('.bat-pct').textContent = `${pct}%`;
  box.classList.toggle('charging', !!i.chg);
  box.classList.toggle('low', pct <= 15);
  box.classList.toggle('mid', pct > 15 && pct <= 40);
  const hasMa = typeof i.ma === 'number';
  const ma = hasMa ? `${i.ma > 0 ? '+' : ''}${Math.round(i.ma)}` : '';
  const key = i.chg
    ? (hasMa ? 'battery.chargingMa' : 'battery.charging')
    : (hasMa ? 'battery.levelMa' : 'battery.level');
  const txt = t(key, { pct, v: (i.mv / 1000).toFixed(2), ma });
  box.title = `${t('settings.battery')}: ${txt}`;
  $('#sum-power').textContent = `${i.chg ? '⚡ ' : ''}${pct}%`;
  $('#battery-line').textContent = txt;
  // Once per connection; the ball says it itself too (0.7.49)
  if (pct <= 10 && !i.chg && !lowBatteryShown) { lowBatteryShown = true; toast(t('battery.low', { pct }), 10000); }
}

// Temperature from the motion sensor chip (only when it is connected)
function renderTemp() {
  const c = state.info && state.info.temp;
  $('#temp-line').textContent = typeof c === 'number'
    ? t('settings.temp', { c: c.toFixed(1) })
    : '–';
}

// 1.052 -> "1.052" ("1,052" in Dutch)
function fmtG(g) { return g.toLocaleString(getLang() === 'nl' ? 'nl-BE' : 'en', { minimumFractionDigits: 3, maximumFractionDigits: 3 }); }

function renderMotion() {
  const i = state.conn === 'connected' ? state.info : null;
  let txt = '–';
  if (i && !i.imu) txt = t('word.notConnected');
  else if (i && 'imuCal' in i) txt = t(i.imuCal ? 'cal.yes' : 'cal.no');
  let detail = '';
  if (i && i.imu && i.imuCal && i.calBefore) detail += ' · ' + t('cal.before', { g: fmtG(i.calBefore) });
  if (i && i.imu && typeof i.g === 'number') detail += ' · ' + t('cal.now', { g: fmtG(i.g) });
  $('#cal-line').textContent = txt + detail;
  $('#sum-motion').textContent = i ? (txt === '–' ? '' : txt) : '';
  $('#btn-calibrate').disabled = !!i && !i.imu;
}

// ------------------------------------------------------------ games

// Endless always has the same times: hide the min/max fields
function showTimes(opts) {
  const endless = Number(opts.querySelector('.o-level').value) === ENDLESS;
  for (const c of ['.o-min', '.o-max']) opts.querySelector(c).closest('label').hidden = endless;
}

let gamesRenderPending = false;
$('#games').addEventListener('focusout', () => {
  if (!gamesRenderPending) return;
  setTimeout(() => { if (gamesRenderPending) renderGames(); }, 0);
});

const GAME_ICONS = {
  hot_potato: '💥', pass_to: '🎯', catch: '⭐', freeze_dance: '💃', shake_it: '⚡',
  music: '🎵', pokedex: '📖', flight: '✈️', runner: '🏃', who_comes_out: '✨',
  hide_seek: '🙈', echo: '🦜', sleepy_ball: '😴', jump_challenge: '🦘', ball_says: '🎲',
};
const openGameOpts = new Set();

function optSummary(id, opts) {
  if (id === 'hot_potato') {
    const a = opts.querySelector('.o-min')?.value || '10';
    const b = opts.querySelector('.o-max')?.value || '25';
    return `${a}–${b} s`;
  }
  if (id === 'pass_to' || id === 'sleepy_ball' || id === 'ball_says') {
    const sel = opts.querySelector('.o-level');
    return sel?.selectedOptions[0]?.textContent || t('game.opts');
  }
  if (id === 'echo') {
    const sel = opts.querySelector('.o-voice');
    return sel?.selectedOptions[0]?.textContent || t('game.opts');
  }
  if (id === 'hide_seek') {
    const a = opts.querySelector('.o-hide')?.value || '20';
    const b = opts.querySelector('.o-every')?.value || '6';
    return `${a} s · ${b} s`;
  }
  if (id === 'jump_challenge') {
    const a = opts.querySelector('.o-time')?.value || '30';
    return `${a} s`;
  }
  if (id === 'freeze_dance') {
    const parts = [];
    const song = opts.querySelector('.o-song')?.selectedOptions[0]?.textContent;
    if (song) parts.push(song);
    const react = opts.querySelector('.o-react')?.value;
    if (react !== undefined && react !== '') parts.push(`${react} s`);
    return parts.join(' · ') || t('game.opts');
  }
  return t('game.opts');
}

function renderGames() {
  const box = $('#games');
  const ae = document.activeElement;
  if (box.contains(ae) && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT')) {
    gamesRenderPending = true;
    renderView();
    return;
  }
  gamesRenderPending = false;
  box.innerHTML = '';
  const hasOpts = (g) => ['hot_potato', 'pass_to', 'hide_seek', 'echo', 'sleepy_ball', 'jump_challenge', 'ball_says', WHO].includes(g.id)
    || (g.id === 'freeze_dance' && hasEndless());
  const ordered = state.games.filter(Boolean).sort((a, b) => Number(hasOpts(b)) - Number(hasOpts(a)));
  const activePlayers = state.players.filter((p) => p?.active).length;
  for (const g of ordered) {
    const locked = !!state.lock && (state.lock.all || state.lock.games.includes(g.id));
    const need2 = g.id === 'pass_to' && activePlayers === 1;
    const disabled = (g.imu && state.info && !state.info.imu) || locked || alarm.onBreak || need2;
    const el = document.createElement('div');
    el.className = 'game' + (state.current === g.id ? ' active' : '');
    el.dataset.game = g.id;
    el.style.setProperty('--game-color', g.color);
    el.innerHTML = `<div class="game-head">
      <span class="game-ico" aria-hidden="true">${GAME_ICONS[g.id] || '🎮'}</span>
      <div class="game-title"><h3></h3></div>
      <button type="button" class="game-help-btn">?</button>
    </div>`;
    el.querySelector('h3').textContent = gameName(g);
    if (state.current === g.id) {
      const now = document.createElement('div');
      now.className = 'now';
      now.textContent = t('game.nowPlaying');
      el.querySelector('.game-title').appendChild(now);
    }
    let optsEl = null;
    if (g.id === 'hot_potato') {
      optsEl = document.createElement('div');
      optsEl.className = 'opts';
      optsEl.innerHTML = `<label>min <input type="number" class="o-min" value="10" min="3" max="120">s</label>
                          <label>max <input type="number" class="o-max" value="25" min="3" max="180">s</label>`;
    }
    if (g.id === 'freeze_dance' && hasEndless()) {   // same firmware version
      optsEl = document.createElement('div');
      optsEl.className = 'opts';
      optsEl.innerHTML = `<label>${t('freeze.react')} <input type="number" class="o-react" value="1" min="0" max="10" step="0.5">s</label>`;
      optsEl.querySelector('label').title = t('freeze.reactTitle');
      const songs = state.tracks.filter((x) => x?.dance);
      if (hasShakeScores()) {     // same firmware version
        const label = document.createElement('label');
        const sel = document.createElement('select');
        sel.className = 'o-song';
        const add = (value, text) => sel.add(new Option(text, value));
        if (songs.length) add('random', t('freeze.random'));
        add('tune', t('freeze.tune'));
        for (const s of songs) add(s.name, songTitle(s.name));
        label.append(t('freeze.music') + ' ', sel);
        optsEl.prepend(label);
      }
      if (hasFails()) {
        const label = document.createElement('label');
        label.title = t('freeze.failsTitle');
        label.innerHTML = `${t('freeze.fails')} <input type="number" class="o-fails" value="3" min="0" max="99">`;
        optsEl.append(label);
      }
    }
    if (g.id === 'pass_to') {
      optsEl = document.createElement('div');
      optsEl.className = 'opts';
      optsEl.innerHTML = `<label><select class="o-level">
                            <option value="1">${t('pass.easy')}</option>
                            <option value="2" selected>${t('pass.normal')}</option>
                            <option value="3">${t('pass.hard')}</option>
                            ${hasEndless() ? `<option value="4">${t('pass.endless')}</option>` : ''}
                          </select></label>
                          <label>max <input type="number" class="o-max" min="2" max="120">s</label>
                          <label>min <input type="number" class="o-min" min="2" max="120">s</label>`;
      const lvl = optsEl.querySelector('.o-level');
      const fill = () => {
        const [max, min] = PASS_TO_TIMES[lvl.value] || [];
        if (!max) return;   // endless: fixed times
        optsEl.querySelector('.o-max').value = max;
        optsEl.querySelector('.o-min').value = min;
      };
      lvl.addEventListener('change', () => { fill(); showTimes(optsEl); });
      fill();
      optsEl.title = t('pass.timesTitle');
    }
    if (g.id === 'hide_seek') {
      optsEl = document.createElement('div');
      optsEl.className = 'opts';
      optsEl.innerHTML = `<label>${t('hide.time')} <input type="number" class="o-hide" value="20" min="5" max="60">s</label>
                          <label>${t('hide.every')} <input type="number" class="o-every" value="6" min="3" max="20">s</label>`;
    }
    if (g.id === 'echo') {
      optsEl = document.createElement('div');
      optsEl.className = 'opts';
      optsEl.innerHTML = `<label>${t('echo.voice')} <select class="o-voice">
                            <option value="random">${t('echo.random')}</option>
                            <option value="squeaky">${t('echo.squeaky')}</option>
                            <option value="monster">${t('echo.monster')}</option>
                            <option value="robot">${t('echo.robot')}</option>
                          </select></label>`;
    }
    if (g.id === 'sleepy_ball' || g.id === 'ball_says') {
      optsEl = document.createElement('div');
      optsEl.className = 'opts';
      optsEl.innerHTML = `<label>${t(g.id === 'sleepy_ball' ? 'sleepy.level' : 'says.level')} <select class="o-level">
                            <option value="1">${t('fl.easy')}</option>
                            <option value="2" selected>${t('fl.normal')}</option>
                            <option value="3">${t('fl.hard')}</option>
                            ${g.id === 'ball_says' && hasSaysScores() ? `<option value="4">${t('pass.endless')}</option>` : ''}
                          </select></label>`;
    }
    if (g.id === 'jump_challenge') {
      optsEl = document.createElement('div');
      optsEl.className = 'opts';
      optsEl.innerHTML = `<label>${t('jump.time')} <select class="o-time">
                            <option value="10">10 s</option>
                            <option value="30" selected>30 s</option>
                            <option value="60">60 s</option>
                          </select></label>`;
    }
    if (optsEl) {
      const saved = gameOpts[g.id] || {};
      for (const f of optsEl.querySelectorAll('input, select')) {
        if (saved[f.className] !== undefined) f.value = saved[f.className];
        if (f.tagName === 'SELECT' && f.selectedIndex < 0) f.selectedIndex = 0;   // that song is gone
      }
      if (g.id === 'pass_to') showTimes(optsEl);
      const det = document.createElement('details');
      det.className = 'game-opts';
      det.open = openGameOpts.has(g.id);
      const sum = document.createElement('summary');
      const sumText = document.createElement('span');
      sumText.className = 'game-opts-val';
      const updateSum = () => { sumText.textContent = optSummary(g.id, optsEl); };
      updateSum();
      sum.append('⚙ ', sumText);
      det.append(sum, optsEl);
      det.addEventListener('toggle', () => {
        if (det.open) openGameOpts.add(g.id); else openGameOpts.delete(g.id);
      });
      const saveOpts = () => {
        gameOpts[g.id] = Object.fromEntries(
          [...optsEl.querySelectorAll('input, select')].map((f) => [f.className, f.value]));
        updateSum();
      };
      optsEl.addEventListener('input', saveOpts);
      optsEl.addEventListener('change', saveOpts);
      el.appendChild(det);
    }
    if (g.id === WHO) {
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'who-open';
      pick.textContent = '✎ ' + t('who.choose', { n: chosenPokemon().size });
      pick.disabled = disabled;
      pick.addEventListener('click', () => safe(pickWho));
      el.appendChild(pick);
    }
    if (locked) {
      const n = document.createElement('div');
      n.className = 'locked';
      n.textContent = t('lock.gameLocked');
      el.appendChild(n);
    } else if (alarm.onBreak) {
      const n = document.createElement('div');
      n.className = 'locked paused';
      n.textContent = t('al.gamePaused');
      el.appendChild(n);
    } else if (need2) {
      const n = document.createElement('div');
      n.className = 'needs';
      n.textContent = t('game.needs2Players');
      el.appendChild(n);
    } else if (disabled) {
      const n = document.createElement('div');
      n.className = 'needs';
      n.textContent = t('game.needsImu');
      el.appendChild(n);
    }
    const startThis = () => safe(async () => {
      if (g.id === WHO) { await (chosenPokemon().size ? startWho() : pickWho()); return; }
      const options = {};
      if (g.id === 'hot_potato') {
        let min = parseInt(el.querySelector('.o-min').value, 10);
        let max = parseInt(el.querySelector('.o-max').value, 10);
        if (!Number.isFinite(min)) min = 10;
        if (!Number.isFinite(max)) max = 25;
        options.min = Math.min(min, max);
        options.max = Math.max(min, max);
      }
      if (g.id === 'freeze_dance') {
        const react = parseFloat(el.querySelector('.o-react')?.value);
        if (react >= 0) options.react_ms = Math.round(Math.min(react, 10) * 1000);
        const song = el.querySelector('.o-song')?.value;
        if (song) options.song = song;
        const fails = parseInt(el.querySelector('.o-fails')?.value, 10);
        if (fails >= 0) options.fails = Math.min(fails, 99);
      }
      if (g.id === 'pass_to') {
        options.level = parseInt(el.querySelector('.o-level').value, 10);
        if (options.level !== ENDLESS) {
          const [defMax, defMin] = PASS_TO_TIMES[options.level] || [12, 6];
          let min = parseInt(el.querySelector('.o-min').value, 10);
          let max = parseInt(el.querySelector('.o-max').value, 10);
          if (!Number.isFinite(min)) min = defMin;
          if (!Number.isFinite(max)) max = defMax;
          options.min = Math.min(min, max);
          options.max = Math.max(min, max);
        }
      }
      if (g.id === 'hide_seek') {
        const h = parseInt(el.querySelector('.o-hide')?.value, 10);
        const ev = parseInt(el.querySelector('.o-every')?.value, 10);
        options.hide = Number.isFinite(h) ? h : 20;
        options.every = Number.isFinite(ev) ? ev : 6;
      }
      if (g.id === 'echo') {
        options.voice = el.querySelector('.o-voice')?.value || 'random';
      }
      if (g.id === 'sleepy_ball' || g.id === 'ball_says') {
        options.level = parseInt(el.querySelector('.o-level')?.value, 10) || 2;
      }
      if (g.id === 'jump_challenge') {
        const tm = parseInt(el.querySelector('.o-time')?.value, 10);
        options.time = JUMP_TIMES.includes(tm) ? tm : 30;
      }
      await ble.command({ cmd: 'start_game', game: g.id, options });
      if (g.id === 'pokedex') autoPrepare();   // speech recognition + voice
    });
    const helpBtn = el.querySelector('.game-help-btn');
    helpBtn.title = t('game.help');
    helpBtn.setAttribute('aria-label', `${t('game.help')}: ${gameName(g)}`);
    helpBtn.addEventListener('click', () => openGameHelp(g, gameName(g), gameDesc(g), disabled ? null : startThis));
    const b = document.createElement('button');
    b.className = 'primary game-play-btn';
    b.textContent = (state.current === g.id ? '↻ ' : '▶ ') + t(state.current === g.id ? 'game.restart' : 'game.play');
    b.disabled = disabled;
    b.addEventListener('click', startThis);
    el.appendChild(b);
    box.appendChild(el);
  }
  renderView();
}

$('#btn-stop').addEventListener('click', () => safe(() => {
  if (state.current === WHO) who.run?.abort.abort();
  return ble.command({ cmd: 'stop_game' });
}));

// ------------------------------------------------------------ timer and alarm

const alarm = new AlarmTab($('#alarm-box'), {
  command: (c) => safe(() => ble.command(c)),
  needsPin: () => !!state.lock?.pin && !state.lock.auth,
  onChange: () => { renderBanner(); renderGames(); },
});
// Above everything: the ball is locked, ringing or taking a break
function renderBanner() {
  const on = state.conn === 'connected' || !!state.info;
  const lockedAll = on && !!state.lock?.all && !state.lock.auth;
  $('#locked-banner').hidden = !(lockedAll || (on && (alarm.onBreak || alarm.state?.ring)));
  $('#locked-banner').textContent = lockedAll ? t('lock.banner') : alarm.state?.ring ? t('al.ringing')
    : alarm.onBreak ? t('al.banner', { t: alarm.breakLeft }) : '';
}
setInterval(() => { if (alarm.onBreak) renderBanner(); }, 1000);

// ------------------------------------------------------------ parental lock

$('#btn-parent-off').addEventListener('click', () => safe(async () => {
  await ble.command({ cmd: 'relock' });
  toast(t('lock.parentLeft'));
}));

// The ball keeps the PIN and the locks ({t:'lock'}); after the right PIN this
// connection may change them (until it disconnects or "Lock settings")
function renderLock() {
  renderBanner();
  const L = state.conn === 'connected' ? state.lock : null;
  $('#lock-group').hidden = !state.lock;
  const locked = !!L && L.all && !L.auth;
  document.body.classList.toggle('ball-locked', locked);
  // Parent mode: the PIN was given, or the ball has none. A connected ball that
  // doesn't tell (old firmware) shows everything, or it could not be updated
  document.body.classList.toggle('no-parent', state.conn !== 'connected' || (!!L && !L.auth));
  $('#parent-bar').hidden = !(L && L.pin && L.auth);     // on the Timer tab
  if (!L) { $('#sum-lock').textContent = ''; return; }
  $('#sum-lock').textContent = !L.pin ? t('lock.off') : L.all ? t('lock.sumAll') : L.games.length ? t('lock.sumGames', { n: L.games.length }) : t('lock.sumNone');

  const box = $('#lock-box');
  const el = (tag, props = {}, ...kids) => {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids);
    return e;
  };
  const pinInput = (ph) => el('input', { type: 'password', inputMode: 'numeric', maxLength: 8, autocomplete: 'off', placeholder: t(ph) });
  const button = (key, fn, cls = '') => {
    const b = el('button', { type: 'button', className: cls, textContent: t(key) });
    b.addEventListener('click', () => safe(fn));
    return b;
  };
  const newPin = async (a, b) => {
    if (!/^\d{4,8}$/.test(a.value)) throw new Error(t('lock.digits'));
    if (a.value !== b.value) throw new Error(t('lock.mismatch'));
    await ble.command({ cmd: 'set_pin', pin: a.value });
    toast(t('lock.pinSet'));
  };

  if (!L.pin) {
    const a = pinInput('lock.newPin'), b = pinInput('lock.repeat');
    box.replaceChildren(el('p', { className: 'hint', textContent: t('lock.intro') }), a, b,
      el('div', { className: 'row' }, button('lock.setPin', () => newPin(a, b), 'primary')));
    return;
  }
  if (!L.auth) {
    const a = pinInput('lock.pin');
    const go = () => ble.command({ cmd: 'unlock', pin: a.value }).then(() => { a.value = ''; });
    a.addEventListener('keydown', (e) => { if (e.key === 'Enter') safe(go); });
    box.replaceChildren(el('p', { textContent: L.all ? t('lock.statusAll') : L.games.length ? t('lock.statusGames', { n: L.games.length }) : t('lock.statusNone') }),
      a, el('div', { className: 'row' }, button('lock.unlock', go, 'primary')),
      el('p', { className: 'hint', textContent: t('lock.parentHint') }));
    return;
  }
  // Unlocked: choose what is locked
  const send = (all, games) => ble.command({ cmd: 'set_lock', all, games });
  const allBox = el('input', { type: 'checkbox', checked: L.all });
  allBox.addEventListener('change', () => safe(() => send(allBox.checked, L.games)));
  const games = el('div', { className: 'lock-games' }, ...state.games.filter(Boolean).map((g) => {
    const c = el('input', { type: 'checkbox', checked: L.games.includes(g.id), disabled: L.all });
    c.addEventListener('change', () => safe(() => send(L.all, c.checked ? [...L.games, g.id] : L.games.filter((x) => x !== g.id))));
    return el('label', {}, c, gameName(g));
  }));
  const a = pinInput('lock.newPin'), b = pinInput('lock.repeat');
  const change = el('div', { className: 'lock-box', hidden: true }, a, b, el('div', { className: 'row' }, button('lock.savePin', () => newPin(a, b), 'primary')));
  box.replaceChildren(
    el('label', { className: 'check' }, el('span', { textContent: t('lock.all') }), allBox),
    el('p', { className: 'hint', textContent: t('lock.gamesHint') }), games,
    el('div', { className: 'row' },
      button('lock.relock', () => ble.command({ cmd: 'relock' }), 'primary'),
      button('lock.changePin', () => { change.hidden = !change.hidden; }),
      button('lock.removePin', async () => { if (confirm(t('lock.removeConfirm'))) await ble.command({ cmd: 'set_pin', pin: '' }); })),
    change,
    el('p', { className: 'hint', textContent: t('lock.forgot') }));
}

// ------------------------------------------------------------ Sky Pilot

// The game runs here as long as the ball is in "flight" (also started there)
let flight = null;
function syncFlight() {
  const on = state.current === 'flight';
  if (on && !flight) {
    let lastFx = 0;
    flight = new FlightGame({
      fx: (name) => {
        // Small explosions may be skipped: never queue up Bluetooth commands
        if (!ble.connected || (name === 'kill' && performance.now() - lastFx < 120)) return;
        lastFx = performance.now();
        ble.command({ cmd: 'fx', name }).catch((e) => console.warn('fx:', e));
      },
      board: hasFlightScores() ? webBoard('flight') : null,
      onExit: () => {
        closeFlight();
        if (ble.connected) safe(() => ble.command({ cmd: 'stop_game' }));
      },
    });
  } else if (!on) closeFlight();
  syncRunner();
}
function closeFlight() {
  flight?.close();
  flight = null;
}

// ------------------------------------------------------------ Trainer Run

// Same as Sky Pilot: the game runs here while the ball is in "runner"
let runner = null;
function syncRunner() {
  const on = state.current === 'runner';
  if (on && !runner) {
    runner = new RunnerGame({
      fx: (name) => { if (ble.connected) ble.command({ cmd: 'fx', name }).catch((e) => console.warn('fx:', e)); },
      board: webBoard('runner'),
      onExit: () => {
        closeRunner();
        if (ble.connected) safe(() => ble.command({ cmd: 'stop_game' }));
      },
    });
  } else if (!on) closeRunner();
}
function closeRunner() {
  runner?.close();
  runner = null;
}

// Leaderboard of a game that runs on the website (top 10 per level, on the ball)
function webBoard(game) {
  return {
    list: (level) => state.scores.filter((s) => s?.game === game && s.level === level).sort((a, b) => a.rank - b.rank),
    names: () => state.players.filter((p) => p?.active && p.name).map((p) => p.name),
    save: async (r) => {
      const res = ble._waitFor((m) => (m.t === 'result' && m.game === game ? true : undefined), 8000);
      try { await ble.command({ cmd: 'add_score', game, ...r }); } catch (e) { res.catch(() => {}); throw e; }
      return (await res).rank;
    },
  };
}

// ------------------------------------------------------------ Who comes out?

// The ball calls a random Pokémon of the chosen list when it is thrown or
// rolled (up to 100 out at once). Names it cannot say yet are recorded while
// the game already runs.
const WHO = 'who_comes_out';
const WHO_MAX_OUT = 100;
let whoUid = 0;
let whoPhoto = null;
const who = { run: null, list: null, out: [], selectedUid: null, msg: '' };   // out: [{ uid, slug }], run: { abort, done, total, pct }
const whoName = (slug) => who.list?.find((p) => p.slug === slug)?.name || slug;
const canSelectWho = () => !!state.info && cmpVersion(state.info.fw, '0.7.66') >= 0;

function clearWhoOut() {
  who.out = [];
  who.selectedUid = null;
  const grid = $('#who-grid');
  if (grid) grid.replaceChildren();
  whoPhoto?.clear();
}

function selectWhoCard(uid) {
  who.selectedUid = who.selectedUid === uid ? null : uid;
  const item = who.selectedUid != null ? who.out.find((x) => x.uid === who.selectedUid) : null;
  renderWho();
  if (ble.connected && state.current === WHO && canSelectWho()) {
    safe(() => ble.command({ cmd: 'who_select', name: item ? item.slug : '' }));
  }
}

function evictWhoCard(uid) {
  whoPhoto?.evict(uid);
  const card = $(`#who-grid .who-card[data-uid="${uid}"]`);
  if (!card) return;
  card.classList.remove('out', 'latest', 'selected');
  card.classList.add('back');
  let gone = false;
  const finish = () => {
    if (gone) return;
    gone = true;
    card.remove();
    updateWhoStageLayout();
  };
  const img = card.querySelector('img');
  if (img) img.addEventListener('animationend', finish, { once: true });
  setTimeout(finish, 800);
}

function updateWhoStageLayout() {
  const n = who.out.length;
  const stage = $('#who-stage');
  if (stage) stage.dataset.count = n === 0 ? '0' : n === 1 ? '1' : n <= 4 ? 'few' : n <= 16 ? 'many' : 'crowd';
}

const pickWho = () => openPicker({ onStart: () => safe(startWho), onClose: renderGames });

async function startWho() {
  if (!state.sd || !canSaveAnswers()) throw new Error(t('who.noSd'));
  unlockWhoAudio();
  const before = who.run;
  before?.abort.abort();
  const run = who.run = { abort: new AbortController(), done: 0, total: 0, pct: null };
  who.msg = '';
  clearWhoOut();
  renderWho();
  try {
    await before?.ended;
    if (run.abort.signal.aborted) return;
    run.ended = recordWho(run);
    await run.ended;
  } catch (e) {
    if (run.abort.signal.aborted) return;
    who.msg = t('pokedex.error', { msg: tErr(e.message || String(e)) });
    throw e;
  } finally {
    if (who.run === run) who.run = null;
    renderWho();
    renderView();
  }
}

async function recordWho(run) {
  // Always the English voice, also on the Dutch website: it says the names right
  const lang = 'en', signal = run.abort.signal;
  who.list = await pokemonList();
  const saved = await pokedex.savedNames(lang);
  const want = [...chosenPokemon()];
  const ready = want.filter((s) => saved.has(s));
  // Random order: after a few names the ball already has a nice mix
  const missing = want.filter((s) => !saved.has(s)).map((s) => [Math.random(), s]).sort((a, b) => a[0] - b[0]).map(([, s]) => s);
  if (signal.aborted) return;
  await pokedex.sendNameList(ready, lang);
  if (signal.aborted) return;
  await ble.command({ cmd: 'start_game', game: WHO });
  run.started = true;
  run.total = missing.length;
  renderWho();
  if (!missing.length) return;
  let sent = ready.length;
  const failed = await pokedex.saveNames(missing, lang, async (slug) => {
    ready.push(slug);
    run.done++;
    run.pct = null;
    renderWho();
    // The ball gets the longer list after 1, 3 and 6 names, then every 10
    if ([1, 3, 6].includes(run.done) || run.done % 10 === 0) { await pokedex.sendNameList(ready, lang); sent = ready.length; }
  }, signal, (pct) => { run.pct = pct < 100 ? pct : null; renderWho(); });
  if (signal.aborted) return;
  if (sent !== ready.length) await pokedex.sendNameList(ready, lang);
  if (failed.length) who.msg = t('who.failed', { list: failed.map(whoName).join(', ') });
}

function whoMessage(m) {
  if (m.game !== WHO) {
    if (m.msg === 'started' || m.msg === 'stopped') {
      stopWhoCry();
      clearWhoOut();
      whoPhoto?.close();
      if (who.run?.started) who.run.abort.abort();
    }
    renderWho();
    return;
  }
  if (m.msg === 'call') {
    who.msg = '';
    loadPokemonHeights();
    who.out.push({ uid: ++whoUid, slug: m.name });
    while (who.out.length > WHO_MAX_OUT) {
      const oldest = who.out.shift();
      if (oldest.uid === who.selectedUid) who.selectedUid = null;
      evictWhoCard(oldest.uid);
    }
    whoPhoto?.onCall(m.name);
    const hit = who.list?.find((p) => p.slug === m.name);
    if (hit) playWhoCry(hit.id, hit.slug);
    else pokemonList().then((l) => {
      who.list = l;
      const found = l.find((p) => p.slug === m.name);
      playWhoCry(found?.id || 0, m.name, 250);
      renderWho();
      renderNowPlaying();
    }).catch(() => playWhoCry(0, m.name, 250));
  } else if (m.msg === 'recall') {
    who.msg = '';
    if (who.out.length > 0) {
      let idx = -1;
      if (who.selectedUid != null) {
        idx = who.out.findIndex((x) => x.uid === who.selectedUid);
        who.selectedUid = null;
      }
      if (idx < 0 && m.name) {
        for (let i = who.out.length - 1; i >= 0; i--) {
          if (who.out[i].slug === m.name) { idx = i; break; }
        }
      }
      if (idx < 0) idx = who.out.length - 1;
      const [removed] = who.out.splice(idx, 1);
      evictWhoCard(removed.uid);
    }
  } else if (m.msg === 'allout') {
    who.msg = t('st.allout');
    whoPhoto?.onAllOut();
  } else if (m.msg === 'started') {
    who.msg = '';
    clearWhoOut();
  }
  if (m.msg === 'call' && !who.list) pokemonList().then((l) => { who.list = l; renderWho(); renderNowPlaying(); }).catch(() => {});
  renderWho();
}

function renderWho() {
  const grid = $('#who-grid');
  const latestUid = who.out.length ? who.out[who.out.length - 1].uid : null;
  const hasSelected = who.selectedUid != null && who.out.some((x) => x.uid === who.selectedUid);
  if (!hasSelected) who.selectedUid = null;
  for (const item of who.out) {
    let card = grid.querySelector(`.who-card[data-uid="${item.uid}"]`);
    const p = who.list?.find((x) => x.slug === item.slug);
    if (!card) {
      card = document.createElement('button');
      card.type = 'button';
      card.className = 'who-card out';
      card.dataset.uid = String(item.uid);
      card.addEventListener('click', () => selectWhoCard(item.uid));
      const pic = document.createElement('div');
      pic.className = 'who-pic';
      if (p) pic.appendChild(pokemonPic(p.id, p.name));
      const label = document.createElement('div');
      label.className = 'who-card-name';
      label.textContent = p ? p.name : whoName(item.slug);
      card.append(pic, label);
      grid.appendChild(card);
    } else if (p && !card.querySelector('img')) {
      card.querySelector('.who-pic').replaceChildren(pokemonPic(p.id, p.name));
      card.querySelector('.who-card-name').textContent = p.name;
    }
    const sel = item.uid === who.selectedUid;
    card.classList.toggle('selected', sel);
    card.classList.toggle('latest', !who.selectedUid && item.uid === latestUid);
    card.setAttribute('aria-pressed', String(sel));
  }
  updateWhoStageLayout();
  const pill = $('#who-out-count');
  pill.hidden = who.out.length === 0;
  if (who.out.length > 0) pill.textContent = t('who.outCount', { n: who.out.length, max: WHO_MAX_OUT });
  const recallBtn = $('#btn-who-recall');
  const nextOut = who.selectedUid != null
    ? who.out.find((x) => x.uid === who.selectedUid)
    : (who.out.length ? who.out[who.out.length - 1] : null);
  recallBtn.disabled = state.current !== WHO || !nextOut;
  recallBtn.textContent = nextOut ? t('who.recallName', { name: whoName(nextOut.slug) }) : t('who.recall');
  const r = who.run;
  $('#btn-who-stop').hidden = !r;
  $('#who-status').textContent = r && r.pct != null ? t('pokedex.s.loadingVoice', { pct: Math.round(r.pct) })
    : r?.total ? t('who.recording', { n: r.done, total: r.total })
    : r ? t('who.preparing') : who.msg || t('who.hint');
  $('#who-progress').hidden = !r?.total;
  if (r?.total) $('#who-progress').value = (100 * r.done) / r.total;
  syncWhoSoundBtn();
  whoPhoto?.render();
}
function syncWhoSoundBtn() {
  const b = $('#btn-who-sound');
  if (!b) return;
  const on = whoSoundOn();
  b.textContent = on ? '🔊' : '🔇';
  b.setAttribute('aria-pressed', String(on));
  b.title = t('who.soundToggle');
}
onWhoSoundChange(syncWhoSoundBtn);
syncWhoSoundBtn();
$('#btn-who-sound').addEventListener('click', () => {
  unlockWhoAudio();
  setWhoSound(!whoSoundOn());
});
whoPhoto = createWhoPhoto({
  getState: () => ({ out: who.out, selectedUid: who.selectedUid, list: who.list, connected: ble.connected && state.current === WHO, msg: who.msg }),
  onSelect: selectWhoCard,
  onRecall: () => safe(() => ble.command({ cmd: 'button' })),
  maxOut: WHO_MAX_OUT,
});
$('#btn-who-recall').addEventListener('click', () => { unlockWhoAudio(); safe(() => ble.command({ cmd: 'button' })); });
$('#btn-who-photo').addEventListener('click', () => {
  unlockWhoAudio();
  if (!who.list) pokemonList().then((l) => { who.list = l; renderWho(); }).catch(() => {});
  whoPhoto.enter();
});
$('#btn-who-pick').addEventListener('click', () => { unlockWhoAudio(); safe(pickWho); });
$('#btn-who-stop').addEventListener('click', () => who.run?.abort.abort());

// ------------------------------------------------------------ leaderboard

const tabLabel = (n) => (n === 0 ? t('scores.noNames') : n === 1 ? t('scores.onePlayer')
  : t('scores.players', { n: n >= 8 && (state.info?.maxPlayers ?? 8) > 8 ? '8+' : n }));
const scoreGameName = (id) => gameName(state.games.find((g) => g?.id === id) || { id, name: { shake_it: 'Shake It!', jump_challenge: 'Jump Challenge', ball_says: 'Ball Says', flight: 'Sky Pilot', runner: 'Trainer Run' }[id] || 'Pass To...' });
const hasFlightScores = () => !!state.info && cmpVersion(state.info.fw, '0.7.16') >= 0;
const hasAlarm = () => !!state.info && cmpVersion(state.info.fw, '0.7.42') >= 0;
const hasRunner = () => !!state.info && cmpVersion(state.info.fw, '0.7.28') >= 0;
const hasJumpScores = () => !!state.info && cmpVersion(state.info.fw, '0.7.53') >= 0;
const hasSaysScores = () => !!state.info && cmpVersion(state.info.fw, '0.7.54') >= 0;
const JUMP_TIMES = [10, 30, 60];
const jumpSecs = () => (JUMP_TIMES.includes(state.jumpTab) ? state.jumpTab : 30);
// Games that run on the website: a top 10 per level
const isWebGame = (g) => g === 'flight' || g === 'runner';
const webLevel = () => (['easy', 'normal', 'hard'].includes(state.flightTab) ? state.flightTab : 'easy');
const hasShakeScores = () => !!state.info && cmpVersion(state.info.fw, '0.7.12') >= 0;
// Shake It!: tenths of a second
const fmtScore = (game, score) => (game === 'shake_it'
  ? `${(score / 10).toLocaleString(getLang(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s` : score.toLocaleString(getLang()));

function scoreButtons(box, items, active, label, pick) {
  $(box).replaceChildren(...items.map((x) => {
    const b = document.createElement('button');
    b.textContent = label(x);
    b.classList.toggle('active', x === active);
    b.setAttribute('aria-pressed', String(x === active));
    b.addEventListener('click', () => { pick(x); renderScores(); });
    return b;
  }));
}

// ------------------------------------------------------------ top menu (pages)

// Games / Players / Leaderboard. The music player and the Pokédex only show
// on the Games page while they run (the music player also during an upload).
const VIEW_KEY = 'pokeball-view';
let view = 'games';
try { view = localStorage.getItem(VIEW_KEY) || 'games'; } catch { /* private mode */ }

function renderView() {
  const scoresOk = !state.info || hasEndless();
  if (view === 'scores' && !scoresOk) view = 'games';
  if (view === 'alarm' && state.info && !hasAlarm()) view = 'games';
  for (const b of document.querySelectorAll('#view-tabs button')) {
    if (b.dataset.view === 'scores') b.hidden = !scoresOk;
    if (b.dataset.view === 'alarm') b.hidden = !hasAlarm();
    b.classList.toggle('active', b.dataset.view === view);
    b.setAttribute('aria-selected', String(b.dataset.view === view));
  }
  const extra = {
    'sec-music': state.current === 'music' || state.uploading,
    'sec-pokedex': state.current === 'pokedex',
    'sec-who': state.current === WHO || !!who.run,
  };
  for (const sec of document.querySelectorAll('main > section[data-view]')) {
    sec.hidden = sec.dataset.view !== view || extra[sec.id] === false;
  }
}
for (const b of document.querySelectorAll('#view-tabs button')) {
  b.addEventListener('click', () => {
    view = b.dataset.view;
    try { localStorage.setItem(VIEW_KEY, view); } catch { /* private mode */ }
    renderView();
    window.scrollTo({ top: 0 });
  });
}

function renderScores() {
  renderView();
  if (state.info) {
    $('#score-games').hidden = !hasShakeScores();
    if (!hasShakeScores() || (state.scoreGame === 'jump_challenge' && !hasJumpScores()) || (state.scoreGame === 'ball_says' && !hasSaysScores())) state.scoreGame = 'pass_to';
  }
  const game = state.scoreGame;
  scoreButtons('#score-games', ['pass_to', 'shake_it', ...(hasJumpScores() ? ['jump_challenge'] : []), ...(hasSaysScores() ? ['ball_says'] : []), ...(hasFlightScores() ? ['flight'] : []), ...(hasRunner() ? ['runner'] : [])], game, scoreGameName, (g) => { state.scoreGame = g; });
  $('#scores-hint').textContent = t({ shake_it: 'scores.hintShake', jump_challenge: 'scores.hintJump', ball_says: 'scores.hintSays', flight: 'scores.hintFlight', runner: 'scores.hintRunner' }[game] || 'scores.hint');

  let rows = state.scores.filter((s) => s && (s.game || 'pass_to') === game);
  const isNew = (s) => {
    const r = state.lastResult;
    return !!r && (r.game || 'pass_to') === game && r.rank === s.rank
      && (game === 'shake_it' || game === 'ball_says' || (game === 'jump_challenge' ? r.secs === s.secs
        : isWebGame(game) ? r.level === s.level : r.players === s.players));
  };
  // Pass To...: per number of players. Jump Challenge: per preset. Sky Pilot / Trainer Run: per level
  $('#score-tabs').hidden = game === 'shake_it' || game === 'ball_says';
  if (game === 'jump_challenge') {
    const tab = jumpSecs();
    scoreButtons('#score-tabs', JUMP_TIMES, tab, (s) => `${s} s`, (s) => { state.jumpTab = s; });
    rows = rows.filter((s) => s.secs === tab);
  }
  if (isWebGame(game)) {
    const levels = ['easy', 'normal', 'hard'];
    const tab = webLevel();
    scoreButtons('#score-tabs', levels, tab, (l) => t('fl.' + l), (l) => { state.flightTab = l; });
    rows = rows.filter((s) => s.level === tab);
  }
  if (game === 'pass_to') {
    const rawPlaying = state.players.filter((p) => p?.active).length;
    const playing = Math.min(rawPlaying, 8);
    const fallback = rawPlaying === 1 ? 2 : playing;
    const counts = [...new Set([...rows.map((s) => s.players), ...(rawPlaying === 1 ? [] : [playing])])].sort((a, b) => a - b);
    if (!counts.length) counts.push(2);
    let tab = state.scoreTab ?? fallback;
    if (!counts.includes(tab)) tab = counts.includes(fallback) ? fallback : counts[0];
    state.shownScoreTab = tab;
    scoreButtons('#score-tabs', counts, tab, tabLabel, (n) => { state.scoreTab = n; });
    rows = rows.filter((s) => s.players === tab);
  }
  rows.sort((a, b) => a.rank - b.rank);

  $('#scores').replaceChildren(...rows.map((s) => {
    const li = document.createElement('li');
    li.classList.toggle('new', isNew(s));
    const cell = (cls, text) => {
      const e = document.createElement('span');
      e.className = cls;
      e.textContent = text;
      li.appendChild(e);
    };
    cell('s-rank', ['🥇', '🥈', '🥉'][s.rank] || `${s.rank + 1}`);
    cell('s-score', fmtScore(game, s.score));
    cell('s-names', isWebGame(game) ? `${s.names || '?'} · ${t(game === 'runner' ? 'tr.caughtN' : 'fl.wave', { n: s.wave })}` : s.names || (game === 'shake_it' || game === 'jump_challenge' || game === 'ball_says' ? t('scores.noNames') : ''));
    cell('s-date', s.time ? new Date(s.time * 1000).toLocaleDateString(getLang(), { day: 'numeric', month: 'short', year: 'numeric' }) : '');
    return li;
  }));
  $('#scores-empty').textContent = rows.length ? '' : t({ shake_it: 'scores.emptyShake', jump_challenge: 'scores.emptyJump', ball_says: 'scores.emptySays', flight: 'scores.emptyFlight', runner: 'scores.emptyRunner' }[game] || 'scores.empty');
  $('#btn-scores-clear').hidden = !rows.length;
}

function showResult(m) {
  state.lastResult = m;
  state.scoreGame = m.game || 'pass_to';
  if (isWebGame(m.game)) {      // the game shows it itself
    state.flightTab = m.level;
    renderScores();
    return;
  }
  if (state.scoreGame === 'pass_to') state.scoreTab = m.players;
  if (state.scoreGame === 'jump_challenge') state.jumpTab = m.secs;
  renderScores();
  if (state.scoreGame === 'shake_it') {
    const text = (m.names ? m.names + ': ' : '') + fmtScore('shake_it', m.score);
    toast(m.rank === 0 ? t('scores.recordShake', { text }) : m.rank > 0 ? t('scores.rankedShake', { text, rank: m.rank + 1 }) : text, 5000);
  } else if (state.scoreGame === 'jump_challenge') {
    const text = (m.names ? m.names + ': ' : '') + t(m.score === 1 ? 'scores.oneJump' : 'scores.jumps', { n: m.score });
    toast(m.rank === 0 ? t('scores.recordJump', { text }) : m.rank > 0 ? t('scores.rankedJump', { text, rank: m.rank + 1 }) : text, 5000);
  } else if (state.scoreGame === 'ball_says') {
    const text = (m.names ? m.names + ': ' : '') + t('scores.streak', { n: m.score });
    toast(m.rank === 0 ? t('scores.recordSays', { text }) : m.rank > 0 ? t('scores.rankedSays', { text, rank: m.rank + 1 }) : text, 5000);
  } else {
    toast(m.rank === 0 ? t('scores.record', { n: m.score })
      : m.rank > 0 ? t('scores.ranked', { n: m.score, rank: m.rank + 1 })
        : t('scores.result', { n: m.score }), 5000);
  }
}

$('#btn-scores-clear').addEventListener('click', () => safe(async () => {
  const game = state.scoreGame;
  if (isWebGame(game)) {
    const level = webLevel();
    if (!confirm(t('scores.clearConfirm', { list: `${scoreGameName(game)}: ${t('fl.' + level)}` }))) return;
    state.lastResult = null;
    await ble.command({ cmd: 'clear_scores', game, level });
    return;
  }
  if (game === 'jump_challenge') {
    const secs = jumpSecs();
    if (!confirm(t('scores.clearConfirm', { list: `${scoreGameName(game)}: ${secs} s` }))) return;
    state.lastResult = null;
    await ble.command({ cmd: 'clear_scores', game, secs });
    return;
  }
  if (game === 'ball_says') {
    if (!confirm(t('scores.clearConfirm', { list: scoreGameName(game) }))) return;
    state.lastResult = null;
    await ble.command({ cmd: 'clear_scores', game });
    return;
  }
  const shake = game === 'shake_it';
  const list = shake ? scoreGameName('shake_it') : tabLabel(state.shownScoreTab);
  const players = state.shownScoreTab;
  if (!confirm(t('scores.clearConfirm', { list }))) return;
  state.lastResult = null;
  await ble.command(shake ? { cmd: 'clear_scores', game: 'shake_it' } : { cmd: 'clear_scores', players });
}));

// ------------------------------------------------------------ players

// Choosing who plays needs firmware 0.7.8 on the ball
const canChoosePlayers = () => !!state.info && cmpVersion(state.info.fw, '0.7.8') >= 0;

function renderPlayersBar() {
  const n = state.players.filter((p) => p?.active).length;
  $('#players-bar').hidden = !canChoosePlayers() || !state.players.length;
  $('#players-count').textContent = n === 0 ? t('players.countNone')
    : t('players.count', { n, total: state.players.length });
  document.querySelectorAll('#players .player').forEach((li, i) => {
    const on = !canChoosePlayers() || !!state.players[i]?.active;
    li.classList.toggle('benched', !on);
    li.querySelector('.p-active').checked = on;
  });
  renderScores();   // the list for this number of players
  renderGames();    // Pass To... disables with 1 active player
}

// Saved on the ball at once (the other player changes wait for "Save to ball").
// Not saved players are unknown there: theirs is sent after saving.
// Chunked to stay well under the 512-byte BLE command limit (firmware 0.7.64+).
const canChunkPlayers = () => !!state.info && cmpVersion(state.info.fw, '0.7.64') >= 0;

async function sendActive(ids = state.players.filter((p) => p.active).map((p) => p.id)) {
  if (!canChoosePlayers()) return;
  const CHUNK = 24;
  if (!canChunkPlayers() || ids.length <= CHUNK) {
    await ble.command({ cmd: 'set_active', ids });
    return;
  }
  for (let i = 0; i < ids.length; i += CHUNK) {
    const cmd = { cmd: 'set_active', ids: ids.slice(i, i + CHUNK) };
    if (i > 0) cmd.append = true;
    if (i + CHUNK < ids.length) cmd.more = true;
    await ble.command(cmd);
  }
}

async function sendPlayersList(players) {
  const CHUNK = 5;
  if (!canChunkPlayers() || players.length <= CHUNK) {
    await ble.command({ cmd: 'set_players', players });
    return;
  }
  for (let i = 0; i < players.length; i += CHUNK) {
    const cmd = { cmd: 'set_players', players: players.slice(i, i + CHUNK) };
    if (i > 0) cmd.append = true;
    if (i + CHUNK < players.length) cmd.more = true;
    await ble.command(cmd);
  }
}

function setPlaying(change) {
  return safe(async () => {
    const before = state.players.map((p) => [p, p.active]);
    change();
    state.scoreTab = null;
    renderPlayersBar();
    try { await sendActive(); } catch (e) {
      for (const [p, was] of before) p.active = was;
      renderPlayersBar();
      throw e;
    }
  });
}
$('#btn-players-all').addEventListener('click', () => setPlaying(() => state.players.forEach((p) => { p.active = true; })));
$('#btn-players-none').addEventListener('click', () => setPlaying(() => state.players.forEach((p) => { p.active = false; })));

function renderPlayers() {
  const ul = $('#players');
  ul.innerHTML = '';
  state.players.forEach((p, idx) => {
    const li = $('#tpl-player').content.firstElementChild.cloneNode(true);
    applyStatic(li);
    const color = li.querySelector('.p-color');
    const name = li.querySelector('.p-name');
    const rec = li.querySelector('.p-rec');
    const badge = li.querySelector('.p-badge');
    const active = li.querySelector('.p-active');
    active.hidden = !canChoosePlayers();
    active.addEventListener('change', () => setPlaying(() => { p.active = active.checked; }));
    color.value = p.color;
    name.value = p.name;
    badge.textContent = t(p.pcm ? 'player.badgeNew' : p.clip ? 'player.badgeOk' : 'player.badgeNone');
    badge.classList.toggle('pending', !!p.pcm);

    color.addEventListener('input', () => { p.color = color.value; markDirty(); });
    name.addEventListener('input', () => { p.name = name.value; markDirty(); });
    li.querySelector('.p-del').addEventListener('click', () => {
      state.players.splice(idx, 1); markDirty(); renderPlayers();
    });
    li.querySelector('.p-play').addEventListener('click', () => safe(async () => {
      if (p.pcm) { playPcm(p.pcm); return; }         // not uploaded yet: preview here
      await ble.command({ cmd: 'announce', index: idx });
    }));

    // Hold to record (mouse + touch)
    let recorder = null;
    const startRec = (ev) => {
      ev.preventDefault();
      if (recorder) return;
      recorder = new VoiceRecorder();
      rec.classList.add('recording');
      rec.textContent = t('player.recording');
      recorder.start().catch((e) => { toast(t('player.mic', { msg: e.message })); recorder = null; rec.classList.remove('recording'); rec.textContent = t('player.rec'); });
    };
    const stopRec = () => safe(async () => {
      if (!recorder) return;
      const r = recorder;
      recorder = null;
      rec.classList.remove('recording');
      rec.textContent = t('player.rec');
      const pcm = await r.stop();
      if (pcm.length < 1600) { toast(t('player.tooShort')); return; }
      p.pcm = pcm;
      markDirty();
      playPcm(pcm);
      renderPlayers();
    });
    rec.addEventListener('pointerdown', startRec);
    rec.addEventListener('pointerup', stopRec);
    rec.addEventListener('pointerleave', stopRec);
    rec.addEventListener('pointercancel', stopRec);
    rec.addEventListener('contextmenu', (e) => e.preventDefault());

    ul.appendChild(li);
  });
  renderPlayersBar();
}

function markDirty() {
  state.playersDirty = true;
  renderSaveBtn();
}

function renderSaveBtn() {
  $('#btn-save-players').textContent = t(state.playersDirty ? 'players.saveDirty' : 'players.save');
}

$('#btn-add-player').addEventListener('click', () => {
  const max = state.info?.maxPlayers ?? 8;
  if (state.players.length >= max) { toast(t('players.max', { max })); return; }
  state.players.push({ id: newId(), name: '', color: DEFAULT_COLORS[state.players.length % DEFAULT_COLORS.length], clip: false, active: true });
  markDirty();
  renderPlayers();
});

$('#btn-save-players').addEventListener('click', () => safe(async () => {
  const btn = $('#btn-save-players');
  btn.disabled = true;
  try {
    const players = state.players
      .filter((p) => p.name.trim())
      .map((p) => ({ id: p.id, name: p.name.trim(), color: p.color }));
    // Remember the ticks: the ball's answer to set_players has its own list,
    // where new players always play
    const ids = state.players.filter((p) => p.active).map((p) => p.id);
    await sendPlayersList(players);
    if (canChoosePlayers()) await sendActive(ids);
    for (const p of state.players) {
      if (!p.pcm || !p.name.trim()) continue;
      btn.textContent = t('players.uploading', { name: p.name });
      const bytes = new Uint8Array(p.pcm.buffer, p.pcm.byteOffset, p.pcm.byteLength);
      await ble.transfer('file', bytes, { path: `names/${p.id}.pcm` });
      delete p.pcm;
      p.clip = true;
    }
    state.players = state.players.filter((p) => p.name.trim()).map((p) => ({ ...p, name: p.name.trim() }));
    state.playersDirty = false;
    renderPlayers();
    renderSaveBtn();
    toast(t('players.saved'));
  } finally {
    btn.disabled = false;
    if (state.playersDirty) renderSaveBtn();
  }
}));

// ------------------------------------------------------------ settings

let volTimer;
$('#volume').addEventListener('input', (e) => {
  $('#volume-val').textContent = e.target.value;
  $('#sum-sound').textContent = `${e.target.value}%`;
  clearTimeout(volTimer);
  volTimer = setTimeout(() => safe(() => ble.command({ cmd: 'set_volume', volume: parseInt(e.target.value, 10) })), 250);
});
$('#btn-test').addEventListener('click', () => safe(() => ble.command({ cmd: 'test' })));
// The ball yawns, sleeps and drops the connection; its button wakes it again
$('#btn-sleep').addEventListener('click', () => safe(async () => {
  if (!confirm(t('settings.sleepConfirm'))) return;
  await ble.command({ cmd: 'sleep' });
}));
// The ball measures its sensor offsets while lying still (2 s) and keeps them
$('#btn-calibrate').addEventListener('click', () => safe(async () => {
  if (!confirm(t('settings.calibrateConfirm'))) return;
  await ble.command({ cmd: 'calibrate' });
  toast(t('calib.busy'), 3000);
}));

// Records the motion sensor to the SD card, to tune the detection with (?debug)
$('#btn-motion-log').hidden = !DEBUG;
$('#btn-motion-log').addEventListener('click', () => safe(() => ble.command({ cmd: 'motion_log', on: !state.motionLog })));

// ------------------------------------------------------------ firmware

async function loadManifest() {
  try {
    const r = await fetch('firmware/manifest.json', { cache: 'no-store' });
    if (r.ok) state.manifest = await r.json();
  } catch { /* offline or not published */ }
}

function checkFirmware() {
  const m = state.manifest;
  const btn = $('#btn-update');
  if (!state.info) return;
  if (!m || !m.version) {
    $('#fw-text').textContent = t('fw.none', { fw: state.info.fw });
    $('#sum-device').textContent = state.info.fw;
    btn.disabled = true;
    return;
  }
  const newer = cmpVersion(m.version, state.info.fw) > 0;
  $('#btn-menu').classList.toggle('has-update', newer);
  $('#sum-device').textContent = newer ? t('fw.badge') : state.info.fw;
  $('#sum-device').classList.toggle('alert', newer);
  $('#fw-text').textContent = newer
    ? t('fw.available', { from: state.info.fw, to: m.version, notes: m.notes ? ' — ' + m.notes : '' })
    : t('fw.upToDate', { fw: state.info.fw });
  btn.disabled = !newer;
  btn.textContent = newer ? t('fw.updateTo', { v: m.version }) : t('fw.update');
}

let flashing = false;
async function flash(bytes, label) {
  if (!confirm(t('fw.confirm', { label }))) return;
  flashing = true;
  const bar = $('#fw-progress');
  bar.hidden = false;
  bar.value = 0;
  const t0 = performance.now();
  try {
    await ble.transfer('ota', bytes, {
      onProgress: (sent, total) => {
        bar.value = (sent / total) * 100;
        const kbps = sent / 1024 / ((performance.now() - t0) / 1000);
        $('#fw-text').textContent = t('fw.uploading', { pct: Math.round((sent / total) * 100) }) + transferDebug(kbps * 1024);
      },
    });
    $('#fw-text').textContent = t('fw.done');
  } finally {
    bar.hidden = true;
    flashing = false;
  }
}

$('#btn-update').addEventListener('click', () => safe(async () => {
  const m = state.manifest;
  const r = await fetch('firmware/' + (m.file || 'pokeball.bin'), { cache: 'no-store' });
  if (!r.ok) throw new Error(t('fw.downloadFail'));
  await flash(new Uint8Array(await r.arrayBuffer()), m.version);
}));

$('#fw-file').addEventListener('change', (e) => safe(async () => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) await flash(new Uint8Array(await f.arrayBuffer()), f.name);
}));

// ------------------------------------------------------------ music

const MAX_MUSIC_MB = 100;

// "Baby_Shark-01.mp3" -> "Baby Shark-01"
function songTitle(name) {
  return String(name || '').replace(/\.mp3$/i, '').replace(/_/g, ' ');
}

// The ball only accepts A-Z a-z 0-9 _ - ( ) . in names (max 63 chars).
function musicFileName(name) {
  let base = name.replace(/\.mp3$/i, '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')     // é -> e
    .replace(/[^A-Za-z0-9_()-]+/g, '_')
    .replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  if (!base) base = 'song';
  return base.slice(0, 55) + '.mp3';
}

function fmtTime(s) {
  s = Math.max(0, Math.round(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function renderTracks() {
  renderView();   // the music player shows/hides with the music and uploads
  const list = $('#tracks');
  const info = $('#music-info');
  const playing = state.current === 'music';
  // Pause/resume needs firmware 0.7.21; older: the button plays/stops
  $('#btn-music-play').textContent = t(!playing ? 'music.play' : !canPause() ? 'music.stop' : state.paused ? 'music.resume' : 'music.pause');
  $('#btn-prev').disabled = $('#btn-next').disabled = !playing;
  const canUpload = state.sd && !state.uploading;
  $('#music-file').disabled = !canUpload;
  $('#music-file').parentElement.classList.toggle('disabled', !canUpload);

  list.innerHTML = '';
  if (!state.sd) {
    info.textContent = t('music.noSd');
    $('#btn-music-play').disabled = true;
    return;
  }
  $('#btn-music-play').disabled = false;
  const n = state.tracks.filter(Boolean).length;
  const space = state.space ? t('music.space', { free: state.space.freeMB, total: state.space.totalMB }) : '';
  info.textContent = `${n === 1 ? t('music.songsOne') : t('music.songsMany', { n })}${space}. ${t('music.controls')}`;
  if (state.tracks.some((x) => x && 'dance' in x)) info.textContent += ' ' + t('music.danceHint');

  for (const tr of state.tracks) {
    if (!tr) continue;
    const li = document.createElement('li');
    const isPlaying = playing && state.playingTrack === tr.i;
    li.className = 'track' + (isPlaying ? ' playing' : '');
    li.innerHTML = `<button class="t-play" title="${t('music.playThis')}">▶</button>
                    <span class="t-name"></span><span class="t-size"></span>
                    <button class="t-dance" title="${t('music.danceTitle')}">💃</button>
                    <button class="t-del" title="${t('music.deleteTitle')}">🗑</button>`;
    li.querySelector('.t-name').textContent = (isPlaying ? '♪ ' : '') + songTitle(tr.name);
    li.querySelector('.t-size').textContent = `${(tr.size / 1048576).toFixed(1)} MB`;
    const dance = li.querySelector('.t-dance');
    dance.hidden = !('dance' in tr);      // needs firmware 0.7.12
    dance.setAttribute('aria-pressed', String(!!tr.dance));
    dance.addEventListener('click', () => safe(async () => {
      tr.dance = !tr.dance;
      renderTracks();
      renderGames();
      try { await ble.command({ cmd: 'set_dance', name: tr.name, on: tr.dance }); } catch (e) {
        tr.dance = !tr.dance;
        renderTracks();
        renderGames();
        throw e;
      }
    }));
    li.querySelector('.t-play').addEventListener('click', () =>
      safe(() => ble.command({ cmd: 'start_game', game: 'music', options: { track: tr.i } })));
    li.querySelector('.t-del').addEventListener('click', () => {
      if (confirm(t('music.deleteConfirm', { name: songTitle(tr.name) }))) {
        safe(() => ble.command({ cmd: 'delete_music', name: tr.name }));
      }
    });
    list.appendChild(li);
  }
}

const canPause = () => !!state.info && cmpVersion(state.info.fw, '0.7.21') >= 0;
$('#btn-music-play').addEventListener('click', () => safe(() =>
  ble.command(state.current !== 'music' ? { cmd: 'start_game', game: 'music' }
    : canPause() ? { cmd: 'music', action: state.paused ? 'resume' : 'pause' }
    : { cmd: 'stop_game' })));
// Leaves the music player (stops the music); the section then hides
$('#btn-music-exit').addEventListener('click', () => safe(() => ble.command({ cmd: 'stop_game' })));
$('#btn-prev').addEventListener('click', () => safe(() => ble.command({ cmd: 'music', action: 'prev' })));
$('#btn-next').addEventListener('click', () => safe(() => ble.command({ cmd: 'music', action: 'next' })));

let uploadAbort = null;
$('#btn-music-cancel').addEventListener('click', () => uploadAbort?.abort());

$('#music-file').addEventListener('change', (e) => safe(async () => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  const limit = MAX_MUSIC_MB * 1048576;
  const tooBig = files.filter((f) => f.size > limit);
  if (tooBig.length) toast(t('music.tooBig', { mb: MAX_MUSIC_MB, names: tooBig.map((f) => f.name).join(', ') }), 5000);
  const todo = files.filter((f) => f.size <= limit);
  if (!todo.length) return;

  const totalMB = todo.reduce((a, f) => a + f.size, 0) / 1048576;
  if (state.space && totalMB > state.space.freeMB) throw new Error(t('music.noSpace'));

  const text = $('#music-upload-text');
  const bar = $('#music-progress');
  state.uploading = true;
  uploadAbort = new AbortController();
  text.hidden = bar.hidden = false;
  $('#btn-music-cancel').hidden = false;
  renderTracks();
  try {
    for (const [k, f] of todo.entries()) {
      const name = musicFileName(f.name);
      const label = `${todo.length > 1 ? `${k + 1}/${todo.length}: ` : ''}${songTitle(name)}`;
      text.textContent = t('music.reading', { label });
      bar.value = 0;
      const bytes = new Uint8Array(await f.arrayBuffer());
      const t0 = performance.now();
      await ble.transfer('music', bytes, {
        path: name,
        signal: uploadAbort.signal,
        onProgress: (sent, total) => {
          const secs = (performance.now() - t0) / 1000;
          const bps = sent / Math.max(secs, 0.001);
          bar.value = (sent / total) * 100;
          text.textContent = t('music.uploading', { label, pct: Math.round((sent / total) * 100), left: fmtTime((total - sent) / bps) }) +
            transferDebug(bps);
        },
      });
    }
    toast(todo.length > 1 ? t('music.uploadedMany', { n: todo.length }) : t('music.uploadedOne'));
  } finally {
    state.uploading = false;
    uploadAbort = null;
    text.hidden = bar.hidden = true;
    $('#btn-music-cancel').hidden = true;
    renderTracks();
  }
}));

// ------------------------------------------------------------ start

if (!PokeballBLE.supported()) {
  const banner = $('#unsupported');
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  state.banner = ios ? { key: 'unsupported.ios' }
    : !window.isSecureContext ? { key: 'unsupported.insecure', vars: { origin: location.origin } }
    : { key: 'unsupported.generic' };
  banner.hidden = false;
  $('#btn-connect').disabled = true;
}
loadManifest();

// ------------------------------------------------------------ Pokédex

// The Pokédex voice is the only voice (the robot voice is just the automatic
// fallback when the Pokédex voice can't be loaded).
const getVoice = () => 'pokedex';

// Pokédex voice sliders per language: speed, pitch, robot, metallic (tune by ear with
// the test button). Saved as { nl: {...}, en: {...} }.
const FX_KEY = 'pokeball-voice-fx';
const voiceFx = { nl: { ...VOICE_FX_DEFAULTS.nl }, en: { ...VOICE_FX_DEFAULTS.en } };
try {
  const saved = JSON.parse(localStorage.getItem(FX_KEY) || '{}');
  if ('pitch' in saved) Object.assign(voiceFx.nl, saved);   // older single setting = the Dutch one
  else for (const l of ['nl', 'en']) Object.assign(voiceFx[l], saved[l] || {});
  // The Dutch Pokédex preset changed (0.7.37): who had the old one gets the new one
  const old = { pitch: 1.22, speed: 1, robot: 0.5, metallic: 0.7 };
  if (Object.keys(old).every((k) => Math.abs(voiceFx.nl[k] - old[k]) < 1e-6)) voiceFx.nl = { ...VOICE_FX_DEFAULTS.nl };
} catch { /* blocked */ }
let fxLang = getLang();
// Your own slider values ("Custom"), kept apart so trying a preset doesn't lose them
const CUSTOM_KEY = 'pokeball-voice-custom';
const customFx = { nl: { ...voiceFx.nl }, en: { ...voiceFx.en } };
try {
  const saved = JSON.parse(localStorage.getItem(CUSTOM_KEY) || '{}');
  for (const l of ['nl', 'en']) Object.assign(customFx[l], saved[l] || {});
} catch { /* blocked */ }
const customOpen = { nl: !presetOf('nl', voiceFx.nl), en: !presetOf('en', voiceFx.en) };
const saveFx = () => {
  try {
    localStorage.setItem(FX_KEY, JSON.stringify(voiceFx));
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(customFx));
  } catch { /* blocked */ }
};
function renderFx() {
  for (const b of document.querySelectorAll('.fx-lang-btn')) b.classList.toggle('active', b.dataset.lang === fxLang);
  const v = voiceFx[fxLang];
  const active = customOpen[fxLang] ? 'custom' : presetOf(fxLang, v)?.id || 'custom';
  // Preset buttons: the voices whose answers are saved on the ball, + your own
  const box = $('#fx-presets');
  box.replaceChildren(...[...VOICE_PRESETS[fxLang].map((p) => p.id), 'custom'].map((id) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = t('voice.preset.' + id);
    b.classList.toggle('active', id === active);
    b.addEventListener('click', () => {
      if (id === 'custom') {
        customOpen[fxLang] = true;
        voiceFx[fxLang] = { ...customFx[fxLang] };
      } else {
        customOpen[fxLang] = false;
        voiceFx[fxLang] = { ...VOICE_PRESETS[fxLang].find((p) => p.id === id).fx };
      }
      saveFx();
      renderFx();
    });
    return b;
  }));
  $('#fx-sliders').hidden = active !== 'custom';
  for (const k of Object.keys(v)) {
    $('#fx-' + k).value = v[k];
    $('#fx-' + k + '-val').textContent = k === 'pitch' || k === 'speed' ? `×${Number(v[k]).toFixed(2)}` : `${Math.round(v[k] * 100)}%`;
  }
  $('#voice-saved').textContent = t(ballAddsFx() ? 'voice.ballHint' : active === 'custom' ? 'voice.customHint' : 'voice.presetHint');
  $('#voice-hint').textContent = t(ballAddsFx() ? 'voice.hintBall' : 'voice.hint');
  for (const l of ['nl', 'en']) setVoiceFx(l, voiceFx[l]);
}
for (const b of document.querySelectorAll('.fx-lang-btn')) {
  b.addEventListener('click', () => { fxLang = b.dataset.lang; renderFx(); });
}
for (const k of Object.keys(VOICE_FX_DEFAULTS.nl)) {
  $('#fx-' + k).addEventListener('input', (e) => {
    voiceFx[fxLang][k] = Number(e.target.value);
    customFx[fxLang][k] = Number(e.target.value);
    customOpen[fxLang] = true;
    saveFx();
    renderFx();
  });
}
renderFx();
$('#btn-voice-test').addEventListener('click', () => safe(() => pokedex.demo(fxLang)));

// Pokédex answers saved on the ball's SD card (firmware 0.7.30+)
const canSaveAnswers = () => !!state.sd && !!state.info && cmpVersion(state.info.fw, '0.7.30') >= 0;
function ballAddsFx() { return !!state.info && cmpVersion(state.info.fw, '0.7.37') >= 0; }   // declared: renderFx() runs before this line
const pokedex = new Pokedex(ble, getLang, getVoice, canSaveAnswers, ballAddsFx);
// Only saved answers, never the voice model while playing: also while the
// ball is a USB drive (its SD card is with the computer for a moment)
pokedex.savedOnly = () => ballAddsFx() && (canSaveAnswers() || !!state.info?.usbDrive);
const pdx = { status: null, question: null, answer: null, preparing: false };   // shown in #sec-pokedex

function renderPokedex() {
  const running = state.current === 'pokedex';
  $('#btn-pokedex-start').textContent = t(running ? 'pokedex.stop' : 'pokedex.start');
  $('#btn-pokedex-start').disabled = !!(state.info && state.info.mic === false);
  $('#pokedex-hint').textContent = state.info && state.info.mic === false ? t('pokedex.noMic') : t('pokedex.hint');
  const s = pdx.status;
  const statusText = !s ? ''
    // With the transfer mode, so a report tells which way it was sent
    : s.state === 'error' ? t('pokedex.error', { msg: tErr(s.message) + (ble.lastTransferMode ? ` [${ble.lastTransferMode}]` : '') })
    : s.state === 'ready' ? t(pokedex.voicePreloaded ? 'pokedex.ready' : 'pokedex.readyListen')
    : s.state === 'idle' ? '' : t('pokedex.s.' + s.state, { pct: s.pct ?? 0 });
  $('#pokedex-status').textContent = statusText;
  $('#voice-status').textContent = statusText;   // also visible in the ⚙ menu (voice test)
  // The answer the ball says: always. What was heard: only in debug mode
  // (?debug in the address)
  const log = $('#pokedex-log');
  log.innerHTML = '';
  const tm = pdx.timing;
  const timing = tm && `⏱ EN ${tm.en} s · NL ${tm.nl} s · names ${tm.names} s${tm.passes ? ` (${tm.passes.audio} + ${tm.passes.silence} passes)` : ''}`;
  // GPU acceleration: whisper-small on the graphics chip (WebGPU) or
  // whisper-base on the processor
  const li = pokedex.listener;
  const gpu = li && (li.includes('webgpu') ? `🚀 GPU acceleration: on (${li})` : `🐢 GPU acceleration: off (${li})`);
  const lines = DEBUG ? [['t', gpu], ['q', pdx.question], ['t', timing], ['a', pdx.answer]] : [['a', pdx.answer]];
  log.hidden = !lines.some(([, txt]) => txt);
  for (const [cls, txt] of lines) {
    if (!txt) continue;
    const p = document.createElement('p');
    p.className = cls;
    p.textContent = (cls === 'q' ? '🧒 ' : cls === 'a' ? '📕 ' : '') + txt;
    log.appendChild(p);
  }
}

pokedex.addEventListener('status', (e) => { pdx.status = e.detail; renderPokedex(); });
pokedex.addEventListener('question', (e) => {
  const extra = (e.detail.alsoHeard || []).filter((x) => x && x !== e.detail.text);
  pdx.question = (e.detail.text || '…') + (extra.length ? `  (${extra.join(' / ')})` : '');
  pdx.answer = null;
  pdx.timing = e.detail.timing;
  renderPokedex();
});
pokedex.addEventListener('answer', (e) => { pdx.answer = e.detail.text; renderPokedex(); });
// Debug mode: the last recording exactly as the ball sent it, to check the
// microphone (play it, download it as .wav, and its levels)
let recUrl = null;
function wavBlob(pcm, rate) {
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const str = (o, x) => { for (let i = 0; i < x.length; i++) v.setUint8(o + i, x.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  new Int16Array(buf, 44).set(pcm);
  return new Blob([buf], { type: 'audio/wav' });
}
function recStats(pcm, rate) {
  const db = (x) => (x > 0 ? 20 * Math.log10(x / 32768) : -99).toFixed(0);
  let peak = 0, sum = 0, clipped = 0, dc = 0;
  for (const x of pcm) { const a = Math.abs(x); if (a > peak) peak = a; sum += x * x; dc += x; if (a >= 32000) clipped++; }
  // When the sound starts: first 10 ms block louder than -40 dBFS
  const block = rate / 100;
  let start = -1;
  for (let i = 0; i + block <= pcm.length && start < 0; i += block) {
    let e = 0;
    for (let j = i; j < i + block; j++) e += pcm[j] * pcm[j];
    if (Math.sqrt(e / block) > 328) start = i;
  }
  const n = pcm.length || 1;
  return { secs: (pcm.length / rate).toFixed(2), peak: db(peak), rms: db(Math.sqrt(sum / n)), clipped, dc: Math.round(dc / n), startMs: start < 0 ? null : Math.round(start / rate * 1000) };
}
pokedex.addEventListener('recording', (e) => {
  const box = $('#pokedex-rec');
  if (!DEBUG) { box.hidden = true; return; }
  const { pcm, rate, lostPackets, at, gainDb = 0 } = e.detail;
  if (recUrl) URL.revokeObjectURL(recUrl);
  recUrl = URL.createObjectURL(wavBlob(pcm, rate));
  const s = recStats(pcm, rate);
  const name = `pokeball-mic-${at.toISOString().replace(/[:.]/g, '-').slice(0, 19)}.wav`;
  box.innerHTML = '';
  const title = document.createElement('div');
  title.textContent = `🎙 Last recording: ${s.secs} s, ${rate} Hz, made louder by +${gainDb.toFixed(0)} dB`;
  const audio = document.createElement('audio');
  audio.controls = true;
  audio.src = recUrl;
  const link = document.createElement('a');
  link.href = recUrl;
  link.download = name;
  link.textContent = '⬇ Download (.wav)';
  const info = document.createElement('div');
  info.textContent = `After boosting: peak ${s.peak} dBFS · average ${s.rms} dBFS · sound starts after ${s.startMs ?? '–'} ms · DC ${s.dc}`;
  box.append(title, audio, link, info);
  const warns = [];
  if (s.clipped) warns.push(`${s.clipped} clipped samples (too loud)`);
  if (gainDb > 20) warns.push(`very quiet: the microphone peak was ${(-0.9 - gainDb).toFixed(0)} dBFS`);
  if (s.startMs === 0) warns.push('sound from the very first ms: the start may be cut off');
  if (lostPackets) warns.push(`${lostPackets} Bluetooth packets lost`);
  if (warns.length) {
    const w = document.createElement('div');
    w.className = 'warn';
    w.textContent = '⚠ ' + warns.join(' · ');
    box.append(w);
  }
  box.hidden = false;
});
// Voice command from the ball (hold the button while no game runs + say a game)
pokedex.addEventListener('command', (e) => safe(async () => {
  const text = e.detail.text || '';
  const id = matchGame(text, state.games, getLang(), gameName);
  const g = state.games.find((x) => x && x.id === id);
  pdx.question = '🎮 ' + (text || '…');
  pdx.timing = null;
  pdx.answer = g ? gameName(g) : '—';
  renderPokedex();
  if (!g || (g.imu && state.info && !state.info.imu)) {
    await ble.command({ cmd: 'voice_command', ok: false });
    return;
  }
  if (g.id === WHO && chosenPokemon().size) {
    startWho().catch((e) => {
      console.warn('who:', e);
      if (ble.connected && state.current !== WHO) ble.command({ cmd: 'voice_command', ok: false }).catch(() => {});
    });
  } else await ble.command({ cmd: 'start_game', game: g.id });
}));
pokedex.addEventListener('error', (e) => { pdx.status = { state: 'error', message: e.detail.message }; renderPokedex(); });

// ------------------------------------------------------------ Pokémon list (saved answers)
// Every Pokémon has one fixed Pokédex answer. "Update Pokémon list" asks
// PokéAPI for the current list and makes + saves the answers the ball doesn't
// have yet (all of them the first time, later only new Pokémon). Per language
// and voice settings: changing the voice sliders starts a new set.
const dex = { sets: null, count: null, run: null, msg: '', failed: false, loading: false };
// dex.sets: [{ lang, id, stored: Set }] for every voice preset (pokedex.presetCounts())

const presetName = (id) => t('voice.preset.' + id);
function dexStored(set) {
  return dex.species ? dex.species.filter((s) => set.stored.has(s)).length : set.stored.size;
}

const prep = { run: null, stats: null, msg: '' };   // make answers on this computer
// "Make answers on this computer" (below the list): Chrome on a computer,
// while the ball is a USB drive (or always with ?debug)
const prepVisible = () => 'showDirectoryPicker' in window && !!(DEBUG || state.info?.usbDrive || prep.run);

function renderDex() {
  const group = $('#dex-group');
  // In USB drive mode the computer has the SD card: no counting or saving
  // over Bluetooth then, only making answers on the computer
  const ball = canSaveAnswers();
  group.hidden = !ball && !prepVisible();
  $('#dex-ball').hidden = !ball;
  $('#dex-hint').textContent = t(ballAddsFx() ? 'dex.hintBall' : 'dex.hint');
  renderPrep();
  if (group.hidden || !ball) return;
  // The section may already be open (remembered from last time) when the
  // ball connects or its SD card appears: count now
  if (group.open && !dex.run && !dex.loading && !dex.failed && !dex.sets) setTimeout(refreshDex, 0);
  const r = dex.run;
  const box = $('#dex-count');
  box.replaceChildren();
  if (!dex.sets) {
    box.textContent = dex.failed ? '' : t('dex.counting');
  } else {
    // One line per language: "English: Pokédex 57 · Robot 0 · Deep 0 (of 1025)"
    for (const lang of ['en', 'nl']) {
      // (one plain set per language when the ball adds the effects: "English: 57 (of 1025)")
      const parts = dex.sets.filter((x) => x.lang === lang).map((x) => (x.id === 'plain' ? String(dexStored(x)) : `${presetName(x.id)} ${dexStored(x)}`));
      const line = document.createElement('div');
      line.textContent = t('dex.countLine', { lang: t('dex.lang.' + lang), list: parts.join(' · '), of: dex.count ?? '?' });
      box.appendChild(line);
    }
  }
  const all = dex.sets ? dex.sets.reduce((n, x) => n + dexStored(x), 0) : null;
  const max = dex.sets && dex.count ? dex.sets.length * dex.count : null;
  if (!prep.run) $('#sum-dex').textContent = all == null ? '' : max ? `${Math.floor((100 * all) / max)}%` : String(all);
  $('#dex-progress').hidden = !r || !r.total;
  if (r && r.total) { $('#dex-progress').max = r.total; $('#dex-progress').value = r.done; }
  $('#dex-state').textContent = r
    ? (r.total == null ? t('dex.checking') : t('dex.saving', { done: r.done, total: r.total, name: r.pokemon || '' }))
    : dex.msg;
  // Where the time goes (also after a run, until the next count)
  $('#dex-stats').textContent = dex.stats ? Pokedex.statsText(dex.stats, dex.stats.n, dex.stats.total, getLang()) : '';
  $('#btn-dex-update').hidden = !!r;
  $('#btn-dex-stop').hidden = !r;
  $('#btn-dex-clear').disabled = !!r;
}

// Reads how many answers the ball has for every preset
async function refreshDex() {
  if (!canSaveAnswers() || dex.run || dex.loading) { renderDex(); return; }
  dex.failed = false;
  if (!dex.sets) dex.msg = '';
  dex.loading = true;
  renderDex();
  try {
    const [sets, species] = await Promise.all([pokedex.presetCounts(), allSpecies().catch(() => null)]);
    dex.sets = sets;
    dex.species = species;
    dex.count = species ? species.length : null;
  } catch (e) {
    console.error('Pokémon list: counting failed', e);
    dex.failed = true;
    dex.msg = t('pokedex.error', { msg: tErr(e.message || String(e)) });
  } finally {
    dex.loading = false;
  }
  renderDex();
}

$('#dex-group').addEventListener('toggle', () => { if ($('#dex-group').open) { dex.failed = false; refreshDex(); } });

$('#btn-dex-update').addEventListener('click', async () => {
  if (dex.run) return;
  const abort = new AbortController();
  dex.run = { abort, done: 0, total: null };
  dex.msg = '';
  renderDex();
  try {
    const res = await pokedex.updateAll((p) => {
      Object.assign(dex.run, { done: p.done, total: p.total, pokemon: p.pokemon });
      dex.stats = { ...p.stats, n: p.done, total: p.total };
      dex.sets = p.sets;
      dex.count = p.count;
      renderDex();
    }, abort.signal);
    dex.sets = res.sets;
    dex.count = res.count;
    dex.species = await allSpecies().catch(() => dex.species);
    dex.msg = (abort.signal.aborted ? t('dex.stopped')
      : res.added ? t('dex.done', { n: res.added }) : t('dex.upToDate'))
      + (res.skipped.length ? ' ' + t('dex.skipped', { list: res.skipped.join(', ') }) : '');
  } catch (e) {
    console.error(e);
    dex.msg = abort.signal.aborted ? t('dex.stopped') : t('pokedex.error', { msg: tErr(e.message || String(e)) });
  } finally {
    dex.run = null;
    renderDex();
  }
});
$('#btn-dex-stop').addEventListener('click', () => dex.run?.abort.abort());

// ------------------------------------------------------------ make answers on this computer (USB drive mode or ?debug)
// Makes every preset's answers on this computer and writes them into a folder
// (best: the ball's SD card in USB drive mode) instead of sending them over
// Bluetooth. Fastest with ?debug&isolate on the local server (multi-core voice).
function renderPrep() {
  const box = $('#prep-box');
  box.hidden = !prepVisible();
  if (box.hidden) return;
  // Multi-core needs COOP/COEP headers (local server with ?isolate): the tip only in debug mode
  const iso = $('#prep-iso');
  iso.hidden = !window.crossOriginIsolated && !DEBUG;
  iso.textContent = t(window.crossOriginIsolated ? 'prep.isoOn' : 'prep.isoOff');
  $('#prep-hint').textContent = t(ballAddsFx() ? 'prep.hintBall' : 'prep.hint');
  const r = prep.run;
  $('#prep-progress').hidden = !r || !r.total;
  if (r && r.total) { $('#prep-progress').max = r.total; $('#prep-progress').value = r.done; }
  $('#prep-state').textContent = r
    ? (r.total == null ? t('dex.checking') : t('prep.making', { done: r.done, total: r.total, name: r.pokemon || '' }))
    : prep.msg;
  $('#prep-stats').textContent = prep.stats ? Pokedex.statsText(prep.stats, prep.stats.n, prep.stats.total, getLang()) : '';
  if (r && r.total) $('#sum-dex').textContent = `${Math.floor((100 * r.done) / r.total)}%`;
  $('#btn-prep').hidden = !!r;
  $('#btn-prep-stop').hidden = !r;
}
$('#btn-prep').addEventListener('click', async () => {
  if (prep.run || dex.run) return;
  let root;
  try { root = await window.showDirectoryPicker({ id: 'pokeball-dex', mode: 'readwrite' }); } catch { return; }   // cancelled
  const abort = new AbortController();
  prep.run = { abort, done: 0, total: null };
  prep.msg = '';
  renderDex();
  try {
    const res = await pokedex.updateAll((p) => {
      Object.assign(prep.run, { done: p.done, total: p.total, pokemon: p.pokemon });
      prep.stats = { ...p.stats, n: p.done, total: p.total };
      renderDex();
    }, abort.signal, Pokedex.folderTarget(root));
    prep.msg = (abort.signal.aborted ? t('dex.stopped')
      : res.added ? t('prep.done', { n: res.added, folder: root.name }) : t('dex.upToDate'))
      + (res.skipped.length ? ' ' + t('dex.skipped', { list: res.skipped.join(', ') }) : '');
  } catch (e) {
    console.error(e);
    prep.msg = abort.signal.aborted ? t('dex.stopped') : t('pokedex.error', { msg: tErr(e.message || String(e)) });
  } finally {
    prep.run = null;
    renderDex();
    dex.sets = null;   // count again on the ball
    renderDex();
  }
});
$('#btn-prep-stop').addEventListener('click', () => prep.run?.abort.abort());
$('#btn-dex-clear').addEventListener('click', () => safe(async () => {
  if (dex.run || !confirm(t('dex.clearConfirm'))) return;
  const n = await pokedex.clearSaved();
  dex.msg = t('dex.cleared', { n });
  dex.sets = null;
  refreshDex();
}));

// Downloads speech recognition + the voice for the current language (once per
// voice and language; later calls return at once). Also runs by itself when
// the language changes and when the Pokédex starts.
let preparing = null;
function prepareSpeech() {
  if (preparing) return preparing;
  let showed = false;
  preparing = (async () => {
    try {
      await pokedex.ensurePrepared((pct) => {
        showed = true;
        if (!pokedex.busy) { pdx.status = { state: 'loading', pct }; renderPokedex(); }
      });
      if (showed && !pokedex.busy) pdx.status = { state: 'ready' };
    } catch (e) {
      pdx.status = { state: 'error', message: e.message };
      throw e;
    } finally {
      preparing = null;
      renderPokedex();
    }
  })();
  return preparing;
}
const autoPrepare = () => { prepareSpeech().catch((e) => console.warn('Speech download:', e)); };

$('#btn-pokedex-start').addEventListener('click', () => safe(async () => {
  const starting = state.current !== 'pokedex';
  await ble.command(starting ? { cmd: 'start_game', game: 'pokedex' } : { cmd: 'stop_game' });
  if (starting) autoPrepare();
}));


$('#pokedex-ask').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#pokedex-q').value.trim();
  if (!q) return;
  $('#pokedex-q').value = '';
  safe(() => pokedex.ask(q));
});

// ------------------------------------------------------------ side menu

function setMenu(open) {
  const d = $('#drawer');
  d.classList.toggle('open', open);
  d.inert = !open;
  d.setAttribute('aria-hidden', String(!open));
  $('#drawer-backdrop').hidden = !open;
  $('#btn-menu').setAttribute('aria-expanded', String(open));
  if (open) $('#btn-menu-close').focus();
  else if (d.contains(document.activeElement)) $('#btn-menu').focus();
}
$('#btn-menu').addEventListener('click', () => setMenu(!$('#drawer').classList.contains('open')));
$('#btn-menu-close').addEventListener('click', () => setMenu(false));
$('#drawer-backdrop').addEventListener('click', () => setMenu(false));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });

// Remember which settings groups are open (in this browser)
const GROUPS_KEY = 'pokeball-groups';
let openGroups = {};
try { openGroups = JSON.parse(localStorage.getItem(GROUPS_KEY)) || {}; } catch { /* defaults */ }
for (const g of document.querySelectorAll('.group')) {
  if (g.dataset.group in openGroups) g.open = !!openGroups[g.dataset.group];
  g.addEventListener('toggle', () => {
    openGroups[g.dataset.group] = g.open;
    try { localStorage.setItem(GROUPS_KEY, JSON.stringify(openGroups)); } catch { /* not remembered */ }
  });
}

// ------------------------------------------------------------ language

function renderAll() {
  applyStatic();
  if (state.banner) $('#unsupported').innerHTML = t(state.banner.key, state.banner.vars);
  $('#sum-lang').textContent = $('#lang').selectedOptions[0]?.textContent || '';
  renderConn();
  renderMotion();
  renderTemp();
  renderLock();
  renderSaveBtn();
  renderNowPlaying();
  renderPokedex();
  renderWho();
  flight?.relabel();
  runner?.relabel();
  alarm.render();
  renderFx();
  renderDex();
  if (state.games.length && state.games.every(Boolean)) renderGames();
  if (state.players.every(Boolean)) renderPlayers();
  renderScores();
  if (state.info) {
    renderInfo();
    renderTracks();
    if (!flashing) checkFirmware();
  }
}

$('#lang').value = getLang();
$('#lang').addEventListener('change', (e) => {
  setLang(e.target.value);
  renderAll();
  if (ble.connected && state.info?.mic) autoPrepare();   // speech for the new language, in the background
  if (ble.connected && state.info && cmpVersion(state.info.fw, '0.7.50') >= 0) {
    ble.command({ cmd: 'set_lang', lang: getLang() }).catch(() => {});
  }
});
renderAll();

// Debug hook: lets you test the UI without a ball from the browser console,
// e.g. __pokeball.fake({t:'info', fw:'0.0.9', imu:false, vol:50, ...})
window.__pokeball = {
  fake: (m) => { document.body.classList.add('connected'); handleMessage(m); },
  state,
  get pokedex() { return pokedex; },
  get flight() { return flight; },
  get runner() { return runner; },
  ble,
};
