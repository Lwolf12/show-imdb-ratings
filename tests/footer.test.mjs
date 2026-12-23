// The settings page footer: the version, and beside it a What's new link
// to the releases page, where each version's notes are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test("the footer links What's new to the releases page, right after the version", () => {
  const html = readFileSync(new URL('../options.html', import.meta.url), 'utf8');
  const credit = html.split('<p class="credit">')[1].split('</p>')[0];
  const version = credit.indexOf('<span id="version"></span>');
  const link = credit.indexOf('<a href="https://github.com/Lwolf12/show-imdb-ratings/releases" target="_blank" rel="noopener">What\'s new</a>');
  const by = credit.indexOf('by <a href');
  assert.ok(version > 0 && link > version && by > link);
});

test('Report a problem writes to the contact address, between What\'s new and the author', () => {
  const html = readFileSync(new URL('../options.html', import.meta.url), 'utf8');
  const credit = html.split('<p class="credit">')[1].split('</p>')[0];
  const news = credit.indexOf("What's new</a>");
  const report = credit.indexOf('<a id="report" href="mailto:imdbext@gmail.com"');
  const by = credit.indexOf('by <a href');
  assert.ok(news > 0 && report > news && by > report);
  assert.match(credit, />Report a problem<\/a>/);
});
