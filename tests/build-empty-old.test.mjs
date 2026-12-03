// A rebuild's old copy of the database is emptied beside the episode
// download (builder.js emptyOld), not inside the title save, where it
// held the status line at 100% for many seconds. The builder runs here
// with a stand-in database and IMDb's three files as tiny gzip'd tables.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import vm from 'node:vm';
import { settle } from './harness.mjs';

// Waits for the builder to get as far as done() says, however slow the
// machine (a fixed wait was too short on GitHub's runner), then a moment
// more for anything that would wrongly follow.
async function reached(done) {
  for (let i = 0; i < 500 && !done(); i++) await settle(20);
  assert.ok(done(), 'the builder got that far');
  await settle(100);
}

const FILES = {
  'title.ratings.tsv.gz': 'tconst\taverageRating\tnumVotes\ntt1\t8.0\t1000\ntt2\t9.0\t5000\ntt3\t8.5\t100\n',
  'title.basics.tsv.gz':
    'tconst\ttitleType\tprimaryTitle\toriginalTitle\tisAdult\tstartYear\tendYear\truntimeMinutes\tgenres\n' +
    'tt1\tmovie\tHeat\tHeat\t0\t1995\t\\N\t170\tCrime\n' +
    'tt2\ttvSeries\tShow\tShow\t0\t2010\t\\N\t50\tDrama\n' +
    'tt3\ttvEpisode\tPilot\tPilot\t0\t2010\t\\N\t50\tDrama\n',
  'title.episode.tsv.gz': 'tconst\tparentTconst\tseasonNumber\tepisodeNumber\ntt3\ttt2\t1\t1\n',
};

// The builder over a database that only notes what it is asked. The old
// copy stays "being emptied" until release() is called. hooks: what to do
// when the title save runs, and when a file is fetched.
function load({ onTitles, onFetch } = {}) {
  const events = [];
  let release;
  const emptied = new Promise((r) => { release = r; });
  const RatingsDB = {
    FORMAT: 3,
    normalise: (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ''),
    getMeta: async () => ({ store: 'titles_a' }),
    getFile: async () => null,
    akasStale: () => false,
    akasCovers: () => true,
    writeTitles: async (index, ids, info, onProgress) => {
      events.push('titles');
      if (onTitles) onTitles(onProgress);
      onProgress(10, 10);
    },
    clearSpare: (opts) => {
      events.push(opts && opts.gently ? 'empty gently' : 'empty at once');
      return opts && opts.gently ? emptied.then(() => { events.push('emptied'); }) : Promise.resolve();
    },
    writeEpisodes: async (episodes, count) => { events.push('episodes ' + count); },
  };
  const fetch = async (url) => {
    const name = url.slice(url.lastIndexOf('/') + 1);
    events.push('fetch ' + name);
    if (onFetch) onFetch(name);
    const body = gzipSync(FILES[name]);
    return new Response(body, { headers: { 'content-length': String(body.length) } });
  };
  const ctx = vm.createContext({ RatingsDB, fetch, console, setTimeout, AbortController, TransformStream, DecompressionStream, TextDecoderStream });
  const builder = vm.runInContext(readFileSync(new URL('../builder.js', import.meta.url), 'utf8') + '\nRatingsBuilder;', ctx, { filename: 'builder.js' });
  return { builder, events, release };
}

test('the old copy is emptied beside the episode download, and the build ends only once it is gone', async () => {
  const { builder, events, release } = load();
  const phases = [];
  let done = null;
  const run = builder.build({ onProgress: (p) => phases.push(p.phase), onUsable: () => events.push('usable') }).then((info) => { done = info; });
  await reached(() => events.includes('episodes 1'));
  // Everything else is through while the old copy is still going.
  assert.deepEqual(events, [
    'fetch title.ratings.tsv.gz', 'fetch title.basics.tsv.gz', 'titles', 'usable', 'empty gently', 'fetch title.episode.tsv.gz', 'episodes 1',
  ]);
  // The title save's last word is 100%, and the next thing said is the episode download.
  assert.equal(phases[phases.lastIndexOf('writing') + 1], 'episodes');
  assert.equal(done, null);
  release();
  await run;
  assert.equal(events.at(-1), 'emptied');
  assert.equal(done.episodes, 1);
  assert.equal(done.titles, 2);
});

test('a cancel during the title save empties what it wrote at once, and nothing else', async () => {
  const { builder, events } = load({ onTitles: (onProgress) => { builder.cancel(); onProgress(1, 10); } });
  await assert.rejects(builder.build({}), (e) => e.cancelled === true && e.saved === null);
  assert.deepEqual(events.slice(2), ['titles', 'empty at once']);
});

test('a cancel during the episode download waits for the old copy', async () => {
  const { builder, events, release } = load({ onFetch: (name) => { if (name === 'title.episode.tsv.gz') builder.cancel(); } });
  let ended = null;
  const run = builder.build({}).catch((e) => { ended = e; });
  await reached(() => events.includes('fetch title.episode.tsv.gz'));
  assert.equal(ended, null);
  assert.deepEqual(events.slice(2), ['titles', 'empty gently', 'fetch title.episode.tsv.gz']);
  release();
  await run;
  assert.equal(ended.cancelled, true);
  assert.equal(ended.saved, 'titles');
  assert.equal(events.filter((e) => e.startsWith('empty')).length, 1);
});

test('a run that ends right after the switch empties the old copy all the same', async () => {
  const { builder, events, release } = load();
  release();
  await assert.rejects(builder.build({ onUsable: () => { throw new Error('stopped here'); } }), /stopped here/);
  assert.deepEqual(events.slice(2), ['titles', 'empty gently', 'emptied']);
});
