import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSchema, redactOutput, detectLeaks, toSarif, validateOutput } from '../src/index.js';

test('schema: type unions, anyOf/oneOf/not, $ref, format, bounds', () => {
  const schema = { type: 'object', $defs: { n: { type: 'integer', minimum: 10 } },
    properties: {
      a: { type: ['string', 'null'], format: 'email' },
      b: { type: 'array', uniqueItems: true },
      c: { anyOf: [{ type: 'string' }, { type: 'number', multipleOf: 2 }] },
      v: { $ref: '#/$defs/n' },
    }, additionalProperties: { type: 'string' } };
  assert.deepEqual(validateSchema({ a: null, b: [1, 2], c: 4, v: 12, extra: 'ok' }, schema), []);
  const bad = validateSchema({ a: 'x', b: [1, 1], c: 3, v: 5, extra: 1 }, schema);
  assert.deepEqual(new Set(bad.map((i) => i.code)),
    new Set(['schema-format', 'schema-unique-items', 'schema-any-of', 'schema-minimum', 'schema-type']));
  assert.equal(validateSchema(5, { not: { type: 'integer' } })[0].code, 'schema-not');
  assert.equal(validateSchema('2026-01-01', { format: 'date' }).length, 0);
});

test('saudi-id: only checksum-valid numbers are flagged', () => {
  // 1000000008 is a synthetic checksum-valid number, not a real person's ID.
  assert.deepEqual(detectLeaks('الرقم 1000000008').map((l) => l.type), ['saudi-id']);
  assert.deepEqual(detectLeaks('رقم الطلب 1234567890'), []);
});

test('redactOutput replaces leaks and respects allowLeakTypes', () => {
  const r = redactOutput('mail a@b.com key sk-1234567890abcdefghij end');
  assert.equal(r.text, 'mail [REDACTED:email] key [REDACTED:api-key] end');
  assert.equal(r.redactions, 2);
  assert.equal(redactOutput('mail a@b.com', { allowLeakTypes: ['email'] }).redactions, 0);
});

test('toSarif never echoes leak values', () => {
  const secret = 'sk-1234567890abcdefghij';
  const sarif = toSarif(validateOutput(`key ${secret}`), { source: 'o.txt' });
  assert.equal(sarif.version, '2.1.0');
  assert.ok(!JSON.stringify(sarif).includes(secret));
});
