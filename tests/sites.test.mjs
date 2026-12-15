// The sites table (sites-list.js, 1.3.0; every site but Netflix optional
// since 1.5.0): that the manifest agrees with it, the address checks, the
// background's registrations for optional sites and added addresses, the
// settings page's Sites list (one row per site, its addresses beside it,
// a + to add one, All on) and what an update from 1.4 is told.
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
import { makeStorage, makeGrants, makeScripting, loadBackground, loadOptions, builtMeta, settle, BACKGROUND_SCRIPTS } from './harness.mjs';

const root = new URL('..', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');
const S = vm.runInContext(read('sites-list.js') + '\nIMDBEXT_SITES;', vm.createContext({}), { filename: 'sites-list.js' });
const manifest = JSON.parse(read('manifest.json'));

// The patterns of sites' own addresses; ALL_SITES is every optional one,
// as in a browser that allows them all.
const patterns = (...names) => names.flatMap((n) => S.SITES[n].addresses.map(S.patternOf));
const ALL_SITES = patterns(...S.OPTIONAL);

test('the manifest agrees with the table: required sites as content scripts, optional ones as optional hosts', () => {
  for (const name of S.REQUIRED) {
    const cs = manifest.content_scripts.find((c) => c.js.includes(S.adapterFile(name)));
    assert.ok(cs, name + ' has a content script');
    assert.deepEqual([...cs.matches].sort(), patterns(name).sort(), name + "'s patterns");
    assert.deepEqual(cs.js, [S.adapterFile(name), 'content.js']);
    assert.deepEqual(cs.js, S.scriptFiles(name));
  }
  assert.equal(manifest.content_scripts.length, S.REQUIRED.length, 'no content script outside the table');
  for (const name of S.OPTIONAL) {
    for (const a of S.SITES[name].addresses) assert.ok(manifest.optional_host_permissions.includes(S.patternOf(a)), name + ': ' + a);
  }
  assert.ok(manifest.optional_host_permissions.includes(S.ANY_SITE), 'the catch-all for added addresses');
  assert.ok(manifest.permissions.includes('scripting'), 'scripting, for the registrations');
  for (const name of S.NAMES) assert.ok(existsSync(new URL(S.adapterFile(name), root)), S.adapterFile(name));
});

// What Chrome's install dialog is made from: the required hosts and the
// content scripts' hosts. 1.5.0 leaves two, which Chrome names in one
// sentence; four or more become a scrolling list.
test('the install asks for Netflix and the IMDb files, nothing else', () => {
  assert.deepEqual(S.REQUIRED, ['netflix']);
  assert.deepEqual(manifest.host_permissions, ['https://datasets.imdbws.com/']);
  assert.deepEqual(manifest.content_scripts.flatMap((c) => c.matches), ['https://www.netflix.com/*']);
  assert.deepEqual(manifest.optional_host_permissions, [...ALL_SITES, S.ANY_SITE], 'the optional sites in the table\'s order, then the catch-all');
  assert.ok(!read('manifest.json').includes('omdbapi'), 'OMDb answers any origin; no permission for it');
  assert.equal(S.OPTIONAL.length, 8);
});

test('the Firefox manifest asks at install for what Chrome does, and loads sites-list.js', () => {
  const out = JSON.parse(execFileSync(process.execPath, [new URL('store/firefox-manifest.mjs', root).pathname.replace(/^\/([A-Z]:)/, '$1')], { encoding: 'utf8' }));
  // Firefox 127 and later shows and grants host_permissions at install:
  // with the catch-all among them it asked for "all websites".
  assert.deepEqual(out.host_permissions, ['https://datasets.imdbws.com/']);
  assert.deepEqual(out.content_scripts.flatMap((c) => c.matches), ['https://www.netflix.com/*']);
  assert.deepEqual(out.optional_host_permissions, manifest.optional_host_permissions);
  assert.ok(parseInt(out.browser_specific_settings.gecko.strict_min_version, 10) >= 128, 'optional_host_permissions needs Firefox 128');
  assert.deepEqual(out.background.scripts, BACKGROUND_SCRIPTS);
  assert.ok(read('background.js').includes("importScripts('compat.js', 'sites-list.js',"), 'Chrome loads it first too');
});

test('normalizeAddress: a host, a host with a path, a pasted link; nothing else', () => {
  assert.equal(S.normalizeAddress('www.amazon.co.uk'), 'www.amazon.co.uk');
  assert.equal(S.normalizeAddress('  https://www.Amazon.co.uk/gp/video/?x=1#y '), 'www.amazon.co.uk/gp/video');
  assert.equal(S.normalizeAddress('https://www.amazon.co.uk/gp/video/storefront'), 'www.amazon.co.uk/gp/video/storefront');
  assert.equal(S.normalizeAddress('tv.apple.com/'), 'tv.apple.com');
  assert.equal(S.normalizeAddress('amazon'), null, 'no dot');
  assert.equal(S.normalizeAddress('*.amazon.com'), null, 'no wildcards');
  assert.equal(S.normalizeAddress('www.amazon.com/../x'), null);
  assert.equal(S.normalizeAddress(''), null);
  assert.equal(S.patternOf('www.amazon.co.uk/gp/video'), 'https://www.amazon.co.uk/gp/video/*');
});

test('addProblem: shipped addresses are refused, wider is allowed, overlaps with added ones refused', () => {
  assert.equal(S.addProblem('primevideo', 'www.amazon.co.uk/gp/video', {}), null);
  assert.equal(S.addProblem('primevideo', 'www.amazon.com', {}), null, 'wider than /gp/video: the purchase pages');
  assert.match(S.addProblem('primevideo', 'www.amazon.com/gp/video', {}), /already part of Prime Video/);
  assert.match(S.addProblem('primevideo', 'www.amazon.com/gp/video/storefront', {}), /already part of Prime Video/);
  assert.match(S.addProblem('primevideo', 'www.netflix.com', {}), /Netflix’s own address/);
  assert.match(S.addProblem('netflix', 'www.netflix.com', {}), /already part of Netflix/);
  const added = { primevideo: ['www.amazon.co.uk/gp/video'] };
  assert.match(S.addProblem('primevideo', 'www.amazon.co.uk/gp/video', added), /already added/);
  assert.equal(S.addProblem('primevideo', 'www.amazon.co.uk', added), null, 'wider than one added under the same site: it takes its place');
  assert.deepEqual([...S.replaces('primevideo', 'www.amazon.co.uk', added)], ['www.amazon.co.uk/gp/video']);
  assert.deepEqual([...S.replaces('primevideo', 'www.amazon.de', added)], []);
  assert.match(S.addProblem('hulu', 'www.amazon.co.uk', added), /overlaps www.amazon.co.uk\/gp\/video/, 'wider, but under another site');
  assert.match(S.addProblem('primevideo', 'www.amazon.co.uk/gp/video/detail', added), /already covered by www.amazon.co.uk\/gp\/video/);
  assert.match(S.addProblem('primevideo', 'www.amazon.fr/gp/video', { primevideo: ['www.amazon.fr'] }), /already covered by www.amazon.fr/);
  assert.match(S.addProblem('hulu', 'www.amazon.co.uk/gp/video/x', added), /overlaps/, 'under another site too');
  assert.equal(S.addProblem('primevideo', 'www.amazon.de/gp/video', added), null);
});

// -------------------------------------------- the background's registrations

test('the background registers optional sites and added addresses while granted, and drops them when not', async () => {
  const storage = makeStorage({ sync: { addresses: { primevideo: ['www.amazon.co.uk/gp/video', 'www.amazon.com'] } } });
  const grants = makeGrants();
  const scripting = makeScripting();
  const bg = loadBackground({ storage, grants, scripting });
  await settle();
  assert.deepEqual([...scripting.scripts.keys()], [], 'nothing granted, nothing registered');

  grants.set.add('https://letterboxd.com/*');
  grants.set.add('https://www.amazon.co.uk/gp/video/*');
  await bg.message({ type: 'sync-sites' });
  assert.deepEqual([...scripting.scripts.keys()].sort(), ['letterboxd@letterboxd.com', 'primevideo@www.amazon.co.uk/gp/video']);
  const uk = scripting.scripts.get('primevideo@www.amazon.co.uk/gp/video');
  assert.deepEqual(uk.matches, ['https://www.amazon.co.uk/gp/video/*']);
  assert.deepEqual(uk.js, ['sites/primevideo.js', 'content.js']);
  assert.equal(uk.excludeMatches, undefined);
  assert.deepEqual(scripting.scripts.get('letterboxd@letterboxd.com').js, ['sites/letterboxd.js', 'content.js']);

  // The wider address excludes the site's own pages, which the site's
  // own script covers once it is allowed.
  grants.set.add('https://www.amazon.com/*');
  await bg.message({ type: 'sync-sites' });
  const wide = scripting.scripts.get('primevideo@www.amazon.com');
  assert.deepEqual(wide.matches, ['https://www.amazon.com/*']);
  assert.deepEqual(wide.excludeMatches, ['https://www.amazon.com/gp/video/*']);

  // A grant withdrawn (Site access on chrome://extensions): the event alone unregisters.
  grants.set.delete('https://letterboxd.com/*');
  bg.listeners.permRemoved?.forEach((fn) => fn());
  await bg.message({ type: 'sync-sites' });
  assert.ok(!scripting.scripts.has('letterboxd@letterboxd.com'));

  // The address removed in the settings: the storage change alone unregisters.
  await storage.sync.set({ addresses: { primevideo: ['www.amazon.com'] } });
  await settle();
  assert.deepEqual([...scripting.scripts.keys()], ['primevideo@www.amazon.com']);
});

test('an optional site is registered once per address while its own patterns are granted', async () => {
  const storage = makeStorage({ sync: {} });
  const grants = makeGrants([...patterns('hbomax'), 'https://www.primevideo.com/*']);
  const scripting = makeScripting();
  loadBackground({ storage, grants, scripting });
  await settle();
  assert.deepEqual([...scripting.scripts.keys()].sort(), ['hbomax@play.hbomax.com', 'hbomax@www.hbomax.com', 'primevideo@www.primevideo.com'], 'Netflix is the manifest\'s; www.amazon.com/gp/video is not granted');
});

test('a registration that is no longer what is wanted is replaced; one that is, is left alone', async () => {
  // Registrations outlive an update, so a later version may want other
  // files or patterns under the same id.
  const storage = makeStorage({ sync: {} });
  const grants = makeGrants(['https://letterboxd.com/*']);
  const scripting = makeScripting();
  scripting.scripts.set('letterboxd@letterboxd.com', { id: 'letterboxd@letterboxd.com', matches: ['https://letterboxd.com/*'], js: ['sites/letterboxd.js', 'old.js'], css: ['badge.css'], runAt: 'document_idle' });
  const bg = loadBackground({ storage, grants, scripting });
  await settle();
  assert.deepEqual(scripting.scripts.get('letterboxd@letterboxd.com').js, ['sites/letterboxd.js', 'content.js']);
  const kept = scripting.scripts.get('letterboxd@letterboxd.com');
  await bg.message({ type: 'sync-sites' });
  assert.equal(scripting.scripts.get('letterboxd@letterboxd.com'), kept);
});

// ----------------------------------------------------- the settings page

// The settings page over the background, with the browser's grants shared.
async function page({ sync = {}, granted = [], allow = true, firefox = false } = {}) {
  const storage = makeStorage({ sync });
  const grants = makeGrants(granted, { allow });
  const scripting = makeScripting();
  const background = loadBackground({ storage, grants, scripting });
  const options = loadOptions({ storage, background, grants, firefox });
  await settle();
  const row = (name) => options.siteRows().find((r) => r.key === name);
  // A click on a row's tick.
  const tick = async (name, on) => {
    const { box } = row(name);
    box.checked = on;
    await box.dispatch('change');
    await settle();
  };
  // + on a row, the address into its field, then Add.
  const add = async (name, address) => {
    const r = row(name);
    if (r.field.hidden) await r.plus.dispatch('click');
    r.field.value = address;
    await r.plus.dispatch('click');
    await settle();
  };
  return { storage, grants, scripting, background, options, row, tick, add, $: options.$ };
}

test('a new install: Netflix ticked, every other site unticked, each row with its addresses, All on ready', async () => {
  const { options, scripting, $ } = await page();
  const rows = options.siteRows();
  assert.deepEqual(rows.map((r) => r.key), S.NAMES, 'one row per site, in the table\'s order');
  assert.deepEqual(rows.map((r) => r.checked), [true, false, false, false, false, false, false, false, false]);
  for (const r of rows) assert.deepEqual(r.addresses, S.SITES[r.key].addresses, r.key);
  assert.deepEqual(rows[1].addresses, ['www.amazon.com/gp/video', 'www.primevideo.com']);
  for (const r of rows) {
    assert.equal(r.field.hidden, true, 'no field open');
    assert.equal(r.plus.textContent, '+');
  }
  assert.equal($('allSites').disabled, false);
  assert.deepEqual([...scripting.scripts.keys()], []);
});

test('the list keeps the table\'s order whatever is ticked; added addresses sit on their site\'s row', async () => {
  const { options, row } = await page({
    sync: { sites: { hulu: false }, addresses: { primevideo: ['www.amazon.co.uk/gp/video', 'www.amazon.de/gp/video'] } },
    granted: [...patterns('primevideo', 'hulu', 'tubi'), 'https://www.amazon.co.uk/gp/video/*', 'https://www.amazon.de/gp/video/*'],
  });
  const rows = options.siteRows();
  assert.deepEqual(rows.map((r) => r.key), S.NAMES);
  assert.deepEqual(rows.filter((r) => r.checked).map((r) => r.key), ['netflix', 'primevideo', 'tubi']);
  assert.deepEqual(row('primevideo').addresses, ['www.amazon.com/gp/video', 'www.primevideo.com', 'www.amazon.co.uk/gp/video', 'www.amazon.de/gp/video']);
  assert.deepEqual(row('primevideo').added.map((a) => a.denied), [false, false]);
  assert.ok(row('primevideo').added.every((a) => a.x), 'each added address has its cross');
  assert.deepEqual(row('hulu').added, []);
  assert.ok(row('hulu').el.classList.contains('off'));
  assert.ok(!row('tubi').el.classList.contains('off'));
});

test('ticking a streaming service asks for its addresses and registers each; unticking gives them back', async () => {
  const { storage, grants, scripting, tick, $ } = await page();
  await tick('primevideo', true);
  assert.deepEqual(grants.asked, [['https://www.amazon.com/gp/video/*', 'https://www.primevideo.com/*']]);
  assert.equal(storage.areas.sync.sites.primevideo, true);
  assert.deepEqual([...scripting.scripts.keys()].sort(), ['primevideo@www.amazon.com/gp/video', 'primevideo@www.primevideo.com']);
  assert.match($('status').textContent, /Prime Video on\. Reload any Prime Video tab/);
  assert.equal(storage.areas.sync.sites.hulu, undefined, 'a site not allowed here is not written as off');

  await tick('primevideo', false);
  assert.equal(storage.areas.sync.sites.primevideo, false);
  assert.equal(grants.set.size, 0, 'the grants are given back');
  assert.deepEqual([...scripting.scripts.keys()], []);
  assert.match($('status').textContent, /^Prime Video off\./);
});

test('ticking Letterboxd asks for its address, stores the switch and registers; unticking gives the grant back', async () => {
  const { storage, grants, scripting, tick, $ } = await page();
  await tick('letterboxd', true);
  assert.deepEqual(grants.asked, [['https://letterboxd.com/*']]);
  assert.equal(storage.areas.sync.sites.letterboxd, true);
  assert.ok(scripting.scripts.has('letterboxd@letterboxd.com'), 'registered');
  assert.match($('status').textContent, /Letterboxd on\. Reload any Letterboxd tab/);

  await tick('letterboxd', false);
  assert.equal(storage.areas.sync.sites.letterboxd, false);
  assert.ok(!grants.set.has('https://letterboxd.com/*'), 'the grant is given back');
  assert.ok(!scripting.scripts.has('letterboxd@letterboxd.com'));
});

test('Netflix needs no question in Chrome: its tick is only its switch', async () => {
  const { storage, grants, tick, row } = await page();
  await tick('netflix', false);
  assert.equal(grants.asked.length, 0);
  assert.equal(storage.areas.sync.sites.netflix, false);
  assert.ok(row('netflix').el.classList.contains('off'));
  await tick('netflix', true);
  assert.equal(grants.asked.length, 0);
  assert.equal(storage.areas.sync.sites.netflix, true);
});

test('a tick stays ticked when an earlier save stored the site as off (the grant event fires before the save)', async () => {
  // Any click on another box saves the whole list, Letterboxd as false;
  // the browser's onAdded for the page's own request then arrives before
  // the tick is saved, and must not untick it from the stored value.
  const { storage, grants, tick, row } = await page({ sync: { sites: { hulu: false, letterboxd: false } } });
  // A browser's storage write takes an IPC round trip; the grant event
  // beats it. The stand-in writes at once, so hold it back.
  const set = storage.sync.set;
  storage.sync.set = async (obj) => { await settle(10); return set(obj); };
  await tick('letterboxd', true);
  assert.equal(row('letterboxd').checked, true);
  assert.equal(storage.areas.sync.sites.letterboxd, true);
  assert.ok(grants.set.has('https://letterboxd.com/*'));
});

test('the grant event firing the instant the prompt is allowed, before the tick is saved, cannot untick (Firefox)', async () => {
  // Stored off from an earlier untick; the browser fires onAdded in the
  // same instant request() resolves, and its read of the store wins the
  // race with the save; with a slow save the busy guard has also lifted
  // by the time the handler acts.
  const { storage, grants, row } = await page({ sync: { sites: { letterboxd: false } } });
  const set = storage.sync.set;
  storage.sync.set = async (obj) => { await settle(5); return set(obj); };
  const { box } = row('letterboxd');
  box.checked = true;
  await box.dispatch('change');
  await settle(40);
  assert.equal(box.checked, true);
  assert.equal(storage.areas.sync.sites.letterboxd, true);
  assert.ok(grants.set.has('https://letterboxd.com/*'));
});

test('a second change while the prompt is open (Firefox toggles the box back) is dropped; the click wins', async () => {
  const { options, storage, row, $ } = await page();
  options.call('chrome.permissions.request = () => new Promise((r) => { globalThis.__answer = r; })');
  const { box } = row('letterboxd');
  box.checked = true;
  const first = box.dispatch('change'); // waits on the prompt
  await settle();
  box.checked = false;
  await box.dispatch('change'); // Firefox's second event, box toggled back
  assert.equal(box.checked, true, 'put back at once');
  assert.equal(storage.areas.sync.sites, undefined, 'nothing saved by the second run');
  options.call('__answer(true)');
  await first;
  await settle();
  assert.equal(box.checked, true);
  assert.equal(storage.areas.sync.sites.letterboxd, true);
  assert.match($('status').textContent, /Letterboxd on\./);
});

test('a refused grant leaves the site off and says so', async () => {
  const { storage, grants, tick, row, $ } = await page({ allow: false });
  await tick('letterboxd', true);
  assert.equal(row('letterboxd').checked, false);
  assert.equal(grants.set.size, 0);
  assert.equal(storage.areas.sync.sites, undefined, 'nothing written');
  assert.match($('status').textContent, /not allowed/);
});

test('All on: one question for every site not yet allowed, all ticked, saved and registered', async () => {
  const { options, storage, grants, scripting, tick, row, $ } = await page({ sync: { sites: { hulu: false } }, granted: patterns('hulu', 'tubi') });
  assert.equal(row('hulu').checked, false, 'allowed, switched off');
  await $('allSites').dispatch('click');
  await settle();
  assert.equal(grants.asked.length, 1, 'one question');
  assert.deepEqual([...grants.asked[0]].sort(), patterns('primevideo', 'hbomax', 'appletv', 'disneyplus', 'paramountplus', 'letterboxd').sort(), 'only what is not allowed yet');
  assert.ok(options.siteRows().every((r) => r.checked));
  for (const name of S.NAMES) assert.equal(storage.areas.sync.sites[name], true, name);
  assert.equal(scripting.scripts.size, ALL_SITES.length, 'one registration per optional address');
  assert.equal($('allSites').disabled, true, 'nothing left for it');
  assert.match($('status').textContent, /^All sites on\. Reload any streaming tab/);
  // Unticking one brings the button back.
  await tick('tubi', false);
  assert.equal($('allSites').disabled, false);
});

test('All on refused: nothing ticked, nothing saved', async () => {
  const { options, storage, grants, $ } = await page({ allow: false });
  await $('allSites').dispatch('click');
  await settle();
  assert.equal(grants.asked.length, 1);
  assert.deepEqual(options.siteRows().filter((r) => r.checked).map((r) => r.key), ['netflix']);
  assert.equal(storage.areas.sync.sites, undefined);
  assert.equal($('allSites').disabled, false);
  assert.match($('status').textContent, /not allowed/);
});

// ------------------------------------------------------ added addresses

test('+ opens a field in the row in place of the addresses; Escape, an empty Add or another row\'s + closes it', async () => {
  const { row, grants } = await page();
  const prime = row('primevideo');
  await prime.plus.dispatch('click');
  assert.equal(prime.field.hidden, false);
  assert.equal(prime.list.hidden, true);
  assert.equal(prime.plus.textContent, 'Add');
  assert.ok(prime.el.classList.contains('adding'));

  await prime.field.dispatch('keydown', { key: 'Escape' });
  assert.equal(prime.field.hidden, true);
  assert.equal(prime.list.hidden, false);
  assert.equal(prime.plus.textContent, '+');

  await prime.plus.dispatch('click');
  await prime.plus.dispatch('click'); // Add with nothing in the field
  assert.equal(prime.field.hidden, true);

  await prime.plus.dispatch('click');
  prime.field.value = 'www.amazon.co.uk';
  await row('hulu').plus.dispatch('click');
  assert.equal(prime.field.hidden, true, 'one field at a time');
  assert.equal(prime.field.value, '');
  assert.equal(row('hulu').field.hidden, false);
  assert.equal(grants.asked.length, 0, 'none of this asks the browser');
});

test('adding an address: checked, asked for, stored under its site, shown on its row and registered; the cross removes it all', async () => {
  const { storage, grants, scripting, row, add, $ } = await page({ granted: patterns('primevideo') });
  await add('primevideo', 'www.amazon.com/gp/video');
  assert.match($('status').textContent, /already part of Prime Video/);
  assert.equal(grants.asked.length, 0, 'nothing asked for a refused address');
  assert.equal(row('primevideo').field.hidden, false, 'the field stays for a correction');
  await add('primevideo', 'amazon');
  assert.match($('status').textContent, /^Not an address/);

  // A pasted link, by Enter.
  const prime = row('primevideo');
  prime.field.value = 'https://www.Amazon.co.uk/gp/video/?ref=x';
  await prime.field.dispatch('keydown', { key: 'Enter' });
  await settle();
  assert.deepEqual(grants.asked, [['https://www.amazon.co.uk/gp/video/*']]);
  assert.deepEqual(storage.areas.sync.addresses, { primevideo: ['www.amazon.co.uk/gp/video'] });
  assert.deepEqual(Object.keys(storage.areas.sync.sites).sort(), ['netflix', 'primevideo'], 'no switch of its own: only sites this browser allows are written');
  assert.deepEqual(row('primevideo').addresses, ['www.amazon.com/gp/video', 'www.primevideo.com', 'www.amazon.co.uk/gp/video']);
  assert.equal(row('primevideo').field.hidden, true, 'the field is gone again');
  assert.ok(scripting.scripts.has('primevideo@www.amazon.co.uk/gp/video'));
  assert.equal($('status').textContent, 'Added www.amazon.co.uk/gp/video to Prime Video. Reload any tab there.');

  await row('primevideo').added[0].x.dispatch('click');
  await settle();
  assert.deepEqual(storage.areas.sync.addresses, {});
  assert.ok(!grants.set.has('https://www.amazon.co.uk/gp/video/*'));
  for (const p of patterns('primevideo')) assert.ok(grants.set.has(p), 'the site keeps its own');
  assert.ok(!scripting.scripts.has('primevideo@www.amazon.co.uk/gp/video'));
  assert.deepEqual(row('primevideo').addresses, S.SITES.primevideo.addresses);
  assert.equal(row('primevideo').checked, true);
  assert.equal($('status').textContent, 'www.amazon.co.uk/gp/video removed.');
});

test('an address added to a site that is off turns the site on, with one question for both', async () => {
  const { storage, grants, scripting, row, add, $ } = await page();
  await add('hulu', 'www.hulu.jp');
  assert.deepEqual(grants.asked, [['https://www.hulu.jp/*', 'https://www.hulu.com/*']]);
  assert.equal(row('hulu').checked, true);
  assert.equal(storage.areas.sync.sites.hulu, true);
  assert.deepEqual([...scripting.scripts.keys()].sort(), ['hulu@www.hulu.com', 'hulu@www.hulu.jp']);
  assert.equal($('status').textContent, 'Added www.hulu.jp to Hulu. Hulu is now on. Reload any tab there.');
});

test('an added address follows its site\'s tick: off gives its access back with the site\'s, on asks for both again', async () => {
  const { grants, scripting, row, tick } = await page({ sync: { addresses: { hulu: ['www.hulu.jp'] } }, granted: [...patterns('hulu'), 'https://www.hulu.jp/*'] });
  assert.equal(row('hulu').checked, true);
  await tick('hulu', false);
  assert.equal(grants.set.size, 0);
  assert.deepEqual([...scripting.scripts.keys()], []);
  assert.deepEqual(row('hulu').addresses, ['www.hulu.com', 'www.hulu.jp'], 'still listed');
  assert.deepEqual(row('hulu').added.map((a) => a.denied), [false], 'not marked while its site is off');
  await tick('hulu', true);
  assert.deepEqual([...grants.asked.at(-1)].sort(), ['https://www.hulu.com/*', 'https://www.hulu.jp/*']);
  assert.deepEqual([...scripting.scripts.keys()].sort(), ['hulu@www.hulu.com', 'hulu@www.hulu.jp']);
});

test('an address synced from another device, not allowed here, is marked on its row; a click on it asks', async () => {
  const { grants, scripting, row, $ } = await page({ sync: { addresses: { primevideo: ['www.amazon.de/gp/video'] } }, granted: patterns('primevideo') });
  const [de] = row('primevideo').added;
  assert.equal(row('primevideo').checked, true, 'the site itself is on');
  assert.equal(de.denied, true);
  assert.match(de.text.title, /Not allowed in this browser/);
  assert.ok(!scripting.scripts.has('primevideo@www.amazon.de/gp/video'));
  await de.text.dispatch('click');
  await settle();
  assert.deepEqual(grants.asked, [['https://www.amazon.de/gp/video/*']]);
  assert.equal(row('primevideo').added[0].denied, false);
  assert.ok(scripting.scripts.has('primevideo@www.amazon.de/gp/video'));
  assert.equal($('status').textContent, 'www.amazon.de/gp/video allowed. Reload any tab there.');
});

test('Firefox: removing an address wider than a site\'s own keeps the grant, so the site stays allowed', async () => {
  // Firefox grants every host; removing www.amazon.com/* would take
  // www.amazon.com/gp/video/* (Prime Video's own) with it. The stand-in
  // removes exactly what it is given, so the point here is that nothing
  // is removed at all.
  const own = patterns('primevideo');
  const { grants, storage, row, add, $ } = await page({ firefox: true, granted: [...own, 'https://www.netflix.com/*'] });
  await add('primevideo', 'www.amazon.com');
  assert.ok(grants.set.has('https://www.amazon.com/*'));
  await row('primevideo').added[0].x.dispatch('click');
  await settle();
  assert.ok(grants.set.has('https://www.amazon.com/*'), 'kept in Firefox');
  for (const o of own) assert.ok(grants.set.has(o));
  assert.equal(row('primevideo').checked, true, 'Prime Video stays ticked');
  assert.deepEqual(storage.areas.sync.addresses, {});
  assert.match($('status').textContent, /removed\. Firefox keeps the access to www.amazon.com, which Prime Video uses\./);
});

test('Chrome: removing a wider address gives its grant back; the site\'s own grant stays', async () => {
  const { grants, row } = await page({ sync: { addresses: { primevideo: ['www.amazon.com'] } }, granted: ['https://www.amazon.com/*', ...patterns('primevideo')] });
  await row('primevideo').added[0].x.dispatch('click');
  await settle();
  assert.ok(!grants.set.has('https://www.amazon.com/*'));
  for (const p of patterns('primevideo')) assert.ok(grants.set.has(p), p);
  assert.equal(row('primevideo').checked, true);
});

test('a save keeps the stored switch of a site this browser does not grant (the switches sync, the grants do not)', async () => {
  const { storage, tick } = await page({ sync: { sites: { hulu: true, tubi: true } }, granted: patterns('hulu') });
  await tick('hulu', false);
  assert.equal(storage.areas.sync.sites.hulu, false);
  assert.equal(storage.areas.sync.sites.tubi, true, 'not written as off from a browser that has not been asked for it');
  assert.equal(storage.areas.sync.sites.letterboxd, undefined, 'never stored: stays on by default once granted');
});

test('Reset settings drops the addresses and gives back the optional grants: Netflix alone is left on', async () => {
  const { options, grants, storage, scripting, $ } = await page({ sync: { addresses: { primevideo: ['www.amazon.de/gp/video'] }, sites: { letterboxd: true } }, granted: [...ALL_SITES, 'https://www.amazon.de/gp/video/*'] });
  await $('resetSettings').dispatch('click');
  await settle();
  assert.equal(storage.areas.sync.addresses, undefined);
  assert.equal(storage.areas.sync.sites, undefined);
  assert.equal(grants.set.size, 0);
  assert.deepEqual([...scripting.scripts.keys()], []);
  assert.deepEqual(options.siteRows().filter((r) => r.checked).map((r) => r.key), ['netflix']);
  assert.deepEqual(options.siteRows().flatMap((r) => r.added), []);
  assert.equal($('allSites').disabled, false);
});

// ------------------------------------------------- the update from 1.4

// Chrome withdraws the access of a site that was required and is now
// optional; the background notes which of the user's sites that leaves
// off, and the settings page says so once.
async function updated({ sync = {}, granted = [], from = '1.4.3' } = {}) {
  const storage = makeStorage({ sync });
  const grants = makeGrants(granted);
  const scripting = makeScripting();
  const background = loadBackground({ storage, grants, scripting, meta: builtMeta() }); // a database, so the icon's "!" is the sites' alone
  const badge = [];
  background.chrome.action.setBadgeText = async ({ text }) => { badge.push(text); };
  background.listeners.installed[0]({ reason: 'update', previousVersion: from });
  await settle(60);
  const open = async () => {
    const options = loadOptions({ storage, background, grants, version: '1.5.0' });
    await settle(100);
    return options;
  };
  return { storage, grants, scripting, background, badge, open };
}

test('an update from 1.4 in Chrome: the sites that went off are noted, the icon marked, the settings say so once', async () => {
  const { storage, badge, open } = await updated({ sync: { sites: { hulu: false, tubi: true } } });
  assert.deepEqual(storage.areas.local.sitesOff, ['primevideo', 'hbomax', 'appletv', 'disneyplus', 'paramountplus', 'tubi'], 'not Hulu, which the user had off; not Letterboxd, which was never required');
  assert.equal(badge.at(-1), '!');

  const first = await open();
  assert.equal(first.$('status').textContent, 'Updated to version 1.5. Every site but Netflix is now off until ticked: tick yours under Sites, or click All on.');
  assert.equal(storage.areas.local.sitesOff, undefined, 'said once');
  await settle();
  assert.equal(badge.at(-1), '', 'the mark goes with it');
  assert.equal(first.$('allSites').disabled, false);

  const second = await open();
  assert.equal(second.$('status').textContent, '');
});

test('an update where the browser kept the access (Firefox), or from 1.5 on, notes nothing', async () => {
  const kept = await updated({ granted: ALL_SITES });
  assert.equal(kept.storage.areas.local.sitesOff, undefined);
  assert.notEqual(kept.badge.at(-1), '!');
  const page1 = await kept.open();
  assert.equal(page1.$('status').textContent, '');
  assert.deepEqual(page1.siteRows().filter((r) => !r.checked).map((r) => r.key), [], 'every site still ticked');

  const later = await updated({ from: '1.5.0' });
  assert.equal(later.storage.areas.local.sitesOff, undefined);
});

test('sites turned back on before the settings were opened: the note is dropped unsaid', async () => {
  const { storage, grants, open } = await updated();
  assert.equal(storage.areas.local.sitesOff.length, 7);
  for (const p of ALL_SITES) grants.set.add(p); // allowed again elsewhere (Site access on chrome://extensions)
  const options = await open();
  assert.equal(options.$('status').textContent, '');
  assert.equal(storage.areas.local.sitesOff, undefined);
});

test('an update from 1.4: an added address that was switched off is dropped with its access; one that was on stays, without a switch', async () => {
  // Until 1.5.0 an added address had its own tick, stored under the
  // address. Now it follows its site's.
  const uk = 'https://www.amazon.co.uk/gp/video/*';
  const de = 'https://www.amazon.de/gp/video/*';
  const { storage, grants, scripting } = await updated({
    sync: { addresses: { primevideo: ['www.amazon.co.uk/gp/video', 'www.amazon.de/gp/video'] }, sites: { primevideo: true, 'www.amazon.co.uk/gp/video': true, 'www.amazon.de/gp/video': false } },
    granted: [uk, de],
  });
  assert.deepEqual(storage.areas.sync.addresses, { primevideo: ['www.amazon.co.uk/gp/video'] });
  assert.deepEqual(storage.areas.sync.sites, { primevideo: true });
  assert.ok(grants.set.has(uk));
  assert.ok(!grants.set.has(de), 'its access given back');
  assert.deepEqual([...scripting.scripts.keys()], ['primevideo@www.amazon.co.uk/gp/video']);
});

test('the update is told apart by the version it came from: anything older than 1.5, nothing from 1.5 on', async () => {
  for (const from of ['1.4.3', '1.3.0', '1.2.2', '0.9.0']) {
    const { storage } = await updated({ from });
    assert.equal(storage.areas.local.sitesOff?.length, 7, from);
  }
  for (const from of ['1.5.0', '1.5.1', '1.10.0', '2.0.0', '']) {
    const { storage } = await updated({ from });
    assert.equal(storage.areas.local.sitesOff, undefined, String(from));
  }
});
