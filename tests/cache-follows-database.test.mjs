// A remembered answer the database gave is as old as the database was
// then: once the database has been refreshed since (a rebuild or a ratings
// pass), the answer is shown as before and asked of the database again
// (lookup.js behindDatabase). OMDb's answers keep their 30 days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeStorage, loadBackground, builtMeta } from './harness.mjs';

const DAY = 24 * 60 * 60 * 1000;
const film = { rating: 7.1, votes: '120,000', year: '2014', imdbID: 'tt1234567', kind: 'movie', matchedTitle: 'Some Film', source: 'local', built: '2026-11-01', ambiguous: false };

// A remembered answer of the given age, and a database last refreshed
// `refreshed` ago; the database now says 7.4.
function setup({ entry = film, age, refreshed, meta = {}, sync = {} }) {
  const now = Date.now();
  const storage = makeStorage({ sync, local: { 'r:some film': { ...entry, ts: now - age } } });
  const bg = loadBackground({ storage, meta: builtMeta({ builtAt: now - refreshed, ...meta }) });
  const asked = [];
  bg.call('RatingsDB').lookup = async (title) => {
    asked.push(title);
    return { ...film, rating: 7.4 };
  };
  const omdb = [];
  bg.ctx.fetch = async (url) => { omdb.push(String(url)); throw new Error('offline'); };
  const lookup = (refresh) => bg.call('lookup')('Some Film', null, refresh, null);
  return { bg, storage, asked, omdb, lookup };
}

test('an answer saved before the last rebuild: shown as it was, marked old, then read from the database', async () => {
  const { lookup, asked, storage } = setup({ age: 14 * DAY, refreshed: 2 * DAY });
  const shown = await lookup(false);
  assert.equal(shown.rating, 7.1, 'the remembered rating shows at once');
  assert.equal(shown.stale, true);
  assert.equal(asked.length, 0);
  const fresh = await lookup(true); // what the page then asks
  assert.equal(fresh.rating, 7.4);
  assert.equal(fresh.stale, false);
  assert.deepEqual(asked, ['Some Film']);
  assert.equal(storage.areas.local['r:some film'].rating, 7.4);
  // Remembered anew: not old again until the next refresh.
  const again = await lookup(false);
  assert.equal(again.rating, 7.4);
  assert.equal(again.stale, false);
  assert.equal(asked.length, 1);
});

test('an answer saved after the last refresh is used as it is', async () => {
  const { lookup, asked } = setup({ age: 1 * DAY, refreshed: 2 * DAY });
  const r = await lookup(false);
  assert.equal(r.rating, 7.1);
  assert.equal(r.stale, false);
  assert.equal((await lookup(true)).rating, 7.1, 'even when asked to refresh');
  assert.equal(asked.length, 0);
});

test('a ratings pass counts as a refresh, not only a rebuild', async () => {
  const now = Date.now();
  const { lookup, asked } = setup({ age: 5 * DAY, refreshed: 20 * DAY, meta: { ratingsAt: now - 1 * DAY } });
  assert.equal((await lookup(false)).stale, true);
  assert.equal((await lookup(true)).rating, 7.4);
  assert.equal(asked.length, 1);
});

test('an OMDb answer without an IMDb ID keeps its 30 days whatever the database did', async () => {
  const { lookup, asked, omdb } = setup({ entry: { rating: 6.5, source: 'omdb', matchedTitle: 'Some Film' }, age: 14 * DAY, refreshed: 2 * DAY, sync: { omdbKey: 'k' } });
  const r = await lookup(false);
  assert.equal(r.rating, 6.5);
  assert.equal(r.stale, false);
  assert.equal(asked.length, 0);
  assert.equal(omdb.length, 0);
});

test('a title learned by its ID follows the refresh too, from the ids table and never from OMDb', async () => {
  const learned = { rating: 8.0, votes: '900', imdbID: 'tt7654321', source: 'omdb', matchedTitle: 'Some Film' };
  const { bg, lookup, omdb, storage } = setup({ entry: learned, age: 4 * DAY, refreshed: 2 * DAY, sync: { omdbKey: 'k' } });
  bg.call('RatingsDB').lookup = async () => null; // the database has no such name
  bg.call('RatingsDB').lookupById = async (id) => (id === 'tt7654321' ? { rating: 8.2, votes: '1,000', built: '2026-12-12' } : null);
  assert.equal((await lookup(false)).stale, true);
  const fresh = await lookup(true);
  assert.equal(fresh.rating, 8.2);
  assert.equal(storage.areas.local['r:some film'].learned, true);
  assert.equal(omdb.length, 0, 'no OMDb request');
});

test('under OMDb only a database answer keeps its 30 days: asking again would cost an OMDb lookup', async () => {
  const { lookup, asked, omdb } = setup({ age: 14 * DAY, refreshed: 2 * DAY, sync: { ratingsSource: 'omdb', omdbKey: 'k' } });
  const r = await lookup(false);
  assert.equal(r.rating, 7.1);
  assert.equal(r.stale, false);
  assert.equal(asked.length, 0);
  assert.equal(omdb.length, 0);
});

test('with no database on disk a remembered database answer is left alone', async () => {
  const now = Date.now();
  const storage = makeStorage({ local: { 'r:some film': { ...film, ts: now - 14 * DAY } } });
  const bg = loadBackground({ storage, meta: null });
  const r = await bg.call('lookup')('Some Film', null, false, null);
  assert.equal(r.rating, 7.1);
  assert.equal(r.stale, false);
});

test('a title the database dropped keeps showing its remembered rating', async () => {
  const { bg, lookup } = setup({ age: 14 * DAY, refreshed: 2 * DAY });
  bg.call('RatingsDB').lookup = async () => null;
  bg.call('RatingsDB').lookupById = async () => null;
  const r = await lookup(true);
  assert.equal(r.rating, 7.1);
});
