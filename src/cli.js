#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { validateOutput, formatReport, redactOutput, toSarif } from './index.js';

const HELP = `ai-output-validator — validate LLM output locally (no API key)

Usage:
  ai-output-validator <file> [options]
  ai-output-validator --text "<output>" [options]
  cat output.txt | ai-output-validator [options]

Options:
  --json                print the full result as JSON
  --format <fmt>        text (default) | json | sarif
  --redact              print the output with detected leaks replaced by [REDACTED:type]
  --strict              warnings also fail (exit 1)
  --expect-json         output must contain parseable JSON
  --schema <file>       JSON-Schema-like file to validate the JSON against
  --expect-arabic       fail when the Arabic letter ratio is too low
  --min-arabic <0-1>    minimum Arabic ratio (default 0.6)
  --allow-refusal       refusal phrasing warns instead of failing
  --allow-leak <type>   permit a leak type, e.g. email (repeatable)
  --max-length <n>      fail when output exceeds n characters
  --help                this text

Leak findings name the type and offset only — values are never printed.
Exit codes: 0 ok · 1 issues found · 2 usage or file error`;

function fail(msg) { console.error(msg); process.exit(2); }
const args = process.argv.slice(2);
const opts = { allowLeakTypes: [] };
let file = null, text = null, json = false, format = 'text', redact = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--help' || a === '-h') { console.log(HELP); process.exit(0); }
  else if (a === '--json') { json = true; format = 'json'; }
  else if (a === '--redact') redact = true;
  else if (a === '--format') { format = args[++i]; if (!['text','json','sarif'].includes(format)) fail('--format needs text, json, or sarif'); json = format === 'json'; }
  else if (a === '--strict') opts.strict = true;
  else if (a === '--expect-json') opts.expectJson = true;
  else if (a === '--expect-arabic') opts.expectArabic = true;
  else if (a === '--allow-refusal') opts.allowRefusal = true;
  else if (a === '--min-arabic') { opts.minArabicRatio = Number(args[++i]); if (!(opts.minArabicRatio >= 0 && opts.minArabicRatio <= 1)) fail('--min-arabic needs 0..1'); }
  else if (a === '--max-length') { opts.maxLength = Number(args[++i]); if (!Number.isFinite(opts.maxLength)) fail('--max-length needs a number'); }
  else if (a === '--allow-leak') { const t = args[++i]; if (!t) fail('--allow-leak needs a type'); opts.allowLeakTypes.push(t); }
  else if (a === '--schema') {
    const p = args[++i]; if (!p) fail('--schema needs a file');
    try { opts.schema = JSON.parse(readFileSync(p, 'utf8')); }
    catch (e) { fail(`Cannot load schema ${p}: ${e.message}`); }
  }
  else if (a === '--text') { text = args[++i]; if (text === undefined) fail('--text needs a value'); }
  else if (a.startsWith('--')) fail(`Unknown option: ${a}\n\n${HELP}`);
  else if (!file) file = a;
  else fail(`Unexpected argument: ${a}`);
}
if (text === null) {
  if (file) { try { text = readFileSync(file, 'utf8'); } catch (e) { fail(`Cannot read ${file}: ${e.message}`); } }
  else if (!process.stdin.isTTY) text = readFileSync(0, 'utf8');
  else fail(HELP);
}
const result = validateOutput(text, opts);
if (redact) console.log(redactOutput(text, { allowLeakTypes: opts.allowLeakTypes }).text);
else console.log(format === 'sarif' ? JSON.stringify(toSarif(result, { source: file ?? 'output.txt' }), null, 2) : json ? JSON.stringify(result, null, 2) : formatReport(result));
process.exit(result.ok ? 0 : 1);
