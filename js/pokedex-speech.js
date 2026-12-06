// Speech for the Pokédex, all running in the browser (free, no account):
//   listening: Whisper via Transformers.js (model downloads once, then cached)
//   speaking:  Piper neural voices via vits-web (natural; ~63-77 MB per voice
//              once, stored in the browser), or meSpeak (eSpeak robot voice)
//
// LIB_* point at the jsDelivr CDN. To host the libraries yourself, copy them
// into web/vendor/ and change these lines (and the import map in index.html).
const LIB_TRANSFORMERS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js';
const LIB_MESPEAK = 'https://cdn.jsdelivr.net/npm/mespeak@2.0.2/';
const LIB_PIPER = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/vits-web@1.0.3/dist/vits-web.js';
const WHISPER_MODEL = 'onnx-community/whisper-base';   // multilingual, ~80 MB once

// Piper voice ids per voice style and language (see huggingface.co/rhasspy/piper-voices)
export const PIPER_VOICES = {
  natural: { nl: 'nl_BE-nathalie-medium', en: 'en_US-hfc_female-medium' },   // female
  pokedex: { nl: 'nl_BE-rdh-medium', en: 'en_US-ryan-medium' },             // male, + device effect
};
function piperId(voice, lang) {
  return (PIPER_VOICES[voice] || PIPER_VOICES.natural)[lang] || PIPER_VOICES.natural.en;
}

// ------------------------------------------------------------ listening

let asrPromise = null;

// onProgress(percent 0..100) while the model downloads (first time only)
export function loadListener(onProgress) {
  if (!asrPromise) {
    asrPromise = (async () => {
      const { pipeline } = await import(LIB_TRANSFORMERS);
      const files = new Map();   // file -> [loaded, total]
      return pipeline('automatic-speech-recognition', WHISPER_MODEL, {
        progress_callback: (p) => {
          if (p.status !== 'progress' || !p.total) return;
          files.set(p.file, [p.loaded, p.total]);
          let loaded = 0, total = 0;
          for (const [l, t] of files.values()) { loaded += l; total += t; }
          onProgress?.(Math.round((100 * loaded) / total));
        },
      });
    })();
    asrPromise.catch(() => { asrPromise = null; });   // allow a retry
  }
  return asrPromise;
}

// samples: Float32Array, 16 kHz mono. lang: 'nl' | 'en'
export async function transcribe(samples, lang, onProgress) {
  const asr = await loadListener(onProgress);
  const out = await asr(samples, { language: lang === 'nl' ? 'dutch' : 'english', task: 'transcribe' });
  return (out.text || '').trim();
}

// ------------------------------------------------------------ speaking

let speakerPromise = null;

function loadScript(url) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load ' + url));
    document.head.appendChild(s);
  });
}

// meSpeak is a CommonJS package (require/module.exports): give each file a
// module object while its <script> runs, then restore the globals.
function loadSpeaker() {
  if (!speakerPromise) {
    speakerPromise = (async () => {
      const saved = { module: window.module, exports: window.exports, require: window.require };
      try {
        window.module = { exports: {} };
        window.exports = window.module.exports;
        await loadScript(LIB_MESPEAK + 'src/ESpeak.js');
        const ESpeak = window.module.exports;

        window.module = { exports: {} };
        window.exports = window.module.exports;
        window.require = (name) => {
          if (name === './ESpeak.js?v=63850dc8') return ESpeak;
          throw new Error('meSpeak needs ' + name);
        };
        await loadScript(LIB_MESPEAK + 'src/index.js');
        const meSpeak = window.module.exports;

        const config = await (await fetch(LIB_MESPEAK + 'src/mespeak_config.json')).json();
        meSpeak.loadConfig(config);
        const voices = {};
        for (const [lang, file] of [['nl', 'voices/nl.json'], ['en', 'voices/en/en-us.json']]) {
          voices[lang] = await (await fetch(LIB_MESPEAK + file)).json();
        }
        return { meSpeak, voices };
      } finally {
        Object.assign(window, saved);
      }
    })();
    speakerPromise.catch(() => { speakerPromise = null; });
  }
  return speakerPromise;
}

// Reads a PCM WAV (8 or 16 bit) into Float32 samples + its rate.
function parseWav(buf) {
  const dv = new DataView(buf);
  let pos = 12, rate = 22050, bits = 16, channels = 1, data = null;
  while (pos + 8 <= dv.byteLength) {
    const id = String.fromCharCode(dv.getUint8(pos), dv.getUint8(pos + 1), dv.getUint8(pos + 2), dv.getUint8(pos + 3));
    const size = dv.getUint32(pos + 4, true);
    if (id === 'fmt ') {
      channels = dv.getUint16(pos + 10, true);
      rate = dv.getUint32(pos + 12, true);
      bits = dv.getUint16(pos + 22, true);
    } else if (id === 'data') {
      data = { start: pos + 8, size: Math.min(size, dv.byteLength - pos - 8) };
      break;
    }
    pos += 8 + size + (size & 1);
  }
  if (!data) throw new Error('No audio from the voice');
  const step = (bits / 8) * channels;
  const n = Math.floor(data.size / step);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = data.start + i * step;
    out[i] = bits === 8 ? (dv.getUint8(p) - 128) / 128 : dv.getInt16(p, true) / 32768;
  }
  return { samples: out, rate };
}

function resample(samples, from, to) {
  if (from === to) return samples;
  const n = Math.floor((samples.length * to) / from);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * from) / to;
    const j = Math.floor(x);
    const f = x - j;
    out[i] = (samples[j] || 0) * (1 - f) + (samples[j + 1] || 0) * f;
  }
  return out;
}

// ------------------------------------------------------------ natural voice (Piper)

let piperPromise = null;
function loadPiper() {
  if (!piperPromise) {
    piperPromise = import(LIB_PIPER);
    piperPromise.catch(() => { piperPromise = null; });
  }
  return piperPromise;
}

// Downloads the natural voice for a language ahead of time (once).
export async function preloadNaturalVoice(lang, onProgress, voice = 'natural') {
  const tts = await loadPiper();
  const id = piperId(voice, lang);
  await tts.download(id, (p) => { if (p.total) onProgress?.(Math.round((100 * p.loaded) / p.total)); });
}

// Piper runs in a worker (piper-worker.js) that is replaced every
// WORKER_MAX_USES sentences and after an error: vits-web leaks memory on
// every sentence, and onnxruntime crashes once it's full (after a few
// hundred, e.g. while saving all answers). Where workers don't work, Piper
// runs in the page as before.
const WORKER_MAX_USES = 40;   // each sentence leaks ~63 MB (the model): full after ~60
let worker = null, workerUses = 0, workerOk = false, workerBroken = false, nextJob = 1;
const jobs = new Map();   // id -> { resolve, reject, onProgress }
let noPageFallback = false;
// Long runs (saving all answers) set this: no falling back to the page
export function requireVoiceWorker(on) { noPageFallback = !!on; }

function killWorker(reason = 'voice worker stopped') {
  worker?.terminate();
  worker = null;
  workerUses = 0;
  for (const j of jobs.values()) j.reject(new Error(reason));
  jobs.clear();
}

// The page's import map (index.html), for the worker
function pageImports() {
  try { return JSON.parse(document.querySelector('script[type="importmap"]')?.textContent || '{}').imports || {}; } catch { return {}; }
}

function piperWorker() {
  if (!worker) {
    // The same "isolate" switch as the page, so the worker may use all cores too
    const url = new URL('./piper-worker.js?v=63850dc8' + (self.crossOriginIsolated ? '?isolate' : ''), import.meta.url);
    worker = new Worker(url, { type: 'module' });
    worker.onmessage = (e) => {
      const m = e.data, j = jobs.get(m.id);
      if (!j) return;
      if ('progress' in m) { j.onProgress?.(m.progress); return; }
      jobs.delete(m.id);
      if (m.error) j.reject(new Error(m.error));
      else { workerOk = true; j.resolve(m.wav); }
    };
    worker.onerror = (e) => { e.preventDefault?.(); killWorker(e.message || 'voice worker failed'); };
  }
  return worker;
}

async function speakNatural(text, lang, onProgress, voice = 'natural') {
  const voiceId = piperId(voice, lang);
  if (typeof Worker !== 'undefined' && !workerBroken) {
    if (workerUses >= WORKER_MAX_USES && !jobs.size) killWorker();
    workerUses++;
    try {
      return await new Promise((resolve, reject) => {
        const id = nextJob++;
        jobs.set(id, { resolve, reject, onProgress });
        piperWorker().postMessage({ id, lib: LIB_PIPER, imports: pageImports(), text, voiceId });
      });
    } catch (e) {
      killWorker();   // the next sentence gets a fresh worker (with empty memory)
      if (workerOk) throw e;
      // Never worked here (no module workers?): use the page from now on.
      // Not for long runs (saving all answers): in the page the leak fills
      // the memory after a few hundred sentences.
      console.warn('Voice worker not available, running the voice in the page:', e);
      if (noPageFallback) throw new Error('voice worker failed: ' + e.message);
      workerBroken = true;
    }
  }
  const tts = await loadPiper();
  const blob = await tts.predict({ text, voiceId },
    (p) => { if (p.total) onProgress?.(Math.round((100 * p.loaded) / p.total)); });
  return blob.arrayBuffer();
}

async function speakRobot(text, lang) {
  const { meSpeak, voices } = await loadSpeaker();
  meSpeak.loadVoice(voices[lang] || voices.en);
  const wav = meSpeak.speak(text, { rawdata: 'arraybuffer', speed: 150, pitch: 40, amplitude: 120 });
  if (!wav) throw new Error('The voice could not speak');
  return wav;
}

// ------------------------------------------------------------ Pokédex device effect

// Biquad filter (RBJ audio EQ cookbook), in place.
// type: 'lowpass' | 'highpass' | 'peak' (gainDb used for 'peak')
function biquad(x, rate, type, freq, q = 0.707, gainDb = 0) {
  const w = (2 * Math.PI * freq) / rate, cos = Math.cos(w), alpha = Math.sin(w) / (2 * q);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'peak') {
    const A = Math.pow(10, gainDb / 40);
    b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A;
    a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A;
  } else {
    if (type === 'lowpass') { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2; }
    else { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2; }
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  }
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y;
    x[i] = y;
  }
  return x;
}

// ------------------------------------------------------------ Pokédex voice settings

// Adjustable from the ⚙ menu (sliders), saved by app.js.
//   pitch:    playback speed factor: higher = higher and quicker (0.9 - 1.3)
//   speed:    talking speed, pitch stays the same (0.6 - 1.5)
//   robot:    0 = natural melody, 1 = fully monotone robot (0 - 1)
//   metallic: amount of "device" resonance (0 - 1)
// Per language (each Piper voice needs its own tuning). Tuned by ear on the ball.
export const VOICE_FX_DEFAULTS = {
  nl: { pitch: 1.3, speed: 0.8, robot: 0, metallic: 0.8 },
  en: { pitch: 1.06, speed: 1, robot: 0, metallic: 0.6 },
};

// Ready-made voices per language. "Update Pokémon list" saves the answers of
// every preset on the ball, so switching between them stays instant. The
// first one is the default (same values as VOICE_FX_DEFAULTS). With firmware
// 0.7.37+ the ball adds the effects itself and presets cost nothing; for
// older firmware every preset is saved separately. Adding one here = another
// ~100 MB on the SD card and another round of saving.
export const VOICE_PRESETS = {
  nl: [
    { id: 'pokedex', fx: { ...VOICE_FX_DEFAULTS.nl } },
    { id: 'robot', fx: { pitch: 1.0, speed: 0.95, robot: 1, metallic: 1 } },
    { id: 'deep', fx: { pitch: 0.92, speed: 0.95, robot: 0.3, metallic: 0.5 } },
  ],
  en: [
    { id: 'pokedex', fx: { ...VOICE_FX_DEFAULTS.en } },
    { id: 'robot', fx: { pitch: 1.0, speed: 0.95, robot: 1, metallic: 1 } },
    { id: 'deep', fx: { pitch: 0.92, speed: 0.95, robot: 0, metallic: 0.5 } },
  ],
};
// The preset with exactly these values, or null (custom)
export function presetOf(lang, values) {
  return (VOICE_PRESETS[lang] || []).find((p) => Object.keys(p.fx).every((k) => Math.abs(Number(values?.[k]) - p.fx[k]) < 1e-6)) || null;
}
const fx = { nl: { ...VOICE_FX_DEFAULTS.nl }, en: { ...VOICE_FX_DEFAULTS.en } };
export function setVoiceFx(lang, values) {
  const target = fx[lang];
  if (!target) return;
  for (const k of Object.keys(VOICE_FX_DEFAULTS[lang])) {
    const v = Number(values?.[k]);
    if (Number.isFinite(v)) target[k] = v;
  }
}
// The current effect settings (part of the key of answers saved on the ball)
export function voiceFx(lang) { return { ...(fx[lang] || fx.nl) }; }

// In-place radix-2 FFT (re/im Float64Array, length power of two)
function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

// Classic "robot voice": keep each short frame's spectrum but throw away its
// phase. The frames then line up at a fixed rate, so the speech melody becomes
// one steady monotone pitch (~150 Hz) while the words stay understandable.
function robotize(samples, rate, amount) {
  if (amount <= 0) return samples;
  const N = 512, hop = Math.max(64, Math.round(rate / 150));
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const out = new Float64Array(samples.length + N);
  const norm = new Float64Array(samples.length + N);
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let pos = 0; pos < samples.length; pos += hop) {
    for (let i = 0; i < N; i++) { re[i] = (samples[pos + i] || 0) * win[i]; im[i] = 0; }
    fft(re, im, false);
    for (let i = 0; i < N; i++) { re[i] = Math.hypot(re[i], im[i]); im[i] = 0; }   // magnitude, zero phase
    fft(re, im, true);
    for (let i = 0; i < N; i++) {
      const v = re[(i + N / 2) % N];   // centre the zero-phase pulse in the frame
      out[pos + i] += v * win[i];
      norm[pos + i] += win[i] * win[i];
    }
  }
  // Mix with the original at matched loudness
  let eIn = 1e-9, eRob = 1e-9;
  const rob = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) { rob[i] = norm[i] > 1e-6 ? out[i] / norm[i] : 0; eIn += samples[i] ** 2; eRob += rob[i] ** 2; }
  const g = Math.sqrt(eIn / eRob);
  const mixed = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) mixed[i] = (1 - amount) * samples[i] + amount * g * rob[i];
  return mixed;
}

// Pokédex-style "digital device" voice that stays easy to understand:
//  - keep the speech band (180 Hz - 6 kHz) instead of a narrow phone band
//  - +6 dB presence around 3 kHz: consonants cut through on a small speaker
//  - a very short metallic comb (2.2 ms): synthesized-device timbre
function deviceEffect(samples, rate, lang = 'nl', f = fx[lang] || fx.nl) {
  const x = robotize(Float32Array.from(samples), rate, Math.min(1, Math.max(0, f.robot)));
  biquad(x, rate, 'highpass', 180);
  biquad(x, rate, 'lowpass', 6000);
  biquad(x, rate, 'lowpass', 6000);
  biquad(x, rate, 'peak', 3000, 1.0, 6);
  const out = new Float32Array(x.length);
  const delay = Math.max(1, Math.round(rate * 0.0022));
  const fb = 0.6 * Math.min(1, Math.max(0, f.metallic));
  for (let i = 0; i < x.length; i++) {
    out[i] = x[i] + (i >= delay ? fb * out[i - delay] : 0);
  }
  // bring the level back so normalisation later has headroom
  let peak = 1e-6;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < out.length; i++) out[i] /= peak;
  return out;
}

// Talks faster or slower without changing the pitch (WSOLA): the sound is cut
// into short overlapping frames, laid closer together or further apart; each
// frame is shifted a little so its waveform lines up with the one before.
function timeStretch(x, rate, speed) {
  if (Math.abs(speed - 1) < 0.01 || x.length < rate * 0.1) return x;
  const hop = Math.round(rate * 0.015), N = hop * 2, tol = Math.round(rate * 0.0075);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);   // sums to 1 at 50% overlap
  const frames = Math.ceil(x.length / speed / hop);
  const out = new Float32Array((frames + 1) * hop);
  const at = (i) => (i >= 0 && i < x.length ? x[i] : 0);
  let prev = 0;
  for (let k = 0; k < frames; k++) {
    const want = Math.round(k * hop * speed);
    let best = want;
    if (k > 0) {
      const next = prev + hop;    // what would follow the previous frame naturally
      let bestScore = -Infinity;
      for (let d = -tol; d <= tol; d++) {
        let corr = 0, energy = 1e-6;
        for (let i = 0; i < hop; i += 2) {
          const v = at(want + d + i);
          corr += v * at(next + i);
          energy += v * v;
        }
        const score = corr / Math.sqrt(energy);
        if (score > bestScore) { bestScore = score; best = want + d; }
      }
    }
    for (let i = 0; i < N; i++) out[k * hop + i] += at(best + i) * (k === 0 && i < hop ? 1 : win[i]);
    prev = best;
  }
  return out;
}

// Two quick rising beeps + a short pause, like a device starting to talk
function pokedexBeep(rate) {
  const tone = (hz, ms) => {
    const n = Math.round((rate * ms) / 1000), t = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const env = Math.min(1, i / (rate * 0.004), (n - i) / (rate * 0.004));   // 4 ms fades
      t[i] = 0.35 * env * (Math.sin((2 * Math.PI * hz * i) / rate) > 0 ? 1 : -1) * 0.6
        + 0.35 * env * Math.sin((2 * Math.PI * hz * i) / rate) * 0.4;
    }
    return t;
  };
  const gap = (ms) => new Float32Array(Math.round((rate * ms) / 1000));
  const parts = [tone(1320, 55), gap(35), tone(1760, 75), gap(180)];
  const out = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function concat(a, b) {
  const out = new Float32Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

// Text -> Int16Array at 16 kHz.
// voice: 'pokedex' (male Piper voice + device effect + beep), 'natural'
// (female Piper voice) or 'robot' (meSpeak). A Piper voice that fails to load
// falls back to the robot voice (the result then has .fellBack = true).
// fxValues: effect settings to use instead of the current ones (presets), or
// 'plain': the voice without effects or beep, for a ball that adds them itself.
// The plain voice of the last few sentences is kept, so the same sentence
// with other effects (every preset of a Pokémon) is made only once.
const rawCache = new Map();   // `${voice}|${lang}|${text}` -> wav bytes
export async function speak(text, lang, voice = 'pokedex', onProgress, fxValues = null) {
  let wav;
  let fellBack = false;
  const key = `${voice}|${lang}|${text}`;
  if (rawCache.has(key)) {
    wav = rawCache.get(key);
  } else if (voice === 'natural' || voice === 'pokedex') {
    try {
      // Some browsers (iPad) can hang instead of failing: give up after 30 s
      // without progress and use the robot voice
      wav = await new Promise((resolve, reject) => {
        let timer;
        const arm = () => { clearTimeout(timer); timer = setTimeout(() => reject(new Error('natural voice stalled')), 30000); };
        arm();
        speakNatural(text, lang, (pct) => { arm(); onProgress?.(pct); }, voice)
          .then(resolve, reject).finally(() => clearTimeout(timer));
      });
    } catch (e) {
      killWorker('natural voice failed');   // stalled or crashed: start fresh next time
      console.warn('Natural voice failed, using the robot voice:', e);
      wav = await speakRobot(text, lang);
      fellBack = true;
    }
  } else {
    wav = await speakRobot(text, lang);
  }
  if (!fellBack && !rawCache.has(key)) {
    rawCache.set(key, wav);
    while (rawCache.size > 4) rawCache.delete(rawCache.keys().next().value);
  }
  const plain = fxValues === 'plain';   // no effects or beep: the ball adds them (0.7.37+)
  const f = (!plain && fxValues) || fx[lang] || fx.nl;
  let { samples, rate } = parseWav(wav);
  if (voice === 'pokedex' && !plain) {
    // Raise pitch + tempo a little by treating the voice as recorded faster;
    // the beep keeps its own pitch.
    const voiceAt16k = resample(deviceEffect(samples, rate, lang, f), rate * Math.min(1.3, Math.max(0.9, f.pitch)), 16000);
    const spoken = timeStretch(voiceAt16k, 16000, Math.min(1.5, Math.max(0.6, f.speed)));
    samples = concat(resample(pokedexBeep(rate), rate, 16000), spoken);
    rate = 16000;
  }
  const s16 = resample(samples, rate, 16000);
  let peak = 0.01;
  for (const v of s16) peak = Math.max(peak, Math.abs(v));
  const gain = 0.85 / peak;   // loud and clear on the small speaker
  const pcm = new Int16Array(s16.length);
  for (let i = 0; i < s16.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(s16[i] * gain * 32767)));
  // Robot voice instead of the chosen one: such an answer isn't saved on the ball
  pcm.fellBack = fellBack;
  return pcm;
}

export function preloadSpeaker() { return loadSpeaker(); }

// For tests in the console
export const _effects = { deviceEffect, pokedexBeep, robotize, timeStretch };
