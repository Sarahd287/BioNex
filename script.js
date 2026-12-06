/* ==========================================================
   BioNex — script.js
   Sommaire :
   1. Configuration
   2. Utilitaires
   3. Vocabulaire scientifique, catégories et filtre anti-bruit
   4. Classement des résultats (pertinence + tolérance aux fautes)
   5. SOURCES EXTERNES (une fonction par site)  ← ajouter ici les prochaines
   6. Recherche multi-sources
   7. Favoris et historique
   8. Rendu : cartes, vues, modale
   9. Navigation (SPA) et clavier
   ========================================================== */
'use strict';

/* ---------- 1. Configuration ---------- */
const CONFIG = {
  vikidia: true,          // source supplémentaire (mettre false pour la désactiver)
  suggestMs: 220,
  suggestMax: 6,
  quizSize: 10,
  readSteps: [0.9, 1, 1.15, 1.3],
  maxResults: 12,
  historyMax: 12,
  debounceMs: 550,
  minQueryLength: 2,
  fetchTimeoutMs: 12000,
  bodyParagraphs: 6,
  topics: [
    'Photosynthèse', 'Mitose', 'ADN', 'Tectonique des plaques', 'Écosystème',
    'Système immunitaire', 'Volcan', 'Cycle de l\'eau', 'Évolution', 'Cellule'
  ]
};

/* ---------- 2. Utilitaires ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** Création d'éléments DOM (le texte passe toujours par textContent : pas d'injection HTML). */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** Minuscules, sans accents, ligatures simplifiées. */
function normalize(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae');
}

/** Racine très simple : retire un s/x final (cellules → cellule). */
const stem = (w) => (w.length > 3 ? w.replace(/[sx]$/, '') : w);

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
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

function cleanText(s) {
  return String(s || '')
    .replace(/\s*\[\d+\]/g, '')
    .replace(/\s*\([^()]*\/[^()\/]*\/[^()]*\)/g, '') // prononciations API
    .replace(/\s+/g, ' ')
    .trim();
}

function cutAtSentence(text, max) {
  if (text.length <= max) return text;
  const slice = text.slice(0, max);
  const end = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
  if (end > max * 0.5) return slice.slice(0, end + 1);
  const sp = slice.lastIndexOf(' ');
  return slice.slice(0, sp > 0 ? sp : max).replace(/[,;:\s]+$/, '') + '…';
}

const makeSummary = (text) => cutAtSentence(cleanText(text), 190);
const corsAttr = (src) => (/^https:\/\/upload\.wikimedia\.org\//.test(src || '') ? 'anonymous' : null);
const capitalize = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const splitSentences = (p) => p.split(/(?<=[.!?])\s+(?=[A-ZÀ-ÖØ-Þ«"])/);

/** Stockage local tolérant (navigation privée, stockage bloqué…). */
const memoryStore = {};
const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem('bionex:' + key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) {
      return key in memoryStore ? memoryStore[key] : fallback;
    }
  },
  set(key, value) {
    memoryStore[key] = value;
    try { localStorage.setItem('bionex:' + key, JSON.stringify(value)); } catch (e) { /* ignoré */ }
  }
};

async function fetchJSON(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CONFIG.fetchTimeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/* ---------- 3. Vocabulaire scientifique, catégories, anti-bruit ---------- */

const SCIENCE_RE = new RegExp('\\b(' + [
  'cellul', 'organism', 'espece', 'vivant', 'biolog', 'genet', 'genom', 'chromosom', 'adn\\b', 'arn\\b',
  'proteine', 'evolution', 'ecosystem', 'ecolog', 'biodivers', 'geolog', 'roche', 'mineral', 'volcan',
  'seisme', 'tectoni', 'atmosphere', 'climat', 'plante', 'animal', 'vegetal', 'botani', 'zoolog', 'anatom',
  'physiolog', 'tissu', 'organe', 'maladie', 'immun', 'bacteri', 'virus', 'microb', 'molecul', 'atome',
  'energie', 'photosynth', 'respirat', 'reproduct', 'fossile', 'paleont', 'ocean', 'astronom', 'etoile',
  'planete', 'mammifer', 'oiseau', 'insecte', 'champignon', 'metabol', 'hormon', 'neurone', 'cerveau',
  'sang\\b', 'scientifi', 'chimi', 'physique', 'sediment', 'erosion', 'magma', 'mutation', 'heredit',
  'taxonom', 'mitose', 'meiose', 'enzyme', 'ecosysteme'
].join('|') + ')', 'g');

function scienceHits(text) {
  const m = normalize(text).match(SCIENCE_RE);
  return m ? new Set(m).size : 0;
}

const CATEGORIES = [
  { id: 'genetique', label: 'Génétique', re: /\b(genes?|genet\w*|genom\w*|chromosom\w*|adn|arn|heredit\w*|mutation\w*|allele\w*)\b/g },
  { id: 'cellule', label: 'Cellule', re: /\b(cellul\w*|bacteri\w*|virus|microb\w*|microorganism\w*|mitose|meiose|organite\w*|mitochondri\w*|cytoplasm\w*|noyau)\b/g },
  { id: 'botanique', label: 'Botanique', re: /\b(plante\w*|vegetal\w*|vegetaux|botani\w*|arbre\w*|fleur\w*|feuille\w*|photosynth\w*|graine\w*|racine\w*|champignon\w*)\b/g },
  { id: 'zoologie', label: 'Zoologie', re: /\b(animal\w*|animaux|mammifer\w*|oiseau\w*|insecte\w*|poisson\w*|reptile\w*|amphibien\w*|zoolog\w*|espece\w*|vertebre\w*)\b/g },
  { id: 'sante', label: 'Santé & corps', re: /\b(organe\w*|anatom\w*|physiolog\w*|maladie\w*|sang|cerveau|immun\w*|hormon\w*|neurone\w*|muscle\w*|coeur|medecin\w*|sante|digesti\w*|respirat\w*)\b/g },
  { id: 'ecologie', label: 'Écologie', re: /\b(ecosystem\w*|ecolog\w*|biodivers\w*|environnement\w*|pollution\w*|habitat\w*|climat\w*|biome\w*|foret\w*)\b/g },
  { id: 'geologie', label: 'Géologie', re: /\b(geolog\w*|roche\w*|mineral\w*|mineraux|volcan\w*|seisme\w*|tectoni\w*|sediment\w*|fossile\w*|sol|relief\w*|magma\w*|erosion\w*|paleont\w*)\b/g },
  { id: 'astronomie', label: 'Astronomie', re: /\b(planete\w*|etoile\w*|astronom\w*|univers|galaxie\w*|systeme solaire|atmosphere\w*|soleil|lune)\b/g },
  { id: 'chimie', label: 'Chimie & physique', re: /\b(molecul\w*|atome\w*|atomique|chimi\w*|physique|energie\w*|ion\w*|reaction\w*|onde\w*)\b/g }
];
const DEFAULT_CAT = { id: 'default', label: 'Sciences' };
const HISTORY_CAT = { id: 'histoire', label: 'Histoire des sciences' };

function categorize(title, description, extract) {
  const parts = [[normalize(title), 3], [normalize(description), 2], [normalize((extract || '').slice(0, 600)), 1]];
  let best = null, bestScore = 0;
  for (const cat of CATEGORIES) {
    let score = 0;
    for (const [text, weight] of parts) score += (text.match(cat.re) || []).length * weight;
    if (score > bestScore) { bestScore = score; best = cat; }
  }
  return best || DEFAULT_CAT;
}

/* Anti-bruit : œuvres de fiction, médias, personnes, localités, listes… */
const NOISE_TITLE_START = /^(liste |listes |catégorie:|portail:|wikipédia:|aide:|modèle:|projet:|discussion)/i;
const NOISE_TITLE = /\((?:homonymie|film|série|série télévisée|série d'animation|jeu vidéo|album|chanson|single|roman|bande dessinée|manga|anime|groupe|groupe de musique|personnage|comics|émission|spectacle|livre|œuvre|opéra|pièce de théâtre|magazine|label|club|équipe|saison|épisode|musique|télévision|téléfilm|court métrage|documentaire)[^)]*\)/i;
const NOISE_DESC = /\b(film|long métrage|série télévisée|série d'animation|dessin animé|jeu vidéo|album|chanson|single|roman|bande dessinée|manga|personnage de fiction|personnage fictif|groupe de (?:rock|musique|rap|metal|pop)|footballeu\w*|joueu(?:r|se) de|acteur|actrice|chanteu\w*|rappeu\w*|humoriste|réalisateu\w*|animateu(?:r|se)|homme politique|femme politique|commune (?:française|de)|club de|équipe de|télé-réalité|émission de)\b/i;
const BIO_RE = /\bné(?:e)? (?:le|en|à|au)\b|\(\s*\d{3,4}\s*[-–]\s*\d{3,4}\s*\)|\bmort(?:e)? (?:le|en)\b|\bdécédé/i;
const SCIENTIST_RE = /\b(naturaliste|biologiste|chimiste|physicien\w*|géologue|botaniste|zoologiste|médecin|chercheu\w*|scientifique|astronome|mathématicien\w*|paléontologue|généticien\w*|écologue|physiologiste|anatomiste|biochimiste|microbiologiste|explorateur)\b/i;

/** Évalue si une fiche est du bruit (fiction, homonymie, personne hors science…). */
function assessNoise(it) {
  const title = it.title || '';
  if (it.isDisambiguation) return { noise: true };
  if (NOISE_TITLE_START.test(title) || NOISE_TITLE.test(title)) return { noise: true };
  const lead = it.description || (it.extract || '').slice(0, 160);
  if (NOISE_DESC.test(lead)) return { noise: true };
  const isBio = BIO_RE.test((it.extract || '').slice(0, 250));
  if (isBio) {
    const isScientist = SCIENTIST_RE.test((it.description || '') + ' ' + (it.extract || '').slice(0, 300));
    return { noise: !isScientist, isBio: true, isScientist };
  }
  return { noise: false };
}

/* ---------- 4. Classement des résultats ---------- */

function tokensOf(q) {
  return normalize(q).split(/[^a-z0-9]+/).filter((t) => t.length >= 2).map(stem);
}

/**
 * Filtre le bruit, calcule un score de pertinence et trie.
 * Chaque item peut porter `matchQuery` (requête corrigée qui l'a trouvé).
 */
function rankAndFilter(items, query) {
  const best = new Map();

  for (const it of items) {
    const q = it.matchQuery || query;
    const tokens = tokensOf(q);
    if (!tokens.length) continue;

    const verdict = assessNoise(it);
    if (verdict.noise) continue;

    const titleBase = normalize((it.title || '').replace(/\s*\(.*?\)\s*/g, ' ')).trim();
    const titleWords = titleBase.split(/[^a-z0-9]+/).filter(Boolean).map(stem);
    const qPhrase = tokens.join(' ');
    const tPhrase = titleWords.join(' ');

    let rel = 0;
    if (tPhrase === qPhrase) rel = 100;
    else if (tPhrase.startsWith(qPhrase)) rel = 62;
    else if (tPhrase.includes(qPhrase)) rel = 46;
    else {
      const exact = tokens.filter((t) => titleWords.some((w) => w === t || w.startsWith(t)));
      const fuzzy = tokens.filter((t) => !exact.includes(t) && t.length >= 4 &&
        titleWords.some((w) => levenshtein(t, w.slice(0, t.length + 1)) <= Math.floor(t.length / 3)));
      rel = Math.round((40 * exact.length + 28 * fuzzy.length) / tokens.length);
    }

    const haystack = normalize((it.title || '') + ' ' + (it.description || '') + ' ' + (it.extract || ''));
    const present = tokens.filter((t) => haystack.includes(t)).length;
    rel += Math.round((22 * present) / tokens.length);
    if (rel === 0) continue; // aucun lien réel avec la requête

    const sci = scienceHits((it.title || '') + ' ' + (it.description || '') + ' ' + (it.extract || '').slice(0, 700));
    const strongTitle = rel >= 46;
    if (!sci && !strongTitle) continue;

    let cat = categorize(it.title, it.description, it.extract);
    let penalty = 0;
    if (verdict.isBio) { penalty = 25; cat = HISTORY_CAT; }

    const score = rel + Math.min(sci, 6) * 5 + Math.max(0, 15 - (it.rank || 0)) - penalty + (it.source === WIKI_FR.id ? 0.5 : 0); // à égalité, Wikipédia passe en premier
    const enriched = {
      ...it,
      score, rel,
      cat: cat.id,
      tag: cat.label,
      summary: makeSummary(it.extract || it.description || '')
    };
    const prev = best.get(it.key);
    if (!prev || prev.score < score) best.set(it.key, enriched);
  }

  const list = Array.from(best.values()).sort((a, b) => b.score - a.score);
  const trimmed = list.slice(0, CONFIG.maxResults);
  if (trimmed.length && trimmed[0].rel >= 46) trimmed[0].main = true;
  return trimmed;
}

/* ==========================================================
   5. SOURCES EXTERNES — une fonction (ou un groupe) par site
   Chaque source expose : { id, label, search(query), article(title) }
   - search  → { items: [...], suggestion: string|null }
   - article → fiche complète normalisée (voir fetchWikipediaFRArticle)
   ========================================================== */

/* ----- 5.1 Wikipédia FR (API MediaWiki officielle, CORS via origin=*) ----- */
const WIKI_FR = { id: 'wikipedia-fr', label: 'Wikipédia FR', api: 'https://fr.wikipedia.org/w/api.php', site: 'https://fr.wikipedia.org/wiki/', fileBase: 'https://commons.wikimedia.org/wiki/File:' };
const VIKIDIA = { id: 'vikidia', label: 'Vikidia', api: 'https://fr.vikidia.org/w/api.php', site: 'https://fr.vikidia.org/wiki/', fileBase: 'https://fr.vikidia.org/wiki/Fichier:' };

/** Appel de l'API MediaWiki d'un site (Wikipédia, Vikidia…), toujours avec origin=* (CORS). */
function mw(cfg, params) {
  const url = new URL(cfg.api);
  const all = { format: 'json', formatversion: '2', origin: '*', ...params };
  for (const [k, v] of Object.entries(all)) url.searchParams.set(k, v);
  return fetchJSON(url.toString());
}

const WIKI_SUMMARY_PROPS = {
  action: 'query',
  prop: 'extracts|description|pageprops|info|pageimages',
  exintro: 1, explaintext: 1, exlimit: 'max', exsentences: 4,
  inprop: 'url', ppprop: 'disambiguation',
  piprop: 'thumbnail', pithumbsize: 480, pilimit: 'max' // images libres de droits uniquement (réglage par défaut)
};

function wikiPageUrl(title, cfg = WIKI_FR) {
  return cfg.site + encodeURIComponent(title.replace(/ /g, '_'));
}

function wikiPageToItem(p, cfg = WIKI_FR) {
  const extract = cleanText(p.extract || '');
  return {
    source: cfg.id,
    sourceLabel: cfg.label,
    key: cfg.id + ':' + p.title,
    title: p.title,
    description: p.description || '',
    extract,
    url: p.fullurl || wikiPageUrl(p.title, cfg),
    image: p.thumbnail ? p.thumbnail.source : null,
    rank: typeof p.index === 'number' ? p.index : 40,
    isDisambiguation: !!(p.pageprops && 'disambiguation' in p.pageprops) ||
      /peut (?:désigner|faire référence)/i.test(extract.slice(0, 200))
  };
}

const wikiPages = (data) => ((data && data.query && data.query.pages) || []).filter((p) => !p.missing && !p.invalid);

async function wikiGenSearch(q, cfg = WIKI_FR) {
  const data = await mw(cfg, { ...WIKI_SUMMARY_PROPS, generator: 'search', gsrsearch: q, gsrnamespace: 0, gsrlimit: 20 });
  return wikiPages(data).map((p) => wikiPageToItem(p, cfg));
}

async function wikiPrefixSearch(q, cfg = WIKI_FR) {
  const data = await mw(cfg, { ...WIKI_SUMMARY_PROPS, generator: 'prefixsearch', gpssearch: q, gpsnamespace: 0, gpslimit: 10 });
  return wikiPages(data).map((p) => wikiPageToItem(p, cfg));
}

async function wikiSuggest(q, cfg = WIKI_FR) {
  const data = await mw(cfg, { action: 'query', list: 'search', srsearch: q, srnamespace: 0, srlimit: 1, srinfo: 'suggestion|rewrittenquery', srprop: '' });
  const info = (data.query && data.query.searchinfo) || {};
  return info.suggestion || info.rewrittenquery || null;
}

/** Variantes phonétiques simples (fotosintèse → photosintèse…). */
function phoneticVariants(q) {
  const n = normalize(q).trim();
  const rules = [
    [/f/g, 'ph'], [/ph/g, 'f'], [/k/g, 'c'], [/c(?=[aou])/g, 'k'], [/qu/g, 'k'],
    [/ss/g, 's'], [/([aeiouy])s([aeiouy])/g, '$1ss$2'], [/([^aeiouy\s])\1/g, '$1'],
    [/y/g, 'i'], [/i/g, 'y'], [/eau/g, 'o'], [/au/g, 'o']
  ];
  const out = new Set();
  for (const [re, rep] of rules) {
    const v = n.replace(re, rep);
    if (v !== n) out.add(v);
  }
  return Array.from(out).slice(0, 4);
}

/** Requête floue CirrusSearch : chaque mot long reçoit « ~ ». */
function fuzzyQuery(q) {
  return normalize(q).trim().split(/\s+/).map((w) => (w.length > 3 ? w + '~' : w)).join(' ');
}

async function searchWikipediaFR(query, cfg = WIKI_FR) {
  const q = query.trim();
  const settled = await Promise.allSettled([wikiGenSearch(q, cfg), wikiPrefixSearch(q, cfg), wikiSuggest(q, cfg)]);
  if (settled[0].status === 'rejected' && settled[1].status === 'rejected') throw settled[0].reason;

  const val = (i, d) => (settled[i].status === 'fulfilled' ? settled[i].value : d);
  const items = [...val(0, []), ...val(1, [])];
  const suggestion = val(2, null);

  // Peu de résultats pertinents → on tente suggestion, recherche floue et variantes phonétiques.
  if (rankAndFilter(items, q).length < 4) {
    const alts = [];
    if (suggestion && normalize(suggestion) !== normalize(q)) alts.push({ q: suggestion, match: suggestion });
    alts.push({ q: fuzzyQuery(q), match: q });
    for (const v of phoneticVariants(q).slice(0, 3)) alts.push({ q: v, match: v });

    const extra = await Promise.allSettled(
      alts.map((a) => wikiGenSearch(a.q, cfg).then((list) => list.map((it) => ({ ...it, matchQuery: a.match }))))
    );
    extra.forEach((r) => { if (r.status === 'fulfilled') items.push(...r.value); });
  }
  return { items, suggestion };
}

/* --- Fiche complète Wikipédia --- */
const SKIP_SECTION = /^(voir aussi|notes? et références|notes|références|liens externes|bibliographie|annexes|articles connexes|sources|galerie|liens internes)$/i;

function parseSections(text) {
  const sections = [];
  let cur = { heading: '', paras: [] };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(={2,6})\s*(.+?)\s*\1$/);
    if (m) { sections.push(cur); cur = { heading: m[2], paras: [] }; continue; }
    cur.paras.push(cleanText(line));
  }
  sections.push(cur);
  return sections;
}

const isProse = (p) => p.length >= 60 && /[.!?](\s|$)/.test(p);

function buildBody(sections) {
  const body = [];
  const rest = [];
  let count = 0;
  for (const s of sections) {
    if (SKIP_SECTION.test(s.heading)) continue;
    const cap = s.heading ? 2 : 3;
    let taken = 0, headed = false;
    for (const p of s.paras.filter(isProse)) {
      if (count < CONFIG.bodyParagraphs && taken < cap) {
        if (s.heading && !headed) { body.push({ type: 'h', text: s.heading }); headed = true; }
        body.push({ type: 'p', text: cutAtSentence(p, 800) });
        taken++; count++;
      } else {
        rest.push(p);
      }
    }
  }
  return { body, rest };
}

/** « À retenir » : phrases-clés tirées de passages NON affichés dans le corps du texte. */
function buildRetenir(restParas, bodyText, description, tag) {
  const bodyN = normalize(bodyText);
  const DEF_RE = /\b(est|sont|permet|permettent|désigne|consiste|correspond|joue|assure|produit|forme|constitue|résulte)\b/i;
  const cands = [];
  let order = 0;
  for (const p of restParas) {
    for (const s of splitSentences(p)) {
      order++;
      const len = s.length;
      if (len < 50 || len > 230) continue;
      if (bodyN.includes(normalize(s).slice(0, 60))) continue;
      const digits = (s.match(/\d/g) || []).length;
      const score = scienceHits(s) * 2 + (DEF_RE.test(s) ? 2 : 0) + (len <= 170 ? 1 : 0) - (digits > 4 ? 3 : 0);
      cands.push({ s, score, order });
    }
  }
  const picked = cands.sort((a, b) => b.score - a.score).slice(0, 4).sort((a, b) => a.order - b.order).map((c) => c.s);
  const out = [];
  if (description) out.push('Définition courte : ' + capitalize(description) + '.');
  out.push(...picked);
  if (out.length < 2) out.push('Domaine : ' + tag + '.');
  return out;
}

/** Notions liées : liens de la fiche, filtrés par le même anti-bruit. */
async function findWikipediaRelated(linkTitles, fullText, selfTitle, cfg = WIKI_FR) {
  const tn = normalize(fullText);
  const seen = new Set([normalize(selfTitle)]);
  const scored = [];
  for (const t of linkTitles) {
    const n = normalize(t.replace(/\s*\(.*?\)\s*$/, ''));
    if (seen.has(n) || n.length < 3 || n.length > 40) continue;
    if (/\d{3,4}|^(liste|categorie|portail|aide|wikipedia|modele|projet)/.test(n)) continue;
    seen.add(n);
    const idx = tn.indexOf(n);
    if (idx < 0) continue;
    const count = tn.split(n).length - 1;
    scored.push({ t, score: count * 2 + (idx < 1200 ? 5 : 0) });
  }
  const top = scored.sort((a, b) => b.score - a.score).slice(0, 20);
  if (!top.length) return [];

  const data = await mw(cfg, {
    ...WIKI_SUMMARY_PROPS, titles: top.map((x) => x.t).join('|'), redirects: 1, exsentences: 2
  });
  const rank = new Map(top.map((x, i) => [normalize(x.t), i]));
  const items = wikiPages(data).map((p) => wikiPageToItem(p, cfg)).filter((it) => {
    if (assessNoise(it).noise) return false;
    return scienceHits(it.title + ' ' + it.description + ' ' + it.extract) >= 1;
  });
  items.sort((a, b) => (rank.get(normalize(a.title)) ?? 99) - (rank.get(normalize(b.title)) ?? 99));
  return items.slice(0, 8).map((it) => ({ source: cfg.id, title: it.title, description: it.description }));
}

async function fetchWikipediaFRArticle(title, cfg = WIKI_FR) {
  const pageData = await mw(cfg, { action: 'query', titles: title, redirects: 1, prop: 'extracts|description|pageprops|info|pageimages', explaintext: 1, exsectionformat: 'wiki', inprop: 'url', ppprop: 'disambiguation', piprop: 'thumbnail|name', pithumbsize: 800 });
  const page = wikiPages(pageData)[0];
  if (!page) throw new Error('Fiche introuvable');

  const text = page.extract || '';
  const { body, rest } = buildBody(parseSections(text));
  const description = page.description || '';
  const firstPara = (body.find((b) => b.type === 'p') || {}).text || description;
  const cat = categorize(page.title, description, text.slice(0, 800));
  const bodyText = body.map((b) => b.text).join(' ');

  return {
    source: cfg.id,
    sourceLabel: cfg.label,
    key: cfg.id + ':' + page.title,
    title: page.title,
    description,
    url: page.fullurl || wikiPageUrl(page.title, cfg),
    fileBase: cfg.fileBase,
    image: page.thumbnail ? page.thumbnail.source : null,
    imageFile: page.pageimage || null, // nom du fichier sur Wikimedia Commons (pour les crédits)
    cat: cat.id,
    tag: cat.label,
    summary: makeSummary(firstPara),
    body,
    retenir: buildRetenir(rest, bodyText, description, cat.label),
    fullText: text // sert plus tard au calcul des notions liées
  };
}

/** Texte brut d'un champ de métadonnées Commons (qui contient du HTML). */
function plainText(html) {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(String(html), 'text/html');
  return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
}

const IMG_JUNK = /(^|[_\s-])(logo|icon|icone|button|stub|symbol|ambox)([_\s.\d-]|$)|^(Commons-|Wikibooks|Wikiquote|Wiktionary|Wikispecies|Wikinews|Wikisource|Wikiversity|Question_book|Edit-|Crystal|Nuvola|Folder|Padlock|OOjs|Gnome|Information_icon|Flag_of|Portal|Speaker|Loupe|Disambig|Merge|Text_document|Lock-|Red_pog|Increase|Decrease|Steady)/i;

/** Galerie d'illustrations de la fiche (images libres de Wikimedia Commons, avec auteur et licence). */
async function fetchWikipediaFRImages(art, cfg = WIKI_FR) {
  const data = await mw(cfg, {
    action: 'query', generator: 'images', titles: art.title, redirects: 1, gimlimit: 40,
    prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: 640,
    iiextmetadatafilter: 'ObjectName|ImageDescription|Artist|LicenseShortName'
  });
  const lead = normalize(art.imageFile || '');
  const seen = new Set();
  const out = [];
  for (const p of wikiPages(data)) {
    const info = p.imageinfo && p.imageinfo[0];
    if (!info || !info.thumburl) continue;
    const name = String(p.title || '').replace(/^(Fichier|File):/i, '');
    if (IMG_JUNK.test(name)) continue;
    if (!/^image\/(jpeg|png|svg\+xml|webp)$/.test(info.mime || '')) continue;
    if ((info.width || 0) < 300 || (info.height || 0) < 200) continue;
    const norm = normalize(name.replace(/ /g, '_'));
    if (norm === lead || seen.has(norm)) continue;
    seen.add(norm);
    const meta = info.extmetadata || {};
    const caption = plainText((meta.ObjectName || {}).value) || plainText((meta.ImageDescription || {}).value);
    const credit = [plainText((meta.Artist || {}).value), plainText((meta.LicenseShortName || {}).value)].filter(Boolean).join(' · ');
    out.push({
      src: info.thumburl,
      page: info.descriptionurl || (cfg.fileBase + encodeURIComponent(name.replace(/ /g, '_'))),
      caption: cutAtSentence(caption || name.replace(/\.[a-z0-9]+$/i, '').replace(/_/g, ' '), 110),
      credit: cutAtSentence(credit, 90),
      area: (info.width || 0) * (info.height || 0)
    });
  }
  return out.sort((a, b) => b.area - a.area).slice(0, 4);
}

/** Notions liées : chargées après l'affichage de la fiche pour ne pas la retarder. */
async function fetchWikipediaFRRelated(art, cfg = WIKI_FR) {
  const linkData = await mw(cfg, { action: 'query', titles: art.title, redirects: 1, prop: 'links', plnamespace: 0, pllimit: 'max' });
  const page = wikiPages(linkData)[0];
  const linkTitles = ((page && page.links) || []).map((l) => l.title);
  return findWikipediaRelated(linkTitles, art.fullText, art.title, cfg);
}

/* ----- 5.2 Vikidia (encyclopédie en français aux textes simples, même API MediaWiki) ----- */
const searchVikidia = (q) => searchWikipediaFR(q, VIKIDIA);
const fetchVikidiaArticle = (title) => fetchWikipediaFRArticle(title, VIKIDIA);
const fetchVikidiaRelated = (art) => fetchWikipediaFRRelated(art, VIKIDIA);
const fetchVikidiaImages = (art) => fetchWikipediaFRImages(art, VIKIDIA);

/** Suggestions pendant la frappe (titres commençant par la saisie). */
const suggestWikipediaFR = (q) => wikiPrefixSearch(q, WIKI_FR);

/* ----- 5.3 Prochaines sources : ajouter ici (une fonction de recherche + une fonction de fiche par site) ----- */

const SOURCES = [
  { id: WIKI_FR.id, label: WIKI_FR.label, search: searchWikipediaFR, article: fetchWikipediaFRArticle, related: fetchWikipediaFRRelated, images: fetchWikipediaFRImages, formulas: fetchWikipediaFRFormulas, suggest: suggestWikipediaFR }
];
// optional : si cette source tombe en panne, aucun message d'erreur n'est affiché tant que les autres répondent.
if (CONFIG.vikidia) {
  SOURCES.push({ id: VIKIDIA.id, label: VIKIDIA.label, optional: true, search: searchVikidia, article: fetchVikidiaArticle, related: fetchVikidiaRelated, images: fetchVikidiaImages, formulas: fetchVikidiaFormulas });
}
// SOURCES.push({ id: 'autre-site', label: 'Autre site', optional: true, search: searchAutreSite, article: fetchAutreSiteArticle });

/* ---------- 6. Recherche multi-sources ---------- */
const searchCache = new Map();
const articleCache = new Map();

async function runSearch(query) {
  const cacheKey = normalize(query).trim();
  if (searchCache.has(cacheKey)) return searchCache.get(cacheKey);

  const settled = await Promise.allSettled(SOURCES.map((s) => s.search(query)));
  const items = [];
  const errors = [];
  let failed = 0;
  let suggestion = null;
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      items.push(...r.value.items);
      suggestion = suggestion || r.value.suggestion;
    } else {
      failed++;
      if (!SOURCES[i].optional) errors.push(SOURCES[i].label);
    }
  });

  const out = {
    query,
    results: rankAndFilter(items, query),
    suggestion,
    errors,
    allFailed: failed === SOURCES.length
  };
  if (!out.allFailed) searchCache.set(cacheKey, out);
  return out;
}

/** Le cache garde la promesse : un préchargement en cours est réutilisé à l'ouverture de la fiche. */
function getArticle(seed) {
  const source = SOURCES.find((s) => s.id === seed.source) || SOURCES[0];
  const key = source.id + ':' + seed.title;
  if (!articleCache.has(key)) {
    const p = source.article(seed.title).then((art) => {
      articleCache.set(art.key, p);
      return art;
    });
    p.catch(() => articleCache.delete(key));
    articleCache.set(key, p);
  }
  return articleCache.get(key);
}

/** Notions liées d'une fiche (liste vide si la source n'en propose pas ou en cas d'erreur). */
function getRelated(art) {
  if (!art.relatedPromise) {
    const source = SOURCES.find((s) => s.id === art.source);
    art.relatedPromise = source && source.related ? source.related(art).catch(() => []) : Promise.resolve([]);
  }
  return art.relatedPromise;
}

/** Galerie d'images d'une fiche (liste vide si la source n'en propose pas ou en cas d'erreur). */
function getImages(art) {
  if (!art.imagesPromise) {
    const source = SOURCES.find((s) => s.id === art.source);
    art.imagesPromise = source && source.images ? source.images(art).catch(() => []) : Promise.resolve([]);
  }
  return art.imagesPromise;
}

/** Préchargement discret quand on survole, touche ou sélectionne une carte. */
function prefetch(item) {
  getArticle(item).then((art) => {
    if (art.image && !art.imageWarmed) { art.imageWarmed = true; const im = new Image(); const c = corsAttr(art.image); if (c) im.crossOrigin = c; im.src = art.image; } // image principale en cache
    getImages(art); // lance aussi la galerie
    getFormulas(art);
  }).catch(() => {});
}

/* ---------- 6b. Formules à connaître (extraites du code source de l'article) ---------- */
const KATEX = 'https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/';
let katexPromise = null;
/** Charge KaTeX (affichage des formules) ; en cas d'échec (hors connexion), les formules s'affichent en texte brut. */
function loadKatex() {
  if (window.katex) return Promise.resolve(window.katex);
  if (!katexPromise) {
    katexPromise = new Promise((resolve, reject) => {
      document.head.append(h('link', { rel: 'stylesheet', href: KATEX + 'katex.min.css', crossorigin: 'anonymous' }));
      document.head.append(h('script', { src: KATEX + 'katex.min.js', crossorigin: 'anonymous', onload: () => resolve(window.katex), onerror: reject }));
    }).catch((e) => { katexPromise = null; throw e; });
  }
  return katexPromise;
}

function cleanWikiText(t) {
  let s = t.replace(/<ref[^>]*\/>/gi, '').replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '').replace(/<math[^>]*>[\s\S]*?<\/math>/gi, ' ');
  for (let k = 0; k < 4; k++) s = s.replace(/\{\{[^{}]*\}\}/g, '');
  s = s.replace(/^:+/gm, '').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/'{2,}/g, '').replace(/<[^>]+>/g, '').replace(/^=+.*=+\s*$/gm, '').replace(/\s+/g, ' ').trim();
  return s;
}

function extractFormulas(wikitext) {
  const re = /<math(?:\s[^>]*)?>([\s\S]*?)<\/math>/gi;
  const seen = new Set();
  const found = [];
  let m;
  while ((m = re.exec(wikitext))) {
    let tex = m[1].trim().replace(/^\{\\displaystyle\s*([\s\S]*)\}$/, '$1').trim();
    const compact = tex.replace(/\s+/g, '');
    if (tex.length < 5 || tex.length > 170 || seen.has(compact)) continue;
    if (!/(=|\\to|\\rightarrow|\\leq?|\\geq?|\\sim|\\approx|<|>)/.test(tex)) continue; // on garde les relations, pas les symboles isolés
    if (/\\begin\{(?!aligned|cases|pmatrix|matrix)/.test(tex)) continue;
    seen.add(compact);
    const before = wikitext.slice(Math.max(0, m.index - 260), m.index);
    const display = /(^|\n):+\s*$/.test(before) || /\n:+\s*$/.test(before);
    let ctx = cleanWikiText(before);
    ctx = (ctx.split(/(?<=[.!?])\s+/).pop() || '').replace(/\s*[:,;]\s*$/, '').trim();
    if (ctx.length > 110) ctx = '…' + ctx.slice(-105);
    if (ctx.replace(/[…\s:]/g, '').length < 8) ctx = '';
    found.push({ tex, ctx, score: (display ? 3 : 0) + (tex.length < 70 ? 1 : 0) + (ctx ? 1 : 0), order: found.length });
  }
  return found.sort((a, b) => b.score - a.score || a.order - b.order).slice(0, 12).sort((a, b) => a.order - b.order);
}

async function fetchMediaWikiFormulas(art, cfg) {
  const data = await mw(cfg, { action: 'query', titles: art.title, redirects: 1, prop: 'revisions', rvprop: 'content', rvslots: 'main' });
  const page = wikiPages(data)[0];
  const rev = page && page.revisions && page.revisions[0];
  const text = rev && rev.slots && rev.slots.main && rev.slots.main.content;
  return text ? extractFormulas(text).map(({ tex, ctx }) => ({ tex, ctx })) : [];
}
function fetchWikipediaFRFormulas(art) { return fetchMediaWikiFormulas(art, WIKI_FR); }
function fetchVikidiaFormulas(art) { return fetchMediaWikiFormulas(art, VIKIDIA); }

function getFormulas(art) {
  if (!art.formulasPromise) {
    const source = SOURCES.find((s) => s.id === art.source);
    art.formulasPromise = source && source.formulas ? source.formulas(art).catch(() => []) : Promise.resolve([]);
  }
  return art.formulasPromise;
}

function formulaBlock(list) {
  const boxes = list.map((f) => {
    const math = h('div', { class: 'formula-math', title: f.tex }, h('code', null, f.tex));
    return h('div', { class: 'formula' }, f.ctx ? h('p', { class: 'formula-ctx' }, f.ctx) : null, math);
  });
  loadKatex().then((k) => {
    list.forEach((f, i) => {
      const box = boxes[i].querySelector('.formula-math');
      try { box.replaceChildren(); k.render(f.tex, box, { displayMode: true, throwOnError: true }); }
      catch (e) { box.replaceChildren(h('code', null, f.tex)); }
    });
  }).catch(() => {});
  return [h('h3', { class: 'block-title' }, 'Formules à connaître'), h('div', { class: 'formulas' }, boxes)];
}

/* ---------- 7. Favoris et historique ---------- */
let favorites = [];
let recent = [];

const slim = (it) => ({
  key: it.key, source: it.source, sourceLabel: it.sourceLabel, title: it.title,
  description: it.description || '', summary: it.summary || '', tag: it.tag, cat: it.cat, url: it.url,
  image: it.image || null
});

const isFav = (key) => favorites.some((f) => f.key === key);

function toggleFav(item) {
  if (isFav(item.key)) favorites = favorites.filter((f) => f.key !== item.key);
  else favorites = [slim(item), ...favorites];
  store.set('favorites', favorites);
  syncFavUI();
  if (state.route.view === 'favorites') renderFavorites();
}

function pushRecent(item) {
  recent = [slim(item), ...recent.filter((r) => r.key !== item.key)].slice(0, CONFIG.historyMax);
  store.set('recent', recent);
}

function paintFav(btn, on) {
  btn.setAttribute('aria-pressed', String(on));
  btn.textContent = (on ? '★' : '☆') + (btn.dataset.label ? ' ' + btn.dataset.label : '');
  btn.setAttribute('aria-label', (on ? 'Retirer des favoris : ' : 'Ajouter aux favoris : ') + (btn.dataset.title || ''));
}

function syncFavUI() {
  $$('.fav-btn[data-key]').forEach((b) => paintFav(b, isFav(b.dataset.key)));
  const c = $('#fav-count');
  c.textContent = String(favorites.length);
  c.hidden = favorites.length === 0;
}

/* ---------- 8. Rendu ---------- */
let els = {};
const state = { route: { view: 'home', q: '' } };
let searchToken = 0;

function favButton(item) {
  const b = h('button', {
    class: 'fav-btn card-fav', type: 'button',
    dataset: { key: item.key, title: item.title },
    onclick: (e) => { e.stopPropagation(); toggleFav(item); }
  });
  paintFav(b, isFav(item.key));
  return b;
}

function renderCard(item, { main = false, onRemove = null } = {}) {
  return h('article', { class: 'card' + (main ? ' is-main' : '') + (item.image ? ' has-img' : '') + (onRemove ? ' has-remove' : ''), dataset: { cat: item.cat || 'default' } },
    h('button', {
      class: 'card-main', type: 'button', onclick: () => openFiche(item),
      onpointerenter: () => prefetch(item), onpointerdown: () => prefetch(item), onfocus: () => prefetch(item)
    },
      item.image ? h('span', { class: 'card-img' }, h('img', {
        src: item.image, alt: '', decoding: 'async', crossorigin: corsAttr(item.image),
        onerror: (e) => { // image introuvable : la carte reprend sa forme sans image
          const card = e.target.closest('.card');
          if (card) card.classList.remove('has-img');
          e.target.parentNode.remove();
        }
      })) : null,
      h('span', { class: 'card-top' },
        h('span', { class: 'tag' }, item.tag || 'Sciences'),
        main ? h('span', { class: 'badge-main' }, 'Sujet principal') : null),
      h('span', { class: 'card-title' }, item.title),
      h('span', { class: 'card-summary' }, item.summary || makeSummary(item.extract || item.description || '')),
      h('span', { class: 'src' }, item.sourceLabel || '')),
    onRemove ? h('button', {
      class: 'card-remove', type: 'button', title: 'Retirer de l\'historique',
      'aria-label': 'Retirer de l\'historique : ' + item.title,
      onclick: (e) => { e.stopPropagation(); onRemove(item); }
    }, '✕') : null,
    favButton(item));
}

function skeletons(n = 6) {
  return Array.from({ length: n }, () =>
    h('div', { class: 'card skeleton', 'aria-hidden': 'true' },
      h('span', { class: 'sk s1' }), h('span', { class: 'sk s2' }), h('span', { class: 'sk s3' }), h('span', { class: 'sk s4' })));
}

function topicChips(container) {
  container.replaceChildren(...CONFIG.topics.map((t) =>
    h('button', { class: 'chip', type: 'button', onclick: () => go({ view: 'search', q: t }) }, t)));
}

function announce(msg) {
  els.status.textContent = '';
  setTimeout(() => { els.status.textContent = msg; }, 50);
}

/* Accueil */
function renderHome() {
  topicChips($('#topic-chips'));
  renderThemes();
  const block = $('#recent-block');
  block.hidden = recent.length === 0;
  $('#recent-grid').replaceChildren(...recent.map((it) => renderCard(it, { onRemove: removeRecent })));
}

/** Retire une seule fiche de l'historique. */
function removeRecent(item) {
  recent = recent.filter((r) => r.key !== item.key);
  store.set('recent', recent);
  renderHome();
  toast('Retirée de l\'historique');
}

/** Efface tout l'historique (les favoris et les notes ne sont pas touchés). */
function clearHistory() {
  if (!recent.length) return;
  recent = [];
  store.set('recent', recent);
  renderHome();
  toast('Historique effacé');
}

/* Favoris */
function renderFavorites() {
  const grid = $('#fav-grid');
  $('#fav-meta').textContent = favorites.length
    ? favorites.length + (favorites.length > 1 ? ' fiches enregistrées' : ' fiche enregistrée')
    : '';
  if (!favorites.length) {
    grid.replaceChildren(h('div', { class: 'empty' },
      h('h3', null, 'Aucun favori pour le moment'),
      h('p', null, 'Appuyez sur ☆ sur une fiche pour la retrouver ici.')));
    return;
  }
  grid.replaceChildren(...favorites.map((it) => renderCard(it)));
}

/* Recherche */
async function renderSearch(q) {
  const token = ++searchToken;
  const grid = els.resultsGrid;
  if (!q) {
    $('#search-title').textContent = 'Suggestions';
    $('#search-meta').textContent = '';
    els.notice.replaceChildren();
    grid.setAttribute('aria-busy', 'false');
    grid.replaceChildren(h('div', { class: 'empty' },
      h('h3', null, 'Que veux-tu explorer ?'),
      h('p', null, 'Tape une notion ci-dessus, ou choisis un sujet :'),
      h('div', { class: 'chips', id: 'empty-chips' })));
    topicChips($('#empty-chips'));
    return;
  }
  $('#search-title').textContent = 'Résultats pour « ' + q + ' »';
  $('#search-meta').textContent = 'Recherche en cours…';
  els.notice.replaceChildren();
  grid.setAttribute('aria-busy', 'true');
  grid.replaceChildren(...skeletons());

  const res = await runSearch(q);
  if (token !== searchToken) return; // une requête plus récente a pris le relais

  // Tout est construit hors écran puis affiché d'un seul coup (affichage groupé et stable).
  const frag = document.createDocumentFragment();
  const notices = [];

  if (res.allFailed) {
    notices.push(h('div', { class: 'notice warn' }, (navigator.onLine === false ? 'Tu es hors connexion : seules les recherches et fiches déjà consultées sont disponibles. ' : 'Impossible de joindre les sources pour le moment. '),
      h('button', { type: 'button', onclick: () => { searchCache.clear(); renderSearch(q); } }, 'Réessayer')));
  } else if (res.errors.length) {
    notices.push(h('div', { class: 'notice warn' }, 'Source indisponible : ' + res.errors.join(', ') + '.'));
  }

  const differs = res.suggestion && normalize(res.suggestion) !== normalize(q);
  if (differs && !res.allFailed && (res.results.length < 3 || !res.results[0].main)) {
    notices.push(h('div', { class: 'notice' }, 'Vouliez-vous dire ',
      h('button', { type: 'button', onclick: () => go({ view: 'search', q: res.suggestion }) }, res.suggestion), ' ?'));
  }

  if (!res.results.length && !res.allFailed) {
    frag.append(h('div', { class: 'empty' },
      h('h3', null, 'Aucune fiche pertinente'),
      h('p', null, 'Essayez un mot plus court ou un autre terme scientifique.'),
      h('div', { class: 'chips', id: 'empty-chips' })));
  } else {
    res.results.forEach((it) => frag.append(renderCard(it, { main: !!it.main })));
  }

  els.notice.replaceChildren(...notices);
  grid.replaceChildren(frag);
  const empty = $('#empty-chips');
  if (empty) topicChips(empty);
  grid.setAttribute('aria-busy', 'false');

  const n = res.results.length;
  $('#search-meta').textContent = res.allFailed ? '' : n + (n > 1 ? ' fiches' : ' fiche') + ' · sources : ' + SOURCES.map((s) => s.label).join(', ');
  announce(res.allFailed ? 'Recherche impossible' : n + (n > 1 ? ' résultats' : ' résultat') + ' pour ' + q);
}

/* ----- Modale de lecture ----- */
const modal = { stack: [], current: null, opener: null, token: 0, open: false, mode: 'full' };

function setMode(mode) {
  modal.mode = mode === 'short' ? 'short' : 'full';
  store.set('mode', modal.mode);
  $('.modal-panel').dataset.mode = modal.mode;
  $$('.mode-switch button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === modal.mode)));
  $('#modal-scroll').scrollTop = 0;
}

function modalFocusables() {
  return $$('button:not([hidden]):not([disabled]), a[href], textarea, [tabindex]:not([tabindex="-1"])', $('.modal-panel'))
    .filter((el) => !el.closest('[hidden]'));
}

function openFiche(seed, { push = true } = {}) {
  if (!modal.open) {
    modal.open = true;
    modal.opener = document.activeElement;
    modal.stack = [];
    els.modal.hidden = false;
    document.body.classList.add('modal-open');
  } else if (push && modal.current) {
    modal.stack.push(modal.current);
  }
  modal.current = { source: seed.source, title: seed.title };
  els.modalBack.hidden = modal.stack.length === 0;

  const panel = $('.modal-panel');
  panel.dataset.cat = seed.cat || 'default';
  $('#modal-tag').textContent = seed.tag || '';
  $('#modal-tag').hidden = !seed.tag;
  $('#modal-title').textContent = seed.title;
  $('#modal-desc').textContent = seed.description || '';
  els.modalFav.hidden = true;
  modal.article = null;
  $('#tool-share').disabled = true;
  // Le résumé de la carte s'affiche tout de suite, le reste se charge derrière.
  els.modalBody.replaceChildren(
    seed.summary ? h('div', { class: 'prose' }, h('p', null, seed.summary)) : null,
    h('div', { class: 'modal-loading', 'aria-hidden': 'true' },
      h('span', { class: 'sk s3' }), h('span', { class: 'sk s3' }), h('span', { class: 'sk s4' }), h('span', { class: 'sk s3' })));
  $('#modal-scroll').scrollTop = 0;
  panel.focus();

  const token = ++modal.token;
  getArticle(seed).then((art) => {
    if (token !== modal.token) return;
    renderArticle(art);
    pushRecent(art);
    if (state.route.view === 'home') renderHome();
  }).catch(() => {
    if (token !== modal.token) return;
    els.modalBody.replaceChildren(h('div', { class: 'notice warn' }, 'Impossible de charger cette fiche. ',
      h('button', { type: 'button', onclick: () => openFiche(seed, { push: false }) }, 'Réessayer'),
      seed.url ? h('span', null, ' ou ', h('a', { href: seed.url, target: '_blank', rel: 'noopener noreferrer' }, 'ouvrir la source')) : null));
  });
}

/**
 * Version courte pour réviser : l'introduction (3 phrases) puis, pour chaque partie suivante
 * (4 au maximum), sa phrase d'ouverture avec son intertitre.
 */
function buildShort(body, fallback) {
  const out = [];
  let heading = null;
  let n = 0;
  for (const b of body) {
    if (b.type === 'h') { heading = b.text; continue; }
    const sentences = splitSentences(b.text);
    if (n === 0) {
      out.push({ type: 'p', text: sentences.slice(0, 3).join(' ') });
      heading = null;
    } else if (n <= 4) {
      if (heading) { out.push({ type: 'h', text: heading }); heading = null; }
      out.push({ type: 'p', text: sentences[0] });
    } else break;
    n++;
  }
  if (!out.length && fallback) out.push({ type: 'p', text: fallback });
  return out;
}

function renderArticle(art) {
  const panel = $('.modal-panel');
  modal.article = art;
  $('#tool-share').disabled = false;
  panel.dataset.cat = art.cat || 'default';
  panel.dataset.mode = modal.mode;
  $('#modal-tag').textContent = art.tag;
  $('#modal-tag').hidden = false;
  $('#modal-title').textContent = art.title;
  $('#modal-desc').textContent = art.description ? capitalize(art.description) : '';

  els.modalFav.hidden = false;
  els.modalFav.dataset.key = art.key;
  els.modalFav.dataset.title = art.title;
  els.modalFav.onclick = () => toggleFav(art);
  paintFav(els.modalFav, isFav(art.key));

  const parts = [];
  parts.push(h('p', { class: 'repere' }, h('b', null, 'Repère : '), art.tag + ' · ' + art.sourceLabel));

  // Bascule « Fiche complète » / « Version courte » (idéal pour réviser)
  const shortBody = buildShort(art.body, art.summary);
  const modeBtn = (mode, label) => h('button', {
    type: 'button', dataset: { mode }, 'aria-pressed': String(modal.mode === mode), onclick: () => setMode(mode)
  }, label);
  parts.push(h('div', { class: 'mode-switch', role: 'group', 'aria-label': 'Affichage de la fiche' },
    modeBtn('full', 'Fiche complète'), modeBtn('short', 'Version courte')));
  // Image principale (immédiate) : le crédit renvoie vers la page du fichier sur Wikimedia Commons.
  if (art.image) {
    const filePage = art.imageFile ? (art.fileBase || WIKI_FR.fileBase) + encodeURIComponent(art.imageFile) : art.url;
    parts.push(h('figure', { class: 'fig' },
      h('img', {
        src: art.image, alt: 'Illustration : ' + art.title, decoding: 'async', crossorigin: corsAttr(art.image),
        onerror: (e) => e.target.closest('figure').remove()
      }),
      h('figcaption', null, art.title + ' · ',
        h('a', { href: filePage, target: '_blank', rel: 'noopener noreferrer' }, 'Crédits de l\'image'))));
  }
  const renderBlocks = (blocks) => blocks.map((b) => (b.type === 'h' ? h('h3', null, b.text) : h('p', null, b.text)));
  parts.push(h('div', { class: 'prose only-full' }, renderBlocks(art.body)));
  parts.push(h('div', { class: 'prose only-short' }, renderBlocks(shortBody)));

  // Galerie d'illustrations : arrive après coup dans cet emplacement.
  const gallerySlot = h('div', { class: 'gallery-slot' });
  parts.push(gallerySlot);
  const formulaSlot = h('div', { class: 'formula-slot' });
  parts.push(formulaSlot);

  if (art.retenir && art.retenir.length) {
    parts.push(h('aside', { class: 'retenir', 'aria-label': 'À retenir' },
      h('h3', null, 'À retenir'),
      h('ul', null, art.retenir.map((t) => h('li', null, t)))));
  }

  parts.push(notesBlock(art));

  // Les notions liées arrivent après coup dans cet emplacement.
  const relatedSlot = h('div', { class: 'related-slot' });
  parts.push(relatedSlot);

  parts.push(h('div', { class: 'modal-source' },
    h('span', null, 'Source : ' + art.sourceLabel),
    h('a', { href: art.url, target: '_blank', rel: 'noopener noreferrer' }, 'Lire l\'article d\'origine ↗')));

  els.modalBody.replaceChildren(...parts);
  getImages(art).then((list) => {
    if (!gallerySlot.isConnected || !list.length) return;
    gallerySlot.replaceChildren(
      h('h3', { class: 'block-title' }, 'Illustrations'),
      h('div', { class: 'gallery' }, list.map((im) =>
        h('figure', { class: 'thumb' },
          h('a', { href: im.page, target: '_blank', rel: 'noopener noreferrer', title: 'Voir l\'image et ses crédits' },
            h('img', { src: im.src, alt: im.caption, decoding: 'async', crossorigin: corsAttr(im.src), onerror: (e) => e.target.closest('figure').remove() })),
          h('figcaption', null, im.caption, im.credit ? h('small', null, im.credit) : null)))));
  });
  getFormulas(art).then((list) => {
    if (!formulaSlot.isConnected || !list.length) return;
    formulaSlot.replaceChildren(...formulaBlock(list));
  });
  getRelated(art).then((list) => {
    if (!relatedSlot.isConnected || !list.length) return; // fiche fermée ou changée entre-temps
    relatedSlot.replaceChildren(
      h('h3', { class: 'block-title' }, 'Notions liées'),
      h('div', { class: 'chips' }, list.map((r) =>
        h('button', { class: 'chip', type: 'button', title: r.description || r.title, onclick: () => openFiche(r) }, r.title))));
  });
  $('#modal-scroll').scrollTop = 0;
  syncFavUI();
}

function closeModal() {
  if (!modal.open) return;
  modal.open = false;
  modal.token++;
  modal.stack = [];
  modal.current = null;
  modal.article = null;
  els.modal.hidden = true;
  document.body.classList.remove('modal-open');
  if (modal.opener && document.contains(modal.opener)) modal.opener.focus();
  modal.opener = null;
}

function modalBack() {
  const prev = modal.stack.pop();
  if (prev) openFiche(prev, { push: false });
}

/* ---------- 8b. Thèmes d'accueil ---------- */
const THEMES = [
  { cat: 'genetique', label: 'Génétique', hint: 'ADN, gènes, hérédité', q: 'génétique' },
  { cat: 'cellule', label: 'Cellule', hint: 'Mitose, organites, microbes', q: 'cellule' },
  { cat: 'botanique', label: 'Plantes', hint: 'Photosynthèse, fleurs, arbres', q: 'botanique' },
  { cat: 'zoologie', label: 'Animaux', hint: 'Mammifères, insectes, espèces', q: 'zoologie' },
  { cat: 'sante', label: 'Corps humain', hint: 'Organes, immunité, cerveau', q: 'anatomie humaine' },
  { cat: 'ecologie', label: 'Écologie', hint: 'Écosystèmes, climat, biodiversité', q: 'écologie' },
  { cat: 'geologie', label: 'Terre & roches', hint: 'Volcans, séismes, fossiles', q: 'géologie' },
  { cat: 'astronomie', label: 'Espace', hint: 'Planètes, étoiles, atmosphère', q: 'astronomie' },
  { cat: 'chimie', label: 'Matière', hint: 'Atomes, molécules, énergie', q: 'chimie' }
];

function renderThemes() {
  $('#theme-grid').replaceChildren(...THEMES.map((t) =>
    h('button', { class: 'theme', type: 'button', dataset: { cat: t.cat }, onclick: () => go({ view: 'search', q: t.q }) },
      h('b', null, t.label), h('span', null, t.hint))));
}

/* ---------- 8c. Confort : thème, taille du texte, partage, impression, notes ---------- */
let notes = {};

function applyTheme(t) {
  const theme = t === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', theme === 'light' ? '#f2f6fb' : '#070d17');
  store.set('theme', theme);
}

function toggleTheme() {
  applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
}

function applyRead(i) {
  const step = Math.max(0, Math.min(CONFIG.readSteps.length - 1, Number(i) || 0));
  document.documentElement.style.setProperty('--read', String(CONFIG.readSteps[step]));
  store.set('read', step);
  $('#tool-smaller').disabled = step === 0;
  $('#tool-bigger').disabled = step === CONFIG.readSteps.length - 1;
  applyRead.step = step;
}

function toast(msg) {
  $$('.toast').forEach((t) => t.remove());
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 2200);
}

/** Partage : feuille de partage du téléphone si elle fonctionne, sinon un panneau avec le texte à copier et des liens directs. */
async function shareFiche() {
  const art = modal.article;
  if (!art) return;
  const message = art.title + ' — ' + (art.summary || art.description || '') + '\n' + art.url;
  try {
    if (navigator.share) {
      await navigator.share({ title: art.title, text: art.summary || art.title, url: art.url });
      return;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return; // partage annulé volontairement
  }
  openShareSheet(art, message);
}

function openShareSheet(art, message) {
  closeShareSheet();
  const ta = h('textarea', { class: 'share-text', rows: 5, readonly: true, 'aria-label': 'Texte à partager' });
  ta.value = message;
  const copy = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(message); ok = true; } catch (e) { /* on essaie l'autre méthode */ }
    if (!ok) {
      try { ta.focus(); ta.select(); ta.setSelectionRange(0, message.length); ok = document.execCommand('copy'); } catch (e) { ok = false; }
    }
    toast(ok ? 'Copié' : 'Sélectionne le texte et copie-le');
  };
  const enc = encodeURIComponent(message);
  const link = (label, href) => h('a', { class: 'rbtn', href, target: '_blank', rel: 'noopener noreferrer' }, label);
  const sheet = h('div', { class: 'share-sheet', id: 'share-sheet', role: 'dialog', 'aria-label': 'Partager la fiche' },
    h('div', { class: 'share-card' },
      h('h3', null, 'Partager « ' + art.title + ' »'),
      ta,
      h('div', { class: 'rcard-actions' },
        h('button', { class: 'rbtn good', type: 'button', onclick: copy }, 'Copier'),
        link('WhatsApp', 'https://wa.me/?text=' + enc),
        link('SMS', 'sms:?&body=' + enc),
        link('E-mail', 'mailto:?subject=' + encodeURIComponent(art.title) + '&body=' + enc),
        h('button', { class: 'rbtn', type: 'button', onclick: closeShareSheet }, 'Fermer'))));
  sheet.addEventListener('click', (e) => { if (e.target === sheet) closeShareSheet(); });
  document.body.append(sheet);
  ta.focus(); ta.select();
}
function closeShareSheet() { const s = $('#share-sheet'); if (s) s.remove(); }

/** Zone de notes personnelles d'une fiche (enregistrée dans l'appareil à chaque frappe). */
function notesBlock(art) {
  const ta = h('textarea', { class: 'notes', rows: 3, placeholder: 'Écris ici ce que tu veux retenir…', 'aria-label': 'Mes notes sur ' + art.title });
  ta.value = notes[art.key] || '';
  const saved = h('span', { class: 'notes-saved', 'aria-live': 'polite' });
  let t;
  ta.addEventListener('input', () => {
    if (ta.value.trim()) notes[art.key] = ta.value; else delete notes[art.key];
    store.set('notes', notes);
    saved.textContent = 'Enregistré ✓';
    clearTimeout(t);
    t = setTimeout(() => { saved.textContent = ''; }, 1500);
  });
  return h('div', { class: 'notes-block' }, h('h3', { class: 'block-title' }, 'Mes notes'), ta, saved);
}

/* ---------- 8d. Suggestions pendant la frappe ---------- */
const sug = { items: [], index: -1, token: 0, timer: null };

function closeSuggest() {
  clearTimeout(sug.timer);
  sug.token++;
  sug.items = [];
  sug.index = -1;
  els.suggest.hidden = true;
  els.suggest.replaceChildren();
  els.input.setAttribute('aria-expanded', 'false');
  els.input.removeAttribute('aria-activedescendant');
}

function markSuggest() {
  $$('li', els.suggest).forEach((li, i) => li.setAttribute('aria-selected', String(i === sug.index)));
  if (sug.index >= 0) els.input.setAttribute('aria-activedescendant', 'sug-' + sug.index);
  else els.input.removeAttribute('aria-activedescendant');
}

function paintSuggest() {
  if (!sug.items.length) { closeSuggest(); return; }
  els.suggest.replaceChildren(...sug.items.map((it, i) =>
    h('li', {
      id: 'sug-' + i, role: 'option', 'aria-selected': 'false',
      onmousedown: (e) => e.preventDefault(), // garde le focus dans le champ
      onclick: () => chooseSuggest(i)
    }, h('strong', null, it.title), it.description ? h('small', null, capitalize(it.description)) : null)));
  els.suggest.hidden = false;
  els.input.setAttribute('aria-expanded', 'true');
}

function chooseSuggest(i) {
  const it = sug.items[i];
  if (!it) return;
  closeSuggest();
  clearTimeout(els.timer);
  els.input.value = it.title;
  go({ view: 'search', q: it.title }, { replace: state.route.view === 'search' });
}

async function updateSuggest(q) {
  const token = ++sug.token;
  if (q.length < CONFIG.minQueryLength) { closeSuggest(); return; }
  const src = SOURCES.find((s) => s.suggest);
  if (!src) return;
  let items = [];
  try { items = rankAndFilter(await src.suggest(q), q).slice(0, CONFIG.suggestMax); } catch (e) { items = []; }
  if (token !== sug.token || document.activeElement !== els.input) return;
  sug.items = items;
  sug.index = -1;
  paintSuggest();
}

function onSuggestKey(e) {
  if (els.suggest.hidden || !sug.items.length) return;
  const n = sug.items.length;
  if (e.key === 'ArrowDown') { e.preventDefault(); sug.index = sug.index + 1 >= n ? -1 : sug.index + 1; markSuggest(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); sug.index = sug.index - 1 < -1 ? n - 1 : sug.index - 1; markSuggest(); }
  else if (e.key === 'Enter' && sug.index >= 0) { e.preventDefault(); chooseSuggest(sug.index); }
}

/* ---------- 8e. Réviser : cartes et quiz (à partir des favoris, sinon des fiches consultées) ---------- */
const review = { mode: 'cards', deck: [], pos: 0, total: 0, flipped: false, known: 0, tried: new Set(), detail: {}, quiz: null, count: [5, 10, 15, 20].includes(+store.get('quizcount')) ? +store.get('quizcount') : 10 };

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const reviewItems = () => (favorites.length ? favorites : recent);

function startReview() {
  if (review.mode === 'cards') {
    review.deck = shuffle(reviewItems());
    review.total = review.deck.length;
    review.pos = 0; review.flipped = false; review.known = 0; review.tried = new Set();
  } else {
    review.quiz = null; // retour au menu des quiz
  }
}

function renderReview() {
  if (!reviewItems().length) review.mode = 'quiz'; // sans fiches, on ouvre directement les quiz de maths et de SVT
  startReview();
  drawReview();
}

function drawReview() {
  const root = $('#review-root');
  const items = reviewItems();
  const fromFav = favorites.length > 0;
  $('#review-meta').textContent = items.length
    ? items.length + (fromFav ? (items.length > 1 ? ' favoris' : ' favori') : (items.length > 1 ? ' fiches consultées' : ' fiche consultée'))
    : '';
  const tab = (mode, label) => h('button', {
    type: 'button', 'aria-pressed': String(review.mode === mode),
    onclick: () => { review.mode = mode; startReview(); drawReview(); }
  }, label);
  let body;
  if (review.mode === 'quiz') body = quizView();
  else if (items.length) body = cardsView();
  else {
    body = h('div', { class: 'empty' },
      h('h3', null, 'Aucune carte pour le moment'),
      h('p', null, 'Ajoute des fiches en favoris avec ☆ ou consulte quelques fiches : elles apparaîtront ici. Le quiz, lui, est déjà disponible.'),
      h('div', { class: 'chips', id: 'review-chips' }));
  }
  root.replaceChildren(
    h('div', { class: 'review-bar' },
      h('div', { class: 'mode-switch', role: 'group', 'aria-label': 'Type de révision' }, tab('cards', 'Cartes'), tab('quiz', 'Quiz')),
      review.mode === 'cards' && items.length && !fromFav ? h('p', { class: 'muted' }, 'Astuce : ajoute des fiches en favoris pour choisir ce que tu révises.') : null),
    body);
  const chips = $('#review-chips');
  if (chips) topicChips(chips);
}

/* --- Cartes --- */
function cardsView() {
  if (review.pos >= review.deck.length) {
    const n = review.total;
    return h('div', { class: 'review-end' },
      h('h3', null, 'Série terminée'),
      h('p', null, review.known + ' / ' + n + (n > 1 ? ' fiches sues' : ' fiche sue') + ' du premier coup.'),
      h('button', { class: 'rbtn good', type: 'button', onclick: renderReview }, 'Recommencer'));
  }
  const item = review.deck[review.pos];
  const art = review.detail[item.key];
  const progress = h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(review.deck.length), 'aria-valuenow': String(review.pos) },
    h('span', { style: 'width:' + Math.round((100 * review.pos) / review.deck.length) + '%' }));
  const count = h('p', { class: 'review-count' }, 'Carte ' + (review.pos + 1) + ' / ' + review.deck.length);

  let card;
  if (!review.flipped) {
    card = h('div', { class: 'rcard', dataset: { cat: item.cat || 'default' } },
      h('button', { class: 'rcard-face', type: 'button', onclick: () => flipCard(item) },
        h('span', { class: 'tag' }, item.tag || 'Sciences'),
        h('h3', null, item.title),
        h('small', null, 'Touche pour afficher la définition')));
  } else {
    const img = (art && art.image) || item.image;
    const def = (art && art.summary) || item.summary;
    const bullets = art && art.retenir;
    card = h('div', { class: 'rcard', dataset: { cat: item.cat || 'default' } },
      h('div', { class: 'rcard-back' },
        h('span', { class: 'tag' }, item.tag || 'Sciences'),
        h('h3', null, item.title),
        item.description ? h('p', { class: 'muted' }, capitalize(item.description)) : null,
        img ? h('img', { class: 'rcard-img', src: img, alt: '', crossorigin: corsAttr(img), onerror: (e) => e.target.remove() }) : null,
        def ? h('p', { class: 'rcard-def' }, def) : null,
        bullets && bullets.length
          ? h('aside', { class: 'retenir', 'aria-label': 'À retenir' }, h('h3', null, 'À retenir'), h('ul', null, bullets.map((t) => h('li', null, t))))
          : (art ? null : h('p', { class: 'muted' }, 'Chargement des points clés…')),
        notes[item.key] ? h('div', { class: 'rcard-note' }, h('b', null, 'Mes notes : '), notes[item.key]) : null,
        h('div', { class: 'rcard-actions' },
          h('button', { class: 'rbtn again', type: 'button', onclick: () => answerCard(item, false) }, 'À revoir'),
          h('button', { class: 'rbtn good', type: 'button', onclick: () => answerCard(item, true) }, 'Je savais'),
          h('button', { class: 'rbtn', type: 'button', onclick: () => openFiche(item) }, 'Ouvrir la fiche'))));
  }
  return h('div', null, count, progress, card);
}

function flipCard(item) {
  review.flipped = true;
  drawReview();
  getArticle(item).then((art) => {
    review.detail[item.key] = art;
    if (review.mode === 'cards' && review.flipped && review.deck[review.pos] === item) drawReview();
  }).catch(() => {});
}

function answerCard(item, known) {
  if (!review.tried.has(item.key)) {
    review.tried.add(item.key);
    if (known) review.known++;
  }
  if (!known) review.deck.push(item); // reviendra en fin de série
  review.pos++;
  review.flipped = false;
  drawReview();
  window.scrollTo(0, 0);
}

/* --- Quiz : sujets prêts à l'emploi (maths, SVT) + questions tirées de tes fiches --- */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Masque le titre (et son sigle entre parenthèses) dans la définition pour ne pas donner la réponse. */
function maskTitle(text, title) {
  const base = title.replace(/\s*\(.*?\)\s*/g, ' ').trim();
  const paren = (title.match(/\(([^)]{2,})\)/) || [])[1];
  let out = text;
  for (const term of [base, paren].filter((x) => x && x.length >= 3)) {
    out = out.replace(new RegExp('\\b' + escapeRe(term) + '\\b', 'gi'), '…');
  }
  for (const w of base.split(/\s+/).filter((x) => x.length >= 5)) {
    out = out.replace(new RegExp('\\b' + escapeRe(w.replace(/[sx]$/i, '')) + '\\w*', 'gi'), '…');
  }
  return out;
}

/* Banques de questions. Pour en ajouter : copier une ligne.
   qcm(question, bonne réponse, [3 mauvaises réponses], explication)
   vf(affirmation, true ou false, explication)                                         */
const qcm = (q, a, w, e) => ({ q, a, w, e });
const vf = (q, a, e) => ({ q, tf: true, a, e });

const QUIZ_BANKS = {
  derivees: {
    label: 'Maths · Dérivées', hint: 'Formules usuelles, règles de calcul, tangente, variations', cat: 'astronomie',
    qs: [
      qcm("Quelle est la dérivée de f(x) = x³ ?", "3x²", ["x²", "3x³", "x⁴/4"], "Pour n entier, (xⁿ)' = n·xⁿ⁻¹ : ici 3·x²."),
      qcm("Quelle est la dérivée d'une fonction constante f(x) = k ?", "0", ["k", "1", "x"], "Une constante ne varie pas : sa dérivée est nulle."),
      qcm("Quelle est la dérivée de f(x) = 5x + 2 ?", "5", ["5x", "2", "7"], "La dérivée d'une fonction affine ax + b est son coefficient directeur a."),
      qcm("Quelle est la dérivée de f(x) = 3x² − 4x + 1 ?", "6x − 4", ["6x² − 4", "3x − 4", "6x − 4x"], "On dérive terme à terme : (3x²)' = 6x, (−4x)' = −4, (1)' = 0."),
      qcm("Quelle est la dérivée de f(x) = 1/x sur ]0 ; +∞[ ?", "−1/x²", ["1/x²", "ln(x)", "−1/x"], "(1/x)' = −1/x²."),
      qcm("Quelle est la dérivée de f(x) = √x sur ]0 ; +∞[ ?", "1/(2√x)", ["2√x", "1/√x", "1/(2x)"], "(√x)' = 1/(2√x)."),
      qcm("Quelle est la dérivée de f(x) = eˣ ?", "eˣ", ["x·eˣ⁻¹", "e", "1/eˣ"], "La fonction exponentielle est égale à sa propre dérivée."),
      qcm("Quelle est la dérivée de f(x) = ln(x) sur ]0 ; +∞[ ?", "1/x", ["ln(x)/x", "x", "eˣ"], "(ln x)' = 1/x."),
      qcm("Quelle est la dérivée de f(x) = sin(x) ?", "cos(x)", ["−cos(x)", "−sin(x)", "tan(x)"], "(sin x)' = cos x."),
      qcm("Quelle est la dérivée de f(x) = cos(x) ?", "−sin(x)", ["sin(x)", "−cos(x)", "1/sin(x)"], "(cos x)' = −sin x."),
      qcm("Quelle est la dérivée d'une somme u + v ?", "u' + v'", ["u'·v'", "u'v + uv'", "(u + v)²"], "(u + v)' = u' + v'."),
      qcm("Quelle est la dérivée d'un produit u·v ?", "u'v + uv'", ["u'v'", "u'v − uv'", "(u'v − uv')/v²"], "(u·v)' = u'v + uv'. Ce n'est pas le produit des dérivées."),
      qcm("Quelle est la dérivée d'un quotient u/v (v ≠ 0) ?", "(u'v − uv')/v²", ["u'/v'", "(u'v + uv')/v²", "(uv' − u'v)/v²"], "(u/v)' = (u'v − uv')/v²."),
      qcm("Quelle est la dérivée de k·u, où k est une constante ?", "k·u'", ["k'·u", "k + u'", "u'/k"], "(k·u)' = k·u'."),
      qcm("Quelle est la dérivée de uⁿ ?", "n·u'·uⁿ⁻¹", ["n·uⁿ⁻¹", "u'·uⁿ", "n·u'·uⁿ"], "(uⁿ)' = n·u'·uⁿ⁻¹ : il ne faut pas oublier le facteur u'."),
      qcm("Quelle est la dérivée de f(x) = (2x + 1)³ ?", "6(2x + 1)²", ["3(2x + 1)²", "(2x + 1)²", "6(2x + 1)³"], "Avec u = 2x + 1 et u' = 2 : f' = 3 × 2 × (2x + 1)² = 6(2x + 1)²."),
      qcm("Quelle est la dérivée de f(x) = e^(2x) ?", "2e^(2x)", ["e^(2x)", "2x·e^(2x)", "e^(2x)/2"], "(e^u)' = u'·e^u avec u = 2x et u' = 2."),
      qcm("Quelle est la dérivée de f(x) = ln(3x) pour x > 0 ?", "1/x", ["3/x", "1/(3x)", "ln(3)/x"], "(ln u)' = u'/u = 3/(3x) = 1/x."),
      qcm("Quelle est la dérivée de f(x) = x·eˣ ?", "(1 + x)eˣ", ["eˣ", "x·eˣ", "(1 − x)eˣ"], "Produit : (x)'·eˣ + x·(eˣ)' = eˣ + x·eˣ = (1 + x)eˣ."),
      qcm("Que dit le signe de f'(x) sur un intervalle I ?", "Si f' > 0, f est strictement croissante sur I", ["Si f' > 0, f est décroissante sur I", "Si f' > 0, f est constante sur I", "Si f' > 0, f est négative sur I"], "Le signe de la dérivée donne les variations : f' > 0 ⇒ f croissante, f' < 0 ⇒ f décroissante."),
      qcm("En un point a, f'(a) = 0 et f' change de signe. Que se passe-t-il ?", "f admet un extremum local en a", ["f n'est pas dérivable en a", "f est discontinue en a", "f s'annule en a"], "f passe d'une croissance à une décroissance (ou l'inverse) : c'est un extremum local."),
      qcm("Quelle est l'équation de la tangente à la courbe de f au point d'abscisse a ?", "y = f'(a)(x − a) + f(a)", ["y = f(a)(x − a) + f'(a)", "y = f'(a)·x", "y = f'(x)(a − x) + f(a)"], "La tangente passe par le point (a ; f(a)) et a pour coefficient directeur f'(a)."),
      qcm("Comment définit-on le nombre dérivé f'(a) ?", "Limite de (f(a + h) − f(a))/h quand h tend vers 0", ["f(a + h) − f(a)", "Limite de f(x)/x quand x tend vers a", "f(a)/a"], "f'(a) est la limite du taux d'accroissement quand h tend vers 0."),
      qcm("Pour f(x) = x² − 4x, en quelle valeur de x le minimum de f est-il atteint ?", "x = 2", ["x = 4", "x = −2", "x = 0"], "f'(x) = 2x − 4 s'annule en x = 2 en passant du négatif au positif : minimum en x = 2."),
      qcm("Si f''(x) ≥ 0 sur un intervalle, que peut-on dire de f ?", "f est convexe sur cet intervalle", ["f est concave sur cet intervalle", "f est décroissante", "f est constante"], "f'' ≥ 0 ⇒ f convexe : la courbe est au-dessus de ses tangentes."),
      qcm("Qu'est-ce qu'un point d'inflexion ?", "Un point où f'' s'annule en changeant de signe", ["Un point où f' s'annule", "Un point où f est discontinue", "Un point où f(x) = 0"], "La courbe traverse sa tangente : la convexité change."),
      vf("La dérivée d'un produit est le produit des dérivées.", false, "Faux : (u·v)' = u'v + uv'."),
      vf("Si f est dérivable en a, alors f est continue en a.", true, "Vrai : la dérivabilité entraîne la continuité."),
      vf("Si f est continue en a, alors f est dérivable en a.", false, "Faux : la fonction valeur absolue est continue en 0 mais n'y est pas dérivable."),
      vf("Si f'(a) = 0, alors f admet toujours un extremum en a.", false, "Faux : pour f(x) = x³, f'(0) = 0 mais il n'y a pas d'extremum en 0 (f' ne change pas de signe)."),
      vf("La fonction valeur absolue x ↦ |x| est dérivable en 0.", false, "Faux : le taux d'accroissement vaut −1 à gauche de 0 et +1 à droite."),
      vf("(x²)' = x", false, "Faux : (x²)' = 2x."),
      vf("Une fonction dont la dérivée est négative sur un intervalle est décroissante sur cet intervalle.", true, "Vrai : f' < 0 ⇒ f décroissante.")
    ]
  },
  fonctions: {
    label: 'Maths · Fonctions', hint: 'Parité, domaine, variations, limites, asymptotes', cat: 'chimie',
    qs: [
      qcm("Que signifie « f est paire » ?", "f(−x) = f(x) pour tout x du domaine", ["f(−x) = −f(x) pour tout x du domaine", "f(x + 2) = f(x)", "f(x) ≥ 0 pour tout x"], "La courbe d'une fonction paire est symétrique par rapport à l'axe des ordonnées."),
      qcm("Que signifie « f est impaire » ?", "f(−x) = −f(x) pour tout x du domaine", ["f(−x) = f(x) pour tout x du domaine", "f(x) = 0 pour tout x", "f(−x) = 1/f(x)"], "La courbe d'une fonction impaire est symétrique par rapport à l'origine du repère."),
      qcm("Parmi ces fonctions, laquelle est paire ?", "x ↦ cos(x)", ["x ↦ x³", "x ↦ sin(x)", "x ↦ 1/x"], "cos(−x) = cos(x). Les trois autres sont impaires."),
      qcm("Parmi ces fonctions, laquelle est impaire ?", "x ↦ x³", ["x ↦ x²", "x ↦ |x|", "x ↦ cos(x)"], "(−x)³ = −x³. Les trois autres sont paires."),
      qcm("Quel est l'ensemble de définition de f(x) = 1/x ?", "ℝ privé de 0", ["ℝ", "]0 ; +∞[", "[0 ; +∞["], "On ne peut pas diviser par 0."),
      qcm("Quel est l'ensemble de définition de f(x) = √x ?", "[0 ; +∞[", ["ℝ", "]0 ; +∞[", "]−∞ ; 0]"], "Une racine carrée n'existe que pour un nombre positif ou nul."),
      qcm("Quel est l'ensemble de définition de f(x) = ln(x) ?", "]0 ; +∞[", ["[0 ; +∞[", "ℝ", "ℝ privé de 0"], "Le logarithme népérien n'est défini que pour x > 0."),
      qcm("Quelle est la période de la fonction sinus ?", "2π", ["π", "π/2", "1"], "sin(x + 2π) = sin(x) pour tout x."),
      qcm("Que signifie « f est T-périodique » ?", "f(x + T) = f(x) pour tout x", ["f(x + T) = f(x) + T", "f(T·x) = f(x)", "f(x) = T"], "Le motif de la courbe se répète tous les T."),
      qcm("Quand dit-on que f est strictement décroissante sur I ?", "Si a < b dans I alors f(a) > f(b)", ["Si a < b dans I alors f(a) < f(b)", "Si a < b dans I alors f(a) = f(b)", "Si a < b dans I alors f(a) ≥ 0"], "Plus x augmente, plus f(x) diminue."),
      qcm("Que vaut (g ∘ f)(x) ?", "g(f(x))", ["f(g(x))", "g(x) × f(x)", "g(x) + f(x)"], "On applique d'abord f, puis g."),
      qcm("Si f(3) = 5, comment appelle-t-on 5 par rapport à 3 ?", "L'image de 3 par f", ["Un antécédent de 3 par f", "La dérivée de f en 3", "Le domaine de f"], "5 est l'image de 3 ; 3 est un antécédent de 5."),
      qcm("Pour f(x) = ax + b avec a > 0, la fonction f est…", "strictement croissante", ["strictement décroissante", "constante", "paire"], "Le coefficient directeur a donne le sens de variation d'une fonction affine."),
      qcm("La parabole d'équation y = ax² + bx + c avec a < 0 est tournée vers…", "le bas", ["le haut", "la droite", "la gauche"], "Pour a < 0, f admet un maximum : la courbe s'ouvre vers le bas."),
      qcm("Quelle est l'abscisse du sommet de la parabole y = x² − 6x + 1 ?", "3", ["−3", "6", "1"], "L'abscisse du sommet est −b/(2a) = 6/2 = 3."),
      qcm("Quelle est la limite de 1/x quand x tend vers +∞ ?", "0", ["+∞", "1", "−∞"], "Plus x est grand, plus 1/x se rapproche de 0."),
      qcm("Si f(x) tend vers ℓ quand x tend vers +∞, que représente la droite y = ℓ ?", "Une asymptote horizontale à la courbe", ["Une asymptote verticale", "Une tangente en 0", "Un axe de symétrie de la courbe"], "La courbe se rapproche de la droite y = ℓ en +∞."),
      qcm("Si f(x) tend vers +∞ quand x tend vers a, que représente la droite x = a ?", "Une asymptote verticale", ["Une asymptote horizontale", "Un axe de symétrie", "Une tangente horizontale"], "La courbe « colle » à la droite verticale x = a."),
      qcm("Que dit le théorème des valeurs intermédiaires ?", "Si f est continue sur [a ; b] et k est compris entre f(a) et f(b), alors f(x) = k a au moins une solution dans [a ; b]", ["Si f est dérivable sur [a ; b], alors f est croissante", "Si f est continue sur [a ; b], alors f est dérivable sur [a ; b]", "Si f(a) = f(b), alors f est constante sur [a ; b]"], "Une fonction continue prend toutes les valeurs comprises entre f(a) et f(b)."),
      qcm("Si f est continue et strictement monotone sur I, que dit-on de l'équation f(x) = k (k dans f(I)) ?", "Elle admet exactement une solution dans I", ["Elle admet au moins deux solutions", "Elle n'admet aucune solution", "Elle admet une infinité de solutions"], "C'est le théorème de la bijection."),
      qcm("Que vaut cos²(x) + sin²(x) ?", "1", ["0", "2", "cos(2x)"], "C'est la relation fondamentale de la trigonométrie."),
      qcm("Que vaut sin(2x) ?", "2·sin(x)·cos(x)", ["2·sin(x)", "sin²(x) − cos²(x)", "sin(x) + cos(x)"], "C'est la formule de duplication du sinus."),
      qcm("Que valent cos(π) et sin(π/2) ?", "−1 et 1", ["1 et −1", "0 et 1", "−1 et 0"], "cos(π) = −1 et sin(π/2) = 1."),
      vf("La somme de deux fonctions paires est une fonction paire.", true, "Vrai : (f + g)(−x) = f(−x) + g(−x) = f(x) + g(x)."),
      vf("Le produit de deux fonctions impaires est une fonction impaire.", false, "Faux : il est pair, car (−1) × (−1) = 1."),
      vf("La composée de deux fonctions croissantes est croissante.", true, "Vrai."),
      vf("La composée d'une fonction décroissante et d'une fonction croissante est décroissante.", true, "Vrai : les sens de variation se combinent comme des signes (−) × (+) = (−)."),
      vf("Pour tout réel a, √(a²) = a.", false, "Faux : √(a²) = |a|. Par exemple √((−3)²) = 3."),
      vf("Une fonction continue sur un intervalle est toujours dérivable sur cet intervalle.", false, "Faux : |x| est continue mais pas dérivable en 0."),
      vf("La fonction x ↦ x² est strictement croissante sur ℝ.", false, "Faux : elle est décroissante sur ]−∞ ; 0] puis croissante sur [0 ; +∞[.")
    ]
  },
  explog: {
    label: 'Maths · Exponentielle & logarithme', hint: 'Propriétés, limites, croissances comparées, équations', cat: 'ecologie',
    qs: [
      qcm("Que vaut e^(a + b) ?", "e^a × e^b", ["e^a + e^b", "e^(a·b)", "e^a / e^b"], "L'exponentielle transforme une somme en produit."),
      qcm("Que vaut (e^a)ⁿ ?", "e^(n·a)", ["e^(a + n)", "n·e^a", "e^(aⁿ)"], "(e^a)ⁿ = e^(n·a)."),
      qcm("Que vaut e^(−a) ?", "1/e^a", ["−e^a", "e^a", "1 − e^a"], "e^(−a) = 1/e^a."),
      qcm("Que valent e⁰ et ln(1) ?", "1 et 0", ["0 et 1", "1 et 1", "0 et 0"], "e⁰ = 1 et ln(1) = 0."),
      qcm("Que vaut ln(a × b) pour a > 0 et b > 0 ?", "ln(a) + ln(b)", ["ln(a) × ln(b)", "ln(a + b)", "ln(a) − ln(b)"], "Le logarithme transforme un produit en somme."),
      qcm("Que vaut ln(a / b) pour a > 0 et b > 0 ?", "ln(a) − ln(b)", ["ln(a) / ln(b)", "ln(a) + ln(b)", "ln(a − b)"], "ln(a/b) = ln(a) − ln(b)."),
      qcm("Que vaut ln(aⁿ) pour a > 0 ?", "n·ln(a)", ["(ln a)ⁿ", "a·ln(n)", "ln(n)·ln(a)"], "ln(aⁿ) = n·ln(a)."),
      qcm("Que vaut ln(e) ?", "1", ["0", "e", "1/e"], "ln(e) = 1, car e¹ = e."),
      qcm("Que vaut e^(ln(x)) pour x > 0 ?", "x", ["ln(x)", "e·x", "1"], "Les fonctions exp et ln sont réciproques l'une de l'autre."),
      qcm("Quel est le signe de eˣ ?", "Strictement positif pour tout réel x", ["Négatif pour x < 0", "Nul en x = 0", "Positif seulement pour x > 0"], "eˣ > 0 pour tout réel x : l'exponentielle ne s'annule jamais."),
      qcm("Quelle est la limite de eˣ quand x tend vers −∞ ?", "0", ["−∞", "1", "+∞"], "eˣ se rapproche de 0 par valeurs positives."),
      qcm("Quelle est la limite de eˣ quand x tend vers +∞ ?", "+∞", ["0", "1", "e"], "L'exponentielle croît très vite."),
      qcm("Quelle est la limite de ln(x) quand x tend vers 0⁺ ?", "−∞", ["0", "+∞", "1"], "La courbe de ln admet l'axe des ordonnées comme asymptote verticale."),
      qcm("Que valent les limites en +∞ de eˣ/x et de ln(x)/x ?", "+∞ et 0", ["0 et +∞", "+∞ et +∞", "0 et 0"], "Croissances comparées : eˣ l'emporte sur x, et x l'emporte sur ln(x)."),
      qcm("Quelle est la limite de x·ln(x) quand x tend vers 0⁺ ?", "0", ["−∞", "+∞", "1"], "Croissance comparée : x l'emporte sur ln(x) près de 0."),
      qcm("Quelle est la dérivée de e^u (u dérivable) ?", "u'·e^u", ["e^u", "u·e^u", "u'·e^(u−1)"], "(e^u)' = u'·e^u."),
      qcm("Quelle est la dérivée de ln(u) (u > 0 et dérivable) ?", "u'/u", ["1/u", "u/u'", "ln(u')"], "(ln u)' = u'/u."),
      qcm("Comment résout-on e^x = 5 ?", "x = ln(5)", ["x = e⁵", "x = 5/e", "x = 5·ln(e)"], "On applique ln des deux côtés : ln(e^x) = x."),
      qcm("Comment résout-on ln(x) = 2 (avec x > 0) ?", "x = e²", ["x = 2e", "x = ln(2)", "x = 2"], "On applique l'exponentielle : x = e^(ln x) = e²."),
      qcm("La fonction exponentielle est…", "strictement croissante sur ℝ", ["décroissante sur ℝ", "paire", "périodique"], "Sa dérivée eˣ est strictement positive."),
      qcm("La fonction logarithme népérien est…", "strictement croissante sur ]0 ; +∞[", ["décroissante sur ]0 ; +∞[", "définie sur ℝ", "impaire"], "Sa dérivée 1/x est strictement positive sur ]0 ; +∞[."),
      vf("ln(a + b) = ln(a) + ln(b)", false, "Faux : c'est ln(a × b) = ln(a) + ln(b)."),
      vf("e^(a + b) = e^a + e^b", false, "Faux : e^(a + b) = e^a × e^b."),
      vf("La fonction exponentielle ne s'annule jamais.", true, "Vrai : eˣ > 0 pour tout réel x."),
      vf("ln(x) est défini pour tout réel x.", false, "Faux : seulement pour x > 0."),
      vf("La courbe de ln admet l'axe des ordonnées comme asymptote verticale.", true, "Vrai : ln(x) tend vers −∞ quand x tend vers 0⁺."),
      vf("eˣ ≥ 1 + x pour tout réel x.", true, "Vrai : la courbe de l'exponentielle est au-dessus de sa tangente en 0, d'équation y = 1 + x.")
    ]
  },
  vivant: {
    label: 'SVT · Le vivant', hint: 'ADN, cellule, corps humain, évolution', cat: 'genetique',
    qs: [
      qcm("Quelle molécule porte l'information génétique ?", "L'ADN", ["Le glucose", "L'hémoglobine", "L'amidon"], "L'ADN contient les gènes."),
      qcm("Quelle est la forme de la molécule d'ADN ?", "Une double hélice", ["Une simple chaîne droite", "Une sphère", "Un feuillet plat"], "Deux brins enroulés l'un autour de l'autre."),
      qcm("Dans l'ADN, avec quelle base l'adénine (A) s'apparie-t-elle ?", "La thymine (T)", ["La cytosine (C)", "La guanine (G)", "L'uracile (U)"], "Les paires de bases sont A–T et C–G."),
      qcm("Quelle base remplace la thymine dans l'ARN ?", "L'uracile (U)", ["La cytosine (C)", "L'adénine (A)", "La guanine (G)"], "L'ARN contient de l'uracile à la place de la thymine."),
      qcm("Qu'est-ce qu'un gène ?", "Une portion d'ADN qui porte une information (souvent pour fabriquer une protéine)", ["Une cellule reproductrice", "Une protéine du sang", "Un organe"], "Un gène est un segment d'ADN."),
      qcm("Quel est le rôle de la mitose ?", "Produire deux cellules filles identiques", ["Produire des gamètes", "Fabriquer de l'énergie", "Détruire les cellules usées"], "Elle permet la croissance et le renouvellement des cellules."),
      qcm("Dans quel ordre se déroulent les phases de la mitose ?", "Prophase, métaphase, anaphase, télophase", ["Métaphase, prophase, télophase, anaphase", "Anaphase, prophase, métaphase, télophase", "Télophase, anaphase, métaphase, prophase"], "Les chromosomes se condensent, s'alignent, se séparent, puis deux noyaux se forment."),
      qcm("Que produit la méiose ?", "Des cellules avec deux fois moins de chromosomes (les gamètes)", ["Deux cellules identiques à la cellule mère", "Des cellules sans ADN", "Des globules rouges"], "La méiose produit les gamètes (spermatozoïdes et ovules)."),
      qcm("Combien de chromosomes possède une cellule humaine non reproductrice ?", "46", ["23", "44", "48"], "23 paires de chromosomes, soit 46."),
      qcm("Quel organite est le siège de la photosynthèse ?", "Le chloroplaste", ["La mitochondrie", "Le noyau", "La vacuole"], "Les chloroplastes contiennent de la chlorophylle."),
      qcm("Quel organite produit de l'énergie grâce à la respiration cellulaire ?", "La mitochondrie", ["Le chloroplaste", "Le noyau", "Le ribosome"], "La mitochondrie est la « centrale énergétique » de la cellule."),
      qcm("Qu'est-ce qui distingue une cellule procaryote d'une cellule eucaryote ?", "Elle n'a pas de noyau", ["Elle n'a pas d'ADN", "Elle ne contient pas d'eau", "Elle est toujours plus grande"], "Chez les procaryotes (bactéries), l'ADN n'est pas enfermé dans un noyau."),
      qcm("Que consomme la photosynthèse, en plus de l'eau et de la lumière ?", "Du dioxyde de carbone", ["Du dioxygène", "De l'azote", "Du glucose"], "Elle produit du glucose et du dioxygène."),
      qcm("Quel est le rôle des globules rouges ?", "Transporter le dioxygène", ["Défendre l'organisme", "Coaguler le sang", "Digérer les aliments"], "L'hémoglobine fixe le dioxygène."),
      qcm("Quel est le rôle des globules blancs ?", "Défendre l'organisme contre les infections", ["Transporter le dioxygène", "Fabriquer l'insuline", "Produire la bile"], "Ils font partie du système immunitaire."),
      qcm("Les artères conduisent le sang…", "du cœur vers les organes", ["des organes vers le cœur", "uniquement vers les poumons", "uniquement vers le cerveau"], "Les veines ramènent le sang vers le cœur."),
      qcm("Qu'est-ce qu'une mutation ?", "Une modification de la séquence d'ADN", ["Un changement de température", "Une division cellulaire", "Une maladie contagieuse"], "Les mutations sont une source de diversité génétique."),
      qcm("Quel mécanisme de l'évolution a été proposé par Darwin ?", "La sélection naturelle", ["La génération spontanée", "La tectonique des plaques", "La photosynthèse"], "Les individus les mieux adaptés ont plus de descendants."),
      vf("Les virus sont des cellules.", false, "Faux : les virus n'ont pas de structure cellulaire."),
      vf("Les plantes respirent uniquement la nuit.", false, "Faux : elles respirent jour et nuit, mais ne font la photosynthèse qu'en présence de lumière."),
      vf("Presque toutes les cellules d'un même organisme contiennent le même ADN.", true, "Vrai : elles diffèrent par les gènes qu'elles utilisent."),
      vf("Les bactéries sont des cellules sans noyau.", true, "Vrai : ce sont des procaryotes."),
      vf("La mitose produit des gamètes.", false, "Faux : ce sont les cellules issues de la méiose qui deviennent des gamètes.")
    ]
  },
  terre: {
    label: 'SVT · Terre & environnement', hint: 'Tectonique, roches, climat, écosystèmes', cat: 'geologie',
    qs: [
      qcm("Quelle théorie explique le déplacement des continents ?", "La tectonique des plaques", ["La sélection naturelle", "La théorie cellulaire", "L'effet de serre"], "La lithosphère est découpée en plaques qui se déplacent."),
      qcm("Quelle est la couche la plus externe de la Terre ?", "La croûte", ["Le manteau", "Le noyau", "L'asthénosphère"], "Sous la croûte se trouvent le manteau, puis le noyau."),
      qcm("Où se produisent surtout les séismes et les volcans ?", "Aux limites des plaques tectoniques", ["Uniquement au centre des continents", "Aux pôles seulement", "Dans les déserts"], "C'est là que les plaques se frottent, s'écartent ou plongent l'une sous l'autre."),
      qcm("Comment appelle-t-on la roche en fusion avant sa sortie d'un volcan ?", "Le magma", ["La lave", "Le basalte", "Le sédiment"], "Une fois arrivé à la surface, le magma devient de la lave."),
      qcm("Quel type de roche contient le plus souvent des fossiles ?", "Une roche sédimentaire", ["Une roche magmatique", "Une roche volcanique", "Aucune roche"], "Les organismes sont piégés dans les sédiments qui se compactent."),
      qcm("Comment se forment les roches sédimentaires ?", "Par accumulation et compaction de sédiments", ["Par refroidissement de lave", "Par impact de météorites", "Par fusion de roches"], "Calcaire, grès et argile en sont des exemples."),
      qcm("Le basalte est…", "une roche volcanique issue d'un refroidissement rapide", ["une roche sédimentaire", "une roche issue d'un refroidissement très lent en profondeur", "un minéral"], "Le granite, lui, refroidit lentement en profondeur."),
      qcm("Un écosystème est formé de…", "un biotope et une biocénose", ["une espèce et son prédateur", "des plantes uniquement", "un sol et de l'eau uniquement"], "Le biotope est le milieu, la biocénose l'ensemble des êtres vivants."),
      qcm("Qui sont les producteurs primaires d'une chaîne alimentaire ?", "Les végétaux chlorophylliens", ["Les herbivores", "Les carnivores", "Les décomposeurs"], "Ils fabriquent de la matière organique grâce à la photosynthèse."),
      qcm("Lequel de ces gaz est un gaz à effet de serre ?", "Le dioxyde de carbone (CO₂)", ["Le diazote (N₂)", "Le dioxygène (O₂)", "L'argon (Ar)"], "Le CO₂ et le méthane retiennent une partie de la chaleur terrestre."),
      qcm("Quel changement d'état forme les nuages ?", "La condensation de la vapeur d'eau", ["La fusion de la glace", "La solidification de l'eau", "La sublimation"], "La vapeur d'eau se transforme en gouttelettes."),
      qcm("Quel est le gaz majoritaire de l'atmosphère terrestre ?", "Le diazote (environ 78 %)", ["Le dioxygène (environ 21 %)", "Le dioxyde de carbone", "L'hydrogène"], "L'air contient environ 78 % de diazote et 21 % de dioxygène."),
      qcm("Quel âge a la Terre, environ ?", "4,5 milliards d'années", ["450 millions d'années", "4,5 millions d'années", "13,8 milliards d'années"], "13,8 milliards d'années est l'âge de l'Univers."),
      qcm("Quelle planète est la plus proche du Soleil ?", "Mercure", ["Vénus", "Mars", "Jupiter"], "L'ordre : Mercure, Vénus, Terre, Mars, Jupiter, Saturne, Uranus, Neptune."),
      qcm("Que désigne la biodiversité ?", "La variété des espèces, des gènes et des écosystèmes", ["Le nombre d'individus d'une seule espèce", "La surface des forêts d'un pays", "Le climat d'une région"], "On la mesure à plusieurs niveaux : gènes, espèces, milieux."),
      vf("Les plaques tectoniques sont immobiles.", false, "Faux : elles se déplacent de quelques centimètres par an."),
      vf("Le pétrole et le charbon sont des énergies renouvelables.", false, "Faux : ils se forment en des millions d'années, bien plus lentement qu'on ne les consomme."),
      vf("Les dinosaures (oiseaux exclus) ont disparu bien avant l'apparition d'Homo sapiens.", true, "Vrai : environ 66 millions d'années séparent les deux."),
      vf("Une espèce endémique vit naturellement dans une seule région du monde.", true, "Vrai : par exemple les lémuriens à Madagascar."),
      vf("Le granite est une roche volcanique.", false, "Faux : c'est une roche magmatique qui refroidit lentement en profondeur.")
    ]
  }
};

QUIZ_BANKS.suites = {
  label: 'Maths · Suites, primitives & probas', hint: 'Suites, intégrales, primitives, probabilités', cat: 'cellule',
  qs: [
    qcm("Quel est le terme général d'une suite arithmétique de premier terme u₀ et de raison r ?", "uₙ = u₀ + n·r", ["uₙ = u₀ × rⁿ", "uₙ = u₀ + r", "uₙ = n·u₀ + r"], "On ajoute r à chaque rang : après n étapes, on a ajouté n·r."),
    qcm("Quel est le terme général d'une suite géométrique de premier terme u₀ et de raison q ?", "uₙ = u₀ × qⁿ", ["uₙ = u₀ + n·q", "uₙ = u₀ × n·q", "uₙ = (u₀ × q)ⁿ"], "On multiplie par q à chaque rang."),
    qcm("Que vaut 1 + 2 + 3 + … + n ?", "n(n + 1)/2", ["n²/2", "n(n − 1)/2", "n(n + 2)/2"], "Somme des n premiers entiers : n(n + 1)/2."),
    qcm("Que vaut 1 + q + q² + … + qⁿ pour q ≠ 1 ?", "(1 − qⁿ⁺¹)/(1 − q)", ["(1 − qⁿ)/(1 − q)", "(qⁿ⁺¹ − 1)/(q + 1)", "(1 − qⁿ⁺¹)/q"], "Somme des termes d'une suite géométrique : (1 − qⁿ⁺¹)/(1 − q)."),
    qcm("Une suite arithmétique de raison r est croissante si…", "r > 0", ["r < 0", "r = 1", "r > 1"], "On ajoute r à chaque rang : si r > 0, la suite augmente."),
    qcm("Quelle est la limite de qⁿ quand n tend vers +∞, si −1 < q < 1 ?", "0", ["1", "+∞", "q"], "Les puissances d'un nombre de valeur absolue inférieure à 1 tendent vers 0."),
    qcm("Quelle est la limite de qⁿ quand n tend vers +∞, si q > 1 ?", "+∞", ["0", "1", "q"], "La suite croît sans limite."),
    qcm("Que dit le théorème de convergence monotone ?", "Une suite croissante et majorée converge", ["Une suite croissante converge toujours", "Une suite majorée est croissante", "Une suite bornée est monotone"], "La suite ne peut pas dépasser le majorant : elle se stabilise vers une limite."),
    qcm("Que dit le théorème des gendarmes ?", "Si uₙ ≤ vₙ ≤ wₙ et uₙ, wₙ tendent vers ℓ, alors vₙ tend vers ℓ", ["Si uₙ ≤ vₙ alors uₙ et vₙ ont la même limite", "Si uₙ tend vers ℓ alors vₙ aussi", "Si vₙ est bornée alors elle converge"], "vₙ est « coincée » entre deux suites qui ont la même limite."),
    qcm("Quelles sont les deux étapes d'un raisonnement par récurrence ?", "L'initialisation puis l'hérédité", ["L'hypothèse puis la conclusion", "La contraposée puis l'absurde", "L'initialisation puis la limite"], "On vérifie le premier rang, puis on montre que P(n) ⇒ P(n + 1)."),
    qcm("Comment étudie-t-on le sens de variation d'une suite (uₙ) ?", "On étudie le signe de uₙ₊₁ − uₙ", ["On étudie le signe de uₙ", "On calcule u₀", "On calcule la limite de uₙ₊₁/uₙ seulement"], "uₙ₊₁ − uₙ > 0 pour tout n ⇒ la suite est croissante."),
    qcm("Quelle est une primitive de xⁿ (n ≠ −1) ?", "xⁿ⁺¹/(n + 1)", ["n·xⁿ⁻¹", "xⁿ⁺¹", "xⁿ/(n + 1)"], "On vérifie en dérivant : (xⁿ⁺¹/(n + 1))' = xⁿ."),
    qcm("Quelle est une primitive de 1/x sur ]0 ; +∞[ ?", "ln(x)", ["−1/x²", "eˣ", "x²/2"], "(ln x)' = 1/x."),
    qcm("Quelle est une primitive de eˣ ?", "eˣ", ["xeˣ", "eˣ⁺¹", "eˣ/x"], "eˣ est sa propre dérivée, donc sa propre primitive."),
    qcm("Quelle est une primitive de cos(x) ?", "sin(x)", ["−sin(x)", "−cos(x)", "cos(x)/x"], "(sin x)' = cos x."),
    qcm("Quelle est une primitive de sin(x) ?", "−cos(x)", ["cos(x)", "sin(x)", "−sin(x)"], "(−cos x)' = sin x."),
    qcm("Quelle est une primitive de u'·e^u ?", "e^u", ["u·e^u", "u'·e^u", "e^u/u'"], "(e^u)' = u'·e^u."),
    qcm("Quelle est une primitive de u'/u (u > 0) ?", "ln(u)", ["1/u", "u²/2", "ln(u')"], "(ln u)' = u'/u."),
    qcm("Quelle est une primitive de u'·uⁿ (n ≠ −1) ?", "uⁿ⁺¹/(n + 1)", ["n·uⁿ⁻¹", "uⁿ⁺¹", "u'·uⁿ⁺¹"], "(uⁿ⁺¹/(n + 1))' = u'·uⁿ."),
    qcm("Si F est une primitive de f sur [a ; b], que vaut l'intégrale de f entre a et b ?", "F(b) − F(a)", ["F(a) − F(b)", "F(b) + F(a)", "f(b) − f(a)"], "∫ₐᵇ f(x) dx = F(b) − F(a)."),
    qcm("Que vaut ∫₀¹ x² dx ?", "1/3", ["1/2", "2", "1"], "Une primitive de x² est x³/3 : (1/3) − 0 = 1/3."),
    qcm("Que vaut ∫₁ᵉ (1/x) dx ?", "1", ["e", "0", "e − 1"], "[ln x] de 1 à e : ln(e) − ln(1) = 1 − 0 = 1."),
    qcm("Que donne la formule d'intégration par parties ?", "∫ u'v = [uv] − ∫ uv'", ["∫ u'v = [u'v'] − ∫ uv", "∫ u'v = [uv] + ∫ uv'", "∫ u'v = ∫ u' × ∫ v"], "Elle vient de la dérivée d'un produit : (uv)' = u'v + uv'."),
    qcm("Que dit la relation de Chasles pour les intégrales ?", "∫ₐᶜ f = ∫ₐᵇ f + ∫ᵇᶜ f", ["∫ₐᵇ f = ∫ᵇₐ f", "∫ₐᵇ f·g = ∫ₐᵇ f × ∫ₐᵇ g", "∫ₐᵇ f = f(b) − f(a)"], "On peut découper un intervalle d'intégration."),
    qcm("Quelle est la valeur moyenne de f sur [a ; b] ?", "1/(b − a) × ∫ₐᵇ f(x) dx", ["∫ₐᵇ f(x) dx", "(f(a) + f(b))/2", "(b − a) × ∫ₐᵇ f(x) dx"], "On divise l'intégrale par la longueur de l'intervalle."),
    qcm("Que vaut P(A ∪ B) ?", "P(A) + P(B) − P(A ∩ B)", ["P(A) + P(B)", "P(A) × P(B)", "P(A) + P(B) + P(A ∩ B)"], "On retire l'intersection, comptée deux fois."),
    qcm("Que vaut la probabilité conditionnelle P(A | B) (avec P(B) ≠ 0) ?", "P(A ∩ B)/P(B)", ["P(A ∩ B)/P(A)", "P(A) × P(B)", "P(A)/P(B)"], "On se restreint à l'univers B."),
    qcm("Si A et B sont indépendants, que vaut P(A ∩ B) ?", "P(A) × P(B)", ["P(A) + P(B)", "P(A)/P(B)", "0"], "C'est la définition de l'indépendance."),
    qcm("Pour X suivant la loi binomiale B(n ; p), que vaut P(X = k) ?", "C(n, k) pᵏ (1 − p)ⁿ⁻ᵏ", ["C(n, k) pⁿ (1 − p)ᵏ", "pᵏ (1 − p)ⁿ", "n·p·k"], "k succès parmi n épreuves indépendantes."),
    qcm("Pour X suivant B(n ; p), que valent E(X) et V(X) ?", "E(X) = np et V(X) = np(1 − p)", ["E(X) = np(1 − p) et V(X) = np", "E(X) = p et V(X) = p(1 − p)", "E(X) = n/p et V(X) = n/p²"], "Espérance np, variance np(1 − p)."),
    vf("Toute suite croissante est divergente.", false, "Faux : une suite croissante et majorée converge."),
    vf("Une suite convergente est bornée.", true, "Vrai."),
    vf("Une primitive d'une fonction est unique.", false, "Faux : elle est unique à une constante près."),
    vf("L'intégrale d'une fonction impaire sur [−a ; a] vaut 0.", true, "Vrai : les aires de part et d'autre de 0 se compensent."),
    vf("Si P(A | B) = P(A), alors A et B sont indépendants.", true, "Vrai : savoir que B est réalisé ne change pas la probabilité de A.")
  ]
};

QUIZ_BANKS.physique = {
  label: 'Physique-Chimie · Formules', hint: 'Électricité, mécanique, ondes, chimie', cat: 'chimie',
  qs: [
    qcm("Quelle est la loi d'Ohm pour un conducteur ohmique ?", "U = R × I", ["U = R / I", "I = R × U", "R = U × I"], "La tension (V) est proportionnelle à l'intensité (A) : U = R·I."),
    qcm("Quelle est l'expression de la puissance électrique ?", "P = U × I", ["P = U / I", "P = R / I", "P = U + I"], "Watt = volt × ampère."),
    qcm("Comment calcule-t-on l'énergie consommée par un appareil de puissance P pendant Δt ?", "E = P × Δt", ["E = P / Δt", "E = P + Δt", "E = P² × Δt"], "En joules si P est en watts et Δt en secondes."),
    qcm("Que vaut la vitesse moyenne ?", "v = d / t", ["v = d × t", "v = t / d", "v = d + t"], "Distance parcourue divisée par la durée."),
    qcm("Quelle est l'expression du poids d'un objet de masse m ?", "P = m × g", ["P = m / g", "P = m + g", "P = m × g²"], "g ≈ 9,8 N/kg sur Terre. Le poids se mesure en newtons."),
    qcm("Que dit la deuxième loi de Newton (masse constante) ?", "ΣF = m × a", ["ΣF = m × v", "ΣF = m / a", "ΣF = a / m"], "La somme des forces est égale à la masse fois l'accélération."),
    qcm("Quelle est l'expression de l'énergie cinétique ?", "Ec = ½ m v²", ["Ec = m v", "Ec = m v²", "Ec = ½ m v"], "L'énergie cinétique est proportionnelle au carré de la vitesse."),
    qcm("Quelle est l'expression de l'énergie potentielle de pesanteur ?", "Epp = m × g × h", ["Epp = ½ m g h", "Epp = m × h / g", "Epp = m × g"], "Elle dépend de l'altitude h."),
    qcm("Que vaut l'énergie mécanique ?", "Em = Ec + Epp", ["Em = Ec − Epp", "Em = Ec × Epp", "Em = Ec / Epp"], "C'est la somme de l'énergie cinétique et potentielle."),
    qcm("Que vaut la masse volumique ?", "ρ = m / V", ["ρ = m × V", "ρ = V / m", "ρ = m + V"], "Masse divisée par le volume."),
    qcm("Comment calcule-t-on la quantité de matière n à partir de la masse m ?", "n = m / M", ["n = m × M", "n = M / m", "n = m / V"], "M est la masse molaire (g/mol)."),
    qcm("Que vaut la concentration molaire C ?", "C = n / V", ["C = n × V", "C = V / n", "C = m / n"], "Quantité de matière divisée par le volume de solution."),
    qcm("Comment s'écrit la conservation de la quantité de matière lors d'une dilution ?", "C₀ × V₀ = C₁ × V₁", ["C₀ / V₀ = C₁ / V₁", "C₀ + V₀ = C₁ + V₁", "C₀ × C₁ = V₀ × V₁"], "La quantité de matière de soluté ne change pas."),
    qcm("Quelle est l'équation d'état du gaz parfait ?", "PV = nRT", ["P = nRTV", "PV = nR/T", "P/V = nRT"], "P en pascals, V en m³, T en kelvins."),
    qcm("Comment définit-on le pH ?", "pH = −log [H₃O⁺]", ["pH = log [H₃O⁺]", "pH = [H₃O⁺]", "pH = 1/[H₃O⁺]"], "Plus la concentration en ions oxonium est grande, plus le pH est faible."),
    qcm("Quelle est la relation entre fréquence et période ?", "f = 1/T", ["f = T", "f = T²", "f = 2π/T²"], "Hertz = 1/seconde."),
    qcm("Quelle est la relation entre célérité, longueur d'onde et fréquence ?", "v = λ × f", ["v = λ / f", "v = f / λ", "v = λ + f"], "Une onde parcourt une longueur d'onde en une période."),
    qcm("Quelle est la loi de Snell-Descartes pour la réfraction ?", "n₁ sin(i₁) = n₂ sin(i₂)", ["n₁ cos(i₁) = n₂ cos(i₂)", "n₁ i₁ = n₂ i₂", "sin(i₁)/n₁ = n₂/sin(i₂)"], "Les angles sont mesurés par rapport à la normale."),
    qcm("Quelle est la loi de gravitation universelle ?", "F = G × mA × mB / d²", ["F = G × mA × mB × d", "F = G × (mA + mB)/d", "F = G × mA × mB / d"], "La force diminue avec le carré de la distance."),
    qcm("Quelle est l'expression du travail d'une force constante lors d'un déplacement AB ?", "W = F × AB × cos(α)", ["W = F × AB × sin(α)", "W = F / AB", "W = F + AB"], "α est l'angle entre la force et le déplacement."),
    qcm("Dans un circuit en série, que dit la loi d'additivité des tensions ?", "La tension aux bornes de l'ensemble est la somme des tensions", ["Les tensions sont égales partout", "La tension totale est la moyenne des tensions", "La tension totale est le produit des tensions"], "U = U₁ + U₂ + …"),
    qcm("Que dit la loi des nœuds ?", "La somme des intensités qui arrivent à un nœud est égale à la somme de celles qui en repartent", ["Les intensités sont égales dans toutes les branches", "La somme des tensions est nulle", "L'intensité totale est le produit des intensités"], "Conservation de la charge électrique."),
    qcm("Quelle est la résistance équivalente de deux résistors R₁ et R₂ en série ?", "R₁ + R₂", ["1/(R₁ + R₂)", "R₁ × R₂", "(R₁ + R₂)/2"], "En série, les résistances s'ajoutent."),
    qcm("Quelle est la résistance équivalente de deux résistors R₁ et R₂ en dérivation ?", "R₁R₂/(R₁ + R₂)", ["R₁ + R₂", "R₁ − R₂", "(R₁ + R₂)/2"], "1/R = 1/R₁ + 1/R₂."),
    qcm("Quelle est la formule d'Einstein reliant masse et énergie ?", "E = m c²", ["E = m c", "E = ½ m c²", "E = m² c"], "c est la célérité de la lumière dans le vide."),
    qcm("Comment définit-on le rendement η ?", "η = énergie utile / énergie absorbée", ["η = énergie absorbée / énergie utile", "η = énergie utile × énergie absorbée", "η = énergie utile − énergie absorbée"], "Il est toujours inférieur ou égal à 1."),
    qcm("Combien d'entités contient une mole ?", "6,02 × 10²³", ["6,02 × 10²", "3 × 10⁸", "9,8"], "C'est le nombre d'Avogadro."),
    vf("Dans un circuit en série, l'intensité est la même en tout point.", true, "Vrai : il n'y a qu'un seul chemin pour les charges."),
    vf("Dans un circuit en dérivation, la tension est la même aux bornes de chaque branche.", true, "Vrai."),
    vf("La masse et le poids sont la même grandeur.", false, "Faux : la masse (kg) est constante, le poids (N) dépend du lieu."),
    vf("Un objet qui double sa vitesse voit son énergie cinétique doubler.", false, "Faux : Ec dépend de v², donc elle est multipliée par quatre.")
  ]
};

function bankQuestions(id) {
  const bank = QUIZ_BANKS[id];
  if (!bank) return [];
  return bank.qs.map((raw) => (raw.tf
    ? { type: 'Vrai ou faux ?', text: raw.q, options: ['Vrai', 'Faux'], correct: raw.a ? 'Vrai' : 'Faux', explain: raw.e, g: id }
    : { type: 'Question à choix', text: raw.q, options: shuffle([raw.a, ...raw.w]), correct: raw.a, explain: raw.e, g: id }));
}

/* --- Mémoire des questions déjà posées (pour limiter les répétitions) --- */
const qHash = (t) => { let x = 5381; for (let i = 0; i < t.length; i++) x = ((x << 5) + x + t.charCodeAt(i)) | 0; return (x >>> 0).toString(36); };
const quizSeen = new Set(store.get('quizseen', []));
const wasSeen = (q) => quizSeen.has(qHash(q.text));
function markSeen(q) {
  quizSeen.add(qHash(q.text));
  store.set('quizseen', [...quizSeen].slice(-1500));
}
/** Place les questions déjà posées en début de liste : on pioche par la fin (donc les nouvelles d'abord). */
const freshLast = (list) => [...list].sort((a, b) => Number(wasSeen(b)) - Number(wasSeen(a)));

const STOP_WORDS = new Set(('également plusieurs différents différentes notamment cependant premier première premiers premières depuis pendant lorsque certains certaines nombreux nombreuses ensemble exemple beaucoup toutefois ainsi partir autres suivant suivante principal principale principaux important importante importantes importants possible possibles quelques souvent toujours seulement aujourd​hui environ généralement habituellement particulier particulière particuliers directement ensuite finalement actuellement apparaît permettent permettant considéré considérée appelée appelé appelés utilisé utilisée utilisés utilisées nombre grande grandes grands travaux entre avant après depuis comme selon durant contre vers chez dont alors encore moins plutôt parfois souvent davantage différence similaire semblable').split(/\s+/));

const NUM_RE = /\b\d+(?:[.,]\d+)?\b(?:\s?(?:%|°C|°|km|cm|mm|kg|mol|ans|siècles?|millions?|milliards?|m(?![a-zà-ÿ])|g(?![a-zà-ÿ])))?/;

function makeNumberDistractors(token) {
  const m = token.match(/^(\d+(?:[.,]\d+)?)(\s?.*)$/);
  if (!m) return [];
  const raw = m[1], unit = m[2] || '';
  const dec = /[.,]/.test(raw) ? raw.split(/[.,]/)[1].length : 0;
  const v = parseFloat(raw.replace(',', '.'));
  if (!isFinite(v) || v === 0) return [];
  const isYear = !unit && !dec && v >= 1000 && v <= 2100;
  const cands = isYear ? [v - 25, v - 10, v + 8, v + 20, v - 3, v + 40]
    : [v * 2, v / 2, v * 10, v / 10, v * 1.5, v * 0.75, v + (dec ? 1 : Math.max(1, Math.round(v * 0.2)))];
  const fmt = (x) => (dec ? x.toFixed(dec).replace('.', /,/.test(raw) ? ',' : '.') : String(Math.round(x))) + unit;
  const seen = new Set([fmt(v)]);
  const out = [];
  for (const c of shuffle(cands)) {
    if (c <= 0) continue;
    const f = fmt(c);
    if (!seen.has(f)) { seen.add(f); out.push(f); }
  }
  return out;
}

function wordsOf(text) {
  const freq = new Map();
  for (const w of (text.toLowerCase().match(/[a-zà-ÿœ]{7,}/g) || [])) {
    if (!STOP_WORDS.has(w) && !/(ement|ément)$/.test(w) || /^(élément|mouvement|rayonnement|enzyme)$/.test(w)) freq.set(w, (freq.get(w) || 0) + 1);
  }
  return freq;
}

/** Questions plus poussées tirées du texte complet des fiches : texte à compléter, vrai/faux sur les détails, définitions. */
async function fichesQuestions() {
  const seenKeys = new Set();
  const pool = [...favorites, ...recent].filter((x) => !seenKeys.has(x.key) && seenKeys.add(x.key));
  const base = (favorites.length ? favorites : recent).slice(0, 10);
  const settled = await Promise.allSettled(base.map((b) => getArticle(b)));
  const arts = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);

  // Vocabulaire clé de chaque fiche (mots longs qui reviennent), pour fabriquer des mauvaises réponses plausibles.
  const vocab = arts.map((a) => ({ art: a, freq: wordsOf(a.fullText || '') }));
  const globalTerms = [...new Set(vocab.flatMap((v) => [...v.freq.entries()].filter(([, n]) => n >= 2).map(([w]) => w)))];

  const cloze = [], vf = [], defs = [];
  const usedSentences = new Set();

  for (const { art, freq } of vocab) {
    const lines = (art.fullText || '').split('\n').filter((l) => l.trim() && !/^=+/.test(l.trim()));
    const sentences = shuffle(lines.flatMap((l) => splitSentences(l.trim())))
      .filter((s) => s.length >= 60 && s.length <= 240 && !/[=\[\]]|http/.test(s));
    let nCloze = 0, nVf = 0;
    for (const s of sentences) {
      if (nCloze >= 5 && nVf >= 3) break;
      const key = normalize(s).slice(0, 80);
      if (usedSentences.has(key)) continue;

      let target = null, distractors = [];
      const num = s.match(NUM_RE);
      if (num && !/^\d$/.test(num[0])) {
        distractors = makeNumberDistractors(num[0]);
        if (distractors.length >= 3) target = num[0];
      }
      if (!target) {
        const sn = normalize(s);
        const words = (s.match(/[A-Za-zÀ-ÿœ]{7,}/g) || []).filter((w) => (freq.get(w.toLowerCase()) || 0) >= 2 && !STOP_WORDS.has(w.toLowerCase()));
        const w = shuffle(words)[0];
        if (w) {
          const lw = w.toLowerCase();
          const near = shuffle(globalTerms.filter((t) => t !== lw && !sn.includes(normalize(t)) && normalize(t).slice(0, 5) !== normalize(lw).slice(0, 5)));
          near.sort((a, b) => Math.abs(a.length - lw.length) - Math.abs(b.length - lw.length));
          const d = near.slice(0, 3).map((t) => (w[0] === w[0].toUpperCase() ? capitalize(t) : t));
          if (d.length >= 3) { target = w; distractors = d; }
        }
      }
      if (!target) continue;
      usedSentences.add(key);

      const gap = s.replace(target, '_____');
      const sourceNote = ' (fiche « ' + art.title + ' »)';
      if (nCloze < 5 && (nVf >= 3 || Math.random() < 0.65)) {
        nCloze++;
        cloze.push({
          type: 'Texte à compléter', text: gap, options: shuffle([target, ...distractors.slice(0, 3)]), correct: target,
          explain: s + sourceNote, item: art, g: 'fiches-cloze'
        });
      } else if (nVf < 3) {
        nVf++;
        const truth = Math.random() < 0.5;
        const shown = truth ? s : s.replace(target, distractors[0]);
        vf.push({
          type: 'Vrai ou faux ?', text: shown, options: ['Vrai', 'Faux'], correct: truth ? 'Vrai' : 'Faux',
          explain: truth ? 'Vrai : c\'est ce que dit la fiche' + sourceNote + '.' : 'Faux. La fiche dit : « ' + s + ' »', item: art, g: 'fiches-vf'
        });
      }
    }
    // Une question de définition par fiche (la plus simple, en minorité)
    if (art.summary && art.summary.length > 40) {
      const others = shuffle(pool.filter((p) => normalize(p.title) !== normalize(art.title)));
      const opts = [art.title];
      for (const o of others) { if (opts.length >= 4) break; if (!opts.some((x) => normalize(x) === normalize(o.title))) opts.push(o.title); }
      if (opts.length >= 3) {
        defs.push({
          type: 'Quelle notion ?', text: 'Définition : « ' + maskTitle(art.summary, art.title) + ' »', options: shuffle(opts), correct: art.title,
          explain: 'Il s\'agissait de « ' + art.title + ' ».', item: art, g: 'fiches-def'
        });
      }
    }
  }
  const half = Math.ceil(cloze.length / 2);
  return { cloze1: cloze.slice(0, half), cloze2: cloze.slice(half), vf, defs };
}

/** Prend les questions à tour de rôle dans chaque groupe pour varier les types. */
function roundRobin(groups, n) {
  const lists = groups.map((g) => freshLast(shuffle(g)));
  const out = [];
  while (out.length < n && lists.some((l) => l.length)) {
    for (const l of lists) if (l.length && out.length < n) out.push(l.pop());
  }
  return out;
}

async function buildQuiz(topic, count) {
  const bankGroups = (ids) => ids.map((id) => bankQuestions(id));
  let qs;
  if (topic === 'fiches') {
    const f = await fichesQuestions();
    qs = roundRobin([f.cloze1, f.vf, f.cloze2, f.defs], count);
  } else if (topic === 'melange') {
    let f = { cloze1: [], cloze2: [], vf: [], defs: [] };
    if (reviewItems().length) { try { f = await fichesQuestions(); } catch (e) { /* ignoré */ } }
    qs = roundRobin([...bankGroups(Object.keys(QUIZ_BANKS)), f.cloze1, f.cloze2, f.vf], count);
  } else {
    qs = freshLast(shuffle(bankQuestions(topic))).slice(-count);
  }
  return shuffle(qs);
}

async function launchQuiz(topic) {
  const token = { topic, loading: true };
  review.quiz = token;
  drawReview();
  window.scrollTo(0, 0);
  let qs = [];
  try { qs = await buildQuiz(topic, review.count); } catch (e) { qs = []; }
  if (review.quiz !== token) return; // l'utilisateur est reparti entre-temps
  review.quiz = qs.length ? { topic, qs, i: 0, score: 0, picked: null, missed: [] } : { topic, empty: true };
  drawReview();
}

function quizSetup() {
  const n = reviewItems().length;
  const topics = [
    { id: 'fiches', cat: 'cellule', label: 'Mes fiches', hint: n ? n + (n > 1 ? ' fiches' : ' fiche') + ' · textes à compléter, vrai/faux, définitions' : 'Ajoute des fiches en favoris pour l\'activer', disabled: !n },
    ...['derivees', 'fonctions', 'explog', 'suites', 'physique', 'vivant', 'terre'].map((id) => ({ id, cat: QUIZ_BANKS[id].cat, label: QUIZ_BANKS[id].label, hint: QUIZ_BANKS[id].hint })),
    { id: 'melange', cat: 'default', label: 'Mélange', hint: 'Un peu de tout : maths, SVT et tes fiches' }
  ];
  const counts = [5, 10, 15, 20];
  return h('div', null,
    h('p', { class: 'eyebrow' }, 'Choisis un quiz'),
    h('div', { class: 'themes' }, topics.map((t) =>
      h('button', { class: 'theme', type: 'button', disabled: !!t.disabled, dataset: { cat: t.cat }, onclick: () => launchQuiz(t.id) },
        h('b', null, t.label), h('span', null, t.hint)))),
    h('p', { class: 'eyebrow' }, 'Nombre de questions'),
    h('div', { class: 'mode-switch', role: 'group', 'aria-label': 'Nombre de questions' }, counts.map((c) =>
      h('button', { type: 'button', 'aria-pressed': String(review.count === c), onclick: () => { review.count = c; store.set('quizcount', c); drawReview(); } }, String(c)))));
}

function quizView() {
  const qz = review.quiz;
  if (!qz) return quizSetup();
  const backToMenu = () => { review.quiz = null; drawReview(); };
  if (qz.loading) {
    return h('div', { class: 'empty' }, h('h3', null, 'Préparation du quiz…'),
      h('p', null, 'Lecture de tes fiches pour écrire des questions précises.'),
      h('button', { class: 'rbtn', type: 'button', onclick: backToMenu }, 'Annuler'));
  }
  if (qz.empty) {
    return h('div', { class: 'empty' }, h('h3', null, 'Pas assez de contenu pour ce quiz'),
      h('p', null, 'Ajoute quelques fiches en favoris, ou choisis un autre quiz.'),
      h('button', { class: 'rbtn good', type: 'button', onclick: backToMenu }, 'Choisir un autre quiz'));
  }
  if (qz.i >= qz.qs.length) {
    const total = qz.qs.length;
    const pct = Math.round((100 * qz.score) / total);
    const msg = pct >= 80 ? 'Très bien !' : pct >= 50 ? 'Pas mal, continue !' : 'À retravailler : relis les corrections ci-dessous.';
    return h('div', null,
      h('div', { class: 'review-end' },
        h('h3', null, 'Quiz terminé : ' + qz.score + ' / ' + total),
        h('p', null, msg),
        h('div', { class: 'rcard-actions', style: 'justify-content:center' },
          h('button', { class: 'rbtn good', type: 'button', onclick: () => launchQuiz(qz.topic) }, 'Rejouer'),
          h('button', { class: 'rbtn', type: 'button', onclick: backToMenu }, 'Changer de quiz'))),
      qz.missed.length ? h('div', { class: 'quiz-missed' },
        h('p', { class: 'eyebrow' }, 'À revoir (' + qz.missed.length + ')'),
        qz.missed.map((m) => h('div', { class: 'quiz-miss' },
          h('p', null, h('b', null, m.text)),
          h('p', { class: 'muted' }, 'Bonne réponse : ' + m.correct),
          m.explain ? h('p', { class: 'muted' }, m.explain) : null))) : null);
  }
  const q = qz.qs[qz.i];
  const answered = qz.picked != null;
  const opts = q.options.map((label) => {
    const b = h('button', { class: 'quiz-opt', type: 'button', disabled: answered, onclick: () => pickAnswer(label) }, label);
    if (answered) {
      if (label === q.correct) b.classList.add('right');
      else if (label === qz.picked) b.classList.add('wrong');
    }
    return b;
  });
  const ok = qz.picked === q.correct;
  const last = qz.i + 1 >= qz.qs.length;
  return h('div', { class: 'quiz-q' },
    h('p', { class: 'review-count' }, 'Question ' + (qz.i + 1) + ' / ' + qz.qs.length + ' · score ' + qz.score),
    h('div', { class: 'progress' }, h('span', { style: 'width:' + Math.round((100 * qz.i) / qz.qs.length) + '%' })),
    h('p', { class: 'eyebrow' }, q.type),
    h('div', { class: 'quiz-text' }, q.text),
    h('div', { class: 'quiz-opts' + (q.options.length === 2 ? ' tf' : '') }, opts),
    answered ? h('div', { class: 'quiz-feedback ' + (ok ? 'ok' : 'ko'), role: 'status' },
      h('b', null, ok ? 'Bonne réponse !' : 'Raté. Bonne réponse : ' + q.correct),
      q.explain ? h('p', { class: 'muted' }, q.explain) : null) : null,
    answered ? h('div', { class: 'rcard-actions' },
      q.item ? h('button', { class: 'rbtn', type: 'button', onclick: () => openFiche(q.item) }, 'Ouvrir la fiche') : null,
      h('button', { class: 'rbtn good', type: 'button', onclick: nextQuestion }, last ? 'Voir le score' : 'Question suivante')) : null);
}

function pickAnswer(label) {
  const qz = review.quiz;
  if (qz.picked != null) return;
  qz.picked = label;
  const q = qz.qs[qz.i];
  markSeen(q);
  if (label === q.correct) qz.score++;
  else qz.missed.push(q);
  drawReview();
}

function nextQuestion() {
  review.quiz.i++;
  review.quiz.picked = null;
  drawReview();
  window.scrollTo(0, 0);
}

/* ---------- 8f. Hors connexion (nécessite manifest.webmanifest, sw.js et les icônes) ---------- */
function registerSW() {
  const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
  if (!('serviceWorker' in navigator) || !secure) return;
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

function watchNetwork() {
  const net = $('#net');
  const update = () => { net.hidden = navigator.onLine !== false; };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

/* ---------- 9. Navigation (SPA) et clavier ---------- */
function parseHash() {
  const m = (location.hash || '').match(/^#\/(recherche|favoris|reviser)(?:\/(.*))?$/);
  if (!m) return { view: 'home', q: '' };
  if (m[1] === 'favoris') return { view: 'favorites', q: '' };
  if (m[1] === 'reviser') return { view: 'review', q: '' };
  let q = '';
  try { q = decodeURIComponent(m[2] || ''); } catch (e) { q = m[2] || ''; }
  return { view: 'search', q: q.trim() };
}

function toHash(route) {
  if (route.view === 'search') return route.q ? '#/recherche/' + encodeURIComponent(route.q) : '#/recherche';
  if (route.view === 'favorites') return '#/favoris';
  if (route.view === 'review') return '#/reviser';
  return '#/';
}

const sameRoute = (a, b) => a.view === b.view && a.q === b.q;

function go(route, { replace = false } = {}) {
  if (sameRoute(route, state.route) && route.view !== 'search') { render(); return; }
  state.route = route;
  try {
    const url = toHash(route);
    if (replace) history.replaceState(null, '', url);
    else if (location.hash !== url) location.hash = url;
  } catch (e) { /* environnement sans accès à l'historique : on rend quand même */ }
  render();
}

function render() {
  const { view, q } = state.route;
  const prevView = document.body.dataset.view;
  document.body.dataset.view = view;
  $$('.view').forEach((v) => { v.hidden = v.dataset.view !== view; });
  $$('.nav button[data-nav]').forEach((b) => {
    const on = b.dataset.nav === view;
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });

  if (view === 'search' && q && els.input.value.trim() !== q) els.input.value = q;

  if (view === 'home') { document.title = 'BIONEX — Archives de la Nature & du Vivant'; renderHome(); }
  else if (view === 'favorites') { document.title = 'Favoris — BIONEX'; renderFavorites(); }
  else if (view === 'review') { document.title = 'Réviser — BIONEX'; renderReview(); }
  else { document.title = (q ? q + ' — BIONEX' : 'Recherche — BIONEX'); renderSearch(q); }

  if (prevView && prevView !== view) window.scrollTo(0, 0);
}

function submitSearch() {
  const q = els.input.value.trim();
  if (q.length < CONFIG.minQueryLength) return;
  closeSuggest();
  clearTimeout(els.timer);
  go({ view: 'search', q }, { replace: state.route.view === 'search' });
  els.input.blur();
}

function onInput() {
  clearTimeout(sug.timer);
  sug.timer = setTimeout(() => updateSuggest(els.input.value.trim()), CONFIG.suggestMs);
  clearTimeout(els.timer);
  els.timer = setTimeout(() => {
    const q = els.input.value.trim();
    if (q.length >= CONFIG.minQueryLength) go({ view: 'search', q }, { replace: state.route.view === 'search' });
    else if (state.route.view === 'search' && state.route.q) go({ view: 'search', q: '' }, { replace: true });
  }, CONFIG.debounceMs);
}

function resetSearch() {
  closeSuggest();
  clearTimeout(els.timer);
  els.input.value = '';
  if (state.route.view === 'search') go({ view: 'search', q: '' });
  els.input.focus();
}

function isTyping(el) {
  return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
}

function onKeydown(e) {
  if (modal.open) {
    if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
    if (e.key === 'Tab') {
      const f = modalFocusables();
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === $('.modal-panel'))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    return;
  }

  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
    e.preventDefault();
    if (state.route.view !== 'search') go({ view: 'search', q: '' });
    els.input.focus();
    els.input.select();
    return;
  }

  if (e.key === 'Escape') {
    if (!els.suggest.hidden) { closeSuggest(); return; }
    if (els.input.value) {
      resetSearch();
    } else if (document.activeElement === els.input) {
      els.input.blur();
    }
    return;
  }

  // Flèches : déplacement entre les cartes
  if (['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(e.key) && e.target.classList && e.target.classList.contains('card-main')) {
    const all = $$('.view:not([hidden]) .card-main');
    const i = all.indexOf(e.target);
    const next = (e.key === 'ArrowDown' || e.key === 'ArrowRight') ? all[i + 1] : all[i - 1];
    if (next) { e.preventDefault(); next.focus(); }
  }
}

function init() {
  els = {
    input: $('#search-input'),
    form: $('#search-form'),
    resultsGrid: $('#results-grid'),
    notice: $('#search-notice'),
    modal: $('#modal'),
    modalBody: $('#modal-body'),
    modalFav: $('#modal-fav'),
    modalBack: $('#modal-back'),
    status: $('#status'),
    suggest: $('#suggest-list'),
    timer: null
  };

  favorites = store.get('favorites', []);
  recent = store.get('recent', []);
  modal.mode = store.get('mode', 'full') === 'short' ? 'short' : 'full';
  notes = store.get('notes', {});
  applyTheme(store.get('theme', 'dark'));
  applyRead(store.get('read', 1));

  els.form.addEventListener('submit', (e) => { e.preventDefault(); submitSearch(); });
  els.input.addEventListener('input', onInput);
  els.input.addEventListener('keydown', onSuggestKey);
  els.input.addEventListener('blur', () => setTimeout(closeSuggest, 160));
  $('#btn-theme').addEventListener('click', toggleTheme);
  $('#tool-smaller').addEventListener('click', () => applyRead((applyRead.step || 1) - 1));
  $('#tool-bigger').addEventListener('click', () => applyRead((applyRead.step || 1) + 1));
  $('#tool-share').addEventListener('click', shareFiche);
  $('#btn-home').addEventListener('click', () => go({ view: 'home', q: '' }));
  $('#btn-reset').addEventListener('click', resetSearch);
  $$('[data-nav]').forEach((b) => b.addEventListener('click', () => {
    const v = b.dataset.nav;
    if (v === 'favorites') go({ view: 'favorites', q: '' });
    else if (v === 'review') go({ view: 'review', q: '' });
    else if (v === 'search') {
      const q = els.input.value.trim();
      go({ view: 'search', q: q.length >= CONFIG.minQueryLength ? q : '' });
    } else go({ view: 'home', q: '' });
  }));
  $('#clear-history').addEventListener('click', clearHistory);

  $('#modal-close').addEventListener('click', closeModal);
  els.modalBack.addEventListener('click', modalBack);
  $('.modal-backdrop').addEventListener('click', closeModal);

  document.addEventListener('keydown', onKeydown);
  window.addEventListener('hashchange', () => {
    const r = parseHash();
    if (!sameRoute(r, state.route)) { state.route = r; render(); }
  });

  state.route = parseHash();
  syncFavUI();
  render();
  watchNetwork();
  registerSW();
}

if (typeof document !== 'undefined' && document.getElementById('search-form')) {
  init();
}
