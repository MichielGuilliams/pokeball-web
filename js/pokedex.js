// Pokédex flow in the web app:
//   ball records -> MIC packets (ADPCM) -> Whisper -> Pokémon name -> PokéAPI answer
//   -> Pokédex voice -> ADPCM -> upload "answer.adp" -> {"cmd":"pokedex_answer"}
//
// Names only: every Pokémon has one fixed answer, so with an SD card (firmware
// 0.7.30+) answers are saved on the ball, in a folder per language + voice
// settings ("nl-1a2b3c4d/pikachu.adp"). Firmware 0.7.37+ adds the voice
// effects itself: then one plain voice per language is saved and the effects
// to use go along with every play ({"fx":{pitch,speed,robot,metallic}}). The website asks the ball first
// ({"cmd":"pokedex_answer","ok":true,"file":...}); only a missing answer is
// spoken and uploaded (target "dex"). updateAll() saves every Pokémon at once.
//
// Events (CustomEvent detail):
//   'status'  { state: 'listening' | 'loading' (pct) | 'transcribing' | 'thinking' | 'speaking' | 'sending' | 'idle' }
//   'question' { text }      'answer' { text, pokemon, kind }      'error' { message }
import { AdpcmState, adpcmDecode, adpcmEncode } from './adpcm.js?v=55d528e4';
import { allSpecies, answerFor, answerQuestion, loadPronunciations, notRecognised, rankPokemon, sayPokemon, spokenText, writtenNames } from './pokedex-brain.js?v=55d528e4';
import { VOICE_PRESETS, listenerInfo, requireVoiceWorker, loadListener, preloadNaturalVoice, preloadSpeaker, recogniseName, speak, transcribe, voiceFx } from './pokedex-speech.js?v=55d528e4';

// Raise when the answer text or the voice processing changes: saved answers
// then go to a new folder (the old ones are no longer used)
const ANSWER_VERSION = 1;
// Same for the plain voices (ball adds the effects), per language
const PLAIN_VERSION = { en: 3, nl: 2 };   // en 3 / nl 2: pronunciation of all 1025 names

// Same for the names alone ("Who comes out?")
const NAMES_VERSION = 1;

// Without the silence before and after the voice (keeps 20 ms / 80 ms)
function trimQuiet(pcm) {
  const loud = (x) => Math.abs(x) > 500;
  let a = 0, b = pcm.length;
  while (a < b && !loud(pcm[a])) a++;
  while (b > a && !loud(pcm[b - 1])) b--;
  return a < b ? pcm.slice(Math.max(0, a - 320), Math.min(pcm.length, b + 1280)) : pcm;
}

// The English Pokédex voice rushes a text of one short word ("Mew!" in 0.17 s).
// At the end of a sentence it takes its time, so the name is spoken after this
// one and cut off at the pause in between (always 1.3 - 1.8 s from the start).
const LEAD_IN = 'Look who is coming out of the ball. ... ';
// The FIRST quiet spot in that stretch, followed to its quietest 30 ms (before
// an M or N the pause is hardly longer): names
// like "Blip-bug" have an even quieter pause inside them.
// -> { pcm, level (0-1), at (s) }
export function cutLeadIn(pcm, rate = 16000) {
  const win = Math.round(rate * 0.03), step = Math.round(rate * 0.01);
  let best = { level: Infinity, at: 0 };
  for (let i = Math.round(rate * 1.3); i + win <= Math.min(pcm.length, rate * 1.8); i += step) {
    let m = 0;
    for (let j = i; j < i + win; j++) m = Math.max(m, Math.abs(pcm[j]));
    if (m < best.level) best = { level: m, at: i + (win >> 1) };
    else if (best.level < 3300 && m > best.level + 1000) break;    // the name starts
  }
  const out = pcm.slice(best.at);
  let peak = 1;
  for (const x of out) peak = Math.max(peak, Math.abs(x));
  for (let i = 0; i < out.length; i++) out[i] = Math.round((out[i] * 27800) / peak);
  return { pcm: out, level: best.level / 32768, at: best.at / rate };
}

// FNV-1a, 8 hex digits
function hash8(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const MIC_START = 1, MIC_DATA = 2, MIC_END = 3, MIC_CANCEL = 4;

export class Pokedex extends EventTarget {
  // getVoice() -> 'pokedex' | 'natural' | 'robot'
  // canSave() -> true when the ball can keep answers (SD card, firmware 0.7.30+)
  // ballFx(): the ball adds the voice effects itself (firmware 0.7.37+)
  constructor(ble, getLang, getVoice = () => 'pokedex', canSave = () => false, ballFx = () => false) {
    super();
    this.ballFx = ballFx;
    this.ble = ble;
    this.getLang = getLang;
    this.getVoice = getVoice;
    this.canSave = canSave;
    this._turn = Promise.resolve();   // one Bluetooth exchange at a time
    this.busy = false;
    this.rec = null;   // { st, chunks, nextSeq, lost }
    ble.addEventListener('mic', (e) => this._onMic(e.detail));
  }

  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  // Which speech model listens, e.g. "whisper-small (webgpu)" ('' before it loaded)
  get listener() { return listenerInfo; }

  // Downloads the speech model and the voice ahead of the first question.
  // onProgress(percent) covers both downloads.
  // Only playing saved answers (savedOnly()): the listening model only.
  async prepare(onProgress, lang = this.getLang()) {
    const part = [0, 0];
    const report = () => onProgress?.(Math.round((part[0] + part[1]) / 2));
    const v = this.getVoice();
    // The voice model only for a connected ball that makes answers on the spot
    // (no SD card / older firmware); otherwise it loads when really needed
    this.voicePreloaded = this.ble.connected && !this.savedOnly();
    const voice = !this.voicePreloaded ? Promise.resolve((part[1] = 100))
      : v === 'natural' || v === 'pokedex'
      ? preloadNaturalVoice(lang, (p) => { part[1] = p; report(); }, v)
      : preloadSpeaker().then(() => { part[1] = 100; report(); });
    await Promise.all([loadListener((p) => { part[0] = p; report(); }), voice]);
  }

  // prepare() once per voice + language; later calls reuse the same download
  ensurePrepared(onProgress, lang = this.getLang()) {
    const key = `${this.getVoice()}:${lang}:${this.ble.connected && !this.savedOnly()}`;
    this._prepared ??= new Map();
    if (!this._prepared.has(key)) {
      const p = this.prepare(onProgress, lang);
      p.catch(() => this._prepared.delete(key));   // allow a retry after an error
      this._prepared.set(key, p);
    }
    return this._prepared.get(key);
  }

  _onMic(b) {
    const type = b[0], seq = b[1], payload = b.subarray(2);
    if (type === MIC_START) {
      // payload: u16 rate, u8 purpose (0 = Pokédex question, 1 = game command)
      const purpose = payload.length >= 3 ? payload[2] : 0;
      const rate = payload.length >= 2 ? payload[0] | (payload[1] << 8) : 16000;
      this.rec = { st: new AdpcmState(), chunks: [], nextSeq: (seq + 1) & 255, lost: false, lostPackets: 0, purpose, rate };
      this._emit('status', { state: 'listening' });
    } else if (type === MIC_DATA && this.rec) {
      if (seq !== this.rec.nextSeq) { this.rec.lost = true; this.rec.lostPackets += (seq - this.rec.nextSeq) & 255; }
      this.rec.nextSeq = (seq + 1) & 255;
      this.rec.chunks.push(adpcmDecode(this.rec.st, payload));
    } else if (type === MIC_END && this.rec) {
      const rec = this.rec;
      this.rec = null;
      this._keepRecording(rec);
      if (rec.purpose === 1) this._command(rec);
      else this._process(rec);
    } else if (type === MIC_CANCEL) {
      this.rec = null;
      this._emit('status', { state: 'idle' });
    }
  }

  // Cleans the recording before sending it to Whisper: trims the ES7210 turn-on
  // spike (50 ms) and button-release snap (60 ms), counter-EQs the 3D-printed
  // shell's bass boom so consonants stand out cleanly, and normalises volume.
  // Also kept as lastRecording ('recording' event; debug mode: play / download .wav).
  _keepRecording(rec) {
    const total = rec.chunks.reduce((a, c) => a + c.length, 0);
    let raw = new Int16Array(total);
    let o = 0;
    for (const c of rec.chunks) { raw.set(c, o); o += c.length; }
    const rate = rec.rate || 16000;
    // Measured on the ball: ES7210 turn-on spike ends by 38 ms, release click is -40..0 ms
    const head = Math.round(rate * 0.05), tail = Math.round(rate * 0.06);
    if (raw.length > head + tail + Math.round(rate * 0.15)) raw = raw.subarray(head, raw.length - tail);

    const n = raw.length;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = raw[i] / 32768;

    // Zero-ringing biquad (steady-state DC init prevents turn-on decay ringing)
    const biquad = (type, freq, q, gainDb = 0) => {
      if (!n) return;
      const w = (2 * Math.PI * freq) / rate, c = Math.cos(w), alpha = Math.sin(w) / (2 * q);
      let b0, b1, b2, a0, a1, a2;
      if (type === 'hp') {
        b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0;
        a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha;
      } else if (type === 'lp') {
        b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0;
        a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha;
      } else if (type === 'lowshelf') {
        const A = 10 ** (gainDb / 40), sq = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) - (A - 1) * c + sq);
        b1 = 2 * A * ((A - 1) - (A + 1) * c);
        b2 = A * ((A + 1) - (A - 1) * c - sq);
        a0 = (A + 1) + (A - 1) * c + sq;
        a1 = -2 * ((A - 1) + (A + 1) * c);
        a2 = (A + 1) + (A - 1) * c - sq;
      } else {
        const A = 10 ** (gainDb / 40);
        b0 = 1 + alpha * A; b1 = -2 * c; b2 = 1 - alpha * A;
        a0 = 1 + alpha / A; a1 = -2 * c; a2 = 1 - alpha / A;
      }
      b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
      const dcGain = (b0 + b1 + b2) / (1 + a1 + a2);
      let x1 = x[0], x2 = x[0], y1 = x[0] * dcGain, y2 = x[0] * dcGain;
      for (let i = 0; i < n; i++) {
        const xi = x[i];
        const y = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = xi; y2 = y1; y1 = y;
        x[i] = y;
      }
    };

    // Counter-EQ the closed plastic shell: cut rumble/DC decay (<160 Hz), tame
    // the shell bass boom (-10 dB @ 480 Hz), lift consonant clarity (+3.5 dB @ 2.2 kHz),
    // and gently roll off top-end hiss (>5 kHz) while keeping sibilants crisp for Whisper.
    biquad('hp', 160, 0.707);
    biquad('lowshelf', 480, 0.707, -10);
    biquad('peak', 2200, 0.80, 3.5);
    biquad('lp', 5000, 0.707);

    let peak = 0;
    for (let i = 0; i < n; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; }
    const gain = peak > 1e-6 ? Math.min(0.9 / peak, 80) : 1;
    const fade = Math.min(Math.round(rate * 0.015), Math.floor(n / 3));
    const pcm = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      let fw = 1;
      if (i < fade) fw = i / fade;
      else if (i >= n - fade) fw = (n - 1 - i) / fade;
      const v = x[i] * gain * fw * 32767;
      pcm[i] = Math.max(-32768, Math.min(32767, Math.round(v)));
    }
    rec.pcm = pcm;
    this.lastRecording = { pcm, rate, lostPackets: rec.lostPackets, purpose: rec.purpose, at: new Date(), gainDb: 20 * Math.log10(gain) };
    this._emit('recording', this.lastRecording);
  }

  _samples(rec) {
    return Float32Array.from(rec.pcm, (x) => x / 32768);
  }

  // Game command: "Hete Aardappel" -> 'command' event; the app starts the game
  async _command(rec) {
    if (this.busy) return;
    this.busy = true;
    try {
      this._emit('status', { state: 'transcribing' });
      const text = await transcribe(this._samples(rec), this.getLang(), (pct) => this._emit('status', { state: 'loading', pct }));
      this._emit('command', { text });
    } catch (e) {
      console.error(e);
      this._emit('error', { message: e.message || String(e) });
      try { await this.ble.command({ cmd: 'voice_command', ok: false }); } catch { /* disconnected */ }
    } finally {
      this.busy = false;
      this._emit('status', { state: 'idle' });
    }
  }

  async _process(rec) {
    if (this.busy) return;
    this.busy = true;
    const lang = this.getLang();
    try {
      if (rec.lost) console.warn('Pokédex: some audio packets were lost');
      const samples = this._samples(rec);

      this._emit('status', { state: 'transcribing' });
      const progress = (pct) => this._emit('status', { state: 'loading', pct });
      // Only a name is asked for. Whisper writes it twice: in English (best
      // for most names: "Pikachu", not "pikatsjoe") and in Dutch (a Dutch
      // accent: "Tyranitar" became "I'm not going to die." in English but
      // "De eranitor." in Dutch). The names that sound like either are the
      // candidates; Whisper then compares the recording with those names
      // (see _recognise). The old text matching is the fallback.
      const t0 = performance.now();
      const text = await transcribe(samples, 'en', progress);
      const t1 = performance.now();
      const alsoHeard = [await transcribe(samples, 'nl', progress)];
      const t2 = performance.now();
      let answer = null;
      try {
        answer = await this._recognise(samples, [text, ...alsoHeard], lang);
      } catch (e) {
        console.warn('Pokédex: comparing with the names failed, matching the text instead', e);
      }
      if (!answer && (text || alsoHeard[0])) answer = await answerQuestion(text, lang, alsoHeard);
      // How long each step took (debug mode shows it; seconds)
      const sec = (ms) => Math.round(ms / 100) / 10;
      const timing = { model: listenerInfo, en: sec(t1 - t0), nl: sec(t2 - t1), names: sec(performance.now() - t2), passes: answer?.passes };
      console.log('Pokédex: timing', timing);
      this._emit('question', { text, alsoHeard, timing });
      await this._reply(text || alsoHeard[0], lang, alsoHeard, answer);
    } catch (e) {
      console.error(e);
      this._emit('error', { message: e.message || String(e) });
      try { await this.ble.command({ cmd: 'pokedex_answer', ok: false }); } catch { /* disconnected */ }
    } finally {
      this.busy = false;
      this._emit('status', { state: 'idle' });
    }
  }

  // Which Pokémon the recording says: the best-sounding name, or a "not
  // recognised" answer when even the best one is unlikely. Scores go to the
  // console (and the debug log) to tune MIN_MEAN.
  async _recognise(samples, heard, lang) {
    const MIN_MEAN = -6;   // average log-probability per token of the chosen name (clear recordings: about -1.5)
    const t0 = performance.now();
    const text = heard.filter(Boolean).join(' | ');
    const ranked = await recogniseName(samples, await writtenNames(), await rankPokemon(heard));
    const best = ranked[0];
    // score (mean per token, place on the text side / the sound side) for the best 5
    const place = (i) => (i < 0 ? '-' : i + 1);
    console.log(`Pokédex: heard "${text}" -> ${ranked.slice(0, 5).map((r) => `${r.text} ${r.score.toFixed(1)} (${r.mean.toFixed(2)}/token, text #${place(r.rank)}, sound #${place(r.soundRank)})`).join(', ')} (${Math.round(performance.now() - t0)} ms)`);
    if (!best || best.mean < MIN_MEAN) return { ...notRecognised(heard[0] || text, lang), recognised: true, passes: ranked.passes };
    const a = await answerFor(best.slug, lang);
    return { ...a, heard: text, guess: false, recognised: true, scores: ranked.slice(0, 5), passes: ranked.passes };
  }

  // Answers a typed question too (plays on the ball).
  async ask(text) {
    if (this.busy) return;
    this.busy = true;
    try {
      this._emit('question', { text });
      await this._reply(text, this.getLang(), [], null, { play: true });
    } catch (e) {
      this._emit('error', { message: e.message || String(e) });
      throw e;
    } finally {
      this.busy = false;
      this._emit('status', { state: 'idle' });
    }
  }

  // play: say it now, also while the Pokédex game isn't waiting for an answer
  // (a typed question: the ball only waits after a button recording)
  async _reply(text, lang, alsoHeard = [], answer = null, { play = false } = {}) {
    this._emit('status', { state: 'thinking' });
    answer ??= text
      ? await answerQuestion(text, lang, alsoHeard)
      : { pokemon: null, kind: null, text: lang === 'nl' ? 'Geen naam gehoord. Houd de knop ingedrukt en zeg een Pokémon.' : 'I did not hear anything. Hold the button and say the name of a Pokémon!' };
    if (this.savedOnly()) { await this._replySavedOnly(answer, lang, play); return; }
    this._emit('answer', answer);

    if (answer.slug && this.canSave()) await this._replySaved(answer, lang, play);
    else await this._exclusive(() => this._speakAndSend(answer.say || answer.text, lang));
  }

  // Firmware 0.7.37+ with an SD card: the Pokédex only plays answers saved by
  // "Update Pokémon list" and never loads the voice model while playing. A
  // Pokémon that isn't saved (or no Pokémon heard) = "not found" on the ball.
  // (app.js replaces this: also true while the ball is a USB drive)
  savedOnly() { return this.canSave() && this.ballFx(); }

  async _replySavedOnly(answer, lang, play = false) {
    const nl = lang === 'nl';
    let found = false;
    if (answer.slug) {
      const file = `${this.saveFolder(lang)}/${answer.slug}.adp`;
      this._emit('status', { state: 'sending' });
      const r = await this._exclusive(() => this.ble.request({ cmd: 'pokedex_answer', ok: true, file, fx: this._playFx(lang), ...(play ? { play: true } : {}) }, (m) => m.t === 'dex' && m.file === file));
      found = !!r.have;   // the ball plays it
      if (!found) {
        answer = { ...answer, text: nl
          ? `${answer.pokemon} staat nog niet op de bal. Werk de Pokémonlijst bij (instellingen).`
          : `${answer.pokemon} is not on the ball yet. Update the Pokémon list (settings).` };
      }
    }
    this._emit('answer', answer);
    if (!found) await this._exclusive(() => this.ble.command({ cmd: 'pokedex_answer', ok: false }));   // "not found" sound
  }

  // Runs fn when no other Bluetooth exchange (answer, saving all) is busy
  _exclusive(fn) {
    const run = this._turn.then(fn, fn);
    this._turn = run.catch(() => {});
    return run;
  }

  // Folder on the ball for answers in this language and voice settings
  // (ball adds the effects: one folder per language, whatever the settings)
  saveFolder(lang = this.getLang(), fxValues = voiceFx(lang)) {
    if (this.ballFx()) return `${lang}-${hash8(JSON.stringify([PLAIN_VERSION[lang] ?? 1, this.getVoice(), 'plain']))}`;
    return `${lang}-${hash8(JSON.stringify([ANSWER_VERSION, this.getVoice(), fxValues]))}`;
  }

  // What to save: { lang, id, fx, dir } for every preset of both languages,
  // or one plain set per language when the ball adds the effects (fx 'plain')
  presetSets() {
    if (this.ballFx()) return ['en', 'nl'].map((lang) => ({ lang, id: 'plain', fx: 'plain', dir: this.saveFolder(lang) }));
    return ['en', 'nl'].flatMap((lang) => VOICE_PRESETS[lang].map((p) => ({ lang, id: p.id, fx: p.fx, dir: this.saveFolder(lang, p.fx) })));
  }

  // Effects for the ball to add while playing a plain voice, or undefined
  _playFx(lang) {
    return this.ballFx() && this.getVoice() === 'pokedex' ? voiceFx(lang) : undefined;
  }

  // Plays the saved answer, or makes it, saves it on the ball and plays it
  async _replySaved(answer, lang, play = false) {
    const file = `${this.saveFolder(lang)}/${answer.slug}.adp`;
    const fx = this._playFx(lang);
    const ask = () => this.ble.request({ cmd: 'pokedex_answer', ok: true, file, fx, ...(play ? { play: true } : {}) }, (m) => m.t === 'dex' && m.file === file);
    let pcm = null;
    await this._exclusive(async () => {
      this._emit('status', { state: 'sending' });
      if ((await ask()).have) return;   // the ball plays it
      pcm = await this._voice(answer.say, lang, this.ballFx() ? 'plain' : null);
      if (pcm.fellBack) return;          // robot voice: not saved, sent below
      this._emit('status', { state: 'sending' });
      await this.ble.transfer('dex', adpcmEncode(new AdpcmState(), pcm), { path: file });
      await ask();
      pcm = null;
    });
    if (pcm) await this._exclusive(() => this._send(pcm, false));
  }

  async _voice(text, lang, fxValues = null) {
    this._emit('status', { state: 'speaking' });
    return speak(text, lang, this.getVoice(), (pct) => this._emit('status', { state: 'loadingVoice', pct }), fxValues);
  }

  // fx: effects for the ball to add (pcm is then the plain voice)
  async _send(pcm, play, fx) {
    this._emit('status', { state: 'sending' });
    await this.ble.transfer('file', adpcmEncode(new AdpcmState(), pcm), { path: 'answer.adp' });
    await this.ble.command({ cmd: 'pokedex_answer', ok: true, ...(play ? { play: true } : {}), ...(fx ? { fx } : {}) });
  }

  // The Pokémon (slugs) with an answer saved in folder dir
  storedNames(dir = this.saveFolder()) {
    return new Promise((resolve, reject) => {
      const names = [];
      let timer;
      const done = (err) => { clearTimeout(timer); this.ble.removeEventListener('message', on); err ? reject(err) : resolve(names); };
      const arm = () => { clearTimeout(timer); timer = setTimeout(() => done(new Error('timeout')), 8000); };
      const on = (e) => {
        const m = e.detail;
        if (m.t !== 'dexlist' || m.dir !== dir) return;
        if (m.names) names.push(...m.names.split(','));
        if (m.more) arm(); else done();
      };
      this.ble.addEventListener('message', on);
      arm();
      this.ble.command({ cmd: 'dex_list', dir }).catch(done);
    });
  }

  // How many answers each preset has on the ball:
  // [{ lang, id, dir, stored: Set(slugs) }]
  async presetCounts() {
    const sets = this.presetSets();
    // One retry: a message of the list can get lost (older firmware lost them often)
    const names = (dir) => this.storedNames(dir).catch(() => this.storedNames(dir));
    for (const set of sets) set.stored = new Set(await names(set.dir));
    return sets;
  }

  // Asks PokéAPI for the current list of Pokémon and saves on the ball every
  // answer that is missing, for every voice preset in both languages (new
  // Pokémon, a new preset, or a first run). The plain voice is made once per
  // Pokémon and language; each preset only adds its own effects.
  // onProgress({ done, total, pokemon, sets, count }): total = answers to make
  // now; sets = presetCounts() with their stored sets kept up to date.
  // Stops when signal is aborted; a next run continues where it stopped.
  // target (optional): where the answers go instead of the ball, see
  // folderTarget(): { counts(sets) -> sets with .stored, write(set, slug, bytes) }
  async updateAll(onProgress, signal, target = null) {
    const species = await allSpecies(true);
    await loadPronunciations(true);   // newest name pronunciations (new Pokémon)
    const sets = target ? await target.counts(this.presetSets()) : await this.presetCounts();
    const total = sets.reduce((n, set) => n + species.filter((s) => !set.stored.has(s)).length, 0);
    let done = 0;
    // Where the time goes (ms, summed over this run): look-up = PokéAPI data,
    // voice = Piper (once per Pokémon + language), fx = preset effects +
    // ADPCM, send = Bluetooth upload incl. the ball storing it
    const stats = { look: 0, voice: 0, fx: 0, send: 0, bytes: 0, audioS: 0, start: performance.now() };
    const report = (pokemon) => onProgress?.({ done, total, pokemon, sets, count: species.length, stats });
    report();
    const ms = (t) => performance.now() - t;
    // Making answers and sending them overlap: while one is on its way to the
    // ball, the next is already being made (each step waits on something else:
    // the CPU for the voice, the Bluetooth link for sending)
    const voice = this.getVoice();
    const skipped = [];   // "Pikachu (NL)": the voice failed twice
    const jobs = (async function* () {
      for (const slug of species) {
        for (const lang of ['en', 'nl']) {
          const missing = sets.filter((set) => set.lang === lang && !set.stored.has(slug));
          if (!missing.length) continue;
          let t = performance.now();
          const a = await answerFor(slug, lang);
          stats.look += ms(t);
          let first = true;
          for (const set of missing) {
            if (signal?.aborted) return;
            t = performance.now();
            let pcm = await speak(a.say, lang, voice, null, set.fx);
            // The voice failed (robot fallback): try once more, then skip this
            // Pokémon in this language (a next run tries it again)
            if (pcm.fellBack) {
              console.warn(`Pokémon list: voice failed for ${slug} (${lang}), trying again`);
              await new Promise((r) => setTimeout(r, 2000));
              pcm = await speak(a.say, lang, voice, null, set.fx);
            }
            // The first preset includes making the plain voice, the others reuse it
            if (first) stats.voice += ms(t); else stats.fx += ms(t);
            first = false;
            if (pcm.fellBack) {
              console.error(`Pokémon list: skipped ${slug} (${lang}): the voice failed twice. Text:`, a.say);
              skipped.push(`${a.pokemon} (${lang.toUpperCase()})`);
              if (skipped.length >= 20) throw new Error(lang === 'nl' ? 'De Pokédex-stem kon niet laden' : 'The Pokédex voice could not be loaded');
              break;   // the other presets would fail the same way
            }
            t = performance.now();
            const bytes = adpcmEncode(new AdpcmState(), pcm);
            stats.fx += ms(t);
            yield { set, slug, name: a.pokemon, bytes, audioS: pcm.length / 16000 };
          }
        }
      }
    })();
    let next = jobs.next();
    requireVoiceWorker(true);
    try {
      while (true) {
        const r = await next;
        if (r.done || signal?.aborted) break;
        next = jobs.next();          // start on the next answer now
        next.catch(() => {});        // its error (if any) comes at the next await
        const { set, slug, name, bytes, audioS } = r.value;
        report(name);
        const t = performance.now();
        if (target) await target.write(set, slug, bytes);
        else await this._exclusive(() => this.ble.transfer('dex', bytes, { path: `${set.dir}/${slug}.adp`, signal }));
        stats.send += ms(t);
        stats.bytes += bytes.length;
        stats.audioS += audioS;
        set.stored.add(slug);
        done++;
        report(name);
        if (done % 25 === 0) console.log('Pokémon list:', Pokedex.statsText(stats, done, total));
      }
    } finally {
      requireVoiceWorker(false);
      jobs.return().catch(() => {});
    }
    return { sets, count: species.length, added: done, stats, skipped };
  }

  // Answers written into a folder on this computer instead of sent to the ball
  // (Chrome on a computer, showDirectoryPicker). root: the folder picked, best
  // the ball's own SD card in USB drive mode; files go to dex/<folder>/<pokemon>.adp
  // like on the ball. A file that is there is complete (Chrome writes a temp
  // file and renames it when done), so a next run skips it.
  static folderTarget(root) {
    const dirs = new Map();
    const dirOf = async (set) => {
      if (!dirs.has(set.dir)) {
        const dex = await root.getDirectoryHandle('dex', { create: true });
        dirs.set(set.dir, await dex.getDirectoryHandle(set.dir, { create: true }));
      }
      return dirs.get(set.dir);
    };
    return {
      async counts(sets) {
        for (const set of sets) {
          set.stored = new Set();
          for await (const [name, h] of (await dirOf(set)).entries()) {
            if (h.kind === 'file' && name.endsWith('.adp')) set.stored.add(name.slice(0, -4));
          }
        }
        return sets;
      },
      async write(set, slug, bytes) {
        const file = await (await dirOf(set)).getFileHandle(`${slug}.adp`, { create: true });
        const w = await file.createWritable();
        await w.write(bytes);
        await w.close();
      },
    };
  }

  // "per answer: look-up 0.2 s · voice 1.5 s · effects 0.4 s · sending 3.1 s (41 KB/s, 128 KB) · 2 h 10 min left"
  static statsText(st, done, total, lang = 'en') {
    if (!done) return '';
    const s = (v) => `${(v / done / 1000).toFixed(1)} s`;
    const kb = st.bytes / 1024;
    const rate = st.send ? kb / (st.send / 1000) : 0;
    const left = ((performance.now() - st.start) / done) * (total - done) / 60000;
    const h = Math.floor(left / 60), m = Math.round(left % 60);
    const nl = lang === 'nl';
    return (nl ? 'per antwoord: opzoeken ' : 'per answer: look-up ') + s(st.look)
      + (nl ? ' · stem ' : ' · voice ') + s(st.voice)
      + (nl ? ' · effecten ' : ' · effects ') + s(st.fx)
      + (nl ? ' · versturen ' : ' · sending ') + s(st.send)
      + ` (${rate.toFixed(0)} KB/s, ${(kb / done).toFixed(0)} KB, ${(st.audioS / done).toFixed(1)} s audio)`
      + ` · ${h ? `${h} h ` : ''}${m} min ${nl ? 'te gaan' : 'left'}`;
  }

  // ---------------------------------------------------- "Who comes out?" names

  // Folder on the ball with only the spoken names (plain voice, ball adds the effects)
  nameFolder(lang = this.getLang()) {
    return `names-${lang}-${hash8(JSON.stringify([NAMES_VERSION, PLAIN_VERSION[lang] ?? 1, this.getVoice()]))}`;
  }

  // The names the ball can say already, in this language and voice
  async savedNames(lang = this.getLang()) {
    const dir = this.nameFolder(lang);
    return new Set(await this.storedNames(dir).catch(() => this.storedNames(dir)));
  }

  // Tells the ball which Pokémon can come out (all of them must be saved).
  // A running game goes on with the new list by itself.
  async sendNameList(slugs, lang = this.getLang()) {
    const f = this._playFx(lang) || { pitch: 1, speed: 1, robot: 0, metallic: 0 };
    const text = [`${this.nameFolder(lang)} ${f.pitch} ${f.speed} ${f.robot} ${f.metallic}`, ...slugs].join('\n') + '\n';
    await this._exclusive(() => this.ble.transfer('file', new TextEncoder().encode(text), { path: 'whocomes.txt' }));
  }

  // Makes the spoken names that are missing and saves them on the ball.
  // onSaved(slug) after each one; onVoice(percent) while the voice downloads.
  // Resolves to the names the voice failed on (robot fallback: not saved).
  async saveNames(slugs, lang, onSaved, signal, onVoice) {
    const dir = this.nameFolder(lang), voice = this.getVoice();
    const failed = [];
    const make = async (slug) => {
      const name = `${await sayPokemon(slug, lang)}!`;
      const lead = lang === 'en' && voice === 'pokedex';
      const say = (text) => speak(text, lang, voice, onVoice, 'plain');
      let pcm = await say(lead ? LEAD_IN + name : name);
      if (pcm.fellBack && !signal?.aborted) pcm = await say(lead ? LEAD_IN + name : name);
      if (pcm.fellBack) return null;
      if (lead) {
        const cut = cutLeadIn(pcm);
        if (cut.level < 0.15) pcm = cut.pcm;
        else {                                      // no pause heard: the name on its own
          pcm = await say(name);
          if (pcm.fellBack) return null;
        }
      }
      return adpcmEncode(new AdpcmState(), trimQuiet(pcm));
    };
    requireVoiceWorker(true);
    try {
      let next = slugs.length ? make(slugs[0]) : null;
      for (let i = 0; i < slugs.length; i++) {
        const bytes = await next;
        if (signal?.aborted) break;
        if (i + 1 < slugs.length) { next = make(slugs[i + 1]); next.catch(() => {}); }   // made while this one is sent
        if (!bytes) {
          failed.push(slugs[i]);
          if (failed.length >= 5) throw new Error(this.getLang() === 'nl' ? 'De Pokédex-stem kon niet laden' : 'The Pokédex voice could not be loaded');
          continue;
        }
        await this._exclusive(() => this.ble.transfer('dex', bytes, { path: `${dir}/${slugs[i]}.adp`, signal }));
        if (signal?.aborted) break;
        await onSaved?.(slugs[i]);
      }
    } finally {
      requireVoiceWorker(false);
    }
    return failed;
  }

  // Removes every saved answer (all languages and voices) -> number of files
  async clearSaved() {
    const r = await this._exclusive(() => this.ble.request({ cmd: 'dex_clear' }, (m) => m.t === 'dex' && 'cleared' in m, 60000));
    return r.cleared;
  }

  // play: the ball plays it right away (voice test), instead of only as the
  // answer the Pokédex game is waiting for
  async _speakAndSend(text, lang, play = false) {
    const fx = this._playFx(lang);
    const pcm = await this._voice(text, lang, fx ? 'plain' : null);
    await this._send(pcm, play, pcm.fellBack ? undefined : fx);
  }

  // Plays a sample sentence in the current voice on the ball (voice settings)
  async demo(lang = this.getLang()) {
    if (this.busy) return;
    this.busy = true;
    try {
      if (this.savedOnly()) {
        // Plays the saved answer of Pikachu with the current voice settings
        // The ball adds the effects first (a moment), then says {"t":"voicefx","playing":true} (0.7.39+)
        const file = `${this.saveFolder(lang)}/pikachu.adp`;
        this._emit('status', { state: 'preparing' });
        let playing = null;
        const r = await this._exclusive(() => {
          playing = this.ble._waitFor((m) => (m.t === 'voicefx' ? true : undefined), 20000).catch(() => {});   // listen before asking
          return this.ble.request({ cmd: 'pokedex_answer', ok: true, play: true, file, fx: this._playFx(lang) }, (m) => m.t === 'dex' && m.file === file);
        });
        if (r.have) await playing;
        if (!r.have) throw new Error(lang === 'nl' ? 'Pikachu staat nog niet op de bal: werk eerst de Pokémonlijst bij.' : 'Pikachu is not on the ball yet: update the Pokémon list first.');
        this._emit('status', { state: 'idle' });
        return;
      }
      await loadPronunciations();
      await this._exclusive(() => this._speakAndSend(lang === 'nl'
        ? 'Pokédex actief. Piekatsjoe. Type: elektrisch. Lengte: 40 centimeter. Gewicht: 6 kilo. Evolueert in Raitsjoe.'
        : spokenText('Hello! I am the Pokédex. Pikachu, the Mouse Pokémon. It is an electric type Pokémon.', 'en'), lang, true));
      this._emit('status', { state: 'idle' });
    } catch (e) {
      this._emit('error', { message: e.message || String(e) });   // stays visible under the button
      throw e;
    } finally {
      this.busy = false;
    }
  }
}
