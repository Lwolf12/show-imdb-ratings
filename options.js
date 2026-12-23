// The settings page: the database's build and status (refreshStats, which
// also fills the languages section in options-languages.js), the sites
// list (sites-list.js has the table),
// the badges, OMDb, Advanced and the one-time update note. The texts are
// in options-text.js; options.html loads compat.js, options-text.js,
// options-languages.js and this file, in that order (sites-list.js before them), into one global
// scope.

// ------------------------------------------------------------ database

// The green "All set" box is for a build that just finished; the session
// keeps the done state until the browser restarts, and an hours-old one is
// already covered by the "built today" line above.
const DONE_RECENT_MS = 10 * 60 * 1000;

// The ratings-only pass (Advanced) needs a finished full build of the
// current format to update; refreshStats says whether there is one.
let ratingsPassOk = false;
// "OMDb only" chosen (refresh.js omdbOnly): the build and refresh
// controls are greyed, since no database is built or consulted.
let omdbOnlyMode = false;
let dbPresent = false;

let omdbConnected = false; // OMDb lookups on with a confirmed key (refreshStats)

// A build cancelled while this page was open says so next to Update now
// (the status line keeps its own text, which says what shows meanwhile);
// a page opened later starts clean. Nothing changed, unless the run had
// already made something live (build.saved, builder.js cancel): a full
// build its titles, which the status line then reports as episodes
// pending, or a ratings pass some of its ratings.
const PAGE_OPENED = Date.now();
const CANCELLED = {
  titles: 'Cancelled after the titles were saved.',
  ratings: 'Cancelled; the ratings updated so far stay.',
};

const PAGE_TITLE = 'IMDb Ratings settings';

function showBuild(build) {
  const btn = $('build');
  const running = !!build && build.status === 'running';
  // The tab's title carries the percentage, so the progress shows in the
  // tab strip and the window title while the user is elsewhere.
  document.title = running ? Math.round((build.pct || 0) * 100) + '% · ' + PAGE_TITLE : PAGE_TITLE;
  btn.title = omdbOnlyMode ? 'Not used with OMDb only' : '';
  btn.disabled = running || omdbOnlyMode;
  $('buildRatings').disabled = running || !ratingsPassOk;
  $('buildRatings').title = ratingsPassOk ? 'Re-reads IMDb’s ratings file and updates every stored rating' : 'Needs a finished full build first (Update now)';
  $('buildDone').hidden = true;
  $('buildBarRow').hidden = !running;
  const cancelledHere = !!build && build.status === 'cancelled' && (build.at || 0) >= PAGE_OPENED;
  $('buildAfter').hidden = !cancelledHere;
  if (cancelledHere) $('buildAfter').textContent = CANCELLED[build.saved] || 'Cancelled; nothing was changed.';
  if (running) {
    $('cancelBuild').disabled = !!build.cancelling;
    $('buildBar').value = build.pct || 0;
    $('localStatus').textContent = buildLine(build);
    $('localStatus').classList.remove('bad');
    return;
  }
  // A failure is refreshStats' to report, which follows every change of
  // state.
  if (build && build.status === 'done' && Date.now() - (build.at || 0) < DONE_RECENT_MS) {
    $('doneText').textContent = build.kind === 'ratings'
      ? 'Ratings updated' + (build.info.unknown ? '; ' + WAITING(build.info.unknown) + '.' : '.')
      : build.kind === 'akas'
      ? ((build.info.langs || []).length > 3 ? 'Titles in ' + build.info.langs.length + ' languages matched' // named, they would not fit the box's lines
        : (build.info.langs || []).length ? 'Titles in ' + languageNames(build.info.langs) + ' matched' : 'Titles in other languages removed') + ' (reload any streaming sites that are already open).'
      : build.info.titles.toLocaleString() + ' titles. Ratings now show on the streaming sites ' +
        '(reload any that are already open).' +
        // The rebuild's last step, a fresh list of titles in other
        // languages, failed: the kept list still serves (builder.js step 6).
        (build.info.akasError ? ' The list of titles in other languages could not be refreshed (' + build.info.akasError + '); the kept one stays in use.' : '');
    $('buildDone').hidden = false;
  }
}

// In its own window (the usual way it opens) or a tab, the panel offers to
// close itself; closing the window's only tab closes the window. Inside
// Chrome's embedded options dialog there is no tab, so the button stays hidden.
chrome.tabs.getCurrent((tab) => {
  if (!tab) return;
  $('closeTab').hidden = false;
  $('closeTab').addEventListener('click', () => chrome.tabs.remove(tab.id));
});

async function refreshStats() {
  let u;
  try {
    u = await chrome.runtime.sendMessage({ type: 'usage' });
  } catch (e) {
    u = null;
  }
  if (!u) {
    say(STALE_WORKER, 'bad');
    return;
  }
  const l = u.local || {};
  builtAt = l.present ? l.builtAt || 0 : 0;
  const building = u.build && u.build.status === 'running';
  const keyed = !!(u.schedule && u.schedule.keyed); // OMDb lookups on, key confirmed
  omdbOnlyMode = !!u.omdbOnly;
  dbPresent = !!l.present;
  ratingsPassOk = !omdbOnlyMode && !!(l.present && !l.outdated && l.episodes);
  // OMDb only can be ticked before the key works; it then gives no
  // ratings, which the status line says (in red), pointing at the key
  // field.
  omdbConnected = keyed;
  $('omdbOnly').checked = omdbOnlyMode;
  $('useOmdbText').textContent = omdbOnlyMode ? '(every rating comes from here)' : '(titles the database lacks, and the scores below)';
  // The status line: a build that runs, failed or was just cancelled
  // (buildLine) comes first. No database yet: with OMDb lookups on and a
  // key that works, every title goes to OMDb meanwhile (lookup.js
  // lookup); otherwise nothing shows, which the line says in red, as it
  // does for OMDb only without a key. Two lines either way, like the
  // other states.
  const noDb = !omdbOnlyMode && !l.present;
  const line = buildLine(u.build);
  $('localStatus').textContent = line ? line
    : omdbOnlyMode ? omdbOnlyStatus(l, keyed)
    : noDb ? (keyed
      ? 'Not built yet; ratings come from OMDb meanwhile. Click Update now to build it (a few minutes), or tick OMDb only below.'
      : 'No ratings yet: click Update now to build the database (a few minutes).')
    : localStatus(l, building, !!(u.schedule && u.schedule.manual), await diskUsage());
  $('localStatus').classList.toggle('bad', !line && (omdbOnlyMode || noDb) && !keyed);
  // A failed build is reported where its retry lives, in red: the full
  // and ratings passes in the next-refresh line (their schedule), the
  // languages pass in the languages line (Get titles). The status line
  // keeps the database's own summary.
  const failed = u.build && u.build.status === 'error' && !omdbOnlyMode ? u.build : null;
  const failedBuild = !!(failed && failed.kind !== 'akas');
  $('nextRefresh').textContent = failedBuild
    ? 'Last build failed: ' + failed.message + '.' + (l.present && u.autoRefresh !== false ? ' Retried automatically in a day.' : '')
    : l.present && !building && !omdbOnlyMode ? nextRefresh(u) : '';
  $('nextRefresh').classList.toggle('bad', failedBuild);
  $('auto').checked = u.autoRefresh !== false;
  $('auto').disabled = omdbOnlyMode;
  $('autoText').textContent = scheduleText(u.schedule);
  refreshLanguages(u, l, building, failed); // the languages section, options-languages.js
  $('ratingsDays').value = String(u.ratingsDays);
  $('fullDays').value = String(u.fullDays);
  $('akasDays').value = String(u.akasDays);
  $('ratingsDays').disabled = omdbOnlyMode;
  $('fullDays').disabled = omdbOnlyMode;
  $('akasDays').disabled = omdbOnlyMode;
  showBuild(u.build);
  // "All set. Titles in Polish matched" is stale once the option was
  // switched off (the kept list is gone) within the box's ten minutes.
  if (u.build && u.build.kind === 'akas' && !l.akasAt) $('buildDone').hidden = true;
  $('stored').textContent = u.stored.toLocaleString();
  $('today').textContent = u.today.toLocaleString();
  $('limit').textContent = u.limitHit ? '(limit reached; paused for now)' : '';
  // The Use OMDb box, the switch for all OMDb traffic. Under OMDb only it
  // is on and stays on: that mode has no other source (the source handler
  // stores it so, loadOmdb catches an older choice, and omdb.js
  // omdbSettings counts it on regardless). Otherwise it is greyed
  // without a saved key, or while one is being typed (keyDirty), as are
  // the extras below, whatever a build or a lookup changed meanwhile.
  const box = $('useOmdb');
  if (omdbOnlyMode) {
    box.checked = true;
    box.disabled = true;
    box.parentElement.classList.remove('off');
    box.parentElement.title = 'OMDb only needs it; untick OMDb only to switch OMDb off';
  } else {
    const armed = !!savedKey && !keyDirty();
    box.disabled = !armed;
    box.parentElement.classList.toggle('off', !armed);
    box.parentElement.title = savedKey ? '' : 'Enter a key below and click Test first';
  }
  // The note is short enough to share the last "Also show" row, so it
  // moves nothing when it comes and goes.
  const note = keyDirty() ? '(click Test first)' : !savedKey ? '(no working key)' : !box.checked ? '(tick Use OMDb)' : '(no working key)';
  loadExtras(!keyDirty() && keyed, note);
}

// What the extension's storage takes on disk, from the browser (the
// database and the remembered ratings together), as "312 MB"; '' when
// the browser won't say. The panel's other MB figures are reads from
// IMDb over the network, which this line keeps apart. The estimate walks
// the storage, so it is kept for a while: refreshStats runs on every
// click, and the figure only moves when a build ends (diskChanged).
const DISK_KEEP_MS = 60 * 1000;
let diskAt = 0;
let diskText = '';

async function diskUsage() {
  if (Date.now() - diskAt < DISK_KEEP_MS) return diskText;
  try {
    const e = await navigator.storage.estimate();
    diskText = e && e.usage ? Math.round(e.usage / 1048576) + ' MB' : '';
  } catch (err) {
    diskText = '';
  }
  diskAt = Date.now();
  return diskText;
}

const diskChanged = () => { diskAt = 0; };

// Update now rebuilds regardless of age, but a database under a day old is
// almost certainly current, so ask for a second click before re-downloading
// 280 MB.
let builtAt = 0;
let confirmUntil = 0;

function sinceBuild() {
  const mins = Math.round((Date.now() - builtAt) / 60000);
  if (mins < 60) return mins + ' minute' + (mins === 1 ? '' : 's') + ' ago';
  const hours = Math.round(mins / 60);
  return hours + ' hour' + (hours === 1 ? '' : 's') + ' ago';
}

function showNote(text) {
  const n = $('buildNote');
  n.textContent = text;
  n.hidden = !text;
}

// Firefox: the build reads from datasets.imdbws.com, which the user can
// deny there (askImdbAccess, compat.js). Asked first on every build
// button, since Firefox only asks during the click.
const NO_IMDB_ACCESS = 'Nothing built: Firefox was not allowed to let the extension read IMDb’s files from datasets.imdbws.com.';

$('build').addEventListener('click', async () => {
  const fresh = builtAt && Date.now() - builtAt < 24 * 60 * 60 * 1000;
  if (fresh && Date.now() > confirmUntil) {
    confirmUntil = Date.now() + 8000;
    showNote('Built ' + sinceBuild() + ', so it is current and there’s nothing to do; you can close this page. Click again to rebuild anyway.');
    setTimeout(() => { if (Date.now() >= confirmUntil) showNote(''); }, 8200);
    return;
  }
  confirmUntil = 0;
  showNote('');
  if (!(await askImdbAccess())) return say(NO_IMDB_ACCESS, 'bad');
  $('build').disabled = true;
  showBuild(await chrome.runtime.sendMessage({ type: 'build' }));
});

// Stops the build that is running (build.js cancelBuild): a download
// at once, with nothing changed; a save once it is through. For a click
// that was a mistake, and for testing.
$('cancelBuild').addEventListener('click', async () => {
  $('cancelBuild').disabled = true;
  showBuild(await chrome.runtime.sendMessage({ type: 'cancel-build' }));
});

// The ratings-only pass by hand (Advanced): what the weekly refresh does,
// so the progress and the "Ratings updated" box are the same.
$('buildRatings').addEventListener('click', async () => {
  showNote('');
  if (!(await askImdbAccess())) return say(NO_IMDB_ACCESS, 'bad');
  $('buildRatings').disabled = true;
  showBuild(await chrome.runtime.sendMessage({ type: 'build', kind: 'ratings' }));
});

$('auto').addEventListener('change', async () => {
  await chrome.storage.sync.set({ autoRefresh: $('auto').checked });
  say($('auto').checked ? 'Automatic refresh on; the intervals are under Advanced.' : 'Automatic refresh off; click Update now to rebuild the database.');
  refreshStats();
});

// The intervals (Advanced). A choice applies at the next six-hourly check;
// the "Next:" line shows what it made due.
for (const id of ['ratingsDays', 'fullDays', 'akasDays']) {
  $(id).addEventListener('change', async () => {
    await chrome.storage.sync.set({ [id]: Number($(id).value) });
    say('Refresh schedule saved.');
    refreshStats();
  });
}

// Live progress while a build runs: the worker writes its state to session
// storage, which fires this for every update.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.buildState) {
    const s = changes.buildState.newValue;
    showBuild(s);
    // The line at the top right reports the last click ("Click Update now
    // to build…", "Tick the languages…"); a finished build makes any of
    // that stale, and the green box says what to do now.
    if (s && s.status === 'done') say('');
    if (s && ['done', 'cancelled', 'error'].includes(s.status)) {
      diskChanged();
      refreshStats();
    }
  }
});

// --------------------------------------------------------------- sites

// Which sites the content script runs on, and where (sites-list.js). One
// row per site, in the table's order: its tick and name, the addresses it
// runs at (the site's own, then any the user added, each with a cross),
// and a + that opens a short field in the row for one more address: a
// country's store, or a site that moved.
//
// Stored as one object ("sites") keyed by the adapter's name, a missing
// key meaning on, which content.js consults; the added addresses are in
// "addresses" (name -> [address]) and follow their site's tick.
//
// Netflix, the one required site, toggles on and off. Every other site
// is optional and, like every added address, needs the browser's
// permission for its address: ticking asks for whatever the site still
// lacks, inside the click, the only time the browser allows the question,
// and unticking gives it all back. All on (beside the heading) ticks
// every site with one question. Firefox treats Netflix the same way: it
// lets the user withdraw a site's access on about:addons, so Netflix
// there shows unticked while access is withdrawn, ticking asks again (for
// the content script's own patterns: Firefox accepts exactly what the
// manifest declares) and unticking keeps the access, the extension just
// staying idle there.
const SL = IMDBEXT_SITES;
const siteRows = []; // [{name, box, el, list, field, plus, granted, added: [{address, granted}]}] in list order
let here = null; // the row marked for the page the toolbar icon was clicked on (offerTab)
let knownAddresses = {}; // the "addresses" object as last loaded (an add is checked against it before the browser is asked)

const ownPatterns = (row) => SL.SITES[row.name].addresses.map(SL.patternOf);
// Whether the browser must grant a site's own addresses before it can be on.
const needsGrant = (row) => !!SL.SITES[row.name].optional || FIREFOX;
// Whether unticking keeps the grant of the site's own addresses (Netflix:
// Chrome cannot give a required permission back, and Firefox keeps it so
// that ticking again is instant).
const keepGrant = (row) => !SL.SITES[row.name].optional;
// What a tick must still ask the browser for: the site's own addresses and
// the added ones it does not grant yet.
const missing = (row) => [
  ...(needsGrant(row) && !row.granted ? ownPatterns(row) : []),
  ...row.added.filter((a) => !a.granted).map((a) => SL.patternOf(a.address)),
];
const plusTitle = (row) => 'Add another address for ' + SL.SITES[row.name].label + ': a country’s store, or a site that moved';

function siteRow(name) {
  const el = document.createElement('div');
  el.className = 'siterow';
  const label = document.createElement('label');
  label.className = 'check';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.className = 'site';
  box.dataset.key = name;
  label.appendChild(box);
  label.appendChild(document.createTextNode(' ' + SL.SITES[name].label));
  el.appendChild(label);
  // The addresses, and in their place while one is being added, the field.
  const cell = document.createElement('div');
  cell.className = 'cell';
  const list = document.createElement('span');
  list.className = 'addrs';
  cell.appendChild(list);
  const field = document.createElement('input');
  field.type = 'text';
  field.className = 'addr';
  field.hidden = true;
  field.placeholder = 'Paste the address, then Enter';
  field.spellcheck = false;
  field.autocomplete = 'off';
  cell.appendChild(field);
  el.appendChild(cell);
  const plus = document.createElement('button');
  plus.type = 'button';
  plus.className = 'plus';
  el.appendChild(plus);
  const row = { name, box, el, list, field, plus, granted: false, added: [] };
  closeField(row);
  box.addEventListener('change', () => siteChanged(row));
  // The button keeps the field's focus, so its click finds the field as
  // it was (a field that loses focus while empty closes).
  plus.addEventListener('mousedown', (e) => e.preventDefault());
  plus.addEventListener('click', () => (field.hidden ? openField(row) : addAddress(row)));
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addAddress(row);
    else if (e.key === 'Escape') closeField(row);
  });
  field.addEventListener('blur', () => {
    if (!field.value.trim()) closeField(row);
  });
  return row;
}

// A row's addresses: the site's own, then the added ones, each with its
// cross. An added address this browser does not allow while its site is on
// (added on another device; access withdrawn in the browser's own settings)
// is marked, and a click on it asks.
function showAddresses(row) {
  const on = row.box.checked;
  row.el.classList.toggle('off', !on);
  row.list.replaceChildren();
  const own = SL.SITES[row.name].addresses;
  own.forEach((address, i) => {
    const s = document.createElement('span');
    s.className = 'own';
    s.dataset.address = address;
    s.textContent = address;
    row.list.appendChild(s);
    if (i < own.length - 1 || row.added.length) row.list.appendChild(document.createTextNode(', '));
  });
  for (const item of row.added) {
    const denied = on && !item.granted;
    const s = document.createElement('span');
    s.className = denied ? 'added denied' : 'added';
    s.dataset.address = item.address;
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = item.address;
    if (denied) {
      t.title = 'Not allowed in this browser: click to allow';
      t.addEventListener('click', () => allowAddress(row, item));
    }
    s.appendChild(t);
    const x = document.createElement('a');
    x.className = 'x';
    x.href = '#';
    x.title = 'Remove this address';
    x.textContent = '×';
    x.addEventListener('click', (e) => {
      e.preventDefault();
      removeAddress(row, item.address);
    });
    s.appendChild(x);
    row.list.appendChild(s);
    row.list.appendChild(document.createTextNode(' '));
  }
  markCut(row);
}

// A line too long for its cell is cut with an ellipsis (options.html
// .addrs) and shown whole while the mouse or the keyboard is in its row;
// the class says which rows that applies to. Measured as the cut line,
// never as the opened one.
function markCut(row) {
  row.list.classList.remove('cut');
  row.list.classList.toggle('cut', row.list.scrollWidth > row.list.clientWidth);
}
if (typeof addEventListener === 'function') addEventListener('resize', () => siteRows.forEach(markCut));

// Builds the list. A row's tick is its switch, and only while the browser
// grants the site's own addresses.
async function loadSites() {
  const { sites = {}, addresses = {} } = await chrome.storage.sync.get(['sites', 'addresses']);
  knownAddresses = addresses;
  const rows = SL.NAMES.map(siteRow);
  for (const row of rows) {
    row.granted = !needsGrant(row) || (await chrome.permissions.contains({ origins: ownPatterns(row) }));
    row.box.checked = row.granted && sites[row.name] !== false;
    for (const address of SL.addedTo(row.name, addresses)) {
      row.added.push({ address, granted: await chrome.permissions.contains({ origins: [SL.patternOf(address)] }) });
    }
  }
  const list = $('siteList');
  list.replaceChildren();
  siteRows.length = 0;
  here = null;
  for (const row of rows) {
    list.appendChild(row.el);
    siteRows.push(row);
    showAddresses(row); // once in the page: the cut is measured
  }
  allSitesState();
}

// All on has nothing to do once every site is ticked.
function allSitesState() {
  $('allSites').disabled = siteRows.every((row) => row.box.checked);
}

function allowed(row) {
  row.granted = true;
  for (const a of row.added) a.granted = true;
}

// All on: every site ticked, with one question to the browser for all
// that it does not grant yet.
$('allSites').addEventListener('click', async () => {
  const rows = siteRows.filter((row) => !row.busy);
  const ask = rows.flatMap(missing);
  for (const row of rows) row.busy = true;
  try {
    if (ask.length) {
      // Must be the first await: the browser only asks during the click.
      const granted = await chrome.permissions.request({ origins: ask }).catch(() => false);
      if (!granted) {
        say('Nothing changed: access to the sites was not allowed.', 'bad');
        return;
      }
    }
    for (const row of rows) {
      allowed(row);
      row.box.checked = true;
      showAddresses(row);
    }
    await saveSites();
    await chrome.runtime.sendMessage({ type: 'sync-sites' }).catch(() => {});
  } finally {
    for (const row of rows) row.busy = false;
    allSitesState();
  }
  say('All sites on.' + (ask.length ? ' Reload any streaming tab that was already open.' : ''));
});

// Access granted or withdrawn elsewhere (Site access on chrome://extensions,
// about:addons): the ticks follow, in place. The browser fires the same
// events for the page's own request: Firefox in the very instant its
// prompt is allowed, so this handler's read of the stored switches can
// race the save of the tick that asked and come back with the old "off".
// So an added event only ever ticks (rows the browser now grants and the
// store does not say are off), a removed event only ever unticks (rows
// it no longer grants), and a row whose change is still in hand is left
// alone.
async function refreshGrants(added) {
  const { sites = {} } = await chrome.storage.sync.get('sites');
  for (const row of siteRows) {
    if (row.busy) continue;
    for (const a of row.added) {
      const granted = await chrome.permissions.contains({ origins: [SL.patternOf(a.address)] });
      if (granted === added) a.granted = granted;
    }
    if (needsGrant(row)) {
      const granted = await chrome.permissions.contains({ origins: ownPatterns(row) });
      if (granted === added) {
        row.granted = granted;
        if (!added) row.box.checked = false;
        else if (sites[row.name] !== false) row.box.checked = true;
      }
    }
    showAddresses(row);
  }
  allSitesState();
}
if (chrome.permissions.onAdded) {
  chrome.permissions.onAdded.addListener(() => refreshGrants(true));
  chrome.permissions.onRemoved.addListener(() => refreshGrants(false));
}

// A site this browser does not grant shows unticked whatever was chosen
// elsewhere (the switches sync, the grants do not), so its stored switch
// is kept rather than overwritten with off.
async function saveSites() {
  const { sites: stored = {} } = await chrome.storage.sync.get('sites');
  const sites = {};
  for (const row of siteRows) {
    if (needsGrant(row) && !row.granted) {
      if (row.name in stored) sites[row.name] = stored[row.name];
      continue;
    }
    sites[row.name] = row.box.checked;
  }
  await chrome.storage.sync.set({ sites });
}

// Whether giving an added address's grant back would take a site's own
// grant with it: in Firefox every host permission is a grant, and removing
// www.amazon.com/* removes www.amazon.com/gp/video/* too, Prime Video's
// own. Chrome removes exactly the pattern named. Such a grant is kept
// while the site is on.
function grantCoversOwn(address) {
  return FIREFOX && SL.NAMES.some((n) => SL.SITES[n].addresses.some((o) => SL.covers(address, o)));
}

// Firefox toggles the box back and fires a second change while its prompt
// for the first is open; that second run is dropped and the box put back
// to what the click asked, which the first run then settles.
async function siteChanged(row) {
  const { box } = row;
  if (row.busy) {
    box.checked = row.want;
    return;
  }
  row.want = box.checked;
  const label = SL.SITES[row.name].label;
  let note = '';
  row.busy = true;
  try {
    const ask = box.checked ? missing(row) : [];
    if (ask.length) {
      // Must be the first await: the browser only asks during the click.
      const granted = await chrome.permissions.request({ origins: ask }).catch(() => false);
      if (!granted) {
        row.want = false;
        box.checked = false;
        say(label + ' stays off: access to the site was not allowed.', 'bad');
        return;
      }
      allowed(row);
      note = ' Reload any ' + label + ' tab that was already open.';
    }
    box.checked = row.want; // whatever ran meanwhile
    await saveSites();
    if (!box.checked) {
      // Off: the access goes back, the added addresses' with the site's own.
      const back = row.added.filter((a) => a.granted).map((a) => SL.patternOf(a.address));
      if (needsGrant(row) && !keepGrant(row)) back.push(...ownPatterns(row));
      if (back.length) await chrome.permissions.remove({ origins: back }).catch(() => {});
      for (const a of row.added) a.granted = false;
      if (needsGrant(row) && !keepGrant(row)) row.granted = false;
    }
    showAddresses(row);
    await chrome.runtime.sendMessage({ type: 'sync-sites' }).catch(() => {});
  } finally {
    row.busy = false;
    allSitesState();
  }
  if (here === row) markHere(null);
  say(label + (box.checked ? ' on.' : ' off.') + note);
}

// The + on a row: the addresses give their place to a short field for one
// new address, and the + becomes Add. One field open at a time; Escape, or
// leaving it empty, closes it.
function openField(row) {
  for (const other of siteRows) if (other !== row) closeField(other);
  row.list.hidden = true;
  row.field.value = '';
  row.field.hidden = false;
  row.plus.textContent = 'Add';
  row.plus.title = 'The browser then asks to allow that address';
  row.el.classList.add('adding');
  row.field.focus();
}

function closeField(row) {
  if (here === row) markHere(null);
  row.field.hidden = true;
  row.field.value = '';
  row.list.hidden = false;
  row.plus.textContent = '+';
  row.plus.title = plusTitle(row);
  row.el.classList.remove('adding');
}

// Adds the address in a row's field to its site. The browser is asked for
// the address itself (the catch-all optional permission lets it be asked
// for any https address), inside the click or the Enter, so the checks
// before it use nothing but what the page already holds. A site that was
// off comes on with it: an address has no tick of its own.
async function addAddress(row) {
  const typed = row.field.value.trim();
  if (!typed) return closeField(row);
  const label = SL.SITES[row.name].label;
  const address = SL.normalizeAddress(typed);
  if (!address) return say('Not an address: paste one like www.amazon.co.uk/gp/video (a site, with a path if the service lives under one).', 'bad');
  const problem = SL.addProblem(row.name, address, knownAddresses);
  if (problem) return say('Not added: ' + problem + '.', 'bad');
  if (row.busy) return;
  const wasOff = !row.box.checked;
  // A wider address takes the place of the ones it covers: those are not
  // asked for (the new one's access is theirs too) and leave the row.
  const gone = SL.replaces(row.name, address, knownAddresses);
  const covered = gone.map(SL.patternOf);
  row.busy = true;
  try {
    const granted = await chrome.permissions.request({ origins: [SL.patternOf(address), ...missing(row).filter((p) => !covered.includes(p))] }).catch(() => false);
    if (!granted) return say('Not added: access to ' + SL.hostOf(address) + ' was not allowed.', 'bad');
    allowed(row);
    // Access the replaced ones had is not given back: it is the new
    // address's too (Chrome keeps one grant per host, whatever the path).
    row.added = row.added.filter((a) => !gone.includes(a.address));
    row.added.push({ address, granted: true });
    row.box.checked = true;
    row.want = true;
    knownAddresses = { ...knownAddresses, [row.name]: [...(knownAddresses[row.name] || []).filter((a) => !gone.includes(a)), address] };
    await chrome.storage.sync.set({ addresses: knownAddresses });
    await saveSites();
    closeField(row);
    showAddresses(row);
    await chrome.runtime.sendMessage({ type: 'sync-sites' }).catch(() => {});
  } finally {
    row.busy = false;
    allSitesState();
  }
  say('Added ' + address + ' to ' + label + (gone.length ? ', in place of ' + gone.join(', ') : '') + '.' + (wasOff ? ' ' + label + ' is now on.' : '') + ' Reload any tab there.');
}

// A click on an added address this browser does not allow.
async function allowAddress(row, item) {
  const granted = await chrome.permissions.request({ origins: [SL.patternOf(item.address)] }).catch(() => false);
  if (!granted) return say('Access to ' + SL.hostOf(item.address) + ' was not allowed.', 'bad');
  item.granted = true;
  showAddresses(row);
  await chrome.runtime.sendMessage({ type: 'sync-sites' }).catch(() => {});
  say(item.address + ' allowed. Reload any tab there.');
}

// The cross on an added address: it goes, with its grant.
async function removeAddress(row, address) {
  const { addresses = {} } = await chrome.storage.sync.get('addresses');
  const rest = (addresses[row.name] || []).filter((a) => a !== address);
  if (rest.length) addresses[row.name] = rest;
  else delete addresses[row.name];
  knownAddresses = addresses;
  await chrome.storage.sync.set({ addresses });
  const keep = row.box.checked && grantCoversOwn(address);
  if (!keep) await chrome.permissions.remove({ origins: [SL.patternOf(address)] }).catch(() => {});
  row.added = row.added.filter((a) => a.address !== address);
  showAddresses(row);
  await chrome.runtime.sendMessage({ type: 'sync-sites' }).catch(() => {});
  say(address + ' removed.' + (keep ? ' Firefox keeps the access to ' + SL.hostOf(address) + ', which ' + SL.SITES[row.name].label + ' uses.' : ''));
}

// The page the toolbar icon was clicked on. The background leaves its
// address (host and path) in session storage for that one click
// (background.js noteTab, the activeTab permission); nothing is left by a
// click on a page that is not a website. What is done with it:
//   - a supported site, or an added address, that is on: nothing;
//   - one that is off: its row is marked and the line says to tick it;
//   - an added address this browser does not allow: marked, and said;
//   - another address of a known site (www.amazon.co.uk beside
//     www.amazon.com): that site's row opens its field with the address
//     in it, so Add (and the browser's question) is all that is left;
//   - anything else: nothing, the icon just opened the settings.
// A line already on the page (the update's) is not overwritten, only an
// earlier one of these; and a second click, on another page, takes the
// first one's offer away.
let offered = ''; // the line last said here
function markHere(row) {
  if (here) here.el.classList.remove('here');
  here = row;
  if (row) return row.el.classList.add('here');
  // The offer is gone (its field closed, its site ticked, another click):
  // so is its line, unless something else has been said since.
  if (offered && $('status').textContent === offered) say('');
  offered = '';
}

async function offerTab() {
  const { fromTab } = await chrome.storage.session.get('fromTab');
  if (!fromTab) return;
  await chrome.storage.session.remove('fromTab');
  if (!fromTab.address || Date.now() - fromTab.at > 60000) return;
  const page = fromTab.address;
  const mine = () => !$('status').textContent || $('status').textContent === offered;
  const tell = (text) => {
    if (!mine()) return;
    say(text);
    offered = text;
  };
  if (here) {
    const before = here;
    markHere(null);
    if (!before.field.hidden) closeField(before);
  }
  const at = SL.siteOf(page, knownAddresses);
  if (at) {
    const row = siteRows.find((r) => r.name === at.name);
    const label = SL.SITES[at.name].label;
    if (!row.box.checked) {
      markHere(row);
      tell(label + ' is off: tick it to see ratings on ' + SL.hostOf(page) + '.');
    } else if (at.address && row.added.some((a) => a.address === at.address && !a.granted)) {
      markHere(row);
      tell(at.address + ' is not allowed in this browser: click it on the ' + label + ' row.');
    }
    return;
  }
  const name = SL.likeSite(SL.hostOf(page));
  if (!name) return;
  const address = SL.suggest(name, page);
  if (SL.addProblem(name, address, knownAddresses)) return;
  const row = siteRows.find((r) => r.name === name);
  if (row.busy) return;
  openField(row);
  row.field.value = address;
  markHere(row);
  tell(address + ' looks like ' + SL.SITES[name].label + ': click Add to see ratings there.');
}
// The settings window was already open when the icon was clicked.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.fromTab && changes.fromTab.newValue) offerTab();
});

// -------------------------------------------------------------- badges

// How card badges show: cardBadges 'always' | 'hover' | 'off', and hideNA
// to drop the grey "n/a" ones. Previews, banners and title pages always
// show the rating. Read by the content script, which applies changes live.
const MODE_BOXES = [...document.querySelectorAll('input[name=cardBadges]')];
const MODE_SAID = {
  always: 'Card badges always show.',
  hover: 'Card badges show when the mouse is over a card.',
  off: 'Card badges off; previews, banners and title pages still show ratings.',
};

// badgeLabel: 'star' (default) or 'imdb', the tag shown before the score.
const LABEL_BOXES = [...document.querySelectorAll('input[name=badgeLabel]')];

// The card badge's size (content.js applyBadgePrefs): the samples on this
// page are real badges, so the page carries the same class.
const SIZE_BOXES = [...document.querySelectorAll('input[name=badgeSize]')];
const SIZES = ['small', 'medium', 'large'];
function showSize(size) {
  for (const box of SIZE_BOXES) box.checked = box.value === size;
  for (const s of SIZES) document.documentElement.classList.toggle('imdbext-size-' + s, s === size);
}

async function loadBadges() {
  const { cardBadges = 'always', hideNA = true, badgeLabel = 'star', badgeSize = 'medium' } =
    await chrome.storage.sync.get(['cardBadges', 'hideNA', 'badgeLabel', 'badgeSize']);
  for (const box of MODE_BOXES) box.checked = box.value === cardBadges;
  $('hideNA').checked = hideNA;
  showSize(SIZES.includes(badgeSize) ? badgeSize : 'medium');
  for (const box of LABEL_BOXES) box.checked = box.value === badgeLabel;
}

for (const box of LABEL_BOXES) {
  box.addEventListener('change', async () => {
    if (!box.checked) return;
    await chrome.storage.sync.set({ badgeLabel: box.value });
    say(box.value === 'imdb' ? 'Badges show the IMDb tag.' : 'Badges show a star.');
  });
}

for (const box of MODE_BOXES) {
  box.addEventListener('change', async () => {
    if (!box.checked) return;
    await chrome.storage.sync.set({ cardBadges: box.value });
    say(MODE_SAID[box.value]);
  });
}

$('hideNA').addEventListener('change', async () => {
  await chrome.storage.sync.set({ hideNA: $('hideNA').checked });
  say($('hideNA').checked ? '“n/a” badges hidden on cards.' : '“n/a” badges shown on cards.');
});

// Medium, the default, is the size of before on a 75%-black ground;
// Small a step down, Large a step up; all three on the same ground.
const SIZE_SAID = { small: 'Small badges.', medium: 'Medium badges.', large: 'Large badges.' };
for (const box of SIZE_BOXES) {
  box.addEventListener('change', async () => {
    if (!box.checked) return;
    showSize(box.value);
    await chrome.storage.sync.set({ badgeSize: box.value });
    say(SIZE_SAID[box.value]);
  });
}

// ---------------------------------------------------------------- OMDb

// The checkbox means "OMDb is in use": fallback enabled and a key saved.
// The key field is always there, since entering a key is how OMDb starts.
// Test is what saves it (and checks it); while the field holds something
// other than the saved key, the checkbox, the OMDb-only choice and the
// extras are greyed with a note, so a pasted key is never mistaken for a
// saved one. Unticking the checkbox keeps the key so it can be turned
// back on without re-entering it.
let savedKey = '';
let keyEdited = false; // the field was typed in since the last load or Test

async function loadOmdb() {
  const { omdbKey = '', omdbFallback = true, ratingsSource } = await chrome.storage.sync.get(['omdbKey', 'omdbFallback', 'ratingsSource']);
  // OMDb only has no other source, so Use OMDb is on under it. The source
  // handler stores that on the switch; a choice stored before 1.2.0, when
  // the box could stay off, is put right here, once per load.
  const useOmdb = omdbFallback || ratingsSource === 'omdb';
  if (useOmdb && !omdbFallback) await chrome.storage.sync.set({ omdbFallback: true });
  savedKey = omdbKey;
  keyEdited = false;
  $('key').value = omdbKey;
  const on = !!omdbKey && useOmdb && (await omdbConsent());
  $('useOmdb').checked = on;
  // The OMDb fold opens by itself for anyone using OMDb, so nothing they
  // use is hidden; it never closes by itself.
  if (on || ratingsSource === 'omdb') $('omdbFold').open = true;
  $('useOmdb').disabled = !omdbKey;
  $('useOmdb').parentElement.classList.toggle('off', !omdbKey);
  $('useOmdb').parentElement.title = omdbKey ? '' : 'Enter a key below and click Test first';
  $('testResult').textContent = '';
  $('testResult').title = '';
}

// A key being typed: nothing below it applies until Test saves it. Any
// edit counts, even one that ends with the saved key typed back in; only
// Test (through loadOmdb) arms the fields again.
function keyDirty() {
  return keyEdited;
}

$('key').addEventListener('input', () => {
  keyEdited = true;
  $('useOmdb').disabled = true;
  $('useOmdb').parentElement.classList.add('off');
  loadExtras(false, '(click Test first)');
});
$('key').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('test').click();
});

// Firefox: OMDb lookups send title names off the device, which Firefox has
// the user approve. askOmdbConsent (compat.js) asks whenever OMDb is
// switched on, saved or tested, as the click handler's first await.
const NO_CONSENT = 'OMDb stays off: Firefox was not allowed to let the extension send title names to OMDb.';

$('useOmdb').addEventListener('change', async () => {
  const on = $('useOmdb').checked;
  if (on && !(await askOmdbConsent())) {
    $('useOmdb').checked = false;
    say(NO_CONSENT, 'bad');
    return;
  }
  await chrome.storage.sync.set({ omdbFallback: on });
  say(on ? 'OMDb lookups on.' : 'OMDb lookups off.');
  refreshStats();
});

// Test saves whatever is in the field (an empty field clears the key)
// and then asks the worker to try it, so a pass means the saved key works.
$('test').addEventListener('click', async () => {
  const out = $('testResult');
  const omdbKey = $('key').value.trim();
  if (omdbKey && !(await askOmdbConsent())) {
    out.className = 'bad';
    out.textContent = 'OMDb stays off: Firefox did not allow sending titles.';
    out.title = NO_CONSENT;
    return;
  }
  await chrome.storage.sync.set({ omdbKey, omdbFallback: !!omdbKey });
  // A new key means an earlier "limit reached" pause no longer applies.
  await chrome.storage.local.remove(['limitHitDay', 'limitPauseUntil']);
  if (!omdbKey) {
    say('Key cleared; OMDb lookups off.');
    await loadOmdb();
    refreshStats();
    return;
  }
  out.className = '';
  out.textContent = 'Testing…';
  out.title = '';
  let r;
  try {
    r = await chrome.runtime.sendMessage({ type: 'test' });
  } catch (e) {
    r = null;
  }
  if (!r) {
    out.className = 'bad';
    out.textContent = 'Worker out of date: reload the extension, then reopen.';
    out.title = STALE_WORKER;
    return;
  }
  // One line, so nothing below moves; the fuller account is its tooltip.
  const text = (r.ok ? 'Key works: ' : 'Key failed: ') + r.detail;
  await loadOmdb();
  out.className = r.ok ? 'ok' : 'bad';
  out.textContent = text;
  out.title = r.more ? text + '\n' + r.more : text;
  say(r.ok ? 'Key saved and working; OMDb lookups on.' : 'Key saved, but it did not work; see below.', r.ok ? 'ok' : 'bad');
  refreshStats();
});

// Extra scores from OMDb (sync extraRatings {rt, mc, awards, imdb, cards};
// the scores, awards and cards on and the IMDb figure off until the user
// changes a box, the same default as content.js and lookup.js). The
// boxes are greyed out, with a note, until the saved key is confirmed
// working (a passed Test, or any OMDb answer); ticks are kept while greyed,
// so they apply again once the key works.
const EXTRA_BOXES = [...document.querySelectorAll('input.extra')];
const EXTRAS_DEFAULT = { rt: true, mc: true, awards: true, cards: true };

async function loadExtras(keyOk, note = '(no working key)') {
  const { extraRatings = EXTRAS_DEFAULT } = await chrome.storage.sync.get('extraRatings');
  for (const box of EXTRA_BOXES) {
    box.checked = !!extraRatings[box.dataset.extra];
    box.disabled = !keyOk;
  }
  $('extras').classList.toggle('off', !keyOk);
  // The note takes the place of the cost remark after On cards too, so the
  // row's tip stays on the line at larger font sizes.
  $('cardsCost').hidden = !keyOk;
  $('extrasNote').hidden = !!keyOk;
  $('extrasNote').textContent = note;
}

async function saveExtras() {
  const extraRatings = {};
  for (const b of EXTRA_BOXES) extraRatings[b.dataset.extra] = b.checked;
  await chrome.storage.sync.set({ extraRatings });
}

for (const box of EXTRA_BOXES) {
  box.addEventListener('change', async () => {
    await saveExtras();
    say(box.parentElement.textContent.trim() + (box.checked ? ' on.' : ' off.'));
  });
}

// ------------------------------------------------------------ advanced

async function ratingEntries() {
  const all = await chrome.storage.local.get(null);
  const out = {};
  for (const [k, v] of Object.entries(all)) if (k.startsWith('r:')) out[k] = v;
  return out;
}

$('clear').addEventListener('click', async () => {
  const keys = Object.keys(await ratingEntries());
  await chrome.storage.local.remove(keys);
  say('Cleared ' + keys.length + ' remembered ratings.');
  refreshStats();
});

// Deletes the database (build.js deleteDatabase) and reports in the
// status line; true when it went. Shared by Delete database and the
// switch to OMDb only.
async function deleteDatabase() {
  // Emptying ~420,000 titles takes a few seconds; keep Update now from
  // acting on the old build time meanwhile (it would say "current").
  $('build').disabled = true;
  $('deleteDb').disabled = true;
  say('Deleting the database…');
  let r;
  try {
    r = await chrome.runtime.sendMessage({ type: 'delete-db' });
  } catch (e) {
    r = { ok: false, message: String(e) };
  }
  $('deleteDb').disabled = false;
  $('build').disabled = false;
  if (r && r.ok) {
    builtAt = 0;
    confirmUntil = 0;
    showNote('');
    say('Database deleted' + (r.forgotten ? ' with ' + r.forgotten.toLocaleString() + ' remembered ratings' : '') + '; reload open streaming tabs.');
    return true;
  }
  say('Could not delete the database: ' + ((r && r.message) || 'no answer from the extension') + '.', 'bad');
  return false;
}

$('deleteDb').addEventListener('click', async () => {
  if (!confirm('Delete the local ratings database and forget every remembered rating? Ratings then come from OMDb only (if set up) until you click Update now, which reads about 280 MB from IMDb again.')) return;
  await deleteDatabase();
  refreshStats();
});

// Where ratings come from (sync ratingsSource, refresh.js omdbOnly): the
// local database, or with the OMDb only box ticked, OMDb alone. Ticking
// it switches OMDb on (the Use OMDb box, which stays on under it:
// refreshStats), after Firefox's consent prompt; a refusal leaves it
// unticked. It can be ticked before there is a working key: the cursor
// then goes to the key field, and the status line says nothing shows
// until Test passes. A database that exists is kept, unused, so
// unticking costs no download; Delete database under Advanced frees its
// space. Without one, unticking shows Update now, and nothing downloads
// until it is clicked.
$('omdbOnly').addEventListener('change', async () => {
  if ($('omdbOnly').checked) {
    if (!(await askOmdbConsent())) {
      $('omdbOnly').checked = false;
      say(NO_CONSENT, 'bad');
      return;
    }
    await chrome.storage.sync.set({ ratingsSource: 'omdb', omdbFallback: true });
    if (omdbConnected && !keyDirty()) say('OMDb only; reload open streaming tabs.');
    else {
      say('OMDb only: enter a key and click Test.', 'bad');
      $('key').focus();
      $('key').select();
    }
  } else {
    await chrome.storage.sync.set({ ratingsSource: 'local' });
    say(dbPresent ? 'Local database in use; reload open streaming tabs.' : 'Click Update now to build the local database (reads about 280 MB from IMDb).');
  }
  refreshStats();
});

// Every setting back to its default: Netflix on and the optional sites
// off, no added addresses, badges always with the star
// label, no extras, OMDb lookups on if there is a key, the local database
// with the default refresh. The key and the database stay.
const SETTING_KEYS = ['autoRefresh', 'ratingsDays', 'fullDays', 'akasDays', 'ratingsSource', 'otherLanguages', 'titleLangs', 'sites', 'addresses', 'cardBadges', 'hideNA', 'badgeLabel', 'badgeSize', 'omdbFallback', 'extraRatings'];

$('resetSettings').addEventListener('click', async () => {
  if (!confirm('Reset every setting to its default? The OMDb key and the ratings database are kept.')) return;
  const { omdbKey = '' } = await chrome.storage.sync.get('omdbKey');
  // Optional sites and added addresses give their grants back: after the
  // reset nothing optional is on, and nothing is allowed that the list
  // no longer shows.
  for (const row of siteRows) {
    const back = row.added.filter((a) => a.granted).map((a) => SL.patternOf(a.address));
    if (row.granted && needsGrant(row) && !keepGrant(row)) back.push(...ownPatterns(row));
    if (back.length) await chrome.permissions.remove({ origins: back }).catch(() => {});
  }
  await chrome.storage.sync.remove(SETTING_KEYS);
  // The languages seen on streaming pages (languages.js notePageLang)
  // pre-tick the language list; after a reset nothing should come pre-ticked.
  await chrome.storage.local.remove('pageLangs');
  if (omdbKey) await chrome.storage.sync.set({ omdbFallback: true });
  await loadSites();
  await loadBadges();
  await loadOmdb();
  await refreshStats();
  say('Settings reset to their defaults' + (omdbKey ? '; the OMDb key is kept.' : '.'));
});

// ------------------------------------------------------------------ go

// After an update (background.js onInstalled), a line at the top right the
// first time the page opens, for versions with something the user may have
// wondered about; shown once, then forgotten. A version without a line of
// its own shows the newest one the update passed over (updateNoteText):
// a store that skipped a version must not lose that version's word.
const UPDATE_NOTES = {
  '1.4.2': 'Updated to 1.4.2. Titles in other languages are now read again monthly (reads 520 MB); Advanced sets how often.',
  '1.4.1': 'Updated to 1.4.1. The database is now rebuilt weekly, not monthly (reads 280 MB); Advanced sets how often.',
  '1.4.0': 'Updated to 1.4.0. The OMDb settings are now in the OMDb fold, under Ratings database.',
  '1.3.0': 'Updated to 1.3.0. New under Sites: Letterboxd (tick it to allow it) and a row to add an address of your own.', // two lines at most, in Firefox’s wider font too
  '1.2.0': FIREFOX
    ? 'Updated to 1.2.0. HBO Max moved to www.hbomax.com; if HBO Max is unticked under Sites, tick it to allow the new address.'
    : 'Updated to 1.2.0. HBO Max moved to www.hbomax.com, which is why Chrome asked about that site.',
};

// The line for an update from one version to another: the newest note of
// a version after from, up to to, under to's number. With from unknown,
// only to's own note. '' when there is none.
function updateNoteText(from, to) {
  const parts = (v) => String(v).split('.').map(Number);
  const cmp = (a, b) => {
    const x = parts(a), y = parts(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
    }
    return 0;
  };
  if (!to || from === to) return '';
  const key = Object.keys(UPDATE_NOTES)
    .filter((v) => (from ? cmp(v, from) > 0 && cmp(v, to) <= 0 : v === to))
    .sort(cmp)
    .pop();
  return key ? UPDATE_NOTES[key].replace(/^Updated to [\d.]+\./, 'Updated to ' + to + '.') : '';
}

// The update to 1.5.0 comes first: the sites it left off (background.js
// noteSitesOff), said once; the version's own line then waits for the
// next open. Sites ticked again meanwhile need no word.
const SITES_OFF_NOTE = 'Updated to version 1.5. Every site but Netflix is now off until ticked: tick yours under Sites, or click All on.';

async function showUpdateNote() {
  const { sitesOff } = await chrome.storage.local.get('sitesOff');
  if (Array.isArray(sitesOff) && sitesOff.length) {
    if ($('status').className === 'bad') return;
    const still = siteRows.some((row) => sitesOff.includes(row.name) && !row.box.checked);
    await chrome.storage.local.remove('sitesOff');
    if (still) {
      say(SITES_OFF_NOTE);
      return;
    }
  }
  const { updateNote } = await chrome.storage.local.get('updateNote');
  if (!updateNote) return;
  const text = updateNoteText(updateNote.from, updateNote.to);
  if (!text) {
    await chrome.storage.local.remove('updateNote');
    return;
  }
  // An error on the line (a site not allowed, a stale worker) matters
  // more; the note waits for the next open rather than cover it.
  if ($('status').className === 'bad') return;
  say(text);
  await chrome.storage.local.remove('updateNote');
}

$('version').textContent = 'Version ' + chrome.runtime.getManifest().version;
// Report a problem opens a message to the contact address; its subject names
// the version, which a report usually leaves out.
$('report').href = 'mailto:imdbext@gmail.com?subject=' + encodeURIComponent('IMDb Ratings extension ' + chrome.runtime.getManifest().version);
// The box's state from storage first, then refreshStats' lock under OMDb
// only; the update note last, once every loader has had its say.
Promise.all([loadSites(), loadBadges(), loadOmdb().then(refreshStats)]).then(showUpdateNote).then(offerTab);
