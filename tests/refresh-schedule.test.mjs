// The automatic refresh schedule (refresh.js): the full rebuild weekly by
// default (monthly until 1.4.1), a daily choice for the ratings pass, a
// stored choice kept, and the settings page's words for it all
// (options-text.js scheduleText).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeStorage, loadBackground, loadOptions, builtMeta, settle } from './harness.mjs';

const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => Date.now() - days * DAY;
const background = (sync, meta) => loadBackground({ storage: makeStorage({ sync }), meta });
const plan = (sync, meta) => {
  const bg = background(sync, meta);
  return bg.call('refreshPlan')(bg.db.meta, { scheduled: true });
};
const near = (a, b) => Math.abs(a - b) < 60 * 1000;

test('the intervals in force: weekly and weekly unless chosen otherwise', async () => {
  const intervals = (sync) => background(sync, builtMeta()).call('refreshIntervals')();
  const d = await intervals({});
  assert.equal(d.ratingsDays, 7);
  assert.equal(d.fullDays, 7);
  assert.equal(d.manual, false);
  assert.equal((await intervals({ ratingsDays: 1 })).ratingsDays, 1); // daily is offered
  assert.equal((await intervals({ fullDays: 30 })).fullDays, 30); // a monthly choice made before 1.4.1 stays
  assert.equal((await intervals({ fullDays: 0 })).manual, true);
  assert.equal((await intervals({ ratingsDays: 3 })).ratingsDays, 7); // not offered: unset
  assert.equal((await intervals({ fullDays: 14 })).fullDays, 7);
});

test('untouched settings: the next refresh is the full rebuild, a week after the last', async () => {
  const builtAt = ago(3);
  const p = await plan({}, builtMeta({ builtAt }));
  assert.equal(p.kind, 'full');
  assert.equal(p.reason, 'age');
  assert.ok(near(p.due, builtAt + 7 * DAY));
  assert.equal(p.mb, 280);
});

test('a database older than a week (the monthly schedule until 1.4.1) is due at once and rebuilds by itself', async () => {
  const meta = builtMeta({ builtAt: ago(10), ratingsAt: ago(3) });
  const p = await plan({}, meta);
  assert.equal(p.kind, 'full');
  assert.ok(p.due <= Date.now());
  const bg = background({}, meta);
  await bg.call('maybeRefresh')();
  await settle();
  const start = bg.sent.filter((m) => m.target === 'offscreen' && m.type === 'build').pop();
  assert.equal(start.kind, 'full');
});

test('a stored monthly rebuild keeps the weekly ratings pass between rebuilds', async () => {
  const ratingsAt = ago(2);
  const p = await plan({ fullDays: 30 }, builtMeta({ builtAt: ago(10), ratingsAt }));
  assert.equal(p.kind, 'ratings');
  assert.ok(near(p.due, ratingsAt + 7 * DAY));
  assert.equal(p.mb, 9);
});

test('daily ratings run between the weekly rebuilds, and give way to a rebuild that is due first', async () => {
  const ratingsAt = ago(0.5);
  const between = await plan({ ratingsDays: 1 }, builtMeta({ builtAt: ago(3), ratingsAt }));
  assert.equal(between.kind, 'ratings');
  assert.ok(near(between.due, ratingsAt + DAY));
  // The rebuild falls due in half a day, the ratings pass in 0.8: the rebuild it is.
  const last = await plan({ ratingsDays: 1 }, builtMeta({ builtAt: ago(6.5), ratingsAt: ago(0.2) }));
  assert.equal(last.kind, 'full');
  const over = await plan({ ratingsDays: 1 }, builtMeta({ builtAt: ago(8), ratingsAt: ago(0.2) }));
  assert.equal(over.kind, 'full');
});

test('with the rebuild left to Update now, the ratings pass keeps its schedule', async () => {
  const p = await plan({ fullDays: 0, ratingsDays: 1 }, builtMeta({ builtAt: ago(40), ratingsAt: ago(0.5) }));
  assert.equal(p.kind, 'ratings');
});

test('the settings page names only the rebuild when it covers the ratings pass', async () => {
  const storage = makeStorage({ sync: {} });
  const bg = loadBackground({ storage, meta: builtMeta() });
  const page = loadOptions({ storage, background: bg });
  await settle(100);
  assert.equal(page.$('autoText').textContent, 'the whole database weekly (reads 280 MB)');
  assert.equal(page.$('ratingsDays').value, '7');
  assert.equal(page.$('fullDays').value, '7');
  const text = page.call('scheduleText');
  assert.equal(text({ ratingsDays: 7, fullDays: 7 }), 'the whole database weekly (reads 280 MB)');
  assert.equal(text({ ratingsDays: 30, fullDays: 30 }), 'the whole database monthly (reads 280 MB)');
  assert.equal(text({ ratingsDays: 1, fullDays: 7 }), 'ratings daily (reads 9 MB), the whole database weekly (reads 280 MB)');
  assert.equal(text({ ratingsDays: 7, fullDays: 30 }), 'ratings weekly (reads 9 MB), the whole database monthly (reads 280 MB)');
  assert.equal(text({ ratingsDays: 7, fullDays: 0 }), 'ratings weekly (reads 9 MB), the whole database only when you click Update now (reads 280 MB)');
});

test('the Advanced lists offer what the schedule accepts', () => {
  const html = readFileSync(new URL('../options.html', import.meta.url), 'utf8');
  const values = (id) => [...html.split('<select id="' + id + '">')[1].split('</select>')[0].matchAll(/value="(\d+)"/g)].map((m) => Number(m[1]));
  const bg = background({}, null);
  assert.deepEqual(values('ratingsDays'), [...bg.call('RATINGS_DAYS_CHOICES')]);
  assert.deepEqual(values('fullDays'), [...bg.call('FULL_DAYS_CHOICES')]);
  assert.match(html, /<option value="1">daily<\/option>/);
});

test('the ratings pass switched off: the rebuild alone is planned, at its own date', async () => {
  const intervals = (sync) => background(sync, builtMeta()).call('refreshIntervals')();
  assert.equal((await intervals({ ratingsDays: 0 })).ratingsDays, 0); // off is a choice, not unset
  const builtAt = ago(3);
  const weekly = await plan({ ratingsDays: 0 }, builtMeta({ builtAt, ratingsAt: builtAt }));
  assert.equal(weekly.kind, 'full');
  assert.equal(weekly.reason, 'age');
  assert.ok(near(weekly.due, builtAt + 7 * DAY));
  // Ratings 20 days old with a monthly rebuild: still no ratings pass.
  const old = ago(20);
  const monthly = await plan({ ratingsDays: 0, fullDays: 30 }, builtMeta({ builtAt: old, ratingsAt: old }));
  assert.equal(monthly.kind, 'full');
  assert.ok(near(monthly.due, old + 30 * DAY));
  const bg = background({ ratingsDays: 0, fullDays: 30 }, builtMeta({ builtAt: old, ratingsAt: old }));
  await bg.call('maybeRefresh')();
  await settle();
  assert.equal(bg.sent.filter((m) => m.target === 'offscreen' && m.type === 'build').length, 0);
});

test('ratings and the rebuild both off: nothing is scheduled and nothing starts', async () => {
  const sync = { ratingsDays: 0, fullDays: 0 };
  const meta = builtMeta({ builtAt: ago(40), ratingsAt: ago(40) });
  const p = await plan(sync, meta);
  assert.equal(p.kind, 'off');
  assert.equal(p.fullMb, 280);
  const bg = background(sync, meta);
  await bg.call('maybeRefresh')();
  await settle();
  assert.equal(bg.sent.filter((m) => m.target === 'offscreen' && m.type === 'build').length, 0);
});

test('the settings page words for the ratings pass switched off', async () => {
  const storage = makeStorage({ sync: { ratingsDays: 0, fullDays: 0 } });
  const bg = loadBackground({ storage, meta: builtMeta({ builtAt: ago(40), ratingsAt: ago(40) }) });
  const page = loadOptions({ storage, background: bg });
  await settle(100);
  assert.equal(page.$('ratingsDays').value, '0');
  assert.equal(page.$('autoText').textContent, 'nothing (ratings and the rebuild are off under Advanced)');
  assert.equal(page.$('nextRefresh').textContent, 'Nothing is scheduled (Advanced). Update now rebuilds everything (reads 280 MB from IMDb).');
  const text = page.call('scheduleText');
  assert.equal(text({ ratingsDays: 0, fullDays: 7 }), 'the whole database weekly (reads 280 MB)');
  assert.equal(text({ ratingsDays: 0, fullDays: 30 }), 'the whole database monthly (reads 280 MB)');
  const html = readFileSync(new URL('../options.html', import.meta.url), 'utf8');
  assert.match(html.split('<select id="ratingsDays">')[1].split('</select>')[0], /<option value="0">off \(use Update ratings only\)<\/option>/);
});
