// How often the list of titles in other languages is read again (sync
// akasDays, Advanced: the Full rebuild's choices, monthly by default, or
// off: only the Refresh titles button) and that button's fresh read. The automatic side
// rides on the rebuilds, so the one Refresh automatically switch still
// stops it along with every other download.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeStorage, loadBackground, builtMeta, settle, DB } from './harness.mjs';

const DAY = 24 * 60 * 60 * 1000;
const kept = (daysOld) => builtMeta({ akasAt: Date.now() - daysOld * DAY, akasSize: 40 * 1048576, akasFormat: DB.AKAS_FORMAT, langs: ['pl'] });

test('a kept list is stale after the chosen interval, never with 0', () => {
  const m = kept(40);
  assert.equal(DB.akasStale(m), true); // the default, a month
  assert.equal(DB.akasStale(m, 30), true);
  assert.equal(DB.akasStale(m, 61), false);
  assert.equal(DB.akasStale(m, 0), false);
  assert.equal(DB.akasStale(kept(100), 91), true);
  assert.equal(DB.akasStale(builtMeta(), 30), false); // no list kept: not stale
});

test('a list within a tenth of its interval is due: monthly rides the fourth weekly rebuild', () => {
  assert.equal(DB.akasStale(kept(21.5), 30), false); // the third weekly rebuild
  assert.equal(DB.akasStale(kept(28.5), 30), true); // the fourth
  assert.equal(DB.akasStale(kept(6), 7), false);
  assert.equal(DB.akasStale(kept(7), 7), true); // weekly: with every weekly rebuild
  assert.equal(DB.akasStale(kept(80), 91), false);
  assert.equal(DB.akasStale(kept(87), 91), true); // the twelfth
});

function background(sync, meta) {
  const storage = makeStorage({ sync: { otherLanguages: true, titleLangs: ['pl'], ...sync } });
  return loadBackground({ storage, meta });
}

test('the interval in force: the choice, else a month', async () => {
  const intervals = async (sync) => background(sync, kept(1)).call('refreshIntervals')();
  assert.equal((await intervals({})).akasDays, 30);
  assert.equal((await intervals({ akasDays: 7 })).akasDays, 7);
  assert.equal((await intervals({ akasDays: 91 })).akasDays, 91); // the default through 1.4.1, when chosen, stays
  assert.equal((await intervals({ akasDays: 0 })).akasDays, 0);
  assert.equal((await intervals({ akasDays: 182 })).akasDays, 30); // no longer offered: unset
  assert.equal((await intervals({ akasDays: 365 })).akasDays, 30);
  assert.equal((await intervals({ akasDays: 45 })).akasDays, 30);
});

test('the Advanced list offers the Full rebuild\'s choices, monthly first shown', () => {
  const html = readFileSync(new URL('../options.html', import.meta.url), 'utf8');
  const list = (id) => html.split('<select id="' + id + '">')[1].split('</select>')[0];
  const values = (id) => [...list(id).matchAll(/value="(\d+)"/g)].map((m) => Number(m[1]));
  const bg = background({}, kept(1));
  assert.deepEqual(values('akasDays'), [...bg.call('AKAS_DAYS_CHOICES')]);
  assert.deepEqual(values('akasDays'), values('fullDays'));
  assert.match(list('akasDays'), /<option value="30" selected>monthly<\/option>/);
  assert.match(list('akasDays'), /<option value="0">off \(use Refresh titles\)<\/option>/);
  assert.match(list('fullDays'), /<option value="0">off \(use Update now\)<\/option>/);
});

test('a rebuild includes a fresh list only once the chosen interval has passed', async () => {
  const plan = async (sync) => {
    const bg = background(sync, kept(40));
    return bg.call('refreshPlan')(bg.db.meta);
  };
  assert.equal((await plan({})).akas, true);
  assert.equal((await plan({ akasDays: 91 })).akas, false);
  assert.equal((await plan({ akasDays: 0 })).akas, false);
});

test('Refresh titles asks the build page for a fresh list, with the interval', async () => {
  const bg = background({ akasDays: 91 }, kept(5));
  await bg.message({ type: 'build', kind: 'akas', fresh: true });
  await settle();
  const start = bg.sent.filter((m) => m.target === 'offscreen' && m.type === 'build').pop();
  assert.equal(start.kind, 'akas');
  assert.equal(start.fresh, true);
  assert.equal(start.akasDays, 91);
  assert.deepEqual([...start.langs], ['pl']);
});

test('Get titles and Update now do not ask for a fresh list', async () => {
  const bg = background({}, kept(5));
  await bg.message({ type: 'build', kind: 'akas' });
  await settle();
  const start = bg.sent.filter((m) => m.target === 'offscreen' && m.type === 'build').pop();
  assert.equal(start.fresh, false);
  assert.equal(start.akasDays, 30);
});
