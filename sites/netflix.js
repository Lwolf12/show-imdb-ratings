// Site adapter for Netflix. Defines window.IMDBEXT_SITE, which content.js uses.
//
// Netflix's 2026 UI uses hashed class names, but marks each card anchor with a
// stable data-uia attribute and puts the title in its aria-label. Cards are
// 262x147 landscape tiles inside horizontal carousels. Hovering a card opens a
// preview popup (.previewModal--wrapper.mini-modal); clicking "more" opens the
// full detail modal (.previewModal--wrapper.detail-modal). Both carry the
// title as the alt text of their box-art image.
//
// To support another service, add a sibling file that defines the same shape
// and list it in manifest.json for that site's URLs.

// The detail modal's "2013 5 Seasons" line, or ''.
function videoMeta(el) {
  return (el.querySelector('[data-uia="videoMetadata--container"]')?.textContent || '').trim();
}

// Netflix writes its labels in the profile's language, so the words that
// tell a show from a film, a season from a running time, are matched in
// the languages the extension reads: English and Polish checked on the
// site, German, French, Spanish, Portuguese, Italian and Dutch from
// Netflix's usual wording there. In another language the titles still
// match (db.js LANGUAGES); only the type, year and season hints are lost.
// The scripts the languages option covers (1.2.2) are here too: Chinese
// ("第 2 季", "共 5 季"), Japanese, Korean, Thai, Russian and the other
// Cyrillic languages, Greek, Hindi, Arabic and Hebrew; in Chinese the
// number comes before the word, which SHOW_LENGTH and SEASON_NUMBER
// both allow.
const SEASON = 'seasons?|sezon(?:y|ów)?|staffeln?|saisons?|temporadas?|stagion[ei]|seizoen(?:en)?|季|シーズン|시즌|ซีซั่?น|сезон(?:ы|ов|а|и|ів|у)?|σεζόν|κύκλο[ςυι]|सीज़?न|الموسم|مواسم|موسم|עונ(?:ה|ות)';
const EPISODE = 'episodes?|odcin(?:ek|ki|ków)|folgen?|épisodes?|epis[oó]dios?|episod[io]|afleveringe?n?|集|話|エピソード|에피소드|화|ตอน|серии|серий|серия|эпизод(?:а|ов)?|επεισόδι(?:ο|α)|एपिसोड|حلق(?:ة|ات)|פרק(?:ים)?';
const PART = 'parts?|część|części|teile?|parties?|partes?|part[ei]|de(?:el|len)|volumes?|tomy?|bände?|部|パート|파트|ส่วน|ภาค|част(?:ь|и|ей)|μέρ(?:ος|η)';
const LIMITED = 'limited series|mini-?series|miniserial|miniserie|mini-série|minissérie|限定劇集|有限劇集|迷你劇集|限定系列|迷你剧|リミテッドシリーズ|ミニシリーズ|미니시리즈|리미티드 시리즈|มินิซีรีส์|ลิมิเต็ดซีรีส์|мини-?сериал|лимитированный сериал';
// "Show", "Serial" (pl), "Serie" (de, es, it, nl), "Série" (fr, pt),
// "Program" (pl billboard); "Movie", "Film", "Filme" (pt), "Película".
// Not followed by a lower-case letter: textContent runs the pieces together
// ("FilmR2 godz. 11 minHD"), so \b would not do. Case-sensitive, since
// with the i flag \p{Ll} would match the "R" too; Netflix capitalises.
const SERIES_WORD = /^(Show|Series|Serial|Serie|Série|Program|Programa)(?!\p{Ll})/u;
const MOVIE_WORD = /^(Movie|Film|Filme|Película|Pelicula)(?!\p{Ll})/u;
// A film's running time: "2h 50m", "2 godz. 50 min", "2 Std. 50 Min.", "2 h 50 min".
const RUNTIME = /^\s*(\d+\s*(h|hr|std\.?|godz\.?|u\.?|ore?|uur)\s*)?(\d+\s*(m|min\.?))?\s*$/iu;
// A watched show's "S1:E3" line, with the episode letter in Netflix's
// language ("S1:O1" in Polish).
const SEASON_EPISODE = /S\d+:\p{Lu}\d+/u;
// "Season 2" -> 2 in the episode list's dropdown; "第 2 季" in Chinese.
const SEASON_NUMBER = new RegExp('(?:' + SEASON + ')\\s*(\\d+)|第\\s*(\\d+)\\s*季', 'iu');
const LIMITED_SERIES = new RegExp(LIMITED, 'iu');

// "Episodes & info" on an episode card's preview opens the show's detail
// modal in episode view: the episode list is the show's, but the box art,
// story art and tab title all name the episode ("Pilot") and the metadata
// line gives the episode's running time ("2008 58m") instead of "5 Seasons".
// SHOW_LENGTH is a show's length in that line: "5 Seasons", "8 Episodes",
// "Limited Series", "2 Parts", "5 sezonów". No word boundaries: textContent
// runs the pieces together ("20135 SeasonsHD"). The word may also come
// first ("シーズン5").
const SHOW_LENGTH = new RegExp('\\d+\\s*(' + SEASON + '|' + EPISODE + '|' + PART + ')|(' + SEASON + '|' + EPISODE + '|' + PART + ')\\s*\\d+|' + LIMITED, 'iu');
// Japanese metadata comes through letter-spaced ("5 シ ー ズ ン"), so the
// text is tried without its spaces as well.
const hasShowLength = (s) => SHOW_LENGTH.test(s) || SHOW_LENGTH.test(s.replace(/\s+/g, ''));

function isEpisodeView(modal) {
  return (
    !!modal &&
    !!modal.querySelector('[data-uia="episode-selector"]') &&
    !hasShowLength(videoMeta(modal))
  );
}

// ------------------------------------------------- episodes -> their show
//
// Episode cards (a[data-uia="episodic-card"], rows like "Hooked from the
// First Episode") name only the episode ("Pilot"), and so do their preview
// and the "Episodes & info" view; nothing on the page names the show. They
// do carry the episode's Netflix id (href "/browse?jbv=70196252"), and
// Netflix redirects /title/<episode id> to /title/<show id>. Netflix's
// signed-out version of that show page names the show in its <h1>, about
// 600 KB in, so the page is read only up to there. The answers are kept
// for good (storage.local nfShows: show id -> name, nfEpisodes: episode id
// -> show id), so each episode costs one request ever. Show cards
// (href "/browse?jbv=<show id>", aria-label = name) and show detail modals
// fill in names on the way, so a known show needs no page read at all.
//
// The same public page gives a title's English name. A profile in another
// language names its cards in that language (브레이킹 배드), and IMDb's
// data knows few titles by such names (db.js LANGUAGES), so a card whose
// name is in another script also reads the public page once, signed out,
// and its English name is tried first (englishFirst; storage.local
// nfEnglish: id -> name, '' when the page itself came back in another
// language, as it does outside the US). Until it is known the card's own
// name is looked up; the rescan after the read tries the English one.

// The same page also says whether a title is a film or a series (its
// JSON-LD "@type": "Movie" or "TVSeries", just before the <h1>). Cards give
// no type, so a name shared by a well-known film and series (Hannibal) is
// looked up untyped first and gets the most-voted one; when the database
// says the name is ambiguous, content.js asks typeLater, which reads the
// page once (storage.local nfTypes: id -> 'movie' | 'series') and the card
// is asked again with the type. typeOf hands the stored type to the cards
// from then on. The episode and English reads note the type on the way.

const nf = {
  shows: {}, // Netflix show id -> name, as the cards and modals name it
  episodes: {}, // Netflix episode id -> show id
  english: {}, // Netflix id -> English name from its public page ('' when it gave none)
  types: {}, // Netflix id -> 'movie' | 'series' from its public page
  typeWaiters: {}, // id -> [resolve] while a type read is under way
  pending: new Set(), // 'ep:<id>', 'en:<id>' or 'ty:<id>' reads under way
  failed: {}, // id -> time of the last failed attempt
  queue: [], // [{ id, kind: 'episode' | 'english' | 'type' }]
  active: 0,
  lastEpisodeCard: null, // { id, label } of the episode card last hovered
};
const RETRY_FAILED_MS = 10 * 60 * 1000;
const OTHER_SCRIPT = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;

function jbvOf(s) {
  return ((s || '').match(/[?&]jbv=(\d+)/) || [])[1] || null;
}

// Netflix id of the title a detail modal shows, from the address bar
// (/browse?jbv=<id> or /title/<id>).
function modalId() {
  return jbvOf(location.search) || (location.pathname.match(/^\/title\/(\d+)/) || [])[1] || null;
}

function nfRescan() {
  document.dispatchEvent(new Event('imdbext-rescan'));
}

let nfSaveTimer = null;
function nfSave() {
  if (nfSaveTimer) return;
  nfSaveTimer = setTimeout(async () => {
    nfSaveTimer = null;
    try {
      const cur = await chrome.storage.local.get(['nfShows', 'nfEpisodes', 'nfEnglish', 'nfTypes']);
      await chrome.storage.local.set({
        nfShows: { ...(cur.nfShows || {}), ...nf.shows },
        nfEpisodes: { ...(cur.nfEpisodes || {}), ...nf.episodes },
        nfEnglish: { ...(cur.nfEnglish || {}), ...nf.english },
        nfTypes: { ...(cur.nfTypes || {}), ...nf.types },
      });
    } catch (e) {
      /* extension reloaded; the next page load starts over */
    }
  }, 2000);
}

function rememberShow(id, name) {
  if (id && name && nf.shows[id] !== name) {
    nf.shows[id] = name;
    nfSave();
  }
}

// The show an episode belongs to, or null while that is being worked out
// (a rescan follows once it is known).
function showOfEpisode(episodeId) {
  if (!episodeId) return null;
  const showId = nf.episodes[episodeId];
  if (showId && nf.shows[showId]) return englishFirst(showId, nf.shows[showId]);
  queueRead(episodeId, 'episode');
  return null;
}

// A name in another script, with the title's English name (its public
// page, read once) put first for the lookup: [english, name]. The name
// alone while the page is unread, or when it gave no English name.
function englishFirst(id, name) {
  if (!id || !name || !OTHER_SCRIPT.test(name)) return name;
  const english = nf.english[id];
  if (english) return [english, name];
  if (english === undefined) queueRead(id, 'english');
  return name;
}

// The home page's first data, an inline script holding Netflix's cache for
// the banner ("videoId":60029356 … "title":"เอเลี่ยน"): the banner's own
// markup carries no id and its buttons no links, so this is where its id
// comes from, for the English-name fallback. Read once per page load, on
// first use; the rows arrive later by other means and are not in it.
let pageIds = null;
function pageIdOf(name) {
  if (pageIds === null) {
    pageIds = new Map();
    for (const sc of document.scripts) {
      const t = sc.src ? '' : sc.textContent;
      if (!t.includes('"videoId"')) continue;
      const re = /"videoId":(\d+)(?:(?!"videoId":)[\s\S]){0,4000}?"title":"((?:[^"\\]|\\.)*)"/g;
      let m;
      while ((m = re.exec(t))) {
        let title;
        try {
          title = JSON.parse('"' + m[2] + '"');
        } catch (e) {
          continue;
        }
        if (!pageIds.has(title)) pageIds.set(title, m[1]);
      }
    }
  }
  return pageIds.get(name) || null;
}

// A card's type once its page has been read, else null.
function typeOfId(id) {
  return (id && nf.types[id]) || null;
}

// A promise of the title's type, reading its public page if need be;
// null when the page can't say.
function typeLaterOf(id) {
  if (!id) return Promise.resolve(null);
  if (nf.types[id]) return Promise.resolve(nf.types[id]);
  return new Promise((resolve) => {
    (nf.typeWaiters[id] = nf.typeWaiters[id] || []).push(resolve);
    // An English-name read of the same page under way notes the type too:
    // wait for it rather than fetch the page twice.
    if (nf.pending.has('en:' + id)) return;
    queueRead(id, 'type');
    // queueRead skips an id that failed lately: answer at once then.
    if (!nf.pending.has('ty:' + id)) settleType(id);
  });
}

function settleType(id) {
  const waiters = nf.typeWaiters[id] || [];
  delete nf.typeWaiters[id];
  for (const resolve of waiters) resolve(nf.types[id] || null);
}

const READ_PREFIX = { episode: 'ep:', english: 'en:', type: 'ty:' };

function queueRead(id, kind) {
  const key = READ_PREFIX[kind] + id;
  if (nf.pending.has(key) || Date.now() - (nf.failed[id] || 0) < RETRY_FAILED_MS) return;
  nf.pending.add(key);
  nf.queue.push({ id, kind });
  nfPump();
}

function nfPump() {
  while (nf.active < 2 && nf.queue.length) {
    const { id, kind } = nf.queue.shift();
    nf.active++;
    const read = kind === 'english' ? resolveEnglish(id) : kind === 'type' ? resolveType(id) : resolveEpisode(id);
    read.finally(() => {
      nf.active--;
      nf.pending.delete(READ_PREFIX[kind] + id);
      if (kind === 'type' || kind === 'english') settleType(id);
      nfPump();
    });
  }
}

// Netflix's public page of a title, signed out: { showId, name, type }, the
// id it lands on (an episode's page redirects to its show's), the name in
// its <h1>, about 600 KB in, so the page is read only up to there, and the
// type from the JSON-LD "@type" a little before it ('movie' | 'series' |
// null). Throws when there is no such page.
async function readTitlePage(id) {
  const ctrl = new AbortController();
  try {
    // A full URL: Firefox resolves a content script's relative URLs against
    // the extension, not the page.
    const res = await fetch(location.origin + '/title/' + id, { credentials: 'omit', signal: ctrl.signal });
    const showId = (res.url.match(/\/title\/(\d+)/) || [])[1];
    if (!res.ok || !showId) throw new Error('no title page');
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    let name = null;
    let type = null;
    for (let read = 0; read < 3e6; ) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.length;
      buf += value;
      if (!type) {
        const t = buf.match(/"@type":"(Movie|TVSeries)"/);
        if (t) type = t[1] === 'Movie' ? 'movie' : 'series';
      }
      const m = buf.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      if (m) {
        name = new DOMParser().parseFromString(m[1], 'text/html').body.textContent.trim() || null;
        break;
      }
      buf = buf.slice(-8192); // an <h1> split across chunks still matches next time
    }
    return { showId, name, type };
  } finally {
    ctrl.abort(); // stop downloading the rest of the page
  }
}

// What the public page named a title: its English name, or '' when the
// page itself came in another script (Netflix serves it in the country's
// language), so it is not asked again. A page with no name at all (a
// markup change, an interstitial) is a failure, retried later.
function noteEnglish(id, name) {
  if (!name) throw new Error('no name on the title page');
  nf.english[id] = OTHER_SCRIPT.test(name) ? '' : name;
}

async function resolveEpisode(episodeId) {
  try {
    const { showId, name } = await readTitlePage(episodeId);
    nf.episodes[episodeId] = showId;
    nf.types[showId] = 'series';
    if (name) noteEnglish(showId, name);
    if (!nf.shows[showId] && name) nf.shows[showId] = name;
    if (!nf.shows[showId]) throw new Error('no name');
    nfSave();
    nfRescan();
  } catch (e) {
    nf.failed[episodeId] = Date.now();
  }
}

async function resolveEnglish(id) {
  try {
    const { showId, name, type } = await readTitlePage(id);
    if (type) nf.types[showId] = nf.types[id] = type;
    noteEnglish(id, name);
    if (showId !== id) noteEnglish(showId, name);
    nfSave();
    nfRescan();
  } catch (e) {
    nf.failed[id] = Date.now();
  }
}

async function resolveType(id) {
  try {
    const { showId, type } = await readTitlePage(id);
    if (!type) throw new Error('no type on the title page');
    nf.types[id] = nf.types[showId] = type;
    nfSave();
  } catch (e) {
    nf.failed[id] = Date.now();
  }
}

chrome.storage.local.get(['nfShows', 'nfEpisodes', 'nfEnglish', 'nfTypes']).then(
  ({ nfShows, nfEpisodes, nfEnglish, nfTypes }) => {
    nf.shows = { ...(nfShows || {}), ...nf.shows };
    nf.episodes = { ...(nfEpisodes || {}), ...nf.episodes };
    nf.english = { ...(nfEnglish || {}), ...nf.english };
    nf.types = { ...(nfTypes || {}), ...nf.types };
    nfRescan();
  },
  () => {}
);

// Which episode card a preview popup belongs to: the one last hovered.
document.addEventListener(
  'mouseover',
  (e) => {
    const card = e.target instanceof Element && e.target.closest('a[data-uia="episodic-card"]');
    if (card) nf.lastEpisodeCard = { id: jbvOf(card.getAttribute('href')), label: (card.getAttribute('aria-label') || '').trim() };
  },
  true
);

// Netflix id of the title a preview popup is about, from its "more info"
// link (/title/<id>): the show's or film's id, and on an episode card's
// preview the episode's own. The play link (/watch/<id>) is no guide: on
// a show's preview it names the episode that would play.
function previewId(el) {
  return ((el.querySelector('a[href*="/title/"]')?.getAttribute('href') || '').match(/\/title\/(\d+)/) || [])[1] || null;
}

// The title a preview popup or detail modal is about. Episode previews and
// the episode view name the episode, so those are resolved to their show.
function modalTitle(el) {
  const img = el.querySelector('img.previewModal--boxart, img.playerModel--player__storyArt');
  const title = (img && img.alt.trim()) || null;
  if (isEpisodeView(el)) return showOfEpisode(jbvOf(location.search));
  // An episode card's preview in Netflix's newer popup (2026-11): the box
  // art names the episode ("Uno") and nothing else says it is one, the
  // line under the buttons being "Show TV-MA 53m" with no S1:E1. Its
  // /title/ link carries the episode's id, though: the id of the episode
  // card hovered to open it, or one already resolved to its show.
  const pid = previewId(el);
  const hovered = nf.lastEpisodeCard;
  if (pid && el.classList.contains('mini-modal') && (nf.episodes[pid] || (hovered && hovered.id === pid))) return showOfEpisode(pid);
  // An episode preview: box art "Days Gone Bye" and the line S1:E1 "Days
  // Gone Bye" (in Polish S1:O1 Days Gone Bye, without the quotes). A show's
  // preview with a watched episode also has an S1:E3 line, but there the
  // box art names the show, so the two differ. No \b before the S:
  // textContent runs words together ('…matchS1:E1').
  const ep = el.textContent.match(/S\d+:\p{Lu}\d+\s*["“]?/u);
  const after = ep ? el.textContent.slice(ep.index + ep[0].length).trim().toLowerCase() : '';
  // The box art must name the whole episode, not the start of a longer
  // name: a show called "Dark" with a watched episode "Darkness Falls"
  // is the show's own preview.
  const t = title ? title.toLowerCase() : '';
  if (title && ep && after.startsWith(t) && !/[\p{L}\p{N}]/u.test(after.charAt(t.length))) {
    const card = nf.lastEpisodeCard;
    return card && card.label.toLowerCase() === title.toLowerCase() ? showOfEpisode(card.id) : null;
  }
  const id = modalId() || jbvOf(el.querySelector('a[href*="jbv="]')?.getAttribute('href')) || pid;
  if (title && el.classList.contains('detail-modal')) rememberShow(id, title);
  return englishFirst(id, title);
}

window.IMDBEXT_SITE = {
  name: 'netflix',
  hoverPreview: true, // the site opens its own preview over a hovered card (badge.css: the badge waits for it)

  targets: [
    {
      // Small badge in the corner of each tile. Only looked up near the viewport.
      // Also where show names are learned: href "/browse?jbv=<show id>".
      kind: 'card',
      selector: [
        'a[data-uia="standard-card"]',
        'a[data-uia="ranked-card"]',
        'a[data-uia="progress-card"]',
      ].join(', '),
      titleOf(el) {
        const name = (el.getAttribute('aria-label') || '').trim() || null;
        const id = jbvOf(el.getAttribute('href'));
        rememberShow(id, name);
        return englishFirst(id, name);
      },
      typeOf(el) {
        return typeOfId(jbvOf(el.getAttribute('href')));
      },
      typeLater(el) {
        return typeLaterOf(jbvOf(el.getAttribute('href')));
      },
      host(el) {
        return el;
      },
    },
    {
      // New & Popular (/latest) still uses the older card:
      // [data-uia="title-card-container"] > .title-card > a.slider-refocus
      // with the title in its aria-label and the image in .boxart-container
      // (already position: relative). Its "Coming This Week", "Coming Next
      // Week" and "Worth the Wait" rows ([data-list-context=
      // "windowedComingSoon"]) list titles not out yet, often returning
      // seasons of rated shows (Heartland), sometimes a new title sharing
      // a name with an older film ("Inside", "Champions"); with no year on
      // the card the latter can show the older film's rating until the
      // hover preview, which has the year, corrects it (content.js
      // syncCards). Rated since 1.3.2; they were skipped before.
      kind: 'card',
      selector: '[data-uia="title-card-container"]',
      titleOf(el) {
        const a = el.querySelector('a.slider-refocus');
        return englishFirst(jbvOf(a?.getAttribute('href')), (a?.getAttribute('aria-label') || '').trim() || null);
      },
      typeOf(el) {
        return typeOfId(jbvOf(el.querySelector('a.slider-refocus')?.getAttribute('href')));
      },
      typeLater(el) {
        return typeLaterOf(jbvOf(el.querySelector('a.slider-refocus')?.getAttribute('href')));
      },
      host(el) {
        return el.querySelector('.boxart-container');
      },
    },
    {
      // "More Like This" in the full detail modal: div[data-uia=
      // "titleCard--container"] with the title in its aria-label, the image
      // in .titleCard-imageWrapper (already position: relative) and a
      // running time ("2h 50m") or a show's length ("3 Seasons") in its
      // top-right corner, so the badge goes top-left (badge.css). The year
      // under the image is a film's release year but a show's latest
      // season, so it is passed only for films.
      kind: 'card',
      selector: '.moreLikeThis--container [data-uia="titleCard--container"]',
      titleOf(el) {
        const a = el.closest('a[href*="jbv="]') || el.querySelector('a[href*="jbv="]');
        return englishFirst(jbvOf(a?.getAttribute('href')), (el.getAttribute('aria-label') || '').trim() || null);
      },
      typeOf(el) {
        const length = el.querySelector('.duration')?.textContent || '';
        if (hasShowLength(length)) return 'series';
        return RUNTIME.test(length) && /\d/.test(length) ? 'movie' : null;
      },
      yearOf(el) {
        if (this.typeOf(el) !== 'movie') return null;
        const m = (el.querySelector('.year')?.textContent || '').match(/\b(19|20)\d\d\b/);
        return m ? m[0] : null;
      },
      host(el) {
        return el.querySelector('.titleCard-imageWrapper');
      },
    },
    {
      // Episode cards: the show's rating, once the episode's show is known.
      kind: 'card',
      selector: 'a[data-uia="episodic-card"]',
      titleOf(el) {
        return showOfEpisode(jbvOf(el.getAttribute('href')));
      },
      typeOf() {
        return 'series';
      },
      host(el) {
        return el.querySelector('[data-uia="episodic-card+still"]') || el;
      },
    },
    {
      // Featured banner at the top of the home page: [data-uia="billboard"]
      // with aria-label "Featured Content: <title>[, <season name>][, Show]"
      // ("Polecane treści: <title>" in Polish). The season name is free
      // text ("Season 1", "East Blue", "Limited Series") and the logo image
      // has no usable alt, so the label is the only title source.
      // Candidates are tried in order: the whole label first (titles can
      // contain commas), then with trailing comma segments dropped one at a
      // time. In a language whose prefix is not known here, the part after
      // the first colon goes last, since "Star Trek: Discovery" must be
      // tried whole first. The chip goes in the Play / More Info row.
      kind: 'detail',
      selector: '[data-uia="billboard"]',
      titleOf(el) {
        const label = (el.getAttribute('aria-label') || '').trim();
        const known = /^(featured content|polecane treści):\s*/iu;
        let t = label.replace(known, '');
        t = t.replace(/,\s*(show|movie|film|serial|program)\s*$/iu, '').trim();
        if (!t) return null;
        // Chinese and Japanese labels use the full-width colon and comma
        // with no space after them ("精選內容：現代驅魔師"). The part after
        // an unknown prefix gets the same comma treatment as the whole.
        const withoutTrailing = (s) => {
          const parts = s.split(/\s*[,，]\s*/);
          const list = [];
          for (let n = parts.length; n >= 1; n--) list.push(parts.slice(0, n).join(', '));
          return list;
        };
        const out = withoutTrailing(t);
        const prefixed = !known.test(label) && t.match(/^[^:：,，]{3,40}[:：]\s*(.+)$/u);
        if (prefixed) for (const c of withoutTrailing(prefixed[1])) if (!out.includes(c)) out.push(c);
        // A name in another script ("เกมเด่น: เอเลี่ยน", Alien): the page
        // data names the banner's id, and its English name goes first.
        const name = out.find((c) => OTHER_SCRIPT.test(c) && pageIdOf(c));
        if (name) {
          const english = englishFirst(pageIdOf(name), name);
          if (Array.isArray(english)) return [english[0], ...out];
        }
        return out;
      },
      // The attribute row starts with "Show" or "Movie" ("Program" or
      // "Film" in Polish).
      typeOf(el) {
        const first = (el.querySelector('[data-uia="attributes-elements"]')?.textContent || '').trim();
        if (SERIES_WORD.test(first)) return 'series';
        if (MOVIE_WORD.test(first)) return 'movie';
        return null;
      },
      host(el) {
        return el.querySelector('[data-uia="billboard-actions"]');
      },
      place(host, badge) {
        host.appendChild(badge);
      },
    },
    {
      // Detail line (rating, year, votes) inside the hover preview / detail
      // modal. The hover preview names the title in img.previewModal--boxart;
      // the full detail modal (from "More info" or a /title/ link) in its
      // story art, img.playerModel--player__storyArt. See modalTitle for
      // episode previews and the episode view.
      kind: 'detail',
      selector: '.previewModal--wrapper',
      titleOf: modalTitle,
      // Cards carry no type or year, but the popup does: a "Show|Drama" or
      // "Movie|Action" line ([data-uia="makeover-content-type-genre"]) and a
      // "2026•7 Episodes•TV-MA•HD" line ([data-uia="makeover-metadata"]);
      // the newer popup has instead a "Film R 2h 11m HD" line
      // ([data-uia="videoMetadata--container"]) starting with the type.
      // Both hints fix titles that would otherwise match a same-named older
      // film (East of Eden, 2026 series vs 1955 film). Watched shows show
      // "S1:E3" instead of the type line.
      // The detail modal has neither line; its "2013 5 Seasons" line
      // ([data-uia="videoMetadata--container"]) says series, and for a series
      // that year is the latest season's, so it is not used as a hint.
      typeOf(el) {
        const line = el.querySelector('[data-uia="makeover-content-type-genre"]');
        const first = line ? line.textContent.split('|')[0].trim() : videoMeta(el);
        if (SERIES_WORD.test(first)) return 'series';
        if (MOVIE_WORD.test(first)) return 'movie';
        if (hasShowLength(videoMeta(el))) return 'series';
        if (el.querySelector('[data-uia="episode-selector"]')) return 'series';
        return SEASON_EPISODE.test(el.textContent) ? 'series' : null;
      },
      // An episode's year (preview or episode view) is not the show's, so
      // only titles without an S:E line or episode list give a year hint.
      yearOf(el) {
        if (SEASON_EPISODE.test(el.textContent) && el.classList.contains('mini-modal')) return null;
        const meta = el.querySelector('[data-uia="makeover-metadata"]');
        let m = meta && meta.textContent.match(/\b(19|20)\d\d\b/);
        if (!m && !el.querySelector('[data-uia="episode-selector"]')) m = videoMeta(el).match(/\b(19|20)\d\d\b/);
        return m ? m[0] : null;
      },
      host(el) {
        return (
          el.querySelector('.previewModal--metadatAndControls-container') ||
          el.querySelector('.previewModal--info')
        );
      },
      // Own line directly under the play / add / rate buttons. In the full
      // detail modal, .previewModal--info has no padding of its own: its
      // content sits in .detail-modal-container (48px sides), so the line
      // goes in there to line up with Netflix's text instead of the edge.
      place(host, badge) {
        const controls = host.querySelector('[data-uia$="-controls"]');
        if (controls && controls.parentElement === host) controls.after(badge);
        else (host.querySelector(':scope > .detail-modal-container') || host).prepend(badge);
      },
    },
    {
      // Episode list in the detail modal: [data-uia="episode-selector"], a
      // season dropdown ("Season 2") and one .episode-item per episode with
      // its number in .titleCard-title_index and a .titleCardList-title row
      // ("<title> <duration>") where the rating goes. Matched to IMDb by
      // series + season + episode number, so titles don't have to agree.
      kind: 'episodes',
      selector: '[data-uia="episode-selector"]',
      showOf(el) {
        const modal = el.closest('.previewModal--wrapper');
        return modal ? modalTitle(modal) : null;
      },
      // "Season 2" ("Sezon 2") -> 2. Some shows name seasons after
      // themselves ("Stranger Things 5" -> 5, and plain "Stranger Things"
      // for the first). No dropdown (one season) or "Limited Series" -> 1.
      // Anything else ("Part 2", "Volume 1") doesn't map onto IMDb's
      // seasons reliably, so those lists get no ratings.
      seasonOf(el) {
        const toggle = el.querySelector('[data-uia="dropdown-toggle"]');
        const text = ((toggle ? toggle.textContent : el.querySelector('.episodeSelector-header')?.textContent) || '').trim();
        const m = text.match(SEASON_NUMBER);
        if (m) return Number(m[1] || m[2]);
        const named = text.match(/^(.*\S)\s+(\d+)$/);
        // showOf may name the show more than once (modalTitle: the English
        // name first, then the name on the page); any of them counts, and
        // the comparison keeps letters and digits of every script.
        const shows = [].concat(this.showOf(el)).filter((s) => typeof s === 'string' && s);
        const key = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
        const isShow = (s) => key(s) && shows.some((name) => key(name) === key(s));
        if (named && isShow(named[1])) return Number(named[2]);
        if (isShow(text)) return 1;
        if (!toggle || LIMITED_SERIES.test(text)) return 1;
        return null;
      },
      // Anthologies (Black Mirror) list their episodes without the number;
      // when no row has one, the list's order gives it (1, 2, 3, ...).
      items(el) {
        const rows = [...el.querySelectorAll('.episode-item')];
        const numbered = rows.some((item) => item.querySelector('.titleCard-title_index'));
        return rows
          .map((item, i) => ({
            number: numbered ? Number((item.querySelector('.titleCard-title_index')?.textContent || '').trim()) : i + 1,
            row: item.querySelector('.titleCardList-title'),
          }))
          .filter((i) => Number.isInteger(i.number) && i.number > 0 && i.row);
      },
      // Between the episode title and its duration.
      place(row, badge) {
        const title = row.querySelector('.titleCard-title_text');
        if (title) title.after(badge);
        else row.appendChild(badge);
      },
    },
  ],

  // Attributes whose changes mean a title may have changed.
  watchAttributes: ['aria-label', 'alt'],
};
