// The sites table (sites-list.js, 1.3.0; every site but Netflix optional
// since 2.0.0): that the manifest agrees with it, the address checks, the
// background's registrations for optional sites and added addresses, the
// settings page's Sites list with its All on, and what an update from
// 1.x is told.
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

test('the manifest agrees with the table: required sites as content scripts, optional ones as optional hosts', () => {
  for (const name of S.REQUIRED) {
    const cs = manifest.content_scripts.find((c) => c.js.includes(S.adapterFile(name)));
    assert.ok(cs, name + ' has a content script');
    assert.deepEqual([...cs.matches].sort(), S.SITES[name].addresses.map(S.patternOf).sort(), name + "'s patterns");
    assert.deepEqual(cs.js, ['sites-list.js', S.adapterFile(name), 'content.js'], 'the table first: content.js asks it which pages are the site\'s own');
    assert.deepEqual(cs.js, S.scriptFiles(name));
  }
  assert.equal(manifest.content_scripts.length, S.REQUIRED.length, 'no content script outside the table');
  for (const name of S.OPTIONAL) {
    for (const a of S.SITES[name].addresses) assert.ok(manifest.optional_host_permissions.includes(S.patternOf(a)), name + ': ' + a);
  }
  assert.ok(manifest.optional_host_permissions.includes(S.ANY_SITE), 'the catch-all for added addresses');
  assert.ok(manifest.permissions.includes('scripting'), 'scripting, for the registrations');
  for (const name of S.NAMES) assert.ok(existsSync(new URL(S.adapterFile(name), root)), S.adapterFile(name));
  assert.ok(S.SITES.letterboxd.optional, 'Letterboxd is optional');
});

// What Chrome's install dialog is made from: the required hosts and the
// content scripts' hosts. 2.0.0 leaves two, which Chrome names in one
// sentence; four or more become a scrolling list.
test('the install asks for Netflix and the IMDb files, nothing else', () => {
  assert.deepEqual(S.REQUIRED, ['netflix']);
  assert.deepEqual(manifest.host_permissions, ['https://datasets.imdbws.com/']);
  assert.deepEqual(manifest.content_scripts.flatMap((c) => c.matches), ['https://www.netflix.com/*']);
  assert.deepEqual(manifest.optional_host_permissions, [...S.OPTIONAL.flatMap((n) => S.SITES[n].addresses.map(S.patternOf)), S.ANY_SITE], 'the optional sites in the table\'s order, then the catch-all');
  assert.ok(!read('manifest.json').includes('omdbapi'), 'OMDb answers any origin; no permission for it');
  assert.equal(S.OPTIONAL.length, 8);
});

test('the Firefox manifest lists the optional hosts as host permissions and loads sites-list.js', () => {
  const out = JSON.parse(execFileSync(process.execPath, [new URL('store/firefox-manifest.mjs', root).pathname.replace(/^\/([A-Z]:)/, '$1')], { encoding: 'utf8' }));
  for (const p of manifest.optional_host_permissions) assert.ok(out.host_permissions.includes(p), p);
  assert.equal(out.optional_host_permissions, undefined);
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
  assert.match(S.addProblem('primevideo', 'www.amazon.co.uk', added), /overlaps www.amazon.co.uk\/gp\/video/);
  assert.match(S.addProblem('hulu', 'www.amazon.co.uk/gp/video/x', added), /overlaps/, 'under another site too');
  assert.equal(S.addProblem('primevideo', 'www.amazon.de/gp/video', added), null);
  assert.equal(S.guessSite('www.amazon.de/gp/video'), 'primevideo');
  assert.equal(S.guessSite('www.hulu.jp'), 'hulu');
  assert.equal(S.guessSite('tv.apple.com'), 'appletv');
  assert.equal(S.guessSite('example.org'), null);
});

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
  assert.deepEqual(uk.js, ['sites-list.js', 'sites/primevideo.js', 'content.js']);
  assert.equal(uk.excludeMatches, undefined);
  assert.deepEqual(scripting.scripts.get('letterboxd@letterboxd.com').js, ['sites-list.js', 'sites/letterboxd.js', 'content.js']);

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
  const grants = makeGrants(['https://www.hbomax.com/*', 'https://play.hbomax.com/*', 'https://www.primevideo.com/*']);
  const scripting = makeScripting();
  loadBackground({ storage, grants, scripting });
  await settle();
  assert.deepEqual([...scripting.scripts.keys()].sort(), ['hbomax@play.hbomax.com', 'hbomax@www.hbomax.com', 'primevideo@www.primevideo.com'], 'Netflix is the manifest\'s; www.amazon.com/gp/video is not granted');
});

test('a registration left by an older version is replaced when its files are no longer the wanted ones', async () => {
  // Registrations outlive an update: 1.3 registered Letterboxd without
  // sites-list.js, which content.js now needs ahead of the adapter.
  const storage = makeStorage({ sync: {} });
  const grants = makeGrants(['https://letterboxd.com/*']);
  const scripting = makeScripting();
  scripting.scripts.set('letterboxd@letterboxd.com', { id: 'letterboxd@letterboxd.com', matches: ['https://letterboxd.com/*'], js: ['sites/letterboxd.js', 'content.js'], css: ['badge.css'], runAt: 'document_idle' });
  const bg = loadBackground({ storage, grants, scripting });
  await settle();
  assert.deepEqual(scripting.scripts.get('letterboxd@letterboxd.com').js, ['sites-list.js', 'sites/letterboxd.js', 'content.js']);
  const kept = scripting.scripts.get('letterboxd@letterboxd.com');
  await bg.message({ type: 'sync-sites' });
  assert.equal(scripting.scripts.get('letterboxd@letterboxd.com'), kept, 'left alone once it is what is wanted');
});

// The settings page over the background, with the browser's grants shared.
async function page({ sync = {}, granted = [], allow = true, firefox = false } = {}) {
  const storage = makeStorage({ sync });
  const grants = makeGrants(granted, { allow });
  const scripting = makeScripting();
  const background = loadBackground({ storage, grants, scripting });
  const options = loadOptions({ storage, background, grants, firefox });
  await settle();
  return { storage, grants, scripting, background, options };
}

// Every optional site's own patterns, as a browser that allows them all.
const ALL_SITES = S.OPTIONAL.flatMap((n) => S.SITES[n].addresses.map(S.patternOf));
const patterns = (...names) => names.flatMap((n) => S.SITES[n].addresses.map(S.patternOf));

test('a new install: Netflix ticked, every other site unticked, All on ready', async () => {
  const { options, scripting } = await page();
  const rows = options.siteRows();
  assert.deepEqual(rows.map((r) => r.key), ['netflix', 'primevideo', 'hulu', 'hbomax', 'appletv', 'disneyplus', 'paramountplus', 'tubi', 'letterboxd']);
  assert.deepEqual(rows.map((r) => r.checked), [true, false, false, false, false, false, false, false, false]);
  assert.ok(rows.every((r) => r.hint === ''), 'no site carries a note');
  assert.equal(options.$('allSites').disabled, false);
  assert.deepEqual([...scripting.scripts.keys()], []);
});

test('the Sites list: ticked rows first in the table order, an address row under its site', async () => {
  const { options } = await page({
    sync: { sites: { hulu: false }, addresses: { primevideo: ['www.amazon.co.uk/gp/video'] } },
    granted: [...patterns('primevideo', 'hulu', 'tubi'), 'https://www.amazon.co.uk/gp/video/*'],
  });
  const rows = options.siteRows();
  assert.deepEqual(rows.map((r) => r.key), ['netflix', 'primevideo', 'tubi', 'www.amazon.co.uk/gp/video', 'hulu', 'hbomax', 'appletv', 'disneyplus', 'paramountplus', 'letterboxd']);
  assert.deepEqual(rows.map((r) => r.checked), [true, true, true, true, false, false, false, false, false, false]);
  assert.equal(rows.find((r) => r.key === 'letterboxd').hint, '');
  assert.equal(rows.find((r) => r.key === 'www.amazon.co.uk/gp/video').hint, '(Prime Video)');
});

test('ticking a streaming service asks for its addresses and registers each; unticking gives them back', async () => {
  const { options, storage, grants, scripting } = await page();
  const input = options.siteRows().find((r) => r.key === 'primevideo').label.querySelector('input');
  input.checked = true;
  await input.dispatch('change');
  await settle();
  assert.deepEqual(grants.asked, [['https://www.amazon.com/gp/video/*', 'https://www.primevideo.com/*']]);
  assert.equal(storage.areas.sync.sites.primevideo, true);
  assert.deepEqual([...scripting.scripts.keys()].sort(), ['primevideo@www.amazon.com/gp/video', 'primevideo@www.primevideo.com']);
  assert.match(options.$('status').textContent, /Prime Video on\. Reload any Prime Video tab/);
  assert.equal(storage.areas.sync.sites.hulu, undefined, 'a site not allowed here is not written as off');

  input.checked = false;
  await input.dispatch('change');
  await settle();
  assert.equal(storage.areas.sync.sites.primevideo, false);
  assert.equal(grants.set.size, 0, 'the grants are given back');
  assert.deepEqual([...scripting.scripts.keys()], []);
});

test('All on: one question for every site not yet allowed, all ticked, saved and registered', async () => {
  const { options, storage, grants, scripting } = await page({ sync: { sites: { hulu: false } }, granted: patterns('hulu', 'tubi') });
  const $ = options.$;
  assert.equal(options.siteRows().find((r) => r.key === 'hulu').checked, false, 'allowed, switched off');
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
  const tubi = options.siteRows().find((r) => r.key === 'tubi').label.querySelector('input');
  tubi.checked = false;
  await tubi.dispatch('change');
  await settle();
  assert.equal($('allSites').disabled, false);
});

test('All on refused: nothing ticked, nothing saved', async () => {
  const { options, storage, grants } = await page({ allow: false });
  await options.$('allSites').dispatch('click');
  await settle();
  assert.equal(grants.asked.length, 1);
  assert.deepEqual(options.siteRows().filter((r) => r.checked).map((r) => r.key), ['netflix']);
  assert.equal(storage.areas.sync.sites, undefined);
  assert.equal(options.$('allSites').disabled, false);
  assert.match(options.$('status').textContent, /not allowed/);
});

test('ticking Letterboxd asks for its address, stores the switch and registers; unticking gives the grant back', async () => {
  const { options, storage, grants, scripting } = await page();
  const row = options.siteRows().find((r) => r.key === 'letterboxd');
  row.label.querySelector('input').checked = true;
  await row.label.querySelector('input').dispatch('change');
  await settle();
  assert.deepEqual(grants.asked, [['https://letterboxd.com/*']]);
  assert.equal(storage.areas.sync.sites.letterboxd, true);
  assert.ok(scripting.scripts.has('letterboxd@letterboxd.com'), 'registered');
  assert.match(options.$('status').textContent, /Letterboxd on\. Reload any Letterboxd tab/);

  row.label.querySelector('input').checked = false;
  await row.label.querySelector('input').dispatch('change');
  await settle();
  assert.equal(storage.areas.sync.sites.letterboxd, false);
  assert.ok(!grants.set.has('https://letterboxd.com/*'), 'the grant is given back');
  assert.ok(!scripting.scripts.has('letterboxd@letterboxd.com'));
});

test('a tick stays ticked when an earlier save stored the site as off (the grant event fires before the save)', async () => {
  // Any click on another box saves the whole list, Letterboxd as false;
  // the browser's onAdded for the page's own request then arrives before
  // the tick is saved, and must not untick it from the stored value.
  const { options, storage, grants } = await page({ sync: { sites: { hulu: false, letterboxd: false } } });
  // A browser's storage write takes an IPC round trip; the grant event
  // beats it. The stand-in writes at once, so hold it back.
  const set = storage.sync.set;
  storage.sync.set = async (obj) => { await settle(10); return set(obj); };
  const row = options.siteRows().find((r) => r.key === 'letterboxd');
  row.label.querySelector('input').checked = true;
  await row.label.querySelector('input').dispatch('change');
  await settle();
  assert.equal(row.label.querySelector('input').checked, true);
  assert.equal(storage.areas.sync.sites.letterboxd, true);
  assert.ok(grants.set.has('https://letterboxd.com/*'));
});

test('the grant event firing the instant the prompt is allowed, before the tick is saved, cannot untick (Firefox)', async () => {
  // Stored off from an earlier untick; the browser fires onAdded in the
  // same instant request() resolves, and its read of the store wins the
  // race with the save; with a slow save the busy guard has also lifted
  // by the time the handler acts.
  const { options, storage, grants } = await page({ sync: { sites: { letterboxd: false } } });
  const set = storage.sync.set;
  storage.sync.set = async (obj) => { await settle(5); return set(obj); };
  const input = options.siteRows().find((r) => r.key === 'letterboxd').label.querySelector('input');
  input.checked = true;
  await input.dispatch('change');
  await settle(40);
  assert.equal(input.checked, true);
  assert.equal(storage.areas.sync.sites.letterboxd, true);
  assert.ok(grants.set.has('https://letterboxd.com/*'));
});

test('a second change while the prompt is open (Firefox toggles the box back) is dropped; the click wins', async () => {
  const { options, storage } = await page();
  options.call('chrome.permissions.request = () => new Promise((r) => { globalThis.__answer = r; })');
  const input = options.siteRows().find((r) => r.key === 'letterboxd').label.querySelector('input');
  input.checked = true;
  const first = input.dispatch('change'); // waits on the prompt
  await settle();
  input.checked = false;
  await input.dispatch('change'); // Firefox's second event, box toggled back
  assert.equal(input.checked, true, 'put back at once');
  assert.equal(storage.areas.sync.sites, undefined, 'nothing saved by the second run');
  options.call('__answer(true)');
  await first;
  await settle();
  assert.equal(input.checked, true);
  assert.equal(storage.areas.sync.sites.letterboxd, true);
  assert.match(options.$('status').textContent, /Letterboxd on\./);
});

test('a refused grant leaves the site off and says so', async () => {
  const { options, storage, grants } = await page({ allow: false });
  const row = options.siteRows().find((r) => r.key === 'letterboxd');
  row.label.querySelector('input').checked = true;
  await row.label.querySelector('input').dispatch('change');
  await settle();
  assert.equal(row.label.querySelector('input').checked, false);
  assert.equal(grants.set.size, 0);
  assert.equal(storage.areas.sync.sites, undefined, 'nothing written');
  assert.match(options.$('status').textContent, /not allowed/);
});

test('adding an address: checked, asked for, stored under its site with its own switch, registered; the cross removes it all', async () => {
  const { options, storage, grants, scripting } = await page();
  const $ = options.$;
  $('siteAddress').value = 'https://www.Amazon.co.uk/gp/video/storefront?x=1';
  await $('siteAddress').dispatch('input');
  assert.equal($('siteAdapter').value, 'primevideo', 'guessed from the host');
  $('siteAddress').value = 'www.amazon.com/gp/video';
  await $('siteAddBtn').dispatch('click');
  assert.match($('status').textContent, /already part of Prime Video/);
  assert.equal(grants.asked.length, 0, 'nothing asked for a refused address');

  $('siteAddress').value = 'https://www.amazon.co.uk/gp/video/';
  await $('siteAddBtn').dispatch('click');
  await settle();
  assert.deepEqual(grants.asked, [['https://www.amazon.co.uk/gp/video/*']]);
  assert.deepEqual(storage.areas.sync.addresses, { primevideo: ['www.amazon.co.uk/gp/video'] });
  assert.equal(storage.areas.sync.sites['www.amazon.co.uk/gp/video'], true);
  assert.equal($('siteAddress').value, '', 'the box is blank again');
  const row = options.siteRows().find((r) => r.key === 'www.amazon.co.uk/gp/video');
  assert.ok(row && row.checked);
  assert.equal(row.hint, '(Prime Video)');
  assert.ok(scripting.scripts.has('primevideo@www.amazon.co.uk/gp/video'));
  assert.match($('status').textContent, /Added www.amazon.co.uk\/gp\/video under Prime Video/);

  // Its own tick keeps the grant.
  row.label.querySelector('input').checked = false;
  await row.label.querySelector('input').dispatch('change');
  await settle();
  assert.equal(storage.areas.sync.sites['www.amazon.co.uk/gp/video'], false);
  assert.ok(grants.set.has('https://www.amazon.co.uk/gp/video/*'));

  await row.label.querySelector('a').dispatch('click');
  await settle();
  assert.deepEqual(storage.areas.sync.addresses, {});
  assert.equal(storage.areas.sync.sites['www.amazon.co.uk/gp/video'], undefined);
  assert.ok(!grants.set.has('https://www.amazon.co.uk/gp/video/*'));
  assert.ok(!scripting.scripts.has('primevideo@www.amazon.co.uk/gp/video'));
  assert.ok(!options.siteRows().some((r) => r.key === 'www.amazon.co.uk/gp/video'));
});

test('Firefox: removing an address wider than a site\'s own keeps the grant, so the site stays allowed', async () => {
  // Firefox grants every host; removing www.amazon.com/* would take
  // www.amazon.com/gp/video/* (Prime Video's own) with it. The stand-in
  // removes exactly what it is given, so the point here is that nothing
  // is removed at all.
  const own = ['https://www.amazon.com/gp/video/*', 'https://www.primevideo.com/*'];
  const { options, grants, storage } = await page({ firefox: true, granted: [...own, 'https://www.netflix.com/*'] });
  const $ = options.$;
  $('siteAddress').value = 'www.amazon.com';
  $('siteAdapter').value = 'primevideo';
  await $('siteAddBtn').dispatch('click');
  await settle();
  assert.ok(grants.set.has('https://www.amazon.com/*'));
  const row = options.siteRows().find((r) => r.key === 'www.amazon.com');
  await row.label.querySelector('a').dispatch('click');
  await settle();
  assert.ok(grants.set.has('https://www.amazon.com/*'), 'kept in Firefox');
  for (const o of own) assert.ok(grants.set.has(o));
  assert.equal(options.siteRows().find((r) => r.key === 'primevideo').checked, true, 'Prime Video stays ticked');
  assert.deepEqual(storage.areas.sync.addresses, {});
  assert.match($('status').textContent, /removed\. Firefox keeps the access to www.amazon.com, which Prime Video uses\./);
});

test('Chrome: removing a wider address gives its grant back; the site\'s own grant stays', async () => {
  const { options, grants } = await page({ sync: { addresses: { primevideo: ['www.amazon.com'] } }, granted: ['https://www.amazon.com/*', ...patterns('primevideo')] });
  const row = options.siteRows().find((r) => r.key === 'www.amazon.com');
  await row.label.querySelector('a').dispatch('click');
  await settle();
  assert.ok(!grants.set.has('https://www.amazon.com/*'));
  for (const p of patterns('primevideo')) assert.ok(grants.set.has(p), p);
  assert.equal(options.siteRows().find((r) => r.key === 'primevideo').checked, true);
});

test('an address synced from another device shows unticked as not allowed here; ticking asks', async () => {
  const { options, grants, storage } = await page({ sync: { addresses: { primevideo: ['www.amazon.de/gp/video'] }, sites: { 'www.amazon.de/gp/video': true } } });
  const row = options.siteRows().find((r) => r.key === 'www.amazon.de/gp/video');
  assert.equal(row.checked, false);
  assert.equal(row.hint, '(Prime Video, not allowed here)');
  row.label.querySelector('input').checked = true;
  await row.label.querySelector('input').dispatch('change');
  await settle();
  assert.deepEqual(grants.asked, [['https://www.amazon.de/gp/video/*']]);
  assert.equal(options.siteRows().find((r) => r.key === 'www.amazon.de/gp/video').hint, '(Prime Video)');
  assert.equal(storage.areas.sync.sites['www.amazon.de/gp/video'], true);
});

test('a save keeps the stored switch of a row this browser does not grant (the switches sync, the grants do not)', async () => {
  const { options, storage } = await page({ sync: { addresses: { primevideo: ['www.amazon.de/gp/video'] }, sites: { 'www.amazon.de/gp/video': true, hulu: true, tubi: true } }, granted: patterns('hulu') });
  const hulu = options.siteRows().find((r) => r.key === 'hulu').label.querySelector('input');
  hulu.checked = false;
  await hulu.dispatch('change');
  await settle();
  assert.equal(storage.areas.sync.sites.hulu, false);
  assert.equal(storage.areas.sync.sites['www.amazon.de/gp/video'], true, 'not written as off from a browser that cannot grant it');
  assert.equal(storage.areas.sync.sites.tubi, true, 'nor a site whose access this browser has not been asked for');
  assert.equal(storage.areas.sync.sites.letterboxd, undefined, 'never stored: stays on by default once granted');
});

test('Reset settings drops the addresses and gives back the optional grants: Netflix alone is left on', async () => {
  const { options, grants, storage, scripting } = await page({ sync: { addresses: { primevideo: ['www.amazon.de/gp/video'] }, sites: { letterboxd: true } }, granted: [...ALL_SITES, 'https://www.amazon.de/gp/video/*'] });
  await options.$('resetSettings').dispatch('click');
  await settle();
  assert.equal(storage.areas.sync.addresses, undefined);
  assert.equal(storage.areas.sync.sites, undefined);
  assert.equal(grants.set.size, 0);
  assert.deepEqual([...scripting.scripts.keys()], []);
  assert.deepEqual(options.siteRows().filter((r) => r.checked).map((r) => r.key), ['netflix']);
  assert.deepEqual(options.siteRows().map((r) => r.key).slice(-1), ['letterboxd']);
  assert.equal(options.$('allSites').disabled, false);
});

// ------------------------------------------------- the update from 1.x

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
    const options = loadOptions({ storage, background, grants, version: '2.0.0' });
    await settle(100);
    return options;
  };
  return { storage, grants, background, badge, open };
}

test('an update from 1.x in Chrome: the sites that went off are noted, the icon marked, the settings say so once', async () => {
  const { storage, badge, open } = await updated({ sync: { sites: { hulu: false, tubi: true } } });
  assert.deepEqual(storage.areas.local.sitesOff, ['primevideo', 'hbomax', 'appletv', 'disneyplus', 'paramountplus', 'tubi'], 'not Hulu, which the user had off; not Letterboxd, which was never required');
  assert.equal(badge.at(-1), '!');

  const first = await open();
  assert.equal(first.$('status').textContent, 'Updated to version 2. Every site but Netflix is now off until ticked: tick yours under Sites, or click All on.');
  assert.equal(storage.areas.local.sitesOff, undefined, 'said once');
  await settle();
  assert.equal(badge.at(-1), '', 'the mark goes with it');
  assert.equal(first.$('allSites').disabled, false);

  const second = await open();
  assert.equal(second.$('status').textContent, '');
});

test('an update where the browser kept the access (Firefox), or from 2.x, notes nothing', async () => {
  const kept = await updated({ granted: ALL_SITES });
  assert.equal(kept.storage.areas.local.sitesOff, undefined);
  assert.notEqual(kept.badge.at(-1), '!');
  const page1 = await kept.open();
  assert.equal(page1.$('status').textContent, '');
  assert.deepEqual(page1.siteRows().filter((r) => !r.checked).map((r) => r.key), [], 'every site still ticked');

  const later = await updated({ from: '2.0.0' });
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
