// The settings page footer: the version, beside it a What's new link to the
// releases page, where each version's notes are, and Report a problem last.
// No author link since 1.5.3 (Larry: not needed; What's new leads to the
// same project).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test("the footer links What's new to the releases page, right after the version", () => {
  const html = readFileSync(new URL('../options.html', import.meta.url), 'utf8');
  const credit = html.split('<p class="credit">')[1].split('</p>')[0];
  const version = credit.indexOf('<span id="version"></span>');
  const link = credit.indexOf('<a href="https://github.com/Lwolf12/show-imdb-ratings/releases" target="_blank" rel="noopener">What\'s new</a>');
  assert.ok(version > 0 && link > version);
});

test('Report a problem writes to the contact address and ends the footer', () => {
  const html = readFileSync(new URL('../options.html', import.meta.url), 'utf8');
  const credit = html.split('<p class="credit">')[1].split('</p>')[0];
  const news = credit.indexOf("What's new</a>");
  const report = credit.indexOf('<a id="report" href="mailto:imdbext@gmail.com"');
  assert.ok(news > 0 && report > news);
  assert.match(credit, />Report a problem<\/a>\s*$/);
  assert.doesNotMatch(credit, /Lwolf12<\/a>/);
});
