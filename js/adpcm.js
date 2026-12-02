// IMA ADPCM, 4 bits per sample, low nibble first, state starts at {0, 0}.
// Must match Pokeball/main/adpcm.c exactly.

const INDEX_TABLE = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
const STEP_TABLE = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
  50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230,
  253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
  1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
  3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487,
  12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

export class AdpcmState {
  constructor() { this.predictor = 0; this.index = 0; }
}

function decodeNibble(st, code) {
  const step = STEP_TABLE[st.index];
  let diff = step >> 3;
  if (code & 4) diff += step;
  if (code & 2) diff += step >> 1;
  if (code & 1) diff += step >> 2;
  let pred = st.predictor + ((code & 8) ? -diff : diff);
  st.predictor = pred > 32767 ? 32767 : pred < -32768 ? -32768 : pred;
  const idx = st.index + INDEX_TABLE[code & 15];
  st.index = idx < 0 ? 0 : idx > 88 ? 88 : idx;
  return st.predictor;
}

function encodeSample(st, sample) {
  const step = STEP_TABLE[st.index];
  let diff = sample - st.predictor;
  let code = 0;
  if (diff < 0) { code = 8; diff = -diff; }
  if (diff >= step) { code |= 4; diff -= step; }
  if (diff >= step >> 1) { code |= 2; diff -= step >> 1; }
  if (diff >= step >> 2) code |= 1;
  decodeNibble(st, code);
  return code;
}

// bytes -> Int16Array (2 samples per byte); state continues across calls
export function adpcmDecode(st, bytes) {
  const out = new Int16Array(bytes.length * 2);
  for (let i = 0; i < bytes.length; i++) {
    out[2 * i] = decodeNibble(st, bytes[i] & 15);
    out[2 * i + 1] = decodeNibble(st, bytes[i] >> 4);
  }
  return out;
}

// Int16Array -> Uint8Array (odd length is padded with one silent sample)
export function adpcmEncode(st, pcm) {
  const n = pcm.length + (pcm.length & 1);
  const out = new Uint8Array(n / 2);
  for (let i = 0; i < n; i += 2) {
    const lo = encodeSample(st, pcm[i]);
    const hi = encodeSample(st, i + 1 < pcm.length ? pcm[i + 1] : 0);
    out[i / 2] = lo | (hi << 4);
  }
  return out;
}
