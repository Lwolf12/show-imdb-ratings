// The one-time update line on the settings page (options.js
// updateNoteText): a version's own note, or the newest one of a version
// the update passed over, under the number the user landed on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeStorage, loadBackground, loadOptions, builtMeta, settle } from './harness.mjs';

async function noteText() {
  const storage = makeStorage({ sync: {} });
  const bg = loadBackground({ storage, meta: builtMeta() });
  const page = loadOptions({ storage, background: bg });
  await settle(100);
  return page.call('updateNoteText');
}

test('an update that skipped 1.4.2 still gets its line, under the new number', async () => {
  const text = await noteText();
  const monthly = 'Titles in other languages are now read again monthly (reads 520 MB); Advanced sets how often.';
  assert.equal(text('1.4.1', '1.4.2'), 'Updated to 1.4.2. ' + monthly);
  assert.equal(text('1.4.1', '1.4.3'), 'Updated to 1.4.3. ' + monthly); // Chrome: 1.4.2 never published there
  assert.equal(text('1.3.9', '1.4.3'), 'Updated to 1.4.3. ' + monthly); // the newest of those passed over
});

test('no line twice, and none for a version with nothing to say', async () => {
  const text = await noteText();
  assert.equal(text('1.4.2', '1.4.3'), ''); // Firefox: saw the line at 1.4.2
  assert.equal(text('1.4.3', '1.4.3'), ''); // a reload of the same version
  assert.equal(text('', '1.4.3'), ''); // previous version unknown: only a note of its own
  assert.match(text('', '1.4.2'), /^Updated to 1\.4\.2\. Titles/);
  assert.equal(text('1.4.2', '1.4.10'), ''); // numbers, not text: 1.4.10 is after 1.4.2
  assert.match(text('1.4.0', '1.4.1'), /^Updated to 1\.4\.1\. The database is now rebuilt weekly/);
});
