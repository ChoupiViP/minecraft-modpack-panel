import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { messages as backend } from '../src/i18n.js';
import { messages as frontend } from '../public/i18n.js';

const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

for (const [label, dict] of [
  ['backend', backend],
  ['interface', frontend],
]) {
  test(`${label} : le français et l'anglais ont les mêmes clés`, () => {
    const fr = Object.keys(dict.fr).sort();
    const en = Object.keys(dict.en).sort();
    assert.deepEqual(
      fr.filter((k) => !en.includes(k)),
      [],
      'clés présentes en français mais absentes en anglais',
    );
    assert.deepEqual(
      en.filter((k) => !fr.includes(k)),
      [],
      'clés présentes en anglais mais absentes en français',
    );
  });

  test(`${label} : les variables {x} sont identiques dans les deux langues`, () => {
    for (const key of Object.keys(dict.fr)) {
      assert.deepEqual(placeholders(dict.fr[key]), placeholders(dict.en[key]), `variables différentes pour "${key}"`);
    }
  });

  test(`${label} : aucune traduction vide`, () => {
    for (const lang of ['fr', 'en']) {
      for (const [key, value] of Object.entries(dict[lang])) {
        assert.ok(String(value).trim(), `traduction vide : ${lang}.${key}`);
      }
    }
  });
}

// Une clé en double remplace silencieusement la première (par exemple après la fusion de deux branches)
for (const file of ['../src/i18n.js', '../public/i18n.js']) {
  test(`${file} : aucune clé en double`, () => {
    const count = {};
    for (const [, key] of fs.readFileSync(new URL(file, import.meta.url), 'utf8').matchAll(/^    '?([\w.-]+)'?: /gm)) count[key] = (count[key] || 0) + 1;
    assert.ok(Object.keys(count).length > 50);
    assert.deepEqual(Object.keys(count).filter((k) => count[k] !== 2), []); // une fois en français, une fois en anglais
  });
}
