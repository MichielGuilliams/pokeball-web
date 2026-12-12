// Runs the Piper voice (vits-web) away from the page, see pokedex-speech.js.
// vits-web makes a new onnxruntime session and a new phonemizer for every
// sentence and never frees them, so memory fills up after a few hundred
// answers. The page replaces this worker regularly: closing a worker frees
// everything it used.
//
// in:  { id, lib, imports, text, voiceId }
//      lib: URL of vits-web; imports: the page's import map ("onnxruntime-web" -> URL)
// out: { id, progress } while a voice downloads, then { id, wav } or { id, error }
let tts = null;

// Workers don't get the page's import map, and vits-web imports the bare name
// "onnxruntime-web" (plus "./piper-xxx.js?v=ee6e6088" next to itself). Load its source,
// put full addresses in, and start it from a blob.
async function loadLib(lib, imports) {
  const src = await (await fetch(lib)).text();
  const fixed = src
    .replace(/(["'])\.\/([\w.-]+\.js)\1/g, (m, q, file) => q + new URL(file, lib).href + q)
    .replace(/(["'])([\w@/.-]+)\1/g, (m, q, name) => (imports && name in imports ? q + imports[name] + q : m));
  const url = URL.createObjectURL(new Blob([fixed], { type: 'text/javascript' }));
  try { return await import(url); } finally { URL.revokeObjectURL(url); }
}

self.onmessage = async (e) => {
  const { id, lib, imports, text, voiceId } = e.data;
  try {
    tts ??= await loadLib(lib, imports);
    const blob = await tts.predict({ text, voiceId }, (p) => {
      if (p.total) self.postMessage({ id, progress: Math.round((100 * p.loaded) / p.total) });
    });
    const wav = await blob.arrayBuffer();
    self.postMessage({ id, wav }, [wav]);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
