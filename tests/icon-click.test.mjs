// The toolbar icon clicked on a page (the activeTab permission): the
// background passes that page's address to the settings page, which says
// that a supported site is off, or has another address of a known site
// ready to add on that site's row.
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
import { makeStorage, makeGrants, makeScripting, loadBackground, loadOptions, settle } from './harness.mjs';

const root = new URL('..', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');
const S = vm.runInContext(read('sites-list.js') + '\nIMDBEXT_SITES;', vm.createContext({}), { filename: 'sites-list.js' });
const patterns = (...names) => names.flatMap((n) => S.SITES[n].addresses.map(S.patternOf));

test('the manifest asks for activeTab, in Firefox too; it adds no host', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.ok(manifest.permissions.includes('activeTab'));
  assert.deepEqual(manifest.host_permissions, ['https://datasets.imdbws.com/'], 'the install dialog is unchanged');
  assert.ok(!manifest.permissions.includes('tabs'), 'not the tabs permission, which would show a warning');
  const firefox = JSON.parse(execFileSync(process.execPath, [new URL('store/firefox-manifest.mjs', root).pathname.replace(/^\/([A-Z]:)/, '$1')], { encoding: 'utf8' }));
  assert.ok(firefox.permissions.includes('activeTab'));
});

test('likeSite: a site\'s own name under another ending, read off the table', () => {
  assert.equal(S.likeSite('www.amazon.co.uk'), 'primevideo');
  assert.equal(S.likeSite('amazon.de'), 'primevideo');
  assert.equal(S.likeSite('www.amazon.com'), 'primevideo', 'the rest of a host the site has a part of');
  assert.equal(S.likeSite('www.hulu.jp'), 'hulu');
  assert.equal(S.likeSite('www.netflix.co.jp'), 'netflix');
  assert.equal(S.likeSite('tv.apple.co.uk'), 'appletv');
  assert.equal(S.likeSite('www.apple.com'), null, 'not every Apple page');
  assert.equal(S.likeSite('www.disney.com'), null, 'Disney is not Disney+');
  assert.equal(S.likeSite('music.amazon.com'), null);
  assert.equal(S.likeSite('www.example.com'), null);
  assert.equal(S.likeSite('www.imdb.com'), null);
});

test('suggest: the host, with the site\'s own path when the page is under it', () => {
  assert.equal(S.suggest('primevideo', 'www.amazon.co.uk/gp/video/detail/B0ABC'), 'www.amazon.co.uk/gp/video');
  assert.equal(S.suggest('primevideo', 'www.amazon.co.uk/gp/video'), 'www.amazon.co.uk/gp/video');
  assert.equal(S.suggest('primevideo', 'www.amazon.co.uk/dp/B0ABC'), 'www.amazon.co.uk');
  assert.equal(S.suggest('primevideo', 'www.amazon.co.uk/gp/videos'), 'www.amazon.co.uk', 'a path that only starts alike');
  assert.equal(S.suggest('hulu', 'www.hulu.jp/watch/1'), 'www.hulu.jp');
});

test('siteOf: by a site\'s own address, by an added one, or none', () => {
  const added = { primevideo: ['www.amazon.co.uk/gp/video'] };
  assert.deepEqual(S.siteOf('www.hulu.com/hub/home', {}), { name: 'hulu' });
  assert.deepEqual(S.siteOf('www.amazon.com/gp/video/storefront', {}), { name: 'primevideo' });
  assert.equal(S.siteOf('www.amazon.com/dp/B0ABC', {}), null, 'Amazon outside /gp/video is nobody\'s');
  assert.deepEqual(S.siteOf('www.amazon.co.uk/gp/video/detail/1', added), { name: 'primevideo', address: 'www.amazon.co.uk/gp/video' });
  assert.equal(S.siteOf('www.amazon.co.uk/dp/1', added), null);
  assert.equal(S.siteOf('www.example.com', added), null);
});

// ------------------------------------------------------- the background

test('a click on a website: its host and path are noted for the settings, never its query', async () => {
  const storage = makeStorage({ sync: {} });
  const bg = loadBackground({ storage, grants: makeGrants(), scripting: makeScripting() });
  await settle();
  const before = Date.now();
  bg.listeners.clicked[0]({ id: 7, url: 'https://www.amazon.co.uk/gp/video/detail/B0ABC/ref=atv_hm?session=secret#x' });
  await settle();
  const { fromTab } = storage.areas.session;
  assert.equal(fromTab.address, 'www.amazon.co.uk/gp/video/detail/B0ABC/ref=atv_hm');
  assert.ok(fromTab.at >= before);
  assert.ok(!JSON.stringify(fromTab).includes('secret'));
  assert.equal(storage.areas.session.settingsWindow, 1, 'and the settings open, as before');
});

test('a click on a page that is no website leaves no note, and clears an old one', async () => {
  for (const url of ['chrome://extensions/', 'about:newtab', 'http://example.com/', 'chrome-extension://abc/options.html', undefined]) {
    const storage = makeStorage({ sync: {}, session: { fromTab: { address: 'www.hulu.com', at: Date.now() } } });
    const bg = loadBackground({ storage, grants: makeGrants(), scripting: makeScripting() });
    await settle();
    bg.listeners.clicked[0]({ id: 7, url });
    await settle();
    assert.equal(storage.areas.session.fromTab, undefined, String(url));
    assert.equal(storage.areas.session.settingsWindow, 1, 'the settings still open');
  }
});

// ----------------------------------------------------- the settings page

// The icon clicked on a page, then the settings as they open.
async function clickedOn(url, { sync = {}, local = {}, granted = [], allow = true } = {}) {
  const storage = makeStorage({ sync, local });
  const grants = makeGrants(granted, { allow });
  const scripting = makeScripting();
  const background = loadBackground({ storage, grants, scripting });
  await settle();
  background.listeners.clicked[0]({ id: 7, url });
  await settle();
  const options = loadOptions({ storage, background, grants });
  await settle(60);
  const row = (name) => options.siteRows().find((r) => r.key === name);
  const marked = () => options.siteRows().filter((r) => r.el.classList.contains('here')).map((r) => r.key);
  return { storage, grants, scripting, background, options, row, marked, $: options.$ };
}

test('on another country\'s store: the site\'s row has the address ready, and Add asks the browser', async () => {
  const { storage, grants, scripting, row, marked, $ } = await clickedOn('https://www.amazon.co.uk/gp/video/detail/B0ABC?ref=x');
  const prime = row('primevideo');
  assert.equal(prime.field.hidden, false, 'the field is open');
  assert.equal(prime.field.value, 'www.amazon.co.uk/gp/video');
  assert.equal(prime.plus.textContent, 'Add');
  assert.deepEqual(marked(), ['primevideo']);
  assert.equal($('status').textContent, 'www.amazon.co.uk/gp/video looks like Prime Video: click Add to see ratings there.');
  assert.equal(storage.areas.session.fromTab, undefined, 'the note is taken');
  assert.equal(grants.asked.length, 0, 'nothing asked until the click');

  await prime.plus.dispatch('click');
  await settle();
  assert.deepEqual(grants.asked, [['https://www.amazon.co.uk/gp/video/*', ...patterns('primevideo')]]);
  assert.deepEqual(storage.areas.sync.addresses, { primevideo: ['www.amazon.co.uk/gp/video'] });
  assert.equal(row('primevideo').checked, true);
  assert.ok(scripting.scripts.has('primevideo@www.amazon.co.uk/gp/video'));
  assert.deepEqual(marked(), [], 'the mark goes with the field');
  assert.equal($('status').textContent, 'Added www.amazon.co.uk/gp/video to Prime Video. Prime Video is now on. Reload any tab there.');
});

test('on a page of Amazon outside its video section: the whole site is offered, and Escape drops it', async () => {
  const { row, marked, grants } = await clickedOn('https://www.amazon.com/dp/B0ABC');
  const prime = row('primevideo');
  assert.equal(prime.field.value, 'www.amazon.com');
  await prime.field.dispatch('keydown', { key: 'Escape' });
  assert.equal(prime.field.hidden, true);
  assert.deepEqual(marked(), []);
  assert.equal(grants.asked.length, 0);
});

test('on a supported site that is off: its row is marked and the line says to tick it', async () => {
  const { row, marked, grants, $ } = await clickedOn('https://www.hulu.com/hub/home');
  assert.deepEqual(marked(), ['hulu']);
  assert.equal(row('hulu').field.hidden, true, 'no field: there is nothing to add');
  assert.equal($('status').textContent, 'Hulu is off: tick it to see ratings on www.hulu.com.');
  const { box } = row('hulu');
  box.checked = true;
  await box.dispatch('change');
  await settle();
  assert.deepEqual(grants.asked, [['https://www.hulu.com/*']]);
  assert.deepEqual(marked(), [], 'ticked: the mark goes');
  assert.match($('status').textContent, /^Hulu on\./);
});

test('on a site that is on, on Netflix, or on any other website: the settings just open', async () => {
  for (const [url, granted] of [
    ['https://www.hulu.com/hub/home', patterns('hulu')],
    ['https://www.netflix.com/browse', []],
    ['https://www.example.com/some/page', []],
    ['https://www.imdb.com/title/tt0903747/', []],
  ]) {
    const { options, marked, storage, $ } = await clickedOn(url, { granted });
    assert.deepEqual(marked(), [], url);
    assert.equal($('status').textContent, '', url);
    assert.ok(options.siteRows().every((r) => r.field.hidden), url);
    assert.equal(storage.areas.session.fromTab, undefined, 'the note is taken either way');
  }
});

test('on an added address this browser does not allow: marked, and the line says where to click', async () => {
  const { row, marked, $ } = await clickedOn('https://www.amazon.de/gp/video/storefront', {
    sync: { addresses: { primevideo: ['www.amazon.de/gp/video'] } },
    granted: patterns('primevideo'),
  });
  assert.deepEqual(marked(), ['primevideo']);
  assert.equal(row('primevideo').field.hidden, true);
  assert.equal($('status').textContent, 'www.amazon.de/gp/video is not allowed in this browser: click it on the Prime Video row.');
});

test('on a page outside an address already added: the whole site is offered, and Add puts it in the other\'s place', async () => {
  const { storage, grants, scripting, row, marked, $ } = await clickedOn('https://www.amazon.co.uk/dp/B0ABC', {
    sync: { addresses: { primevideo: ['www.amazon.co.uk/gp/video', 'www.amazon.de/gp/video'] } },
    granted: [...patterns('primevideo'), 'https://www.amazon.co.uk/gp/video/*', 'https://www.amazon.de/gp/video/*'],
  });
  const prime = row('primevideo');
  assert.deepEqual(marked(), ['primevideo']);
  assert.equal(prime.field.value, 'www.amazon.co.uk');
  assert.equal($('status').textContent, 'www.amazon.co.uk looks like Prime Video: click Add to see ratings there.');
  assert.ok(scripting.scripts.has('primevideo@www.amazon.co.uk/gp/video'));

  await prime.plus.dispatch('click');
  await settle();
  assert.deepEqual(grants.asked, [['https://www.amazon.co.uk/*']]);
  assert.deepEqual(storage.areas.sync.addresses, { primevideo: ['www.amazon.de/gp/video', 'www.amazon.co.uk'] });
  assert.deepEqual(row('primevideo').added.map((a) => a.address), ['www.amazon.de/gp/video', 'www.amazon.co.uk']);
  assert.ok(scripting.scripts.has('primevideo@www.amazon.co.uk'));
  assert.ok(!scripting.scripts.has('primevideo@www.amazon.co.uk/gp/video'), 'the narrower registration goes');
  assert.ok(scripting.scripts.has('primevideo@www.amazon.de/gp/video'), 'another country\'s stays');
  assert.ok(grants.set.has('https://www.amazon.co.uk/gp/video/*'), 'no access is given back');
  assert.equal($('status').textContent, 'Added www.amazon.co.uk to Prime Video, in place of www.amazon.co.uk/gp/video. Reload any tab there.');
});

test('on a page inside an address already added and on: nothing is offered', async () => {
  const { options, marked, $ } = await clickedOn('https://www.amazon.co.uk/gp/video/detail/B0ABC', {
    sync: { addresses: { primevideo: ['www.amazon.co.uk/gp/video'] } },
    granted: [...patterns('primevideo'), 'https://www.amazon.co.uk/gp/video/*'],
  });
  assert.deepEqual(marked(), []);
  assert.ok(options.siteRows().every((r) => r.field.hidden));
  assert.equal($('status').textContent, '');
});

test('the settings window was already open: the click reaches it all the same', async () => {
  const storage = makeStorage({ sync: {} });
  const grants = makeGrants();
  const background = loadBackground({ storage, grants, scripting: makeScripting() });
  const options = loadOptions({ storage, background, grants });
  await settle(60);
  const row = (name) => options.siteRows().find((r) => r.key === name);
  assert.equal(row('hulu').field.hidden, true);
  background.listeners.clicked[0]({ id: 7, url: 'https://www.hulu.jp/watch/123' });
  await settle(60);
  assert.equal(row('hulu').field.hidden, false);
  assert.equal(row('hulu').field.value, 'www.hulu.jp');
  assert.ok(row('hulu').el.classList.contains('here'));
  // A second click, on another site: the first offer gives way.
  background.listeners.clicked[0]({ id: 8, url: 'https://tubitv.com/home' });
  await settle(60);
  assert.equal(row('hulu').field.hidden, true);
  assert.ok(!row('hulu').el.classList.contains('here'));
  assert.ok(row('tubi').el.classList.contains('here'));
  assert.equal(options.$('status').textContent, 'Tubi is off: tick it to see ratings on tubitv.com.', 'its own earlier line gives way');
});

test('a note left over from long ago is ignored', async () => {
  const storage = makeStorage({ sync: {}, session: { fromTab: { address: 'www.hulu.com/hub/home', at: Date.now() - 5 * 60 * 1000 } } });
  const grants = makeGrants();
  const background = loadBackground({ storage, grants, scripting: makeScripting() });
  const options = loadOptions({ storage, background, grants });
  await settle(60);
  assert.equal(options.$('status').textContent, '');
  assert.ok(options.siteRows().every((r) => !r.el.classList.contains('here')));
  assert.equal(storage.areas.session.fromTab, undefined);
});

test('the line the update left is not overwritten; the row is still marked', async () => {
  const { marked, $ } = await clickedOn('https://www.hulu.com/hub/home', { local: { sitesOff: ['hulu', 'tubi'] } });
  assert.match($('status').textContent, /^Updated to version 1\.5\./);
  assert.deepEqual(marked(), ['hulu']);
});

test('an offer dropped with Escape, or by clearing the field, takes its line with it', async () => {
  for (const drop of ['escape', 'blur']) {
    const { row, marked, $ } = await clickedOn('https://www.amazon.co.uk/gp/video/storefront');
    const prime = row('primevideo');
    assert.match($('status').textContent, /looks like Prime Video/);
    if (drop === 'escape') await prime.field.dispatch('keydown', { key: 'Escape' });
    else {
      prime.field.value = '';
      await prime.field.dispatch('blur');
    }
    assert.equal(prime.field.hidden, true, drop);
    assert.deepEqual(marked(), [], drop);
    assert.equal($('status').textContent, '', drop);
  }
});

test('a line said since the offer is left alone when the offer goes', async () => {
  const { row, $ } = await clickedOn('https://www.hulu.com/hub/home');
  assert.match($('status').textContent, /^Hulu is off/);
  const tubi = row('tubi').box;
  tubi.checked = true;
  await tubi.dispatch('change');
  await settle();
  assert.match($('status').textContent, /^Tubi on\./);
  const hulu = row('hulu').box;
  hulu.checked = true;
  await hulu.dispatch('change');
  await settle();
  assert.match($('status').textContent, /^Hulu on\./);
});

test('two clicks in a row on the icon open one settings window, not two', async () => {
  const storage = makeStorage({ sync: {} });
  const bg = loadBackground({ storage, grants: makeGrants(), scripting: makeScripting() });
  await settle();
  let made = 0;
  const open = new Set();
  bg.chrome.windows.create = async () => {
    await new Promise((r) => setTimeout(r, 20)); // a window takes a moment
    open.add(++made);
    return { id: made };
  };
  bg.chrome.windows.update = async (id) => {
    if (!open.has(id)) throw new Error('No window with id: ' + id);
  };
  bg.listeners.clicked[0]({ id: 7, url: 'https://www.netflix.com/browse' });
  bg.listeners.clicked[0]({ id: 7, url: 'https://www.netflix.com/browse' });
  await settle(120);
  assert.equal(made, 1);
  // Closed, then clicked again: a new one.
  open.clear();
  bg.listeners.clicked[0]({ id: 7, url: 'https://www.netflix.com/browse' });
  await settle(120);
  assert.equal(made, 2);
});

test('a wider address typed on a site that is off: the one it replaces is not asked for', async () => {
  const { storage, grants, row, $ } = await clickedOn('https://www.example.com/', {
    sync: { addresses: { primevideo: ['www.amazon.de/gp/video', 'www.amazon.co.uk/gp/video'] } },
  });
  const prime = row('primevideo');
  await prime.plus.dispatch('click'); // the + opens the field
  row('primevideo').field.value = 'www.amazon.de';
  await row('primevideo').plus.dispatch('click'); // Add
  await settle();
  assert.deepEqual(grants.asked, [['https://www.amazon.de/*', ...patterns('primevideo'), 'https://www.amazon.co.uk/gp/video/*']]);
  assert.deepEqual(storage.areas.sync.addresses, { primevideo: ['www.amazon.co.uk/gp/video', 'www.amazon.de'] });
  assert.equal($('status').textContent, 'Added www.amazon.de to Prime Video, in place of www.amazon.de/gp/video. Prime Video is now on. Reload any tab there.');
});
