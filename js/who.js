// "Who comes out?": the list of Pokémon the ball calls out when it is thrown
// or rolled. This file is the picker (pictures + names, per generation) and
// the remembered choice; recording the names and sending the list to the ball
// is in pokedex.js (saveNames, sendNameList).
//
// Pictures come straight from PokéAPI's sprite collection (nothing is stored
// here): the tiny game sprite first, then the artwork (~150 KB) on top of it,
// only for tiles that are on screen.
import { allSpecies, writtenNames } from './pokedex-brain.js?v=ee6e6088';
import { t } from './i18n.js?v=ee6e6088';

const SPRITES = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/';
export const smallPic = (id) => `${SPRITES}${id}.png`;
export const bigPic = (id) => `${SPRITES}other/official-artwork/${id}.png`;

// Last Pokédex number of each generation; newer ones get a tab of their own
const GEN_END = [151, 251, 386, 493, 649, 721, 809, 905, 1025];
// What is chosen the first time
const FIRST = ['pikachu', 'eevee', 'bulbasaur', 'charmander', 'squirtle', 'jigglypuff', 'snorlax', 'meowth', 'psyduck', 'gengar', 'dragonite', 'mew'];

const KEY = 'pokeball.whoList';
let chosen = null;
export function chosenPokemon() {
  if (!chosen) {
    try { chosen = new Set(JSON.parse(localStorage.getItem(KEY)) || FIRST); } catch { chosen = new Set(FIRST); }
  }
  return chosen;
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify([...chosenPokemon()])); } catch { /* private mode */ }
}

// [{ slug, id, name, gen }] in Pokédex order (loaded once; a failure is tried again)
let listPromise = null;
export function pokemonList() {
  listPromise ??= (async () => {
    await allSpecies();
    return (await writtenNames()).map(({ slug, text }, i) => {
      const g = GEN_END.findIndex((end) => i < end);
      return { slug, id: i + 1, name: slug === 'nidoran-f' ? 'Nidoran ♀' : slug === 'nidoran-m' ? 'Nidoran ♂' : text, gen: g < 0 ? GEN_END.length + 1 : g + 1 };
    });
  })();
  listPromise.catch(() => { listPromise = null; });
  return listPromise;
}

const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9 ]/g, '');

// A picture that shows the small sprite at once and the artwork when it is there
export function pokemonPic(id, name = '') {
  const img = el('img', { alt: name, loading: 'lazy', decoding: 'async', className: 'small', width: 96, height: 96 });
  img.addEventListener('load', () => {
    if (!img.classList.contains('small') || img.dataset.big) return;
    img.dataset.big = '1';
    const big = new Image();
    big.onload = () => { img.src = big.src; img.classList.remove('small'); };
    big.src = bigPic(id);
  });
  img.src = smallPic(id);
  return img;
}

// Opens the picker. onStart() runs when "Start" is pressed; onClose() always.
export async function openPicker({ onStart, onClose }) {
  const sel = chosenPokemon();
  const list = await pokemonList();
  const gens = [...new Set(list.map((p) => p.gen))];
  const byGen = (g) => list.filter((p) => p.gen === g);
  let tab = gens[0];      // generation, or 'chosen'

  const search = el('input', { type: 'search', placeholder: t('who.search'), autocomplete: 'off' });
  search.setAttribute('aria-label', t('who.search'));
  const tabs = el('div', { className: 'who-tabs' });
  const all = el('button', { type: 'button', className: 'who-all' });
  const grid = el('div', { className: 'who-grid' });
  const empty = el('p', { className: 'hint' });
  const count = el('strong', { className: 'who-count' });
  const clear = el('button', { type: 'button', textContent: t('who.clear') });
  const start = el('button', { type: 'button', className: 'primary', textContent: t('who.start') });
  const close = el('button', { type: 'button', className: 'who-x', textContent: '✕' });
  close.setAttribute('aria-label', t('who.close'));
  const dlg = el('dialog', { className: 'who-dialog' },
    el('div', { className: 'who-head' }, el('h2', { textContent: t('who.title') }), close, search, tabs),
    el('div', { className: 'who-body' }, all, empty, grid),
    el('div', { className: 'who-foot' }, count, clear, start));

  const shown = () => {
    const q = plain(search.value).trim();
    if (q) return list.filter((p) => plain(p.name).includes(q) || p.slug.includes(q) || String(p.id) === q.replace(/^0+/, ''));
    return tab === 'chosen' ? list.filter((p) => sel.has(p.slug)) : byGen(tab);
  };
  const counts = () => {
    count.textContent = t(sel.size === 1 ? 'who.chosen1' : 'who.chosen', { n: sel.size });
    start.disabled = clear.disabled = !sel.size;
    for (const b of tabs.children) {
      if (b.dataset.gen === 'chosen') { b.lastChild.textContent = String(sel.size); continue; }
      const g = byGen(Number(b.dataset.gen));
      const n = g.filter((p) => sel.has(p.slug)).length;
      b.lastChild.textContent = n ? `${n}/${g.length}` : '';
    }
    const items = shown();
    const full = items.length > 0 && items.every((p) => sel.has(p.slug));
    all.hidden = !items.length || tab === 'chosen' || !!search.value.trim();
    all.textContent = t(full ? 'who.noneOfGen' : 'who.allOfGen', { n: items.length, gen: tab });
    all.dataset.full = full ? '1' : '';
  };
  const mark = (b) => {
    const on = sel.has(b.dataset.slug);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  };
  const draw = () => {
    for (const b of tabs.children) {
      const on = !search.value.trim() && b.dataset.gen === String(tab);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }
    const items = shown();
    grid.replaceChildren(...items.map((p) => {
      const b = el('button', { type: 'button', className: 'who-tile' },
        el('span', { className: 'who-no', textContent: `#${String(p.id).padStart(3, '0')}` }),
        pokemonPic(p.id), el('span', { className: 'who-name', textContent: p.name }));
      b.dataset.slug = p.slug;
      mark(b);
      return b;
    }));
    empty.textContent = items.length ? '' : t(search.value.trim() ? 'who.notFound' : 'who.noneChosen');
    empty.hidden = !!items.length;
    counts();
    grid.parentElement.scrollTop = 0;
  };
  const changed = () => { save(); for (const b of grid.children) mark(b); counts(); };

  const addTab = (key, pic, text) => {
    const b = el('button', { type: 'button' }, ...(pic ? [el('img', { src: smallPic(pic), alt: '', width: 32, height: 32 })] : []),
      el('span', { textContent: text }), el('small'));
    b.dataset.gen = String(key);
    b.addEventListener('click', () => { tab = key; search.value = ''; draw(); });
    tabs.append(b);
  };
  addTab('chosen', 0, t('who.tabChosen'));
  for (const g of gens) addTab(g, byGen(g)[g === 1 ? 24 : 0].id, t('who.gen', { n: g }));

  grid.addEventListener('click', (e) => {
    const b = e.target.closest('.who-tile');
    if (!b) return;
    if (!sel.delete(b.dataset.slug)) sel.add(b.dataset.slug);
    changed();
  });
  all.addEventListener('click', () => {
    for (const p of shown()) { if (all.dataset.full) sel.delete(p.slug); else sel.add(p.slug); }
    changed();
  });
  clear.addEventListener('click', () => { sel.clear(); save(); draw(); });
  search.addEventListener('input', draw);
  close.addEventListener('click', () => dlg.close());
  start.addEventListener('click', () => { dlg.close(); onStart?.(); });
  dlg.addEventListener('close', () => { dlg.remove(); onClose?.(); });
  document.body.append(dlg);
  draw();
  dlg.showModal();
  search.blur();      // no keyboard on a phone until it is tapped
  return dlg;
}
