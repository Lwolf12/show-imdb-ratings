// The settings page footer: the version, beside it a What's new link to the
// releases page, where each version's notes are, then the contact address.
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

// As text, not a link: a mailto link opens the system's "select an app" box
// on a PC with no mail program set (Larry's, 2026-12-22).
test('the contact address stands as plain text between What\'s new and the author', () => {
  const html = readFileSync(new URL('../options.html', import.meta.url), 'utf8');
  const credit = html.split('<p class="credit">')[1].split('</p>')[0];
  const news = credit.indexOf("What's new</a>");
  const contact = credit.indexOf('<span id="contact"');
  const by = credit.indexOf('by <a href');
  assert.ok(news > 0 && contact > news && by > contact);
  assert.match(credit, />imdbext@gmail\.com<\/span>/);
  assert.doesNotMatch(html, /mailto:/);
});
