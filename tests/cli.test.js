import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const good = fileURLToPath(new URL('../examples/good-output.json', import.meta.url));
const bad = fileURLToPath(new URL('../examples/bad-output.txt', import.meta.url));
const schema = fileURLToPath(new URL('../examples/schema.json', import.meta.url));
const run = (args, input) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', input });

test('CLI: good JSON + schema exits 0; bad output exits 1 without echoing secrets', () => {
  assert.equal(run([good, '--schema', schema]).status, 0);
  const r = run([bad]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /possible-leak/);
  assert.ok(!r.stdout.includes('sk-1234567890abcdefghij'));
});

test('CLI: --json, stdin, usage errors exit 2', () => {
  const r = run(['--text', '{"a":1}', '--expect-json', '--json']);
  assert.equal(JSON.parse(r.stdout).parsed.a, 1);
  assert.equal(run(['--expect-arabic'], 'نص عربي كامل هنا للاختبار').status, 0);
  assert.equal(run(['--schema', '/nope.json', '--text', '{}']).status, 2);
  assert.equal(run(['--unknown']).status, 2);
});
