// The local ratings database, kept in IndexedDB. Shared by the service worker
// (lookups), the build worker (writes) and the options page (status). Loaded
// with importScripts() in workers.
//
// Layout:
//   meta      key 'info' -> { built, builtAt, ratingsBuilt, ratingsAt,
//             minVotes, titles, episodes, episodesPending, ids, unknown,
//             keys, store, format }
//   titles_a  keyPath 'k' -> { k: normalised title, e: [entry, ...] }
//   titles_b  same; a build writes into whichever store is NOT live, then
//             flips meta.store, so lookups never see a half-written database.
//   episodes_a, episodes_b  keyPath 'k' -> { k: series imdbID,
//             s: { "<season>": [[episode, rating, votes, imdbID], ...] } };
//             paired with titles_a/_b and flipped with them.
//   akas_a, akas_b  same shape as titles_a/_b: titles in other languages
//             for the languages in meta.langs (the user's choice), keyed
//             like the titles and pointing at the same entries. Looked up
//             after the title store misses. Paired and flipped with
//             titles_a/_b; a build keys them again from the extract below.
//   files     key 'akas' -> Blob: the useful part of IMDb's title.akas
//             file (builder.js downloadAkas), gzip'd lines of
//             "imdbID, title, region, language" for every title in the
//             database in every language LANGUAGES knows, about 50 MB.
//             Kept so a language chosen later is keyed from it in seconds
//             instead of downloading the 520 MB file again; meta.akasAt
//             and akasSize say when it was fetched and how big it is. A
//             full build fetches it again once it is AKAS_DAYS old.
//   ids       key imdbID -> [rating, votes] for every title (not episode)
//             with minVotes or more votes, as of the last ratings pass; a
//             third element 1 marks an ID the database has no name for
//             (rated since the last full build; see updateRatings). Lookups
//             read the rating from here, so a ratings pass over the small
//             ratings dump refreshes every title without touching the
//             title index; the rating in each entry is the full build's
//             copy, kept for the ordering and as a fallback.
//
// entry = [imdbID, type ('m' movie | 's' series), startYear|null, rating,
//          votes, primaryTitle], sorted most-voted first.
//
// A full build (builder.js build) lands in two stages: writeTitles makes the
// titles and ids live, so lookups work while the episodes still stream in,
// and writeEpisodes fills the live episode store afterwards. A ratings pass
// (updateRatings) rewrites ids and the episode ratings in place.

const RatingsDB = (() => {
  'use strict';

  const NAME = 'imdbext-ratings';
  const VERSION = 5; // 2 added the episode stores, 3 the ids store, 4 the akas stores, 5 the files store
  let conn = null;

  // Languages whose titles can be added from IMDb's title.akas file, with
  // the regions whose rows carry them. A row that names its language is
  // that language's whatever its region (Catalan titles sit in region ES,
  // English ones in CA); the regions only place the rows that name none,
  // which is most of them (builder.js keyFromExtract). So a region shared
  // with another language (BE, CH, CA) brings a few titles of the other
  // one along, which do no harm as keys. English needs nothing: the
  // primary and original titles are already keys. Languages in other
  // scripts (Korean, Japanese, Chinese, Russian, Ukrainian, Bulgarian,
  // Greek, Hebrew, Arabic, Thai, Hindi; since 1.2.2) are keyed with
  // normaliseAny, which keeps every script. How far each goes is IMDb's
  // doing (title.akas, 2026-11): Japanese and Hindi names for nearly
  // every title, Cyrillic for 150,000, Chinese 71,000, Greek 43,000,
  // Korean 5,700, Arabic 2,400, Hebrew and Thai 500 each. On Netflix a
  // name in any of these scripts also gets its English
  // name from the title's public page (sites/netflix.js), which is where
  // most matches come from. An extract made before a language was added
  // lacks its rows (AKAS_NEEDS, akasCovers).
  const LANGUAGES = {
    pl: ['PL'],
    de: ['DE', 'AT', 'CH'],
    fr: ['FR', 'BE', 'CA', 'CH'],
    es: ['ES', 'MX', 'AR', 'CO', 'CL', 'PE'],
    pt: ['PT', 'BR'],
    it: ['IT'],
    nl: ['NL', 'BE'],
    sv: ['SE'],
    da: ['DK'],
    no: ['NO'],
    fi: ['FI'],
    cs: ['CZ'],
    sk: ['SK'],
    hu: ['HU'],
    ro: ['RO'],
    hr: ['HR'],
    sl: ['SI'],
    lt: ['LT'],
    lv: ['LV'],
    et: ['EE'],
    is: ['IS'],
    tr: ['TR'],
    id: ['ID'],
    ms: ['MY'],
    vi: ['VN'],
    ca: [], // only rows that say Catalan: region ES is Spanish
    // Other scripts. Chinese rows come as cmn (Mandarin), yue (Cantonese)
    // or zh and from three regions, simplified and traditional alike; one
    // entry takes them all (an unfolded form still matches when the page
    // writes it the same way). Hindi and Arabic rows mostly name their
    // language; their regions' unnamed rows are largely English titles.
    ko: ['KR'],
    ja: ['JP'],
    zh: ['CN', 'TW', 'HK'],
    ru: ['RU'],
    uk: ['UA'],
    bg: ['BG'],
    el: ['GR'],
    he: ['IL'],
    ar: ['EG', 'SA', 'AE'],
    th: ['TH'],
    hi: [],
  };
  // Tags for the same language as the browser, a page or IMDb may write
  // them: Norwegian comes as nb (Bokmål, what Chrome and Firefox send) or
  // nn as well as no; Chinese as cmn or yue in IMDb's data; Hebrew as iw
  // and Indonesian as in in older browsers. Applied wherever a tag comes
  // in (languages.js langCode, builder.js).
  const LANGUAGE_ALIASES = { nb: 'no', nn: 'no', cmn: 'zh', yue: 'zh', iw: 'he', in: 'id' };
  const languageOf = (tag) => LANGUAGE_ALIASES[tag] || tag;

  // The extract's format, and the one each language first appears in:
  // the pass keeps only the table's languages, so an extract made before
  // a language was added has no rows for it, and a tick of that language
  // reads the file again (Get titles) instead of keying from the extract
  // on hand (Apply). 1: the Latin languages of 1.2.0; 2: the scripts
  // above and the original titles in them.
  const AKAS_FORMAT = 2;
  const AKAS_NEEDS = { ko: 2, ja: 2, zh: 2, ru: 2, uk: 2, bg: 2, el: 2, he: 2, ar: 2, th: 2, hi: 2 };

  // Whether the extract on hand (meta.akasAt) has rows for these
  // languages. No extract: nothing to cover, true.
  function akasCovers(meta, langs) {
    if (!meta || !meta.akasAt) return true;
    const format = meta.akasFormat || 1;
    return (langs || []).every((l) => (AKAS_NEEDS[l] || 1) <= format);
  }

  // The language(s) a title's script points at, for an original title the
  // extract keeps (its row names no language). Kana settle Japanese; Han
  // alone may be either Japanese or Chinese, and Cyrillic any of its
  // languages, so those go to each. Latin-only titles: none. (IMDb
  // romanises its original titles, "Ojingeo Geim", so as of 2026-11 no
  // row takes this path; kept for the day it writes them in script.)
  const SCRIPTS = [
    ['Hangul', ['ko']],
    ['Hiragana', ['ja']],
    ['Katakana', ['ja']],
    ['Han', ['zh', 'ja']],
    ['Cyrillic', ['ru', 'uk', 'bg']],
    ['Greek', ['el']],
    ['Hebrew', ['he']],
    ['Arabic', ['ar']],
    ['Thai', ['th']],
    ['Devanagari', ['hi']],
  ].map(([script, langs]) => [new RegExp('\\p{Script=' + script + '}', 'u'), langs]);

  function scriptLanguages(title) {
    const t = title || '';
    const out = new Set();
    let kana = false;
    for (const [re, langs] of SCRIPTS) {
      if (!re.test(t)) continue;
      if (langs[0] === 'ja' && langs.length === 1) kana = true;
      for (const l of langs) out.add(l);
    }
    if (kana) out.delete('zh'); // Han with kana is Japanese
    return [...out];
  }

  // The rows of one title.akas line the extract keeps, as [imdbID, title,
  // region, language] arrays (none, one, or one per language an original
  // title's script points at). f: the line's fields
  //   titleId, ordering, title, region, language, types, attributes, isOriginalTitle
  // Working, festival and DVD titles, and rows with an attribute ("literal
  // title", "fake working title"), are left out: a streaming site shows
  // none of those. An original title is a key already, except in another
  // script, where the Latin key function lost it: that one is kept under
  // its script's language(s). The rest are kept when they name a language
  // the table knows, or none and a region it knows.
  function extractRow(f, langs, regions) {
    if (f[7] === '1') {
      const title = f[2];
      if (!/\p{L}/u.test(title) || !OTHER_SCRIPT.test(title)) return [];
      return scriptLanguages(title).map((l) => [f[0], title, '\\N', l]);
    }
    if (f[5] !== '\\N' && f[5] !== 'imdbDisplay') return [];
    if (f[6] !== '\\N') return [];
    const language = f[4] === '\\N' ? '' : languageOf(f[4]);
    if (language ? !langs.has(language) : !regions.has(f[3])) return [];
    return [[f[0], f[2], f[3], f[4]]];
  }

  // Whether an extract row (region, language) belongs to the chosen
  // languages: by its language when it names one, else by its region.
  function keyRowWanted(region, language, want, regions) {
    return language !== '\\N' ? want.has(languageOf(language)) : regions.has(region);
  }

  // What the stored keys were built with. A database of an older format is
  // rebuilt once after an update (refresh.js maybeRefresh).
  //   1  movies, TV films and series; plain normalise
  //   2  also direct-to-video, TV specials, TV shorts and shorts (builder.js
  //      TYPE), and abbreviations joined in normalise
  //   3  the ids table and episode rows carrying their imdbID, which the
  //      ratings-only pass needs
  const FORMAT = 3;

  // How old the akas extract may be before a full build fetches the file
  // again, unless the settings page's Advanced section chose otherwise
  // (sync akasDays, refresh.js refreshIntervals). A new title gets its
  // names in other languages only when the file is read again, so a month
  // (three through 1.4.1); not with every rebuild, because the file costs
  // more than the other three together.
  const AKAS_DAYS = 30;
  // The list is read only with a rebuild, and the rebuilds come a week
  // apart by default: a list within a tenth of its interval counts as due,
  // or monthly would wait for the fifth weekly rebuild.
  const AKAS_EARLY = 0.9;

  // Whether the extract on hand is older than days (the interval in force,
  // AKAS_DAYS when not given; 0: never, only the Refresh titles button
  // fetches a fresh one), so a full build that wants any language fetches
  // the file again. A missing extract is not stale: the 520 MB is only
  // ever the settings page's Get titles button, or the first build with
  // languages ticked (builder.js), never a rebuild running by itself.
  // Shared by builder.js and refresh.js (refreshPlan), which says what the
  // build downloads.
  function akasStale(meta, days = AKAS_DAYS) {
    if (!days) return false;
    return !!(meta && meta.akasAt) && Date.now() - meta.akasAt > days * AKAS_EARLY * 24 * 60 * 60 * 1000;
  }

  // Used for both building and lookup. Keep in one place.
  // Dotted or starred abbreviations come out as single letters ("Car S.O.S."
  // -> "car s o s"); two or more single letters in a row are joined, so
  // "Car SOS" and "Car S.O.S." (or "SWAT" and "S.W.A.T.", "MASH" and
  // "M*A*S*H") give the same key. A lone letter stays ("i robot").
  function normalise(title) {
    return (title || '')
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\b[a-z](?: [a-z]\b)+/g, (run) => run.replace(/ /g, ''));
  }

  // The key function of the languages store (akas), used for its keys and
  // for the lookup's second try. A title with no letters outside the Latin
  // script gets the same key as normalise, so the keys of the languages
  // of 1.2.0 are unchanged. One with a letter of another script keeps
  // every letter and digit of every script and nothing else (CJK titles
  // space inconsistently), case folded, compatibility forms unified
  // (half-width katakana, full-width digits), and the accents of Latin
  // letters, Hebrew points and Arabic harakat dropped the way normalise
  // drops accents. Other scripts keep their marks: decomposed, й is и
  // with a breve and が is か with a voicing mark, and those are
  // different letters.
  const OTHER_SCRIPT = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;
  const LATIN_ACCENTS = /(\p{Script=Latin})[\u0300-\u036f]+/gu;
  const POINTS = /[\u0591-\u05c7\u064b-\u065f\u0670]/g;

  function normaliseAny(title) {
    const t = title || '';
    if (!OTHER_SCRIPT.test(t)) return normalise(t);
    return t
      .normalize('NFKD')
      .replace(LATIN_ACCENTS, '$1')
      .replace(POINTS, '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '');
  }

  function open() {
    if (conn) return Promise.resolve(conn);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of ['titles_a', 'titles_b', 'episodes_a', 'episodes_b', 'akas_a', 'akas_b']) {
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'k' });
        }
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
        if (!db.objectStoreNames.contains('ids')) db.createObjectStore('ids');
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
      };
      req.onsuccess = () => {
        conn = req.result;
        conn.onclose = () => { conn = null; };
        conn.onversionchange = () => { conn.close(); conn = null; };
        resolve(conn);
      };
      req.onerror = () => reject(req.error);
    });
  }

  const result = (r) => new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const complete = (tx) => new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new Error('transaction aborted'));
  });

  const today = () => new Date().toISOString().slice(0, 10);

  async function getMeta() {
    const db = await open();
    return (await result(db.transaction('meta').objectStore('meta').get('info'))) || null;
  }

  async function putMeta(info) {
    const db = await open();
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put(info, 'info');
    await complete(tx);
  }

  async function status() {
    const m = await getMeta();
    return m
      ? {
          present: true,
          built: m.built,
          builtAt: m.builtAt,
          ratingsBuilt: m.ratingsBuilt || m.built,
          ratingsAt: m.ratingsAt || m.builtAt,
          minVotes: m.minVotes,
          titles: m.titles,
          episodes: m.episodes,
          episodesPending: !!m.episodesPending,
          unknown: m.unknown || 0,
          outdated: (m.format || 1) < FORMAT,
          langs: m.langs || [],
          akasAt: m.akasAt || 0,
          akasSize: m.akasSize || 0,
          akasFormat: m.akasAt ? m.akasFormat || 1 : 0,
          akas: m.akas || 0,
        }
      : { present: false };
  }

  // The current rating of one ID from the ids table, or null. The table is
  // empty until the first build of this format, so the entry's own copy is
  // the fallback.
  async function getCurrent(db, imdbID) {
    const row = await result(db.transaction('ids').objectStore('ids').get(imdbID));
    return Array.isArray(row) ? row : null;
  }

  const ratingsDate = (m) => m.ratingsBuilt || m.built;

  // Whether a name's entries (most-voted first) hold both a film and a
  // series, the less-voted of their two leaders having at least a fifth of
  // the other's votes: Hannibal (the 2001 film, the 2013 series) is; Dark
  // (the 2017 series and a little-seen film) is not.
  const AMBIGUOUS_SHARE = 0.2;
  function ambiguousName(entries) {
    const film = entries.find((e) => e[1] === 'm');
    const series = entries.find((e) => e[1] === 's');
    return !!film && !!series && Math.min(film[4], series[4]) >= AMBIGUOUS_SHARE * Math.max(film[4], series[4]);
  }

  // Same result shape as the OMDb path, plus source: 'local'. Null when the
  // title is not in the database.
  // kind ('movie' | 'series' | null) filters; year (string | null) prefers
  // the entry released that year, give or take one, among several of the
  // same name (the 2026 series "East of Eden" over the 1955 film). Entries
  // are most-voted first, so without a year match the popular one wins.
  // akas: whether titles in other languages (the akas store) count too;
  // the background passes the user's choice (languages.js).
  // ambiguous (always present, true or false; lookup.js re-asks a stored
  // answer that predates it): true when the name belongs to both a film
  // and a series and the less-voted of the two has at least
  // AMBIGUOUS_SHARE of the other's votes (Hannibal: the 2001 film and the
  // 2013 series), so a site that can find out the type (Netflix,
  // sites/netflix.js typeLater) asks again with it. A property of the
  // name, so typed answers carry it too.
  async function lookup(title, kind, year, akas = true) {
    const m = await getMeta();
    if (!m) return null;
    const db = await open();
    const key = normalise(title);
    // Not an English title: maybe one in a language the akas store has,
    // read in the same transaction on a miss. Such an answer is marked
    // (aka), so the settings page can forget the remembered ones when the
    // languages are turned off.
    const withAkas = akas && (m.langs || []).length > 0;
    const tx = db.transaction(withAkas ? [m.store, akasStore(m.store)] : [m.store]);
    // A title with letters of another script is only ever in the languages
    // store: its Latin key would be the odd letter the Latin key function
    // leaves ("배스 X 마키나" is not the film "X").
    const other = OTHER_SCRIPT.test(title || '');
    let rec = other ? null : await result(tx.objectStore(m.store).get(key));
    let aka = false;
    if (!rec && withAkas) {
      rec = await result(tx.objectStore(akasStore(m.store)).get(normaliseAny(title)));
      aka = !!rec;
    }
    if (!rec || !rec.e.length) return null;
    const want = kind === 'movie' ? 'm' : kind === 'series' ? 's' : null;
    const pool = want ? rec.e.filter((e) => e[1] === want) : rec.e;
    const y = year ? Number(year) : NaN;
    const hit = (Number.isFinite(y) && pool.find((e) => e[2] != null && Math.abs(e[2] - y) <= 1)) || pool[0];
    if (!hit) return null;
    const [imdbID, type, startYear, rating, votes, primaryTitle] = hit;
    const cur = await getCurrent(db, imdbID);
    return {
      rating: cur ? cur[0] : rating,
      votes: (cur ? cur[1] : votes).toLocaleString('en-US'),
      year: startYear == null ? null : String(startYear),
      imdbID,
      kind: type === 'm' ? 'movie' : 'series',
      matchedTitle: primaryTitle || title,
      source: 'local',
      built: cur ? ratingsDate(m) : m.built,
      ...(aka ? { aka: true } : {}),
      ambiguous: ambiguousName(rec.e),
    };
  }

  // The rating of a title by its IMDb ID, for titles the database knows no
  // name for (learned from OMDb, see lookup.js lookup): {rating, votes,
  // built} or null when the ids table lacks it.
  async function lookupById(imdbID) {
    const m = await getMeta();
    if (!m) return null;
    const cur = await getCurrent(await open(), imdbID);
    if (!cur) return null;
    return { rating: cur[0], votes: cur[1].toLocaleString('en-US'), built: ratingsDate(m) };
  }

  const episodeStore = (titleStore) => titleStore.replace('titles', 'episodes');
  const akasStore = (titleStore) => titleStore.replace('titles', 'akas');

  // Ratings of one season of a series: { episode number: [rating, votes] },
  // or null when the database has none (no database, episodes not written
  // yet, or a season too new or too little voted on).
  async function lookupEpisodes(imdbID, season) {
    const m = await getMeta();
    if (!m || !m.episodes) return null;
    const db = await open();
    const store = episodeStore(m.store);
    const rec = await result(db.transaction(store).objectStore(store).get(imdbID));
    const list = rec && rec.s[String(season)];
    if (!list || !list.length) return null;
    const out = {};
    for (const [ep, rating, votes] of list) out[ep] = [rating, votes];
    return out;
  }

  // Writes records in batches, one transaction each, so a lookup can run in
  // between. put(store, item) adds one record. onProgress(done, total).
  async function writeBatches(db, name, items, put, onProgress, offset, total) {
    const BATCH = 2000;
    for (let i = 0; i < items.length; i += BATCH) {
      const tx = db.transaction(name, 'readwrite');
      const store = tx.objectStore(name);
      for (const item of items.slice(i, i + BATCH)) put(store, item);
      await complete(tx);
      if (onProgress) onProgress(offset + Math.min(i + BATCH, items.length), total);
    }
  }

  // Stage one of a full build: the title index (Map of normalised title ->
  // entries) goes into the title store that is not live, in batches; then
  // the ids table (Map of imdbID -> [rating, votes]) and the switch to the
  // new pair land in one transaction, so lookups see the old database until
  // it commits and the new one after, nothing in between. The new pair's
  // episode store is empty until writeEpisodes fills it. A cancel during
  // the batches (onProgress throwing, builder.js) changes nothing live;
  // clearSpare drops what the batches wrote. onProgress(done, total).
  // The old pair is left full: emptying it takes many seconds (below),
  // which the save used to spend at 100%; the builder empties it beside
  // the episode download instead (clearSpare, gently).
  // The new pair's akas store starts empty (the builder keys the chosen
  // languages again from the extract right after); the extract itself,
  // in files, is not part of the pair and stays, as do its meta fields.
  async function writeTitles(index, ids, info, onProgress) {
    const db = await open();
    const old = await getMeta();
    const target = old && old.store === 'titles_a' ? 'titles_b' : 'titles_a';
    const epTarget = episodeStore(target);
    const akTarget = akasStore(target);

    let tx = db.transaction([target, epTarget, akTarget], 'readwrite');
    tx.objectStore(target).clear();
    tx.objectStore(epTarget).clear();
    tx.objectStore(akTarget).clear();
    await complete(tx);

    const keys = [...index.keys()];
    const idKeys = [...ids.keys()];
    const total = keys.length + idKeys.length;
    await writeBatches(db, target, keys, (s, k) => s.put({ k, e: index.get(k) }), onProgress, 0, total);

    // The ids and the switch, atomically. The puts go in chunks, each
    // awaited before the next is issued, which keeps the transaction open
    // (a request is always pending) without queuing them all at once.
    tx = db.transaction(['ids', 'meta'], 'readwrite');
    const idStore = tx.objectStore('ids');
    idStore.clear();
    const CHUNK = 5000;
    for (let i = 0; i < idKeys.length; i += CHUNK) {
      let last = null;
      for (const k of idKeys.slice(i, i + CHUNK)) last = idStore.put(ids.get(k), k);
      if (last) await result(last);
      // Progress, but nothing may stop the switch halfway: a cancel the
      // caller raises from here (builder.js tick) is dropped, and the
      // caller sees its flag again right after the switch.
      if (onProgress) {
        try {
          onProgress(keys.length + Math.min(i + CHUNK, idKeys.length), total);
        } catch (e) {
          /* dropped, see above */
        }
      }
    }
    tx.objectStore('meta').put({
      ...info,
      store: target,
      keys: keys.length,
      ids: idKeys.length,
      unknown: 0,
      episodes: 0,
      episodesPending: true,
      langs: [],
      akas: 0,
      // The extract outlives the rebuild, and so must what is known of it
      // (its date, size and format: akasCovers reads the format).
      akasAt: (old && old.akasAt) || 0,
      akasSize: (old && old.akasSize) || 0,
      akasFormat: (old && old.akasFormat) || 0,
    }, 'info');
    await complete(tx);
    if (onProgress) onProgress(total, total);
  }

  // The pair that is not live, emptied: the old database once a rebuild
  // has switched to the new one, or what a cancelled writeTitles left in
  // the spare pair (the next build would clear it anyway, but that may be
  // a month off and this is up to a few hundred MB).
  // One clear() of a few hundred thousand records holds up every other
  // read and write of this database until it is through, lookups
  // included (Chromium, 392,000 title records: 8 s, a read meanwhile
  // waiting all of it). gently: a key range a transaction instead, which
  // takes about twice as long (16 s) and lets the others in between
  // (half a second at worst). The builder asks for that after the
  // switch, beside the episode download, where nobody waits for it and
  // open pages are looking titles up; a cancel, which the user is
  // waiting on, takes the quick way.
  const PIECE = 5000;
  async function clearSpare({ gently = false } = {}) {
    const db = await open();
    const m = await getMeta();
    const spare = m && m.store === 'titles_a' ? 'titles_b' : 'titles_a';
    const names = [spare, episodeStore(spare), akasStore(spare)];
    if (!gently) {
      const tx = db.transaction(names, 'readwrite');
      for (const name of names) tx.objectStore(name).clear();
      await complete(tx);
      return;
    }
    for (const name of names) {
      for (;;) {
        const tx = db.transaction(name, 'readwrite');
        const store = tx.objectStore(name);
        const keys = await result(store.getAllKeys(null, PIECE));
        if (keys.length) store.delete(IDBKeyRange.bound(keys[0], keys[keys.length - 1]));
        await complete(tx);
        if (keys.length < PIECE) break;
      }
    }
  }

  // Every entry of the live title store by imdbID, for an akas pass on its
  // own (builder.js addLanguages): the akas rows name titles by ID.
  async function readEntries() {
    const m = await getMeta();
    if (!m || !m.store) throw new Error('no database to add titles to');
    const db = await open();
    const tx = db.transaction(m.store);
    const rows = await result(tx.objectStore(m.store).getAll());
    await complete(tx);
    const byId = new Map();
    for (const row of rows) for (const e of row.e) if (!byId.has(e[0])) byId.set(e[0], e);
    return byId;
  }

  // Alternate titles (Map of normalised title -> entries, builder.js
  // keyFromExtract, for the languages langs) replace the live pair's akas
  // store, and langs become meta.langs. Replacing, not merging: the Map
  // is the whole chosen set, so a language unticked disappears too.
  // onProgress(done, total).
  async function writeAkas(extra, langs, onProgress) {
    const db = await open();
    const m = await getMeta();
    if (!m || !m.store) throw new Error('no database to add titles to');
    const name = akasStore(m.store);
    let tx = db.transaction(name, 'readwrite');
    tx.objectStore(name).clear();
    await complete(tx);
    const keys = [...extra.keys()];
    await writeBatches(db, name, keys, (s, k) => s.put({ k, e: extra.get(k) }), onProgress, 0, keys.length);
    if (onProgress) onProgress(keys.length, keys.length);
    const cur = (await getMeta()) || m; // the episode stage may have moved on meanwhile
    await putMeta({ ...cur, langs: [...langs], akas: keys.length });
    return { akas: keys.length, langs: [...langs] };
  }

  // No choice of languages stored any more (Reset settings while the
  // option is off): the keys go, so nothing matches and nothing is
  // reported as matched; the kept extract stays (akasAt, akasSize
  // untouched), so ticking languages again keys them with no download.
  // Only clear() removes the extract.
  async function clearAkas() {
    const db = await open();
    const tx = db.transaction(['akas_a', 'akas_b'], 'readwrite');
    tx.objectStore('akas_a').clear();
    tx.objectStore('akas_b').clear();
    await complete(tx);
    const m = await getMeta();
    if (m) await putMeta({ ...m, langs: [], akas: 0 });
  }

  // The akas extract (see files in the layout): putFile stores a fresh
  // one and notes when and how big; getFile returns it or null.
  async function putFile(blob) {
    const db = await open();
    const tx = db.transaction('files', 'readwrite');
    tx.objectStore('files').put(blob, 'akas');
    await complete(tx);
    const m = await getMeta();
    if (m) await putMeta({ ...m, akasAt: Date.now(), akasSize: blob.size, akasFormat: AKAS_FORMAT });
  }

  async function getFile() {
    const db = await open();
    const tx = db.transaction('files');
    const blob = await result(tx.objectStore('files').get('akas'));
    await complete(tx);
    return blob || null;
  }

  // Stage two: the episodes (Map of series imdbID -> { season: [[ep, rating,
  // votes, imdbID]] }) into the live pair's episode store, and extraIds
  // (Map of imdbID -> [rating, votes]: rated episodes with no kept series)
  // into the ids table, so the ratings pass does not take them for new.
  // onProgress(done, total).
  async function writeEpisodes(episodes, count, onProgress, extraIds = null) {
    const db = await open();
    const m = await getMeta();
    if (!m) throw new Error('no database to add episodes to');
    const series = [...episodes.keys()];
    const extra = extraIds ? [...extraIds.keys()] : [];
    const total = series.length + extra.length;
    await writeBatches(db, episodeStore(m.store), series, (s, k) => s.put({ k, s: episodes.get(k) }), onProgress, 0, total);
    await writeBatches(db, 'ids', extra, (s, k) => s.put(extraIds.get(k), k), onProgress, series.length, total);
    await putMeta({ ...m, episodes: count, episodesPending: false, ids: (m.ids || 0) + extra.length });
  }

  // The ratings pass: ratings (Map of imdbID -> [rating, votes], every row of
  // the ratings dump over the episode floor) replace the ids table's values
  // and the episode rows' ratings in place. IDs with minVotes or more votes
  // that the table has never seen are added, flagged nameless; the count of
  // those (since the last full build) is what decides when the full
  // rebuild is worth its download. Nothing here needs the big dumps.
  // Returns { unknown, changed, episodesChanged }. onProgress(done, total).
  async function updateRatings(ratings, minVotes, onProgress) {
    const m = await getMeta();
    if (!m) throw new Error('no database to update; use a full build');
    if ((m.format || 1) < FORMAT) throw new Error('the database needs a full rebuild first');
    const db = await open();

    // 1. Every current row, keys and values in the same order.
    let tx = db.transaction('ids');
    const idStore = tx.objectStore('ids');
    const [keys, vals] = await Promise.all([result(idStore.getAllKeys()), result(idStore.getAll())]);
    await complete(tx);

    const epName = episodeStore(m.store);
    tx = db.transaction(epName);
    const shows = await result(tx.objectStore(epName).getAll());
    await complete(tx);

    // 2. Rows whose rating or votes moved; nameless rows stay nameless.
    const puts = [];
    const seen = new Set(keys);
    let unknown = 0;
    for (let i = 0; i < keys.length; i++) {
      const old = vals[i];
      const nameless = old[2] === 1;
      if (nameless) unknown++;
      const r = ratings.get(keys[i]);
      if (!r || (old[0] === r[0] && old[1] === r[1])) continue;
      puts.push([keys[i], nameless ? [r[0], r[1], 1] : [r[0], r[1]]]);
    }
    // Episodes the database stores are known by their own IDs; a rated ID
    // outside both is new since the full build (a new title, or an episode
    // that aired after it).
    const episodeIds = new Set();
    for (const show of shows) for (const list of Object.values(show.s)) for (const row of list) if (row[3]) episodeIds.add(row[3]);
    let added = 0;
    for (const [id, r] of ratings) {
      if (r[1] < minVotes || seen.has(id) || episodeIds.has(id)) continue;
      puts.push([id, [r[0], r[1], 1]]);
      unknown++;
      added++;
    }

    // 3. Episode rows: update in place, rewrite only the series that changed.
    const dirty = [];
    for (const show of shows) {
      let changed = false;
      for (const list of Object.values(show.s)) {
        for (const row of list) {
          const r = row[3] && ratings.get(row[3]);
          if (!r || (row[1] === r[0] && row[2] === r[1])) continue;
          row[1] = r[0];
          row[2] = r[1];
          changed = true;
        }
      }
      if (changed) dirty.push(show);
    }

    // 4. Write.
    const total = puts.length + dirty.length;
    await writeBatches(db, 'ids', puts, (s, [k, v]) => s.put(v, k), onProgress, 0, total);
    await writeBatches(db, epName, dirty, (s, show) => s.put(show), onProgress, puts.length, total);
    if (onProgress) onProgress(total, total);

    await putMeta({ ...m, ratingsBuilt: today(), ratingsAt: Date.now(), unknown, ids: keys.length + added });
    return { unknown, changed: puts.length, episodesChanged: dirty.length };
  }

  // Empties every store and the meta record: the state of a fresh install.
  // The next Update now builds from scratch.
  async function clear() {
    const db = await open();
    const stores = ['meta', 'titles_a', 'titles_b', 'episodes_a', 'episodes_b', 'akas_a', 'akas_b', 'files', 'ids'];
    const tx = db.transaction(stores, 'readwrite');
    for (const s of stores) tx.objectStore(s).clear();
    await complete(tx);
  }

  return { FORMAT, LANGUAGES, LANGUAGE_ALIASES, languageOf, AKAS_DAYS, AKAS_FORMAT, AKAS_NEEDS, akasStale, akasCovers, scriptLanguages, extractRow, keyRowWanted, normalise, normaliseAny, ambiguousName, open, getMeta, status, lookup, lookupById, lookupEpisodes, writeTitles, clearSpare, writeEpisodes, readEntries, writeAkas, putFile, getFile, clearAkas, updateRatings, clear };
})();
