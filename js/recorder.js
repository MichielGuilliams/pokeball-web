// Records a short voice clip with the phone/PC microphone and converts it to
// the format the ball plays: 16 kHz, mono, signed 16-bit little endian.

const RATE = 16000;
const MAX_SECONDS = 2.5;

export class VoiceRecorder {
  async start() {
    this.aborted = false;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    if (this.aborted) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    this.chunks = [];
    this.rec = new MediaRecorder(this.stream);
    this.stopped = new Promise((r) => { this.rec.onstop = r; });
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.start();
    // safety stop
    this.timer = setTimeout(() => {
      if (this.rec?.state === 'recording') this.rec.stop();
    }, (MAX_SECONDS + 1.5) * 1000);
  }

  /** Stops recording and returns an Int16Array at 16 kHz. */
  async stop() {
    this.aborted = true;
    clearTimeout(this.timer);
    if (!this.rec) {
      this.stream?.getTracks().forEach((t) => t.stop());
      return new Int16Array(0);
    }
    if (this.rec.state === 'recording') this.rec.stop();
    await this.stopped;
    this.stream?.getTracks().forEach((t) => t.stop());

    const blob = new Blob(this.chunks, { type: this.rec.mimeType });
    if (!blob.size) return new Int16Array(0);
    const ctx = new AudioContext();
    let decoded;
    try {
      decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    } finally {
      ctx.close();
    }

    // Resample to 16 kHz mono
    const len = Math.ceil(decoded.duration * RATE);
    if (len <= 0) return new Int16Array(0);
    const off = new OfflineAudioContext(1, len, RATE);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start();
    const rendered = await off.startRendering();
    return toPcm16(trimAndNormalize(rendered.getChannelData(0)));
  }
}

function trimAndNormalize(x) {
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  if (peak < 0.01) return x.subarray(0, 0);
  const thr = peak * 0.08;
  let a = 0, b = x.length - 1;
  while (a < b && Math.abs(x[a]) < thr) a++;
  while (b > a && Math.abs(x[b]) < thr) b--;
  a = Math.max(0, a - RATE * 0.05);              // keep 50 ms before
  b = Math.min(x.length, b + RATE * 0.1);        // and 100 ms after
  const out = x.slice(a, Math.min(b, a + RATE * MAX_SECONDS));
  const gain = 0.9 / peak;
  // 10 ms fades against clicks
  const fade = Math.min(160, out.length / 2);
  for (let i = 0; i < out.length; i++) {
    let g = gain;
    if (i < fade) g *= i / fade;
    if (i > out.length - fade) g *= (out.length - i) / fade;
    out[i] *= g;
  }
  return out;
}

function toPcm16(f) {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
  return out;
}

/** Plays a 16 kHz PCM clip in the browser (preview). */
export function playPcm(pcm) {
  if (!pcm?.length) return;
  const ctx = new AudioContext();
  const buf = ctx.createBuffer(1, pcm.length, RATE);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.onended = () => ctx.close();
  src.start();
}
