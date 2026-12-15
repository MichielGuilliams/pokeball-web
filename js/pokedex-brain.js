// Pokédex "brain": finds the Pokémon and the kind of question in a sentence
// and builds a spoken answer from PokéAPI data. No AI, no account.
//
//   answerQuestion("hoe groot is pikatsjoe", "nl")
//     -> { pokemon: "Pikachu", kind: "size", text: "Pikachu is 40 centimeter groot." }

const API = 'https://pokeapi.co/api/v2/';
const CACHE_PREFIX = 'pokeapi:';

// ------------------------------------------------------------ PokéAPI (cached)

const memCache = new Map();

async function getJson(url) {
  if (memCache.has(url)) return memCache.get(url);
  try {
    const saved = localStorage.getItem(CACHE_PREFIX + url);
    if (saved) { const v = JSON.parse(saved); memCache.set(url, v); return v; }
  } catch { /* storage blocked or full */ }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`PokéAPI ${r.status}`);
  const v = await r.json();
  memCache.set(url, v);
  return v;
}

// Keeps only the fields we use, so localStorage stays small (PokéAPI asks
// clients to cache; their data rarely changes).
function remember(url, value) {
  memCache.set(url, value);
  try { localStorage.setItem(CACHE_PREFIX + url, JSON.stringify(value)); } catch { /* full */ }
  return value;
}

async function speciesList() {
  const url = API + 'pokemon-species?limit=2000';
  const cached = memCache.get(url) ?? (() => {
    try { return JSON.parse(localStorage.getItem(CACHE_PREFIX + url)); } catch { return null; }
  })();
  if (cached) return cached;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`PokéAPI ${r.status}`);
  const names = (await r.json()).results.map((x) => x.name);
  return remember(url, names);
}

async function pokemonInfo(slug) {
  const key = API + 'pokedex-info3/' + slug;   // our own combined cache entry (v2: + genus)
  const cached = memCache.get(key) ?? (() => {
    try { return JSON.parse(localStorage.getItem(CACHE_PREFIX + key)); } catch { return null; }
  })();
  if (cached) return cached;

  const species = await getJson(API + 'pokemon-species/' + slug);
  const variety = species.varieties.find((v) => v.is_default) || species.varieties[0];
  const pokemon = await getJson(variety.pokemon.url);
  const chainUrl = species.evolution_chain?.url || null;
  const chain = chainUrl ? await getJson(chainUrl) : null;

  // Evolution: find this species in the chain, note parent and children
  let prev = null, next = [];
  if (chain?.chain) {
    (function walk(node, parent) {
      if (node.species.name === slug) {
        prev = parent ? parent.species.name : null;
        next = node.evolves_to.map((c) => ({ name: c.species.name, level: c.evolution_details?.[0]?.min_level ?? null }));
        return true;
      }
      return node.evolves_to.some((c) => walk(c, node));
    })(chain.chain, null);
  }

  const flavor = species.flavor_text_entries.find((f) => f.language.name === 'en');
  const info = {
    slug,
    id: species.id,
    name: species.names.find((n) => n.language.name === 'en')?.name || titleCase(slug),
    types: pokemon.types.sort((a, b) => a.slot - b.slot).map((t) => t.type.name),
    heightDm: pokemon.height,
    weightHg: pokemon.weight,
    color: species.color?.name || null,
    habitat: species.habitat?.name || null,
    abilities: pokemon.abilities.filter((a) => !a.is_hidden).map((a) => a.ability.name),
    legendary: species.is_legendary,
    mythical: species.is_mythical,
    prev,
    next,
    genusEn: species.genera?.find((g) => g.language.name === 'en')?.genus || null,   // "Mouse Pokémon"
    flavorEn: flavor ? flavor.flavor_text.replace(/[\f\n\r­]+/g, ' ').replace(/\s+/g, ' ').replace(/POK[ÉéE]MON/g, 'Pokémon').trim() : null,
  };
  memCache.delete(API + 'pokemon-species/' + slug);
  memCache.delete(variety.pokemon.url);
  if (chainUrl && memCache.size > 60) memCache.delete(chainUrl);
  return remember(key, info);
}

const titleCase = (s) => s.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

const nameToSlug = new Map();   // display name -> slug, for pronunciation

async function displayName(slug) {
  let name;
  try { name = (await pokemonInfo(slug)).name; } catch { name = titleCase(slug); }
  nameToSlug.set(name, slug);
  return name;
}

// ------------------------------------------------------------ text matching

function normalize(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Rough phonetic folding so Dutch spellings of English names still match
// ("pikatsjoe" -> "pikachu", "sjarmander" -> "charmander", "ievie" -> "eevee")
function fold(s) {
  return s.replace(/tsj/g, 'ch').replace(/sj/g, 'sh').replace(/dzj/g, 'j').replace(/zj/g, 'j')
    .replace(/oe/g, 'u').replace(/ij/g, 'ai').replace(/ei/g, 'ai').replace(/ie/g, 'i').replace(/ee/g, 'i')
    .replace(/ou/g, 'au').replace(/aa/g, 'a').replace(/oo/g, 'u').replace(/ew/g, 'u').replace(/uu/g, 'u')
    .replace(/ph/g, 'f').replace(/qu/g, 'kw').replace(/x/g, 'ks').replace(/ck/g, 'k').replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k').replace(/y/g, 'i').replace(/(.)\1+/g, '$1');
}

// Consonant "skeleton": first letter + consonants, with similar sounds merged.
// Robust to vowels the recogniser gets wrong ("bulbasour" ~ "bulbasaur").
function skeleton(f) {
  const map = { p: 'b', t: 'd', g: 'k', q: 'k', f: 'v', w: 'v', z: 's', j: 'i', h: '' };
  // A leading vowel counts as "a vowel": "evi", "ivi", "eve" all start alike
  let out = 'aeiou'.includes(f[0]) ? 'a' : (f[0] || '');
  for (const ch of f.slice(1)) {
    if ('aeiou'.includes(ch)) continue;
    out += map[ch] ?? ch;
  }
  return out.replace(/(.)\1+/g, '$1');
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

// Edit distance where sounds that are easily heard as each other cost less:
// t/d, p/b, k/g, f/v, s/z, m/n (0.2), one vowel for another (0.5), a missing
// or extra l, r (0.4) or vowel (0.5). "dododi" is then close to "totodile".
const SOUND_GROUP = { t: 'd', d: 'd', p: 'b', b: 'b', k: 'g', g: 'g', f: 'v', v: 'v', s: 'z', z: 'z', m: 'n', n: 'n' };
const isVowel = (ch) => 'aeiou'.includes(ch);
function subCost(x, y) {
  if (x === y) return 0;
  if (isVowel(x) && isVowel(y)) return 0.5;
  if (SOUND_GROUP[x] && SOUND_GROUP[x] === SOUND_GROUP[y]) return 0.2;
  return 1;
}
const gapCost = (ch) => (ch === 'l' || ch === 'r' ? 0.4 : isVowel(ch) || ch === 'h' ? 0.5 : 1);   // "dile" heard as "die"
function soundDistance(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  let prev = [0];
  for (let j = 1; j <= n; j++) prev[j] = prev[j - 1] + gapCost(b[j - 1]);
  for (let i = 1; i <= m; i++) {
    const cur = [prev[0] + gapCost(a[i - 1])];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + gapCost(a[i - 1]), cur[j - 1] + gapCost(b[j - 1]), prev[j - 1] + subCost(a[i - 1], b[j - 1]));
    }
    prev = cur;
  }
  return prev[n];
}

// How Whisper tends to write popular names in a Dutch sentence. Spaces don't
// matter (words are joined before matching); these also go through fold().
const ALIASES = {
  pikachu: ['pikatsjoe', 'pikatsju', 'pikachoe', 'pikatjoe', 'pikachew', 'piekatsjoe', 'pikasjoe'],
  pichu: ['pitsjoe', 'pichoe', 'pietsjoe'],
  raichu: ['raitsjoe', 'raichoe', 'reitsjoe', 'rijtsjoe'],
  charmander: ['sjarmander', 'sharmander', 'charmender', 'sjarmender', 'karmander', 'tsjarmander'],
  charmeleon: ['sjarmeleon', 'charmilion', 'sjarmelion'],
  charizard: ['sjarizard', 'charizart', 'sjarizart', 'charisard', 'karizard', 'tsjarizard'],
  bulbasaur: ['bulbasaurus', 'boelbasaur', 'bulbasour', 'bulbazaur', 'bulbasaurs', 'boelbasoor'],
  ivysaur: ['ivysaurus', 'aivysaur', 'aivisoor'],
  venusaur: ['venusaurus', 'venusoor'],
  squirtle: ['skwirtel', 'skwirtl', 'squirrel', 'skwortel', 'squirtel', 'skweurtel'],
  wartortle: ['wortortel', 'wartortel'],
  blastoise: ['blastoys', 'blastois', 'blastoos', 'blasttoys'],
  eevee: ['ievie', 'evie', 'eevie', 'ievee', 'evi', 'iefie', 'ivi', 'ev', 'eve', 'evy', 'evee', 'ievi', 'ifi',
    'iffy', 'ivy', 'yvie', 'eefie', 'eevey', 'evey', 'ive', 'iefi', 'e v', 'i v', 'eevi', 'efie', 'iebie'],
  vaporeon: ['vaporion', 'veporion'],
  jolteon: ['joltion', 'djoltion'],
  flareon: ['flarion', 'flerion'],
  umbreon: ['umbrion', 'oembrion'],
  espeon: ['espion', 'espie on'],
  sylveon: ['sylvion', 'silveon', 'silvion'],
  leafeon: ['liefion', 'leafion'],
  glaceon: ['glaasion', 'glesion'],
  jigglypuff: ['jigglypuf', 'djiggelpuf', 'jiggelpuf', 'gigglypuff', 'djigglipuf', 'jiggliepuf'],
  snorlax: ['snorlex', 'snorlaks', 'snorleks'],
  mewtwo: ['mewtwee', 'mjoetwee', 'mewtoe', 'mutwo', 'mjoetoe', 'mieuwtwee'],
  mew: ['mjoe', 'mjoeh', 'mieuw', 'meeuw', 'mju', 'mieu'],
  abra: ['abra', 'abbra', 'abrah'],
  muk: ['mok', 'muck'],
  ekans: ['ekens', 'iekens', 'eekans'],
  natu: ['natoe', 'nato'],
  xatu: ['zatoe', 'ksatoe'],
  psyduck: ['saidak', 'saiduk', 'psydak', 'sajdak', 'saiduck'],
  meowth: ['miauw', 'mieauw', 'meowt', 'miaauw', 'mjauw'],
  gengar: ['genger', 'gengaar', 'djengar'],
  gastly: ['gastlie', 'gestlie'],
  haunter: ['hounter', 'haunder'],
  lucario: ['loekario', 'lukario', 'loekaario'],
  riolu: ['rioloe', 'riolo'],
  gyarados: ['gyaradoos', 'jaradoos', 'giaradoos', 'gjaradoos'],
  magikarp: ['magikarper', 'medjikarp', 'madjikarp', 'magiekarp'],
  onix: ['oniks', 'onyx'],
  geodude: ['djiodoed', 'geodoed', 'djiodude'],
  vulpix: ['vulpiks', 'voelpiks'],
  ditto: ['dito', 'ditoo'],
  togepi: ['togepie', 'toguepi', 'toogepie'],
  lapras: ['lapres', 'lapraas'],
  dragonite: ['dragonait', 'dragonaait', 'dregonait'],
  dratini: ['dratinie', 'dretinie'],
  dragonair: ['dragoner', 'dragonaar'],
  mimikyu: ['mimikjoe', 'mimikiu', 'mimiekjoe'],
  piplup: ['piplop', 'pieplop'],
  totodile: ['totodail', 'totodiel'],
  cyndaquil: ['syndakwil', 'sindakwil'],
  chikorita: ['tsjikorita', 'sjikorita'],
  butterfree: ['butterfrie', 'botterfrie', 'baterfrie'],
  caterpie: ['katerpie', 'keterpie'],
  pidgey: ['pidzjie', 'pitsjie', 'pidgie'],
  rattata: ['ratata', 'rattatta'],
  clefairy: ['kleferie', 'clefferie', 'klefeerie'],
  machop: ['matsjop', 'mechop'],
  slowpoke: ['slowpook', 'sloopoke', 'slopoke'],
  magnemite: ['magnemait', 'megnemait'],
  cubone: ['kjoebone', 'kjoebon', 'cubon'],
  scyther: ['saither', 'saaither', 'saider'],
  jynx: ['jinks', 'djinks'],
  porygon: ['porigon', 'porrigon'],
  omanyte: ['omanait', 'omaniet'],
  aerodactyl: ['aerodaktiel', 'erodaktiel', 'aerodactiel'],
  articuno: ['artikoeno', 'artikuno'],
  zapdos: ['zapdoos', 'zepdos'],
  moltres: ['moltris', 'moltrez'],
  lugia: ['loegia', 'lugiaa', 'loedjia'],
  'ho-oh': ['hooh', 'hoo', 'hoho'],
  celebi: ['selebi', 'selebie'],
  rayquaza: ['reikwaza', 'rajkwaza', 'reikwasa'],
  kyogre: ['kajogre', 'kiogre', 'kajoger'],
  groudon: ['grawdon', 'groedon', 'graudon'],
  arceus: ['arseus', 'arkeus', 'arsius'],
  reshiram: ['resjiram', 'reshieram'],
  garchomp: ['gartsjomp', 'garsjomp'],
  pachirisu: ['patsjirisoe', 'pachirisoe'],
  oshawott: ['osjawot', 'oshawot'],
  froakie: ['frokie', 'froukie'],
  greninja: ['greninnja', 'greninsja'],
  zorua: ['zoroea', 'zorrua'],
  sobble: ['sobel', 'sobbel'],
  scorbunny: ['skorbunny', 'skorbanie', 'scorbannie'],
  grookey: ['groekie', 'groekey'],
  fuecoco: ['foekoko', 'fuekoko'],
  quaxly: ['kwaksly', 'kwakslie'],
  sprigatito: ['sprigatieto'],
  pawmi: ['pomie', 'pawmie'],
  snom: ['snomm'],
  wooper: ['woeper', 'woeepr'],
  marill: ['merill', 'marril'],
  azumarill: ['azoemarill'],
  hoothoot: ['hoethoet'],
  togekiss: ['togekis'],
  rowlet: ['raulet', 'roulet'],
  litten: ['litn', 'littn'],
  popplio: ['poplio', 'popplioo'],
  mudkip: ['modkip', 'moedkip'],
  torchic: ['tortsjik', 'torchik'],
  treecko: ['triekoo', 'trieko'],
  turtwig: ['turtwick', 'teurtwig'],
  chimchar: ['tsjimtsjar', 'chimtsjar'],
  bidoof: ['bidoef'],
  zubat: ['zoebat'],
  mankey: ['menkie', 'mankie'],
  growlithe: ['growlait', 'grauleis'],
  arcanine: ['arkanain', 'arcanain'],
  poliwag: ['poliwak', 'poliewag'],
  kadabra: ['kadabra'],
  alakazam: ['alakazem', 'alakazaam'],
  dugtrio: ['dugtrio', 'doegtrio'],
  diglett: ['diglet', 'dikglet'],
  koffing: ['koffing'],
  weezing: ['wiezing'],
  tangela: ['tangela'],
  kangaskhan: ['kangaskan'],
  starmie: ['starmie'],
  staryu: ['starjoe'],
  electabuzz: ['elektabuz', 'elektaboez'],
  magmar: ['magmaar'],
  tauros: ['tauros', 'touros'],
  kabuto: ['kaboeto'],
  sudowoodo: ['soedowoedo'],
  wobbuffet: ['wobbufet', 'wobbuffet'],
  pancham: ['pantsjam'],
  dedenne: ['dedenne'],
};

// Words that are part of the question, never part of a name
const STOPWORDS = new Set((
  'hoe wat wie waar welk welke wanneer waarom is een de het van in op en of hij zij ze die dat dit ' +
  'groot grote zwaar weegt kleur type soort woont leeft evolueert wordt komt uit over vertel iets mij me ik ' +
  'kan heeft hebben zijn er nog eens alsjeblieft pokemon pokedex ' +
  'honger dorst mama papa oma opa wil eten drinken slapen spelen buiten binnen school knuffel ijsje ' +
  'vandaag morgen gisteren mooi leuk lief stom heb hebt mag moet ja nee hallo hoi dag ' +
  'dinosaurus dino auto fiets hond kat paard olifant beer konijn voetbal voetballer ' +
  'een drie vier vijf zes zeven acht negen tien plus min keer hoeveel ' +   // not "twee": Mewtwo
  'one three four five six seven eight nine ten weather today tomorrow time ' +
  'how what who where which why is a an the of in on and or he she it its that this tall big heavy ' +
  'weigh weighs color colour type kind live lives evolve evolves into become from tell me about can does do ' +
  'please pokemon pokedex ' +
  'thank thanks you bye like yes no okay ok so um uh'   // Whisper often hears "Thank you." in silence
).split(' '));

let candidates = null;   // [{slug, id, f, sk}] names + aliases

async function buildCandidates() {
  const names = await speciesList();
  await loadPronunciations();
  const idOf = new Map(names.map((slug, i) => [slug, i + 1]));   // list is in Pokédex order
  const list = [];   // filled completely before it becomes the candidates
  const add = (slug, text) => {
    const f = fold(normalize(text).replace(/[ -]/g, ''));
    if (f.length >= 2) list.push({ slug, id: idOf.get(slug) || 9999, f, sk: skeleton(f) });
  };
  for (const slug of names) add(slug, slug);
  // How the name sounds, spelled in English ("Peeka-choo", "Bulba-sore"):
  // the recogniser often writes a name it does not know that way
  for (const slug of names) if (SAY_EN[slug]) add(slug, SAY_EN[slug]);
  for (const [slug, aliases] of Object.entries(ALIASES)) {
    if (idOf.has(slug)) for (const a of aliases) add(slug, a);
  }
  candidates = list;
}

// Older Pokémon are what small kids ask about; newer ones need a closer match
function popularityPenalty(id) {
  return id <= 151 ? 0 : id <= 251 ? 0.02 : id <= 493 ? 0.04 : 0.06;
}

async function findPokemon(text) {
  return (await findPokemonScored(text))?.slug || null;
}

// What Whisper writes for silence or noise: never a Pokémon
const HALLUCINATIONS = /^(thank you( (very much|so much|for watching))?|thanks( for watching)?|you|bye|okay|ok|so|um+|uh+|hmm+|music|applause|ondertiteling.*|bedankt( voor het kijken)?|dank je( wel)?|tot ziens)$/;

// collect (optional Map slug -> best score): every candidate looked at, for rankPokemon()
async function findPokemonScored(text, collect = null) {
  if (!candidates) await buildCandidates();
  if (HALLUCINATIONS.test(normalize(text).trim())) return null;
  // Spoken forms of name parts: "mister mime" / "meneer mime" -> "mr mime"
  const words = normalize(text).split(' ').filter(Boolean)
    .map((w) => ({ mister: 'mr', meneer: 'mr', mijnheer: 'mr', junior: 'jr' }[w] || w));
  // Words left out of a match count against it (only a name is said: "do do die"
  // is Totodile, not Doduo + "die"); question words don't, unless everything is one
  const allStop = words.every((w) => STOPWORDS.has(w));
  const uncovered = (i, k) => words.filter((w, j) => (j < i || j >= i + k) && (allStop || !STOPWORDS.has(w))).length;
  let best = null;
  let guess = null;   // best "fairly close" well-known Pokémon, if nothing really matches
  let near = null;    // closest of all (only a name is said): the last resort
  // Try single words and 2-3 joined words ("pika chu", "mister mime"), skipping question words
  for (let i = 0; i < words.length; i++) {
    for (let k = 1; k <= 4 && i + k <= words.length; k++) {   // up to 4 words: 'pick a chew', 'ra ta ta'
      const part = words.slice(i, i + k);
      // ("pick a chew": a one-letter word may sit inside a name)
      // An ignored word alone is no name, but joined with others it can be part
      // of one ("do do die" = Totodile, "pick a chew" = Pikachu)
      if (part.every((w) => STOPWORDS.has(w)) && (k === 1 || part.every((w) => w.length > 3 || /^(the|a|an|i)$/.test(w)))) continue;
      if (k === 1 && STOPWORDS.has(part[0])) continue;
      if (part[part.length - 1].length === 1 && k > 1) continue;   // not ending on one letter: try one word more
      const gram = fold(part.join(''));
      if (gram.length < 2) continue;
      const gsk = skeleton(gram);
      for (const c of candidates) {
        if (gram.length === 2) {   // two letters ("EV"): only an exact known spelling
          if (c.f === gram && (!best || best.score > 0)) best = { slug: c.slug, score: 0, len: 2, heard: part.join(' ') };
          continue;
        }
        if (Math.abs(c.f.length - gram.length) > 4) continue;
        if (gram.length < 0.7 * c.f.length) continue;   // a short word is not a long name ("today" ≠ "totodile")
        const dLetters = soundDistance(gram, c.f) / Math.max(c.f.length, gram.length);
        const dSound = levenshtein(gsk, c.sk) / Math.max(c.sk.length, gsk.length, 1);
        // More words heard as one name = a little more likely ("silly on" = Sylveon, not Seel)
        const score = Math.min(dLetters, 0.5 * dLetters + 0.5 * dSound) + popularityPenalty(c.id) - 0.05 * (k - 1) + 0.1 * uncovered(i, k);
        if (collect && !(collect.get(c.slug) <= score)) collect.set(c.slug, score);
        // Short names must match (almost) exactly; longer names may be off more
        const limit = c.f.length <= 4 ? (gsk === c.sk && dLetters <= 0.34 ? 0.34 : 0)
          : c.f.length <= 6 ? 0.25 : 0.38;
        if (gram.length >= 5 && score <= 0.4 && dSound <= 0.34 && (!near || score < near.score)) {
          near = { slug: c.slug, score, len: c.f.length, heard: part.join(' '), guess: true };
        }
        if (score > limit) {
          // A guess needs a real word (5+ letters) that sounds clearly alike
          if (c.id <= 251 && gram.length >= 5 && score <= 0.45 && dSound <= 0.34 && (!guess || score < guess.score)) {
            guess = { slug: c.slug, score, len: c.f.length, heard: part.join(' '), guess: true };
          }
          continue;
        }
        if (!best || score < best.score || (score === best.score && c.f.length > best.len)) {
          best = { slug: c.slug, score, len: c.f.length, heard: part.join(' ') };
        }
      }
    }
  }
  return best || guess || near;
}

// Question kinds and their keywords (normalized, Dutch + English)
const KINDS = [
  ['evolve', ['evolueert', 'evolueren', 'evolutie', 'evolve', 'evolves', 'evolution', 'wordt', 'worden', 'verandert', 'become', 'becomes', 'turn into', 'turns into', 'grow up', 'komt uit', 'comes from', 'come from']],
  ['size', ['groot', 'grootte', 'lang', 'hoog', 'klein', 'big', 'tall', 'high', 'large', 'size', 'small', 'height']],
  ['weight', ['zwaar', 'weegt', 'wegen', 'gewicht', 'licht', 'heavy', 'weigh', 'weighs', 'weight', 'light']],
  ['type', ['type', 'soort', 'element', 'kind of pokemon']],
  ['color', ['kleur', 'color', 'colour']],
  ['habitat', ['woont', 'wonen', 'leeft', 'waar', 'live', 'lives', 'habitat', 'where']],
  ['ability', ['kracht', 'krachten', 'vaardigheid', 'kan', 'ability', 'abilities', 'power', 'powers', 'can']],
  ['number', ['nummer', 'number']],
];

function questionKind(text) {
  const t = ' ' + normalize(text) + ' ';
  // "Waar komt Raichu uit?" / "Where does Raichu come from?": evolves from, not habitat
  if ((/ komt /.test(t) && / uit /.test(t)) || / come(s)? from /.test(t)) return 'evolve';
  for (const [kind, words] of KINDS) {
    if (words.some((w) => t.includes(' ' + w + ' '))) return kind;
  }
  return 'intro';
}

// ------------------------------------------------------------ answers

const NL = {
  types: { normal: 'normaal', fire: 'vuur', water: 'water', grass: 'gras', electric: 'elektrisch', ice: 'ijs',
    fighting: 'vechten', poison: 'gif', ground: 'grond', flying: 'vliegen', psychic: 'psychisch', bug: 'insect',
    rock: 'steen', ghost: 'geest', dragon: 'draak', dark: 'duister', steel: 'staal', fairy: 'fee' },
  colors: { black: 'zwart', blue: 'blauw', brown: 'bruin', gray: 'grijs', green: 'groen', pink: 'roze',
    purple: 'paars', red: 'rood', white: 'wit', yellow: 'geel' },
  habitats: { cave: 'in grotten', forest: 'in het bos', grassland: 'in het gras', mountain: 'in de bergen',
    rare: 'op geheime plekken', 'rough-terrain': 'in ruw terrein', sea: 'in de zee', urban: 'in de stad',
    'waters-edge': 'aan het water' },
};
const EN_HABITATS = { cave: 'in caves', forest: 'in the forest', grassland: 'in grassland', mountain: 'in the mountains',
  rare: 'in secret places', 'rough-terrain': 'on rough terrain', sea: 'in the sea', urban: 'in the city',
  'waters-edge': 'near the water' };

function num(v, lang) {
  const s = (Math.round(v * 10) / 10).toString();
  return lang === 'nl' ? s.replace('.', ',') : s;
}

function sizeText(dm, lang) {
  if (dm < 10) return `${dm * 10} ${lang === 'nl' ? 'centimeter' : 'centimeters'}`;
  const m = dm / 10;
  return `${num(m, lang)} ${lang === 'nl' ? 'meter' : m === 1 ? 'meter' : 'meters'}`;
}

function list(items, lang) {
  if (items.length <= 1) return items.join('');
  return items.slice(0, -1).join(', ') + (lang === 'nl' ? ' en ' : ' and ') + items[items.length - 1];
}

// Evolutions by name only (never the level)
async function evolveText(p, lang) {
  const parts = [];
  if (p.next.length) {
    const nexts = await Promise.all(p.next.map((n) => displayName(n.name)));
    parts.push(lang === 'nl' ? `${p.name} evolueert in ${list(nexts, lang)}.` : `${p.name} evolves into ${list(nexts, lang)}.`);
  }
  if (p.prev) {
    const prev = await displayName(p.prev);
    parts.push(lang === 'nl' ? `${p.name} komt uit ${prev}.` : `${p.name} evolves from ${prev}.`);
  }
  if (!parts.length) parts.push(lang === 'nl' ? `${p.name} evolueert niet.` : `${p.name} does not evolve.`);
  return parts.join(' ');
}

function typeText(p, lang) {
  const types = p.types.map((t) => (lang === 'nl' ? NL.types[t] || t : t));
  return lang === 'nl'
    ? `${p.name} is een Pokémon van het type ${list(types, lang)}.`
    : `${p.name} is ${/^[aeiou]/.test(types[0]) ? 'an' : 'a'} ${list(types, lang)} type Pokémon.`;
}

// Dutch answers in the style of a Pokédex entry: the name, then one short,
// matter-of-fact sentence per fact ("Snorlax. Gewicht: 460 kilo.").
const NL_HABITAT_NOUN = { cave: 'grotten', forest: 'bossen', grassland: 'grasland', mountain: 'bergen',
  rare: 'onbekend', 'rough-terrain': 'ruw terrein', sea: 'zee', urban: 'stad', 'waters-edge': 'waterkant' };

async function evoLinesNl(p) {
  const lines = [];
  if (p.next.length) lines.push(`Evolueert in ${list(await Promise.all(p.next.map((n) => displayName(n.name))), 'nl')}.`);
  if (p.prev) lines.push(`Evolueert uit ${await displayName(p.prev)}.`);
  if (!lines.length) lines.push('Evolueert niet.');
  return lines;
}

async function dexEntryNl(p, kind) {
  const types = list(p.types.map((t) => NL.types[t] || t), 'nl');
  const lines = [`${p.name}.`];
  switch (kind) {
    case 'size': lines.push(`Lengte: ${sizeText(p.heightDm, 'nl')}.`); break;
    case 'weight': lines.push(`Gewicht: ${num(p.weightHg / 10, 'nl')} kilo.`); break;
    case 'type': lines.push(`Type: ${types}.`); break;
    case 'evolve': lines.push(...await evoLinesNl(p)); break;
    case 'color': lines.push(p.color ? `Kleur: ${NL.colors[p.color] || p.color}.` : 'Kleur: onbekend.'); break;
    case 'habitat': lines.push(`Leefgebied: ${p.habitat ? NL_HABITAT_NOUN[p.habitat] || p.habitat : 'onbekend'}.`); break;
    case 'ability': lines.push(`Vaardigheid: ${list(p.abilities.map(titleCase), 'nl')}.`); break;
    case 'number': lines.push(`Pokédex nummer ${p.id}.`); break;
    default:
      lines.push(`Type: ${types}.`, `Lengte: ${sizeText(p.heightDm, 'nl')}.`, `Gewicht: ${num(p.weightHg / 10, 'nl')} kilo.`,
        ...await evoLinesNl(p));
      if (p.mythical) lines.push('Mythische Pokémon.');
      else if (p.legendary) lines.push('Legendarische Pokémon.');
  }
  return lines.join(' ');
}

async function buildAnswer(p, kind, lang) {
  const nl = lang === 'nl';
  if (nl) return dexEntryNl(p, kind);
  switch (kind) {
    case 'size': return nl ? `${p.name} is ${sizeText(p.heightDm, lang)} groot.` : `${p.name} is ${sizeText(p.heightDm, lang)} tall.`;
    case 'weight': return nl ? `${p.name} weegt ${num(p.weightHg / 10, lang)} kilo.` : `${p.name} weighs ${num(p.weightHg / 10, lang)} kilograms.`;
    case 'type': return typeText(p, lang);
    case 'evolve': return evolveText(p, lang);
    case 'color':
      if (!p.color) break;
      return nl ? `${p.name} is ${NL.colors[p.color] || p.color}.` : `${p.name} is ${p.color}.`;
    case 'habitat':
      if (!p.habitat) return nl ? `Niemand weet precies waar ${p.name} woont.` : `Nobody knows exactly where ${p.name} lives.`;
      return nl ? `${p.name} woont ${NL.habitats[p.habitat] || p.habitat}.` : `${p.name} lives ${EN_HABITATS[p.habitat] || p.habitat}.`;
    case 'ability': {
      const ab = list(p.abilities.map(titleCase), lang);
      return nl ? `${p.name} heeft de kracht ${ab}.` : `${p.name} has the ability ${ab}.`;
    }
    case 'number': return nl ? `${p.name} is nummer ${p.id} in de Pokédex.` : `${p.name} is number ${p.id} in the Pokédex.`;
  }
  // intro: type, size, evolution (+ the game's description in English)
  const special = p.mythical ? (nl ? ' Het is een mythische Pokémon!' : ' It is a mythical Pokémon!')
    : p.legendary ? (nl ? ' Het is een legendarische Pokémon!' : ' It is a legendary Pokémon!') : '';
  const size = nl ? `Hij is ${sizeText(p.heightDm, lang)} groot.` : `It is ${sizeText(p.heightDm, lang)} tall.`;
  const flavor = !nl && p.flavorEn ? ' ' + p.flavorEn : '';
  // English: open like the Pokédex does ("Pikachu, the Mouse Pokémon.")
  const opening = !nl && p.genusEn ? `${p.name}, the ${p.genusEn}. ` : '';
  return `${opening}${typeText(p, lang)}${special} ${size} ${await evolveText(p, lang)}${flavor}`;
}

// How a Dutch voice should read popular names so they sound right
// (Piper's Dutch voice reads "Charmander" with Dutch rules otherwise).
const SAY_NL = {
  pikachu: 'Piekatsjoe', pichu: 'Pietsjoe', raichu: 'Raitsjoe',
  charmander: 'Sjarmander', charmeleon: 'Sjarmielie-jon', charizard: 'Sjarriezard',
  bulbasaur: 'Bulbasoor', ivysaur: 'Aivie-soor', venusaur: 'Vienusoor',
  squirtle: 'Skwurtel', wartortle: 'Wortortel', blastoise: 'Blastojs',
  eevee: 'Ievie', vaporeon: 'Veporrie-jon', jolteon: 'Djoltie-jon', flareon: 'Flerrie-jon',
  espeon: 'Espie-jon', umbreon: 'Umbrie-jon', leafeon: 'Lieffie-jon', glaceon: 'Gleesie-jon', sylveon: 'Silvie-jon',
  jigglypuff: 'Djigglie-paf', snorlax: 'Snorlaks', mewtwo: 'Mjoe-toe', mew: 'Mjoe', psyduck: 'Saidak',
  meowth: 'Mie-auth', gengar: 'Gengar', gastly: 'Gestlie', haunter: 'Honter', lucario: 'Loekaarie-oo',
  riolu: 'Rie-ooloe', gyarados: 'Gjarradoos', magikarp: 'Medjiekarp', onix: 'Oniks', geodude: 'Djie-oodjoed',
  vulpix: 'Valpiks', ditto: 'Dittoo', togepi: 'Toogepie', lapras: 'Lapras', dragonite: 'Dreggenait',
  dratini: 'Dretienie', dragonair: 'Dreggenèr', mimikyu: 'Mimmiekjoe', piplup: 'Pipplap', totodile: 'Toto-dail',
  cyndaquil: 'Sindakwil', chikorita: 'Tsjiekorieta', butterfree: 'Batterfrie', caterpie: 'Ketterpie',
  pidgey: 'Pidzjie', rattata: 'Rattatta', clefairy: 'Kleffèrie', machop: 'Metsjop', slowpoke: 'Sloopook',
  magnemite: 'Megnemait', cubone: 'Kjoeboon', scyther: 'Saither', jynx: 'Djinks', porygon: 'Porriegon',
  articuno: 'Artiekoenoo', zapdos: 'Zepdoos', moltres: 'Moltrees', lugia: 'Loedzjia', 'ho-oh': 'Hoo-oo',
  celebi: 'Selebie', rayquaza: 'Reekwaza', kyogre: 'Kai-ooger', groudon: 'Graudon', arceus: 'Arsie-us',
  greninja: 'Greninnja', froakie: 'Frookie', oshawott: 'Osjawot', garchomp: 'Gartsjomp', pachirisu: 'Patsjieriesoe',
  mudkip: 'Madkip', torchic: 'Tortsjik', treecko: 'Triekoo', rowlet: 'Raulet', popplio: 'Poppliejoo',
  sobble: 'Sobbel', scorbunny: 'Skorbannie', grookey: 'Groekie', fuecoco: 'Foe-ekookoo', sprigatito: 'Spriegatieto',
  quaxly: 'Kwakslie', 'mr-mime': 'Mister Maim', growlithe: 'Graulith', arcanine: 'Arkanain', alakazam: 'Alakazem',
  zubat: 'Zoebet', electabuzz: 'Elektabaz', dugtrio: 'Dagtrie-oo', diglett: 'Diglet', staryu: 'Starjoe',
  wobbuffet: 'Wobbafet', azumarill: 'Azoemarril', marill: 'Marril', wooper: 'Woeper', togekiss: 'Toogekis',
  sudowoodo: 'Soedoowoedoo', kangaskhan: 'Kengaskhan', weezing: 'Wiezing', poliwag: 'Pollie-weg', zorua: 'Zoroea',
  bidoof: 'Bidoef', pancham: 'Pentsjam',
};

// Respells an English-looking name with Dutch spelling rules (for names not in SAY_NL)
function respellNl(name) {
  return name.split(/(\s+|-)/).map((w) => {
    if (!/[a-z]/i.test(w)) return w;
    let x = w.toLowerCase()
      .replace(/igh/g, 'ai').replace(/tch/g, 'tsj').replace(/ch/g, 'tsj').replace(/sh/g, 'sj')
      .replace(/ee/g, 'ie').replace(/ea/g, 'ie').replace(/oo/g, 'oe').replace(/ou/g, 'au').replace(/ow/g, 'au')
      .replace(/ay/g, 'ee').replace(/ai/g, 'ee').replace(/th/g, 't').replace(/qu/g, 'kw')
      .replace(/c(?=[eiy])/g, 's').replace(/ey$/, 'ie').replace(/y$/, 'ie').replace(/^j/, 'dj');
    return x.charAt(0).toUpperCase() + x.slice(1);
  }).join('');
}

// How the English voice (espeak rules) says every Pokémon name: spelled the
// way it sounds, per species slug. Loaded from data/pokemon-say-en.json (all
// 1025, add new ones there); loaded fresh at every "Update Pokémon list".
const SAY_EN = {};
let sayEnPromise = null;
export function loadPronunciations(fresh = false) {
  if (!sayEnPromise || fresh) {
    sayEnPromise = fetch(new URL('../data/pokemon-say-en.json', import.meta.url), { cache: fresh ? 'no-cache' : 'default' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`pronunciations: HTTP ${r.status}`))))
      .then((j) => { Object.assign(SAY_EN, j.names || {}); })
      .catch((e) => { console.warn(e); sayEnPromise = null; });   // names read as written; tried again next time
  }
  return sayEnPromise;
}

// The English sounds-like spelling rewritten with Dutch spelling rules, so the
// Dutch voice says the name the same way ("Peeka-choo" -> "Pieka-tsjoe").
// Per part between hyphens/spaces.
export function enToNl(say) {
  return say.split(/(\s+|-)/).map((part) => {
    if (!/[a-z]/i.test(part)) return part;
    const cap = /^[A-Z]/.test(part);
    // Input lowercase, output uppercase while converting (never converted twice)
    let x = part.toLowerCase();
    if (x === 'iron') x = 'AIREN';
    x = { pow: 'PAU', chow: 'TSJAU', great: 'GREET', walking: 'WOKING' }[x] || x;
    x = x
      .replace(/^([^aeiou]{1,3})(ie|ye|y)$/, '$1AI')            // Tie, Rye, Fly: English "eye"
      .replace(/eye|igh/g, 'AI')
      .replace(/dg(?=e|i)/g, 'DZJ').replace(/j/g, 'DJ')
      .replace(/tch|ch/g, 'TSJ').replace(/sh/g, 'SJ').replace(/zh/g, 'ZJ').replace(/th/g, 'T').replace(/ph/g, 'F').replace(/^wh/, 'W')
      .replace(/qu/g, 'KW').replace(/ck/g, 'K').replace(/c(?=[eiy])/g, 'S').replace(/c/g, 'K')
      .replace(/ore$/, 'OOR')
      .replace(/(^|[^aeiou])([aiou])([bdfgklmnprstvzKSTF])e$/, (m, p, v, c) => p + { a: 'EE', i: 'AI', o: 'OO', u: 'OE' }[v] + c)   // magic e: Prime, Bone, Wake
      .replace(/ee|ea/g, 'IE').replace(/oo/g, 'OE').replace(/oa/g, 'OO').replace(/ay/g, 'EE').replace(/oh/g, 'OO')
      .replace(/oy|oi/g, 'OI').replace(/air/g, 'ÈR').replace(/ow$/, 'OO').replace(/ow|ou/g, 'AU').replace(/aw/g, 'O')
      .replace(/ew|ue/g, 'JOE').replace(/uh/g, 'E').replace(/ull$/, 'EL')
      .replace(/u(?=[bdfgklmnpstvzKSTF](?:[^aeiou]|$))/g, 'A')   // Mud, Bun: English short u
      .replace(/y(?=[aeiouAEIOUÈ])/g, 'J').replace(/y$/, 'IE').replace(/y(?=[^aeiouAEIOUÈ])/g, 'AI')
      .toLowerCase();
    return cap ? x.charAt(0).toUpperCase() + x.slice(1) : x;
  }).join('');
}

function sayName(name, lang) {
  const slug = nameToSlug.get(name) || normalize(name).replace(/ /g, '-');
  if (lang !== 'nl') return SAY_EN[slug] || name;
  // Dutch: tuned by ear first, then the English pronunciation in Dutch spelling
  return SAY_NL[slug] || (SAY_EN[slug] ? enToNl(SAY_EN[slug]) : respellNl(name));
}
const sayWord = (w, lang) => {
  const k = w.toLowerCase();
  if (lang !== 'nl') return SAY_EN[k] || w;
  return SAY_NL[k] || (SAY_EN[k] ? enToNl(SAY_EN[k]) : w);
};

// The answer text with every Pokémon name replaced by its pronunciation
// (English: also "Pokémon" and "Pokédex", which the voice reads as "poke-ee-mon")
function spokenText(text, lang) {
  if (lang !== 'nl') {
    text = text.replace(/Pok[eé]mon/gi, 'Poh-kay-mon').replace(/Pok[eé]dex/gi, 'Poh-kay-dex');
  }
  const names = [...nameToSlug.keys()].filter((n) => text.includes(n)).sort((a, b) => b.length - a.length);
  let out = text;
  for (const n of names) out = out.split(n).join('\u0000' + names.indexOf(n) + '\u0000');
  for (const n of names) out = out.split('\u0000' + names.indexOf(n) + '\u0000').join(sayName(n, lang));
  // Names in the respelling table that weren't looked up (fixed sentences like the voice test)
  out = out.replace(/\b[A-Z][a-z]+\b/g, (w) => sayWord(w, lang));
  return out;
}
export { spokenText };

// text: what was asked. alsoHeard: other transcripts of the same question
// (e.g. an English pass, better at names); the best name match wins.
export async function answerQuestion(text, lang, alsoHeard = []) {
  let best = null;
  for (const t of [text, ...alsoHeard]) {
    if (!t) continue;
    const m = await findPokemonScored(t);
    if (!m) continue;
    const better = !best || (best.guess && !m.guess) || (!!best.guess === !!m.guess && m.score < best.score);
    if (better) best = m;
  }
  if (!best) {
    const heard = [text, ...alsoHeard].filter(Boolean).join(' / ');
    const msg = lang === 'nl'
      ? `Pokémon niet herkend (gehoord: "${heard}"). Zeg de naam en probeer opnieuw.`
      : `I did not recognise a Pokémon (heard: "${heard}"). Say the name of a Pokémon and try again!`;
    return { pokemon: null, kind: null, text: msg, say: msg };
  }
  // Names only: every Pokémon has one answer, so it can be saved on the ball
  const a = await answerFor(best.slug, lang);
  const shown = best.guess ? (lang === 'nl' ? 'Waarschijnlijk bedoeld: ' : `I think you mean ${a.pokemon}. `) + a.text : a.text;
  return { ...a, heard: best.heard, guess: !!best.guess, text: shown };
}

// The Pokédex answer for one Pokémon (the same every time: saved on the ball)
export async function answerFor(slug, lang) {
  await loadPronunciations();
  const p = await pokemonInfo(slug);
  nameToSlug.set(p.name, slug);
  const text = await buildAnswer(p, 'intro', lang);
  return { pokemon: p.name, slug, kind: 'intro', text, say: spokenText(text, lang) };
}

// All Pokémon species (slugs, in Pokédex order). fresh: ask PokéAPI again
// instead of using the copy stored in the browser (finds new Pokémon).
export async function allSpecies(fresh = false) {
  if (fresh) {
    const url = API + 'pokemon-species?limit=2000';
    const r = await fetch(url);   // fails: keep the stored list (error shown)
    if (!r.ok) throw new Error(`PokéAPI ${r.status}`);
    const names = (await r.json()).results.map((x) => x.name);
    const old = await speciesList().catch(() => []);
    if (names.length !== old.length || names.some((n, i) => n !== old[i])) {
      remember(url, names);
      candidates = null;   // rebuild the name list with the new ones
    }
    return names;
  }
  return speciesList();
}

// For tests in the console
// The n Pokémon whose names look most like what was heard (best first), for
// the recogniser to compare the recording with (pokedex-speech.js)
export async function rankPokemon(texts, n = 12) {
  const all = new Map();
  for (const t of texts) if (t && !HALLUCINATIONS.test(normalize(t).trim())) await findPokemonScored(t, all);
  return [...all.entries()].sort((a, b) => a[1] - b[1]).slice(0, n).map(([slug]) => slug);
}

// Every Pokémon as the recogniser would write it: [{ slug, text }] ("Mr. Mime")
const WRITTEN = {
  'mr-mime': 'Mr. Mime', 'mime-jr': 'Mime Jr.', 'mr-rime': 'Mr. Rime', 'ho-oh': 'Ho-Oh', 'porygon-z': 'Porygon-Z',
  'type-null': 'Type: Null', farfetchd: "Farfetch'd", sirfetchd: "Sirfetch'd", 'nidoran-f': 'Nidoran', 'nidoran-m': 'Nidoran',
  flabebe: 'Flabébé', 'jangmo-o': 'Jangmo-o', 'hakamo-o': 'Hakamo-o', 'kommo-o': 'Kommo-o', 'chi-yu': 'Chi-Yu',
  'ting-lu': 'Ting-Lu', 'chien-pao': 'Chien-Pao', 'wo-chien': 'Wo-Chien', porygon2: 'Porygon2',
};
// Only the name, spelled for the voice ("Who comes out?")
export async function sayPokemon(slug, lang) {
  await loadPronunciations();
  const name = WRITTEN[slug] || titleCase(slug);
  if (lang !== 'nl') return SAY_EN[slug] || name;
  return SAY_NL[slug] || (SAY_EN[slug] ? enToNl(SAY_EN[slug]) : respellNl(name));
}
export async function writtenNames() {
  return (await speciesList()).map((slug) => ({ slug, text: WRITTEN[slug] || titleCase(slug) }));
}

// The answer when no Pokémon was recognised (heard: what the recogniser wrote)
export function notRecognised(heard, lang) {
  const msg = lang === 'nl'
    ? `Pokémon niet herkend (gehoord: "${heard}"). Zeg de naam en probeer opnieuw.`
    : `I did not recognise a Pokémon (heard: "${heard}"). Say the name of a Pokémon and try again!`;
  return { pokemon: null, kind: null, text: msg, say: msg };
}

export const _internal = { normalize, fold, skeleton, findPokemon, findPokemonScored, questionKind, pokemonInfo, respellNl, spokenText };
