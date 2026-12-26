# Changelog

## [0.2.0] - 2026-12-26

### Added

- Wider schema subset: type unions, `const`, `anyOf`/`oneOf`/`allOf`/`not`,
  local `$ref`, `additionalProperties` as a schema, `multipleOf`,
  `uniqueItems`, exclusive bounds, `maxProperties`, and `format`
  (email, uuid, date-time, date, uri, ipv4).
- Checksum-valid Saudi national ID / iqama leak detection.
- `redactOutput` and CLI `--redact`: log-safe output with leaks replaced.
- `--format sarif` output and a `toSarif` export; leak values never appear.
- Published synthetic benchmark (`benchmark/`, 30 cases) run in CI.
- GitHub Action, pre-commit hook, and Dockerfile.
- Playground presets on a synced copy of the library (no CDN); CI fails if
  the copy drifts.
- README evidence table, FAQ, and `docs/COMPARISON.md`.

## 0.1.0

- Initial release: `validateOutput`, `extractJson`, `validateSchema`, `detectRefusal`, `detectLeaks` and a CI-friendly CLI.
- Leak reports name the type and offset only — matched values are never echoed. All local, zero dependencies.

