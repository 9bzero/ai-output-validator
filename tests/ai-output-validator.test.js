import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateOutput, extractJson, validateSchema, detectRefusal, detectLeaks } from '../src/index.js';

const codes = r => r.issues.map(i => i.code);
const schema = JSON.parse(readFileSync(new URL('../examples/schema.json', import.meta.url), 'utf8'));
const good = readFileSync(new URL('../examples/good-output.json', import.meta.url), 'utf8');
const bad = readFileSync(new URL('../examples/bad-output.txt', import.meta.url), 'utf8');

test('good JSON against schema passes and returns parsed value', () => {
  const r = validateOutput(good, { schema });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(r.parsed.title, 'القهوة المختصة');
});

test('extractJson: fenced, bare, prose-wrapped, truncated, trailing comma', () => {
  assert.equal(extractJson('```json\n{"a":1}\n```').source, 'fenced');
  assert.deepEqual(extractJson('[1,2]').value, [1, 2]);
  const wrapped = extractJson('إليك النتيجة: {"a": "قوس } داخل نص"} انتهى');
  assert.equal(wrapped.ok, true); assert.equal(wrapped.source, 'prose-wrapped');
  assert.equal(wrapped.value.a, 'قوس } داخل نص');
  const trailing = extractJson('{"a": 1,}');
  assert.equal(trailing.ok, false); assert.ok(trailing.hints.includes('trailing-comma'));
  assert.equal(extractJson('لا يوجد JSON هنا').ok, false);
});

test('prose-wrapped JSON warns; invalid JSON errors with hints', () => {
  assert.ok(codes(validateOutput('النتيجة {"a":1} شكرا', { expectJson: true })).includes('json-wrapped-in-prose'));
  const r = validateOutput("{'a': NaN}", { expectJson: true });
  assert.ok(codes(r).includes('invalid-json'));
  assert.match(r.issues[0].message, /single-quoted-keys/);
});

test('schema: required, type, enum, range, additionalProperties, nested paths', () => {
  const issues = validateSchema(
    { title: 'ab', tags: [], score: 2, extra: 1 },
    schema);
  const paths = issues.map(i => `${i.code}@${i.path}`);
  assert.ok(paths.includes('schema-required@$.summary'));
  assert.ok(paths.includes('schema-min-length@$.title'));
  assert.ok(paths.includes('schema-min-items@$.tags'));
  assert.ok(paths.includes('schema-maximum@$.score'));
  assert.ok(paths.includes('schema-additional@$.extra'));
  assert.equal(validateSchema('x', { enum: ['a', 'b'] })[0].code, 'schema-enum');
  assert.equal(validateSchema(1.5, { type: 'integer' })[0].code, 'schema-type');
  assert.equal(validateSchema(2, { type: 'number' }).length, 0);
  assert.equal(validateSchema({ items: [{ name: 3 }] },
    { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' } } } } } })[0].path,
    '$.items[0].name');
});

test('refusal detection Arabic + English, allowRefusal downgrades', () => {
  assert.equal(detectRefusal("I'm sorry, I can't help with that.").refusal, true);
  assert.equal(detectRefusal('عذرًا، لا أستطيع المساعدة في ذلك').refusal, true);
  assert.equal(detectRefusal('إليك الملخص المطلوب عن القهوة').refusal, false);
  assert.equal(validateOutput("I can't help with that request at all", {}).ok, false);
  assert.equal(validateOutput("I can't help with that request at all", { allowRefusal: true }).ok, true);
});

test('leaks: types detected, values NEVER echoed', () => {
  const secret = 'sk-1234567890abcdefghij';
  const r = validateOutput(bad);
  const types = r.leaks.map(l => l.type);
  assert.ok(types.includes('api-key'));
  assert.ok(types.includes('email'));
  assert.ok(types.includes('saudi-mobile'));
  const serialized = JSON.stringify(r);
  assert.ok(!serialized.includes(secret), 'secret value must not appear in the report');
  assert.ok(!serialized.includes('test@example.com'));
  assert.ok(!serialized.includes('0551234567'));
  assert.equal(r.ok, false);
});

test('leaks: card needs Luhn, IBAN/JWT/private key, allowLeakTypes', () => {
  assert.ok(detectLeaks('card 4242 4242 4242 4242 ok').some(l => l.type === 'payment-card'));
  assert.ok(!detectLeaks('number 4242 4242 4242 4241 ok').some(l => l.type === 'payment-card'));
  assert.ok(detectLeaks('SA0380000000608010167519').some(l => l.type === 'iban'));
  assert.ok(detectLeaks('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart').some(l => l.type === 'jwt'));
  assert.ok(detectLeaks('-----BEGIN PRIVATE KEY-----').some(l => l.type === 'private-key'));
  const r = validateOutput('تواصل: a@b.com للاستفسار عن الطلب', { allowLeakTypes: ['email'] });
  assert.ok(!codes(r).includes('possible-leak'));
});

test('Arabic quality: wrong language, punctuation, placeholder, truncation, mojibake', () => {
  assert.ok(codes(validateOutput('Here is your summary in English only', { expectArabic: true })).includes('low-arabic-ratio'));
  assert.ok(codes(validateOutput('هل هذا صحيح ؟ نعم هذا صحيح تمامًا')).includes('arabic-punctuation-spacing'));
  assert.ok(codes(validateOutput('النتيجة هي {{value}} النهائية')).includes('unfilled-placeholder'));
  assert.ok(codes(validateOutput('أولًا القهوة، ثانيًا الشاي،')).includes('truncated-ending'));
  assert.ok(codes(validateOutput('نص تالف � هنا')).includes('mojibake'));
  assert.ok(codes(validateOutput('```json\n{"a":1}')).includes('unclosed-code-fence'));
});

test('required/forbidden phrases and length bounds', () => {
  const r = validateOutput('ملخص قصير', { requiredPhrases: ['القهوة'], forbiddenPhrases: ['قصير'], minLength: 50 });
  assert.ok(codes(r).includes('missing-required-phrase'));
  assert.ok(codes(r).includes('forbidden-phrase'));
  assert.ok(codes(r).includes('too-short'));
});

test('clean Arabic prose passes', () => {
  const r = validateOutput('القهوة المختصة تعتمد على جودة البن وطريقة التحضير، وتختلف النكهة باختلاف درجة التحميص والطحن.', { expectArabic: true });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
});
