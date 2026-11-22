// The hover preview of a Netflix episode card (rows like "Hooked from the
// First Episode") is rated as its show (sites/netflix.js modalTitle). The
// newer popup names only the episode in its box art ("Uno") and has no
// S1:E1 line; what tells it from a show's preview is the episode's id in
// its /title/ link. Run with a stubbed fetch, storage and DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('..', import.meta.url);

// pages: Netflix id -> { show: the id its page redirects to, h1: the show's name }
function sandbox(pages) {
  const fetches = [];
  const listeners = {};
  class Element {}
  const ctx = {
    console, setTimeout, clearTimeout, Promise, Error, Date, RegExp, Set, Map, JSON, Object, Array, Number, String,
    ReadableStream, TextDecoderStream, TextEncoder, AbortController, Element, Event: class Event { constructor(type) { this.type = type; } },
    DOMParser: class { parseFromString(html) { return { body: { textContent: html.replace(/<[^>]+>/g, '') } }; } },
    location: { origin: 'https://www.netflix.com', search: '', pathname: '/browse', href: 'https://www.netflix.com/browse' },
    document: { addEventListener(type, fn) { (listeners[type] ||= []).push(fn); }, dispatchEvent: () => true, querySelector: () => null, querySelectorAll: () => [] },
    chrome: { storage: { local: { get: async () => ({}), set: async () => {} } } },
    fetch: async (url) => {
      fetches.push(url);
      const page = pages[(url.match(/\/title\/(\d+)/) || [])[1]];
      if (!page) return { ok: false, url, body: new ReadableStream({ start(c) { c.close(); } }) };
      const html = '<html><head><script type="application/ld+json">{"@type":"TVSeries"}</script></head><body><h1>' + page.h1 + '</h1></body></html>';
      return {
        ok: true,
        url: 'https://www.netflix.com/title/' + page.show,
        body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(html)); c.close(); } }),
      };
    },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('sites/netflix.js', root), 'utf8'), ctx, { filename: 'sites/netflix.js' });
  const targets = ctx.window.IMDBEXT_SITE.targets;
  // An episode card under the mouse, as the page's mouseover would report it.
  const hover = (label, id) => {
    const card = Object.assign(new Element(), {
      closest: (sel) => (sel === 'a[data-uia="episodic-card"]' ? card : null),
      getAttribute: (k) => (k === 'aria-label' ? label : k === 'href' ? '/browse?jbv=' + id : null),
    });
    for (const fn of listeners.mouseover || []) fn({ target: card });
    return card;
  };
  return {
    preview: targets.find((t) => t.selector === '.previewModal--wrapper'),
    episodeCard: targets.find((t) => t.selector === 'a[data-uia="episodic-card"]'),
    fetches,
    hover,
  };
}

// A hover preview as the newer popup builds it: box art, a /title/ link,
// a /watch/ link and the line under the buttons.
const preview = ({ alt, title, watch, line }) => ({
  classList: { contains: (c) => c === 'mini-modal' },
  textContent: line,
  querySelector(sel) {
    if (sel.startsWith('img.previewModal--boxart')) return { alt };
    if (sel === 'a[href*="/title/"]') return { getAttribute: () => '/title/' + title + '?s=a&trkid=1' };
    if (sel === '[data-uia="videoMetadata--container"]') return { textContent: line };
    if (sel === '[data-uia="play-button"]') return { getAttribute: () => '/watch/' + watch };
    return null;
  },
});
const settle = () => new Promise((r) => setTimeout(r, 50));

test('the preview of a hovered episode card is rated as its show', async () => {
  const s = sandbox({ 80021956: { show: '80021955', h1: 'Better Call Saul' } });
  const uno = preview({ alt: 'Uno', title: '80021956', watch: '80021956', line: 'ShowTV-MA53mHD' });
  s.hover('Uno', '80021956');
  assert.equal(s.preview.titleOf(uno), null); // the show is being asked for, not "Uno" looked up
  await settle();
  assert.equal(s.preview.titleOf(uno), 'Better Call Saul');
  assert.equal(s.preview.typeOf(uno), 'series');
  assert.equal(s.preview.yearOf(uno), null);
  assert.equal(s.fetches.length, 1);
});

test('an episode already resolved needs no hover to be known', async () => {
  const s = sandbox({ 70196252: { show: '70143836', h1: 'Breaking Bad' } });
  const card = { getAttribute: (k) => (k === 'href' ? '/browse?jbv=70196252' : 'Pilot'), querySelector: () => null };
  assert.equal(s.episodeCard.titleOf(card), null);
  await settle();
  assert.equal(s.episodeCard.titleOf(card), 'Breaking Bad');
  const pilot = preview({ alt: 'Pilot', title: '70196252', watch: '70196252', line: 'ShowTV-MA58mHD' });
  assert.equal(s.preview.titleOf(pilot), 'Breaking Bad');
  assert.equal(s.fetches.length, 1);
});

test("a show's own preview keeps its name, whatever episode would play", async () => {
  const s = sandbox({ 80021956: { show: '80021955', h1: 'Better Call Saul' } });
  s.hover('Uno', '80021956'); // an episode card was hovered earlier
  const show = preview({ alt: 'Ozark', title: '80117552', watch: '80021956', line: 'ShowTV-MA4 SeasonsHD' });
  assert.equal(s.preview.titleOf(show), 'Ozark');
  assert.equal(s.fetches.length, 0);
});
