// Pokédex flow in the web app:
//   ball records -> MIC packets (ADPCM) -> Whisper -> question -> PokéAPI answer
//   -> robot voice -> ADPCM -> upload "answer.adp" -> {"cmd":"pokedex_answer"}
//
// Events (CustomEvent detail):
//   'status'  { state: 'listening' | 'loading' (pct) | 'transcribing' | 'thinking' | 'speaking' | 'sending' | 'idle' }
//   'question' { text }      'answer' { text, pokemon, kind }      'error' { message }
import { AdpcmState, adpcmDecode, adpcmEncode } from './adpcm.js?v=78a37e0a';
import { answerQuestion } from './pokedex-brain.js?v=78a37e0a';
import { loadListener, preloadNaturalVoice, preloadSpeaker, speak, transcribe } from './pokedex-speech.js?v=78a37e0a';

const MIC_START = 1, MIC_DATA = 2, MIC_END = 3, MIC_CANCEL = 4;

export class Pokedex extends EventTarget {
  // getVoice() -> 'pokedex' | 'natural' | 'robot'
  constructor(ble, getLang, getVoice = () => 'pokedex') {
    super();
    this.ble = ble;
    this.getLang = getLang;
    this.getVoice = getVoice;
    this.busy = false;
    this.rec = null;   // { st, chunks, nextSeq, lost }
    ble.addEventListener('mic', (e) => this._onMic(e.detail));
  }

  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  // Downloads the speech model and the voice ahead of the first question.
  // onProgress(percent) covers both downloads.
  async prepare(onProgress, lang = this.getLang()) {
    const part = [0, 0];
    const report = () => onProgress?.(Math.round((part[0] + part[1]) / 2));
    const v = this.getVoice();
    const voice = v === 'natural' || v === 'pokedex'
      ? preloadNaturalVoice(lang, (p) => { part[1] = p; report(); }, v)
      : preloadSpeaker().then(() => { part[1] = 100; report(); });
    await Promise.all([loadListener((p) => { part[0] = p; report(); }), voice]);
  }

  // prepare() once per voice + language; later calls reuse the same download
  ensurePrepared(onProgress, lang = this.getLang()) {
    const key = `${this.getVoice()}:${lang}`;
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
      this.rec = { st: new AdpcmState(), chunks: [], nextSeq: (seq + 1) & 255, lost: false, purpose };
      this._emit('status', { state: 'listening' });
    } else if (type === MIC_DATA && this.rec) {
      if (seq !== this.rec.nextSeq) this.rec.lost = true;
      this.rec.nextSeq = (seq + 1) & 255;
      this.rec.chunks.push(adpcmDecode(this.rec.st, payload));
    } else if (type === MIC_END && this.rec) {
      const rec = this.rec;
      this.rec = null;
      if (rec.purpose === 1) this._command(rec);
      else this._process(rec);
    } else if (type === MIC_CANCEL) {
      this.rec = null;
      this._emit('status', { state: 'idle' });
    }
  }

  _samples(rec) {
    const total = rec.chunks.reduce((a, c) => a + c.length, 0);
    const samples = new Float32Array(total);
    let o = 0;
    for (const c of rec.chunks) { for (let i = 0; i < c.length; i++) samples[o + i] = c[i] / 32768; o += c.length; }
    return samples;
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
      const total = rec.chunks.reduce((a, c) => a + c.length, 0);
      const samples = new Float32Array(total);
      let o = 0;
      for (const c of rec.chunks) { for (let i = 0; i < c.length; i++) samples[o + i] = c[i] / 32768; o += c.length; }

      this._emit('status', { state: 'transcribing' });
      const text = await transcribe(samples, lang, (pct) => this._emit('status', { state: 'loading', pct }));
      // Pokémon names are English words: an English pass writes them much better
      // ("Pikachu" instead of "pikatsjoe"). The question words come from the first pass.
      const alsoHeard = lang === 'nl' ? [await transcribe(samples, 'en')] : [];
      this._emit('question', { text, alsoHeard });
      await this._reply(text, lang, alsoHeard);
    } catch (e) {
      console.error(e);
      this._emit('error', { message: e.message || String(e) });
      try { await this.ble.command({ cmd: 'pokedex_answer', ok: false }); } catch { /* disconnected */ }
    } finally {
      this.busy = false;
      this._emit('status', { state: 'idle' });
    }
  }

  // Answers a typed question too (plays on the ball).
  async ask(text) {
    if (this.busy) return;
    this.busy = true;
    try {
      this._emit('question', { text });
      await this._reply(text, this.getLang());
    } catch (e) {
      this._emit('error', { message: e.message || String(e) });
      throw e;
    } finally {
      this.busy = false;
      this._emit('status', { state: 'idle' });
    }
  }

  async _reply(text, lang, alsoHeard = []) {
    this._emit('status', { state: 'thinking' });
    const answer = text
      ? await answerQuestion(text, lang, alsoHeard)
      : { pokemon: null, kind: null, text: lang === 'nl' ? 'Geen vraag gehoord. Houd de knop ingedrukt en probeer opnieuw.' : 'I did not hear anything. Hold the button and ask again!' };
    this._emit('answer', answer);

    await this._speakAndSend(answer.say || answer.text, lang);
  }

  // play: the ball plays it right away (voice test), instead of only as the
  // answer the Pokédex game is waiting for
  async _speakAndSend(text, lang, play = false) {
    this._emit('status', { state: 'speaking' });
    const pcm = await speak(text, lang, this.getVoice(),
      (pct) => this._emit('status', { state: 'loadingVoice', pct }));
    const bytes = adpcmEncode(new AdpcmState(), pcm);

    this._emit('status', { state: 'sending' });
    await this.ble.transfer('file', bytes, { path: 'answer.adp' });
    await this.ble.command(play ? { cmd: 'pokedex_answer', ok: true, play: true } : { cmd: 'pokedex_answer', ok: true });
  }

  // Plays a sample sentence in the current voice on the ball (voice settings)
  async demo(lang = this.getLang()) {
    if (this.busy) return;
    this.busy = true;
    try {
      await this._speakAndSend(lang === 'nl'
        ? 'Pokédex actief. Piekatsjoe. Type: elektrisch. Lengte: 40 centimeter. Gewicht: 6 kilo. Evolueert in Raitsjoe.'
        : 'Hello! I am the Pokédex. Pikachu, the Mouse Pokémon. It is an electric type Pokémon.', lang, true);
      this._emit('status', { state: 'idle' });
    } catch (e) {
      this._emit('error', { message: e.message || String(e) });   // stays visible under the button
      throw e;
    } finally {
      this.busy = false;
    }
  }
}
