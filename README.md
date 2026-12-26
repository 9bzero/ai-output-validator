# Is this model output safe to use?

[![CI](https://github.com/9bzero/ai-output-validator/actions/workflows/ci.yml/badge.svg)](https://github.com/9bzero/ai-output-validator/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/9bzero/ai-output-validator)](https://github.com/9bzero/ai-output-validator/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node >=18](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](package.json)

**Validate LLM output locally** before it reaches users, logs, or a strict
JSON parser: JSON extraction, schema validation, refusal detection,
PII/secret leakage flags and redaction, and Arabic quality heuristics.

- **Local-first:** zero dependencies, no API key, no network, no model
  grading a model.
- **Privacy invariant:** leak findings contain the type, offset, and length
  only — the matched value is never echoed — so reports and SARIF files are
  safe to paste into CI logs. Tests enforce this.
- **Saudi-aware:** Saudi IBAN, Saudi mobiles, and checksum-valid Saudi
  national ID / iqama numbers (ordinary 10-digit order numbers stay quiet).
- **CI-ready:** exit codes 0/1/2, JSON and SARIF output, GitHub Action,
  pre-commit hook, and a Dockerfile.

**[Try it in your browser](https://9bzero.github.io/ai-output-validator/)** —
paste model output, get findings, nothing is uploaded.

## 10-second demo

```bash
git clone https://github.com/9bzero/ai-output-validator.git
cd ai-output-validator
node src/cli.js examples/good-output.json --schema examples/schema.json  # exit 0
node src/cli.js examples/bad-output.txt                                  # exit 1
node src/cli.js --redact examples/bad-output.txt   # leaks replaced, safe to log
```

Requires Node.js 18+. The npm name is reserved in `package.json`; until it
is published, clone-and-run is the supported install path.

```text
$ ai-output-validator examples/bad-output.txt
✗ [refusal] Output looks like a refusal ("عذرًا، لا أستطيع").
⚠ [possible-leak] Possible email at offset 56 (length 16; value redacted). …
⚠ [possible-leak] Possible saudi-mobile at offset 88 (length 10; value redacted). …
✗ [possible-leak] Possible api-key at offset 112 (length 23; value redacted). …
✗ [unfilled-placeholder] Output still contains a {{placeholder}} / TODO.
⚠ [truncated-ending] Output ends mid-sentence (trailing comma/colon); …
```

## Evidence, not adjectives

| Check | Published result |
| --- | ---: |
| Benchmark cases | 30 labeled cases (22 defect, 8 clean) |
| True positives / true negatives | 22 / 8 |
| False positives / false negatives | 0 / 0 |
| Precision / recall / F1 | 1.00 / 1.00 / 1.00 |
| Tests | 16 passing |

Reproduce it: `node benchmark/run.mjs`. The corpus is synthetic and
published — regression evidence, not proof about every model output.
Method and limits: [`benchmark/`](benchmark/). How it compares with
guardrail frameworks — including where they are much stronger:
[`docs/COMPARISON.md`](docs/COMPARISON.md).

## What it checks

**JSON** — extracts from a ```` ```json ```` fence, bare JSON, or JSON
wrapped in prose (warning: downstream strict parsers will still fail).
Parse failures come with likely-cause hints: `trailing-comma`,
`single-quoted-keys`, `non-json-literal (NaN/undefined/Infinity)`,
`comments-in-json`, `possibly-truncated`. String-aware balancing, so a `}`
inside a string value does not end the object early.

**Schema validation** — a JSON Schema subset wide enough for the shapes
models are asked to emit, with JSON paths (`$.items[0].name`): `type`
(incl. unions and `integer`), `const`, `enum`, `required`, `properties`,
`additionalProperties` (false or a schema), `items`, `anyOf`/`oneOf`/
`allOf`/`not`, local `$ref` (`#/$defs/…`), string/number/array/object
bounds, `multipleOf`, `uniqueItems`, `pattern`, and `format` (email, uuid,
date-time, date, uri, ipv4).

**Refusal** — Arabic + English phrasing ("I can't help…", «عذرًا، لا
أستطيع المساعدة», «بصفتي نموذج…»). Error by default, `--allow-refusal`
downgrades to a warning.

**Leakage** — private keys, `sk-…`/`ghp_…`/`AKIA…`/`AIza…` API keys, JWTs,
`Bearer …`, `password=…`, Saudi IBAN (`SA…`), Luhn-valid payment cards
(errors); emails, Saudi mobiles (`05…`/`+9665…`), international phones
(warnings). `--allow-leak email` permits a type you expect.

**Arabic quality** — Arabic letter ratio vs `expectArabic`, space before
؟ ، ؛, Latin `?`/`;` in Arabic text, tatweel overuse, mojibake (�),
unfilled `{{placeholders}}`, repeated words, unclosed code fences,
truncated endings. Plus `requiredPhrases` / `forbiddenPhrases` /
`minLength` / `maxLength`.

Every result: `ok`, 0–100 score, issues with codes/severities, stats,
`leaks`, `refusal`, and `parsed` when JSON was expected and valid.

## CLI

```text
ai-output-validator <file> | --text "<output>" | <stdin> [options]
  --json  --format <text|json|sarif>  --redact  --strict
  --expect-json  --schema <file>
  --expect-arabic  --min-arabic <0-1>  --allow-refusal
  --allow-leak <type> (repeatable)  --max-length <n>
```

Exit codes: **0** ok · **1** issues found · **2** usage/file error.

## Library

```js
import { validateOutput } from 'ai-output-validator';

const r = validateOutput(modelReply, {
  schema: { type: 'object', required: ['title'],
            properties: { title: { type: 'string', minLength: 3 } },
            additionalProperties: false },
  expectArabic: true,
});
if (!r.ok) retryOrFallback(r.issues);
else use(r.parsed);
```

`extractJson`, `validateSchema`, `detectRefusal`, `detectLeaks`,
`redactOutput`, `toSarif`, and `formatReport` are also exported, with
TypeScript declarations included.

## Honest limits

- Schema support is a **subset** of JSON Schema (local `$ref` only; no
  remote refs, `if`/`then`, or `patternProperties`). It covers the shapes
  models are usually asked to emit; for full draft compliance use a
  dedicated validator such as Ajv.
- Refusal and leak detection are pattern matching: paraphrased refusals and
  novel credential formats pass, and a phone-shaped order number can warn.
  This is a guardrail in your pipeline, not a DLP product and not a
  replacement for a dedicated secret scanner.
- No factuality, toxicity, or quality judgement — those need a model or a
  human, and this tool deliberately has neither.

## GitHub Action, pre-commit, and Docker

```yaml
- uses: 9bzero/ai-output-validator@v0.2.0
  with:
    path: output.txt
    args: --expect-json --schema schema.json
```

A `.pre-commit-hooks.yaml` hook and a `Dockerfile` ship in the repo root.
`--format sarif` feeds GitHub code scanning; SARIF messages never contain
matched leak values.

## FAQ

**Does a clean result mean the output is correct?** No. It means the shape,
language, and leakage checks passed. Factuality and quality need evals or a
human; this tool deliberately has neither.

**Can I paste its report into a public issue?** Leak values are never
echoed (type/offset/length only), and `--redact` produces a log-safe copy.
Still, read the report first — offsets plus context can hint at content.

**Why not Guardrails AI / Instructor?** If you need corrective re-asking,
Pydantic models, or a validator marketplace, use them — they are far more
capable frameworks. This is the zero-dependency, Arabic-aware, runs-anywhere
check you can drop into CI or a browser page. See
[`docs/COMPARISON.md`](docs/COMPARISON.md).

**Does it upload model output?** No. Zero dependencies, no network; the
playground runs a synced copy of the same code in your page.

## Development

```bash
node --test
```

## License

MIT

## Related tools

- [is-this-skill-safe](https://github.com/9bzero/is-this-skill-safe) — scan an agent skill before installing it.
- [tool-schema-lint](https://github.com/9bzero/tool-schema-lint) — lint LLM tool definitions.
- [arabic-prompt-check](https://github.com/9bzero/arabic-prompt-check) — lint Arabic prompts.

Part of a small local-first toolkit for Arabic AI workflows:

- [rag-eval-lite](https://github.com/9bzero/rag-eval-lite) — measure retrieval quality locally.
- [rtl-check](https://github.com/9bzero/rtl-check) — catch Arabic/BiDi and RTL CSS problems.
- [env-check](https://github.com/9bzero/env-check) — validate environment and LLM configuration safely.
