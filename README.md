# ai-output-validator

[![CI](https://github.com/9bzero/ai-output-validator/actions/workflows/ci.yml/badge.svg)](https://github.com/9bzero/ai-output-validator/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/9bzero/ai-output-validator)](https://github.com/9bzero/ai-output-validator/releases) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![Node >=18](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](package.json)


Validate LLM output **locally** before it reaches users, logs, or a strict
JSON parser: JSON extraction + schema-ish validation, refusal detection,
PII/secret leakage flags, and Arabic quality heuristics.

Zero dependencies, Node ≥ 18, **no API key and no network**. Everything is
deterministic pattern/schema checking — it does not judge factuality, and it
never calls a model to grade a model.

**Privacy invariant:** leak findings contain the type, offset and length
only — the matched value is never echoed — so reports are safe to paste
into CI logs and pull requests. A test enforces this.

```bash
node src/cli.js examples/good-output.json --schema examples/schema.json  # exit 0
node src/cli.js examples/bad-output.txt                                  # exit 1
```

```text
$ ai-output-validator examples/bad-output.txt
✗ [refusal] Output looks like a refusal ("عذرًا، لا أستطيع").
⚠ [possible-leak] Possible email at offset 56 (length 16; value redacted). Verify before publishing or logging.
⚠ [possible-leak] Possible saudi-mobile at offset 88 (length 10; value redacted). …
✗ [possible-leak] Possible api-key at offset 112 (length 23; value redacted). …
✗ [unfilled-placeholder] Output still contains a {{placeholder}} / TODO.
⚠ [truncated-ending] Output ends mid-sentence (trailing comma/colon); check max_tokens truncation.
```

## Try it in your browser

Open the [live playground](https://9bzero.github.io/ai-output-validator/) — the same library code runs locally in your browser, with no API key and no data sent anywhere.

## What it checks

**JSON** — extracts from a ```` ```json ```` fence, bare JSON, or JSON
wrapped in prose (warning: downstream strict parsers will still fail).
Parse failures come with likely-cause hints: `trailing-comma`,
`single-quoted-keys`, `non-json-literal (NaN/undefined/Infinity)`,
`comments-in-json`, `possibly-truncated`. String-aware balancing, so a `}`
inside a string value does not end the object early.

**Schema-ish validation** — a small JSON Schema subset against the parsed
value, with JSON paths (`$.items[0].name`): `type` (incl. `integer`),
`required`, `properties`, `additionalProperties: false`, `items`, `enum`,
`minLength`/`maxLength`, `pattern`, `minimum`/`maximum`,
`minItems`/`maxItems`, `minProperties`.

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
  --json  --strict  --expect-json  --schema <file>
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

`extractJson`, `validateSchema`, `detectRefusal`, `detectLeaks` and
`formatReport` are also exported, with TypeScript declarations included.

## Honest limits

- Schema support is a **subset** of JSON Schema (no `$ref`, `oneOf`,
  `format`, …). It covers the shapes models are usually asked to emit.
- Refusal and leak detection are pattern matching: paraphrased refusals and
  novel credential formats pass, and a phone-shaped order number can warn.
  This is a guardrail in your pipeline, not a DLP product and not a
  replacement for a dedicated secret scanner.
- No factuality, toxicity, or quality judgement — those need a model or a
  human, and this tool deliberately has neither.

## Development

```bash
node --test
```

## License

MIT

## Related tools

Part of a small local-first toolkit for Arabic AI workflows:

- [arabic-prompt-check](https://github.com/9bzero/arabic-prompt-check) — lint Arabic prompts before they reach a model.
- [ai-output-validator](https://github.com/9bzero/ai-output-validator) — validate structured model output and flag leaks.
- [rag-eval-lite](https://github.com/9bzero/rag-eval-lite) — measure retrieval quality locally.
- [rtl-check](https://github.com/9bzero/rtl-check) — catch Arabic/BiDi and RTL CSS problems.
- [env-check](https://github.com/9bzero/env-check) — validate environment and LLM configuration safely.
