// Recognises a game name in a spoken sentence (voice command: hold the ball's
// button while no game runs and say the game). Names follow the website
// language, plus common variants and typical mishearings.
//
// Short phrases like "Catch!" often come back from speech recognition as a
// similar common word ("ketchup"), so this picks the CLOSEST of the few games
// (letters and consonant sounds compared) and only refuses when nothing is near.

const ALIASES = {
  nl: {
    hot_potato: ['hete aardappel', 'aardappel', 'hete patat', 'patat', 'hete aardappels', 'heet aardappel'],
    pass_to: ['doorgeven', 'doorgeven aan', 'geef door', 'door geven', 'doorgeef'],
    catch: ['vangen', 'vang', 'vangspel', 'vange'],
    freeze_dance: ['standbeeldendans', 'standbeelden', 'standbeeld', 'bevriesdans', 'stopdans', 'dansen'],
    shake_it: ['schudden', 'schudden maar', 'schud', 'schudt', 'schudde'],
    music: ['muziekspeler', 'muziek', 'liedjes', 'liedje', 'muziek speler'],
    flight: ['luchtpiloot', 'piloot', 'lucht piloot', 'vliegtuig', 'vliegen', 'vliegspel'],
    runner: ['trainersprint', 'trainer sprint', 'sprint', 'rennen', 'springen', 'hardlopen', 'trainer run'],
    who_comes_out: ['wie komt eruit', 'wie komt er uit', 'wie komt uit', 'komt eruit'],
    hide_seek: ['verstoppertje', 'verstoppen', 'verstop', 'zoekspel', 'zoeken'],
    echo: ['papegaai', 'echo', 'napraten', 'gekke stem', 'stemmetjes'],
    sleepy_ball: ['slaapbal', 'slapen', 'voorzichtig', 'niet wakker maken', 'snurken'],
    jump_challenge: ['springen maar', 'springen', 'spring', 'springkampioen', 'huppelen'],
    ball_says: ['doe na', 'doe de bal na', 'opdrachten', 'bewegen'],
    pokedex: ['pokedex', 'poke dex', 'pokedeks', 'pokedecks', 'pokemon'],
  },
  en: {
    hot_potato: ['hot potato', 'potato', 'hot tomato', 'hot potatoes', 'hot potatoe', 'hop potato'],
    pass_to: ['pass to', 'pass', 'pasta', 'past two', 'pass two', 'passed to', 'past to', 'pass it', 'passer'],
    catch: ['catch', 'ketchup', 'catch it', 'cash', 'catch me', 'katch', 'catching', 'cat'],
    freeze_dance: ['freeze dance', 'freeze', 'free dance', 'freeze dancing', 'fries dance', 'frees dance', 'free stance'],
    shake_it: ['shake it', 'shake', 'shaking', 'shake shake', 'shaky', 'shake that'],
    music: ['music player', 'music', 'songs', 'song', 'play music', 'musics'],
    flight: ['sky pilot', 'pilot', 'sky pirate', 'airplane', 'plane', 'flying'],
    runner: ['trainer run', 'trainer', 'runner', 'run', 'running', 'train run', 'jumping'],
    who_comes_out: ['who comes out', 'who come out', 'who comes', 'comes out', 'who is coming out'],
    hide_seek: ['hide and seek', 'hide seek', 'hide', 'seek', 'find the ball'],
    echo: ['silly echo', 'echo', 'parrot', 'repeat', 'funny voice', 'copy me'],
    sleepy_ball: ['sleepy ball', 'sleepy', 'dont wake', 'sleeping ball', 'gentle'],
    jump_challenge: ['jump challenge', 'jumping', 'jump', 'jump counter'],
    ball_says: ['ball says', 'simon says', 'do the move', 'follow'],
    pokedex: ['pokedex', 'poke dex', 'pokedecks', 'pokey dex', 'poker decks', 'pokey decks', 'poke decks', 'pokemon'],
  },
};

// Words around the game name ("let's play hot potato", "start de muziek")
const FILLER = new Set((
  'play lets let us start the a game please now i want to wanna can we do go ' +
  'speel speelt spelen start starten het de een spel spelletje graag nu ik wil we willen doe maar aan'
).split(' '));

function normalize(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Rough phonetic folding (English + Dutch spellings)
function fold(s) {
  return s.replace(/tsj/g, 'ch').replace(/sj/g, 'sh').replace(/oe/g, 'u').replace(/ij/g, 'ai').replace(/ei/g, 'ai')
    .replace(/ie/g, 'i').replace(/ee/g, 'i').replace(/ea/g, 'i').replace(/oo/g, 'u').replace(/ou/g, 'au')
    .replace(/ph/g, 'f').replace(/qu/g, 'kw').replace(/x/g, 'ks').replace(/ck/g, 'k')
    .replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k').replace(/y/g, 'i').replace(/(.)\1+/g, '$1');
}

// Consonant skeleton with similar sounds merged ("pasta" ~ "pass to")
function skeleton(f) {
  const map = { p: 'b', t: 'd', g: 'k', q: 'k', f: 'v', w: 'v', z: 's', j: 'i', h: '' };
  let out = 'aeiou'.includes(f[0]) ? 'a' : (f[0] || '');
  for (const ch of f.slice(1)) { if (!'aeiou'.includes(ch)) out += map[ch] ?? ch; }
  return out.replace(/(.)\1+/g, '$1');
}

function levenshtein(a, b) {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function score(gram, phrase) {
  const fg = fold(gram), fp = fold(phrase);
  const dLetters = levenshtein(fg, fp) / Math.max(fg.length, fp.length);
  const sg = skeleton(fg), sp = skeleton(fp);
  const dSound = levenshtein(sg, sp) / Math.max(sg.length, sp.length, 1);
  return Math.min(dLetters, 0.5 * dLetters + 0.5 * dSound);
}

// games: [{id, name}]; nameOf(g) gives the name in the website language.
// Returns { id, score, heard } or null.
export function matchGameScored(text, games, lang, nameOf = (g) => g.name) {
  const all = normalize(text).split(' ').filter(Boolean);
  const words = all.filter((w) => !FILLER.has(w));
  const pool = words.length ? words : all;
  let best = null;
  for (const g of games) {
    if (!g) continue;
    const phrases = [nameOf(g), g.name, ...((ALIASES[lang] || ALIASES.en)[g.id] || [])]
      .map((p) => normalize(p).replace(/ /g, '')).filter((p) => p.length >= 3);
    for (const phrase of phrases) {
      for (let i = 0; i < pool.length; i++) {
        for (let k = 1; k <= 3 && i + k <= pool.length; k++) {
          const gram = pool.slice(i, i + k).join('');
          if (gram.length < 3 || Math.abs(gram.length - phrase.length) > 4) continue;
          const s = score(gram, phrase);
          if (!best || s < best.score || (s === best.score && phrase.length > best.len)) {
            best = { id: g.id, score: s, len: phrase.length, heard: pool.slice(i, i + k).join(' ') };
          }
        }
      }
    }
  }
  // Closest game wins, unless it isn't close at all
  if (!best) return null;
  const limit = best.len <= 4 ? 0.34 : 0.45;
  return best.score <= limit ? best : null;
}

export function matchGame(text, games, lang, nameOf) {
  return matchGameScored(text, games, lang, nameOf)?.id || null;
}
