import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bolder, bolderFont, scaled, setTextLook } from '../shell/src/core/text-look.js';
import { filterMatrix, requestFor, shakeWatcher, voiceFor } from '../shell/src/data/access.js';
import { defaults } from '../shell/src/core/prefs.js';

test('every size of a text follows the chosen one', () => {
  assert.equal(scaled('13px'), 'calc(13px * var(--text-scale))');
  assert.equal(
    scaled('600 clamp(8px, 1.5cqw, 12px) / 1 Inter'),
    '600 clamp(calc(8px * var(--text-scale)), 1.5cqw, calc(12px * var(--text-scale))) / 1 Inter',
  );
  assert.equal(scaled(scaled('9.5px')), scaled('9.5px'));
  assert.equal(scaled('inherit'), 'inherit');
});

test('bold text is heavier everywhere', () => {
  assert.deepEqual(['400', '500', '600', '700', 'inherit'].map(bolder), [
    '600',
    '700',
    '700',
    '800',
    'inherit',
  ]);
  assert.equal(bolderFont('700 14px/1.3 var(--font)'), '800 14px/1.3 var(--font)');
  assert.equal(bolderFont('13px/1.35 var(--font)'), '600 13px/1.35 var(--font)');
  assert.equal(bolderFont('inherit'), 'inherit');
});

/** As much of a style sheet as is needed. */
class Style {
  constructor(values) {
    this.values = values;
  }
  getPropertyValue(name) {
    return this.values[name] ?? '';
  }
  getPropertyPriority() {
    return '';
  }
  setProperty(name, value) {
    this.values[name] = value;
  }
}

test('the styles come back as they were written', () => {
  const written = () => [
    { font: '13px/1.35 var(--font)' },
    { font: '700 28px/1 var(--font)' },
    { 'font-size': '11px', 'font-weight': '500' },
    { color: 'red' },
  ];
  const rules = written().map((values) => ({ style: new Style(values) }));
  const inside = [
    rules[0],
    { cssRules: rules.slice(1, 3) },
    { styleSheet: { cssRules: [rules[3]] } },
  ];
  const place = { sheets: [{ cssRules: inside }], root: { style: new Style({}) } };
  const values = () => rules.map(({ style }) => style.values);
  setTextLook({ size: 130, bold: true }, place);
  assert.equal(place.root.style.values['--text-scale'], 1.3);
  assert.equal(values()[0].font, '600 calc(13px * var(--text-scale))/1.35 var(--font)');
  assert.equal(values()[1].font, '800 calc(28px * var(--text-scale))/1 var(--font)');
  assert.deepEqual(values()[2], {
    'font-size': 'calc(11px * var(--text-scale))',
    'font-weight': '700',
  });
  setTextLook({ size: 130, bold: false }, place);
  assert.equal(values()[1].font, '700 calc(28px * var(--text-scale))/1 var(--font)');
  setTextLook({ size: 100, bold: false }, place);
  assert.deepEqual(values(), written());
});

test('a color filter leaves gray as it is', () => {
  for (const name of ['gray', 'red', 'green', 'blue'])
    for (const row of filterMatrix(name)) {
      const sum = row.reduce((all, part) => all + part, 0);
      assert.ok(Math.abs(sum - 1) < 0.001, `${name}: ${sum}`);
    }
  assert.equal(filterMatrix('none'), null);
});

test('a text brings the voice of its letters', () => {
  const plain = { speechVoice: 'auto', speechKind: '' };
  assert.equal(voiceFor('Good morning', plain), 'en-us');
  assert.equal(voiceFor('صباح الخير', plain), 'ar');
  assert.equal(voiceFor('افتح ملف Universal OS desktop settings', plain), 'en-us');
  assert.equal(voiceFor('Доброе утро', { speechVoice: 'fr', speechKind: '+f3' }), 'ru+f3');
  assert.equal(voiceFor('Bonjour', { speechVoice: 'fr', speechKind: '+f3' }), 'fr+f3');
  assert.equal(voiceFor('42', plain), 'en-us');
});

test('only a real shake finds the pointer', () => {
  const run = (places, gap = 20) => {
    const watch = shakeWatcher();
    return places.some((x, at) => watch({ x, time: at * gap }));
  };
  const shake = Array.from({ length: 8 }, (_, turn) =>
    [0, 40, 90].map((x) => (turn % 2 ? 90 - x : x)),
  );
  assert.ok(run(shake.flat()));
  assert.ok(!run(shake.flat(), 200), 'slowly to and fro');
  assert.ok(!run(Array.from({ length: 60 }, (_, at) => at * 30)), 'one long way');
  assert.ok(!run(Array.from({ length: 60 }, (_, at) => (at % 2) * 6)), 'a hand that trembles');
  assert.ok(!run(shake.flat().map((x) => x * 0.6)), 'to and fro between two icons');
});

test('the bridge gets numbers and flags, and nothing is missing', () => {
  const request = requestFor(defaults);
  assert.deepEqual(request, {
    lens: false,
    zoom: 200,
    pointer: 24,
    colour: '',
    text: 100,
    bold: false,
    contrast: false,
    still: false,
    sticky: false,
    numpad: false,
    mono: false,
    keyboard: false,
    slow: 0,
    bounce: 0,
  });
  assert.equal(requestFor({ ...defaults, slowKeys: true, slowTime: '500' }).slow, 500);
});
