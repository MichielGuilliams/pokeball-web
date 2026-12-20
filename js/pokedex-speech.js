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
// Whisper (multilingual). With a graphics chip that the browser can use
// (WebGPU, with 16-bit floats): whisper-small on it (~490 MB once; hears
// Dutch-accented names much better: "For alligator." where base wrote "But I
// like it.", and ~20x faster than small on the processor). Otherwise
// whisper-base on the processor (~80 MB once).
const WHISPER_GPU = { model: 'onnx-community/whisper-small', opts: { device: 'webgpu', dtype: { encoder_model: 'fp16', decoder_model_merged: 'fp16' } } };
const WHISPER_CPU = { model: 'onnx-community/whisper-base', opts: {} };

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

// For tests in the console: another Whisper model (e.g. 'onnx-community/whisper-small')
let forcedListener = null;
export function _useWhisperModel(model, opts = {}) { forcedListener = model ? { model, opts } : null; asrPromise = null; nameIndex = null; silence = null; }
export let listenerInfo = '';   // which model runs where, e.g. "whisper-small (webgpu)"

async function gpuUsable() {
  try {
    const a = navigator.gpu && await navigator.gpu.requestAdapter();
    return !!a && a.features.has('shader-f16');
  } catch { return false; }
}

// onProgress(percent 0..100) while the model downloads (first time only)
export function loadListener(onProgress) {
  if (!asrPromise) {
    asrPromise = (async () => {
      const { pipeline } = await import(LIB_TRANSFORMERS);
      const load = (w) => {
        const files = new Map();   // file -> [loaded, total]
        return pipeline('automatic-speech-recognition', w.model, {
          ...w.opts,
          progress_callback: (p) => {
            if (p.status !== 'progress' || !p.total) return;
            files.set(p.file, [p.loaded, p.total]);
            let loaded = 0, total = 0;
            for (const [l, t] of files.values()) { loaded += l; total += t; }
            onProgress?.(Math.round((100 * loaded) / total));
          },
        });
      };
      let w = forcedListener || (await gpuUsable() ? WHISPER_GPU : WHISPER_CPU);
      let asr;
      try {
        asr = await load(w);
      } catch (e) {
        if (w !== WHISPER_GPU) throw e;
        console.warn('Pokédex: Whisper on the graphics chip failed, using the processor', e);
        w = WHISPER_CPU;
        asr = await load(w);
      }
      listenerInfo = `${w.model.split('/').pop()} (${w.opts.device || 'wasm'})`;
      console.log('Pokédex: listening with ' + listenerInfo);
      return asr;
    })();
    asrPromise.catch(() => { asrPromise = null; });   // allow a retry
  }
  return asrPromise;
}

// samples: Float32Array, 16 kHz mono. lang: 'nl' | 'en'
export async function transcribe(samples, lang, onProgress) {
  const asr = await loadListener(onProgress);
  // Only a name or a game is said: stop after 24 tokens (Whisper sometimes
  // repeats "Toe, Toe, Toe, ..." to its limit, seconds for nothing)
  const out = await asr(samples, { language: lang === 'nl' ? 'dutch' : 'english', task: 'transcribe', max_new_tokens: 24 });
  return (out.text || '').trim();
}

// ------------------------------------------------------------ which Pokémon was said

// Only a Pokémon name is said, so the recording is compared with the names
// themselves (like DidierRLopes/pokedex-esp32). Whisper gives, for any name,
// "how likely is it that this audio says 'Totodile'?":
//   lp    = log-probability of the name's tokens + "the name ends here"
//           (end of text or a punctuation mark, so "Mew" doesn't win on "Mewtwo")
//   prior = the same for silence: how easily Whisper writes the name anyway
//           (long names autocomplete: "Duraludon" after "Dur"); half of it is
//           taken off: sound = lp - prior/2
// The candidates come from two sides:
//   text:  the names that sound like Whisper's transcripts (pokedex-brain.js
//          rankPokemon, best first; candidates argument)
//   sound: a beam search through the names token by token on sound alone
//          (the BEAM best partial names per step), so a name is found even
//          when both transcripts are nonsense ("Squirtle" -> "It's a good one."
//          / "het goeie")
//   score = sound - RANK_WEIGHT x place in the text ranking (MISS_RANK when
//           the text side didn't have it)
// Real recordings: scoring all 1025 names on sound alone found 3 out of 4;
// the text side found 3 out of 4; together all 4.
// Best first: [{ slug, text, lp, prior, sound, mean, rank, score }].
// names: [{ slug, text, alts }] (all Pokémon; alts: other spellings, the best
// one counts); candidates: slugs, best first.
const PRIOR_WEIGHT = 0.5;
const RANK_WEIGHT = 1;
const tune = { MISS_RANK: 6, BEAM: 12 };   // export for tests in the console
export const _recogniseTune = tune;
let nameIndex = null;   // { prefix, endIds, bySlug, root, count } for this model + list
let silence = null;     // decoder state for 1 s of silence (its results are kept)

// The names as a tree of tokens: node { ids, kids: Map(token -> node), slugs }
async function buildNameIndex(asr, names) {
  const gc = asr.model.generation_config || {};
  const tok = (text) => Array.from(asr.tokenizer.encode(text, { add_special_tokens: false }));
  const prefix = [
    gc.decoder_start_token_id ?? 50258,
    gc.lang_to_id?.['<|en|>'] ?? 50259,
    gc.task_to_id?.transcribe ?? 50359,
    gc.no_timestamps_token_id ?? 50363,
  ];
  const eos = Array.isArray(gc.eos_token_id) ? gc.eos_token_id[0] : gc.eos_token_id ?? 50257;
  const endIds = [eos, ...new Set(['.', '!', '?', ','].flatMap((p) => tok(p).slice(0, 1)))];
  const bySlug = new Map();
  const root = { ids: [], kids: new Map(), slugs: [] };
  for (const n of names) {
    // the written name and its sounds-like spellings ("Feraligatr", "Fer al ligator")
    const spells = [...new Set([n.text, ...(n.alts || [])])].map((t) => tok(' ' + t));
    bySlug.set(n.slug, { ...n, spells });
    for (const ids of spells) {
      let node = root;
      for (const [i, t] of ids.entries()) {
        if (!node.kids.has(t)) node.kids.set(t, { ids: ids.slice(0, i + 1), kids: new Map(), slugs: [] });
        node = node.kids.get(t);
      }
      if (!node.slugs.includes(n.slug)) node.slugs.push(n.slug);
    }
  }
  return { prefix, endIds, bySlug, root, count: names.length };
}

// Log-probabilities of the next token at position pos of decoder logits [1, L, V]
function logProbsAt(logits, pos) {
  const V = logits.dims[2], data = logits.data, off = pos * V;
  let max = -Infinity;
  for (let i = 0; i < V; i++) if (data[off + i] > max) max = data[off + i];
  let sum = 0;
  for (let i = 0; i < V; i++) sum += Math.exp(data[off + i] - max);
  const lse = max + Math.log(sum);
  return (id) => data[off + id] - lse;
}

// The recording through the encoder and the prefix through the decoder once
// (when first needed). at(node) then gives, after that part of a name: the
// log-probability of each next token in the tree (kid) and of "the name ends
// here" (end). One decoder pass (reusing the prefix cache) fills a node and
// all nodes above it. saved: results kept from before ({ "ids": [end, [[token, lp]...]] }).
function decoderState(asr, Tensor, samples, saved = null) {
  const { prefix, endIds, root } = nameIndex;
  const stats = new Map();   // node -> { kid: Map(token -> lp), end }
  const free = (t) => { if (t?.location === 'gpu-buffer') t.dispose(); };
  const ids64 = (ids) => new Tensor('int64', BigInt64Array.from(ids, (v) => BigInt(v)), [1, ids.length]);
  const fill = (node, lp) => {
    const v = endIds.map(lp);
    const m = Math.max(...v);
    stats.set(node, { kid: new Map([...node.kids.keys()].map((t) => [t, lp(t)])), end: m + Math.log(v.reduce((a, x) => a + Math.exp(x - m), 0)) });
  };
  for (const [key, [end, kids]] of Object.entries(saved || {})) {
    let n = root;
    for (const t of key ? key.split(',').map(Number) : []) n = n?.kids.get(t);
    if (n && kids.length === n.kids.size && kids.every(([t]) => n.kids.has(t))) stats.set(n, { end, kid: new Map(kids) });
  }
  let ready = null;   // { encoder_outputs, cache, cacheTensors }
  const init = async () => {
    const { input_features } = await asr.processor(samples);
    const { encoder_outputs } = await asr.model._prepare_encoder_decoder_kwargs_for_generation({
      inputs_tensor: input_features, model_inputs: { input_features }, model_input_name: 'input_features',
      generation_config: { guidance_scale: null },
    });
    const prefixOut = await asr.model.forward({ encoder_outputs, decoder_input_ids: ids64(prefix) });
    get.passes++;
    const cache = asr.model.getPastKeyValues(prefixOut, null);
    if (!stats.has(root)) fill(root, logProbsAt(prefixOut.logits, prefix.length - 1));
    return { encoder_outputs, cache, cacheTensors: new Set(Object.values(cache)) };
  };
  const get = async (node) => {
    if (!stats.has(node)) {
      ready ??= init();
      const { encoder_outputs, cache, cacheTensors } = await ready;
      if (!stats.has(node)) {
        const out = await asr.model.forward({ encoder_outputs, decoder_input_ids: ids64(node.ids), past_key_values: cache });
        get.passes++;
        // On the graphics chip (WebGPU) the new cache this pass returns stays in
        // GPU memory until freed: free it (only the logits are used)
        for (const [k, v] of Object.entries(out)) if (k.startsWith('present') && !cacheTensors.has(v)) free(v);
        let n = root;
        for (const [i, t] of node.ids.entries()) {
          n = n.kids.get(t);
          if (!stats.has(n)) fill(n, logProbsAt(out.logits, i));
        }
      }
    }
    return stats.get(node);
  };
  get.passes = 0;
  get.save = () => Object.fromEntries([...stats].map(([n, st]) => [n.ids.join(','), [st.end, [...st.kid]]]));
  get.dispose = async () => {
    if (!ready) return;
    const { encoder_outputs, cacheTensors } = await ready;
    for (const t of cacheTensors) free(t);
    free(encoder_outputs);
  };
  return get;
}

// The silence results don't depend on the recording: computed for every name
// once and shipped per model (data/whisper-silence-<model>.json, made with
// _silenceAll() in the console), plus what this browser computed itself
// (new Pokémon), kept in localStorage
const silenceFile = () => `../data/whisper-silence-${listenerInfo.replace(/[^a-z0-9]+/gi, '-').replace(/-$/, '')}.json`;
const silenceKey = () => `pokedex-silence:${listenerInfo}`;
async function loadSilence() {
  let shipped = {};
  try {
    const r = await fetch(new URL(silenceFile(), import.meta.url));
    if (r.ok) shipped = await r.json();
  } catch { /* computed while playing */ }
  let own = {};
  try { own = JSON.parse(localStorage.getItem(silenceKey()) || '{}'); } catch { /* none */ }
  return { ...shipped, ...own };
}
function saveSilence(state, shipped) {
  // only what the shipped file doesn't have
  const own = Object.fromEntries(Object.entries(state.save()).filter(([k]) => !(k in shipped)));
  try { localStorage.setItem(silenceKey(), JSON.stringify(own)); } catch { /* full: computed again next time */ }
}

// For the console: computes the silence results for every name and returns
// them (JSON) to save as data/whisper-silence-<model>.json
export async function _silenceAll() {
  const asr = await loadListener();
  const { Tensor } = await import(LIB_TRANSFORMERS);
  const names = await (await import('./pokedex-brain.js?v=fbf6bef0')).writtenNames();
  if (!nameIndex) nameIndex = { ...(await buildNameIndex(asr, names)), key: names.length + ':0' };
  const quiet = decoderState(asr, Tensor, new Float32Array(16000));
  const walk = async (node) => {
    if (!node.kids.size) { await quiet(node); return; }
    for (const kid of node.kids.values()) await walk(kid);
    await quiet(node);
  };
  await walk(nameIndex.root);
  await quiet.dispose();
  return { file: silenceFile(), passes: quiet.passes, json: JSON.stringify(quiet.save()) };
}

export async function recogniseName(samples, names, candidates = []) {
  const asr = await loadListener();
  const { Tensor } = await import(LIB_TRANSFORMERS);
  const key = names.length + ':' + names.reduce((a, n) => a + (n.alts?.length || 0), 0);
  if (!nameIndex || nameIndex.key !== key) { nameIndex = { ...(await buildNameIndex(asr, names)), key }; silence = null; }
  const { bySlug, root } = nameIndex;
  const audio = decoderState(asr, Tensor, samples);
  if (!silence) {
    const shipped = await loadSilence();
    silence = decoderState(asr, Tensor, new Float32Array(16000), shipped);
    silence.shipped = shipped;
  }
  const quiet = silence;
  const quietBefore = quiet.passes;
  try {
    const step = async (node, t) => [(await audio(node)).kid.get(t), (await quiet(node)).kid.get(t)];
    const ends = async (node) => [(await audio(node)).end, (await quiet(node)).end];

    // Sound side: beam search through the tree
    const found = new Map();   // slug -> sound
    let beam = [{ node: root, s: 0 }];
    while (beam.length) {
      const next = [];
      for (const { node, s } of beam) {
        if (node.slugs.length) {
          const [a, q] = await ends(node);
          for (const slug of node.slugs) found.set(slug, Math.max(found.get(slug) ?? -Infinity, s + a - PRIOR_WEIGHT * q));
        }
        for (const t of node.kids.keys()) {
          const [a, q] = await step(node, t);
          next.push({ node: node.kids.get(t), s: s + a - PRIOR_WEIGHT * q });
        }
      }
      beam = next.sort((x, y) => y.s - x.s).slice(0, tune.BEAM);
    }
    const bySound = [...found.entries()].sort((x, y) => y[1] - x[1]).slice(0, tune.BEAM).map(([slug]) => slug);

    // Both sides scored in full
    const out = [];
    for (const slug of new Set([...candidates, ...bySound])) {
      const n = bySlug.get(slug);
      if (!n) continue;
      let best = null;   // the best-sounding spelling
      for (const ids of n.spells) {
        let node = root, lp = 0, prior = 0;
        for (const t of ids) {
          const [a, q] = await step(node, t);
          lp += a; prior += q;
          node = node.kids.get(t);
        }
        const [a, q] = await ends(node);
        lp += a; prior += q;
        const sound = lp - PRIOR_WEIGHT * prior;
        if (!best || sound > best.sound) best = { lp, prior, sound, mean: lp / (ids.length + 1) };
      }
      const i = candidates.indexOf(slug);
      const rank = i < 0 ? tune.MISS_RANK : i;
      out.push({ slug, text: n.text, ...best, rank: i, soundRank: bySound.indexOf(slug), score: best.sound - RANK_WEIGHT * rank });
    }
    const ranked = out.sort((a, b) => b.score - a.score);
    ranked.passes = { audio: audio.passes, silence: quiet.passes - quietBefore };   // decoder passes (speed)
    if (ranked.passes.silence) saveSilence(quiet, quiet.shipped);
    return ranked;
  } finally {
    audio.dispose();   // graphics memory (the silence state is kept)
  }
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
          if (name === './ESpeak.js') return ESpeak;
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
    const url = new URL('./piper-worker.js?v=fbf6bef0', import.meta.url);
    if (self.crossOriginIsolated) url.search = (url.search ? url.search + '&' : '?') + 'isolate';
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
