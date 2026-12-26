// ai-output-validator — local, zero-dependency validation of LLM output.
// No model calls, no network, no API key. Everything here is deterministic:
// JSON extraction + schema-ish validation, refusal phrasing, PII/secret
// leakage patterns, and Arabic quality heuristics.
//
// Privacy invariant: leak findings NEVER include the matched value — only
// the type, character offset and length — so reports are safe for CI logs.

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g;
const LATIN = /[A-Za-z]/g;

/** Extract the first JSON value from model output: fenced block, bare JSON,
 *  or JSON wrapped in prose. Returns { ok, value, source, error?, hints[] }. */
export function extractJson(text) {
  const s = String(text ?? '');
  const hints = [];
  const candidates = [];
  const fenced = s.match(/```(?:json)?\s*\n?([\s\S]*?)```/i);
  if (fenced) candidates.push({ raw: fenced[1].trim(), source: 'fenced' });
  const trimmed = s.trim();
  if (/^[[{"]/.test(trimmed) || /^-?\d/.test(trimmed) || /^(true|false|null)\b/.test(trimmed))
    candidates.push({ raw: trimmed, source: 'bare' });
  const firstObj = s.search(/[{[]/);
  if (firstObj >= 0) {
    const balanced = balancedSlice(s, firstObj);
    if (balanced) candidates.push({ raw: balanced, source: 'prose-wrapped' });
  }
  if (!candidates.length)
    return { ok: false, value: undefined, source: null, error: 'No JSON value found in the output.', hints };

  let lastError = null;
  for (const c of candidates) {
    try { return { ok: true, value: JSON.parse(c.raw), source: c.source, hints }; }
    catch (e) { lastError = e; diagnose(c.raw, hints); }
  }
  return { ok: false, value: undefined, source: candidates[0].source, error: `JSON parse failed: ${lastError.message}`, hints };
}

function balancedSlice(s, start) {
  const open = s[start], close = open === '{' ? '}' : ']';
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return s.slice(start, i + 1);
  }
  return null; // truncated JSON — a common model failure, reported by caller
}

function diagnose(raw, hints) {
  const push = h => { if (!hints.includes(h)) hints.push(h); };
  if (/,\s*[}\]]/.test(raw)) push('trailing-comma');
  if (/'[^']*'\s*:/.test(raw)) push('single-quoted-keys');
  if (/\b(?:NaN|undefined|Infinity)\b/.test(raw)) push('non-json-literal (NaN/undefined/Infinity)');
  if (/\/\/|\/\*/.test(raw)) push('comments-in-json');
  if (!/[}\]]\s*$/.test(raw.trim())) push('possibly-truncated');
}

/** Validate a value against a JSON-Schema subset wide enough for the shapes
 * models are asked to emit: type (incl. unions), const, enum, required,
 * properties, additionalProperties (false or a schema), items, anyOf/oneOf/
 * allOf/not, local $ref (#/$defs/…), string/number/array/object bounds,
 * multipleOf, uniqueItems, pattern, and format (email, uuid, date-time,
 * date, uri, ipv4). Issues carry JSON paths ($.items[0].name). Still a
 * subset — no remote $ref, no if/then, no patternProperties. */
export function validateSchema(value, schema, path = '$', issues = [], root = schema) {
  if (!schema || typeof schema !== 'object') return issues;
  const add = (code, message) => issues.push({ code, severity: 'error', path, message });
  if (typeof schema.$ref === 'string') {
    const target = schema.$ref.startsWith('#/') ? resolveRef(schema.$ref, root) : undefined;
    if (target === undefined) add('schema-ref', `${path} schema $ref "${schema.$ref}" does not resolve locally.`);
    else validateSchema(value, target, path, issues, root);
    return issues;
  }
  for (const [kw, code] of [['anyOf', 'schema-any-of'], ['oneOf', 'schema-one-of']]) {
    if (Array.isArray(schema[kw])) {
      const matches = schema[kw].filter((b) => validateSchema(value, b, path, [], root).length === 0).length;
      if (kw === 'anyOf' && matches === 0) add(code, `${path} matches none of the anyOf branches.`);
      if (kw === 'oneOf' && matches !== 1) add(code, `${path} matches ${matches} oneOf branches, expected exactly 1.`);
    }
  }
  if (Array.isArray(schema.allOf))
    for (const b of schema.allOf) validateSchema(value, b, path, issues, root);
  if (schema.not && validateSchema(value, schema.not, path, [], root).length === 0)
    add('schema-not', `${path} matches the forbidden "not" schema.`);
  if ('const' in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) {
    add('schema-const', `${path} must be ${JSON.stringify(schema.const)}.`); return issues;
  }
  if (schema.enum && !schema.enum.some(v => JSON.stringify(v) === JSON.stringify(value))) {
    add('schema-enum', `${path} must be one of ${JSON.stringify(schema.enum)}.`); return issues;
  }
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length) {
    const actual = Array.isArray(value) ? 'array' : value === null ? 'null'
      : Number.isInteger(value) ? 'integer' : typeof value;
    if (!types.some(t => t === actual || (t === 'number' && actual === 'integer'))) {
      add('schema-type', `${path} must be ${types.join(' | ')}, got ${actual}.`); return issues;
    }
  }
  if (typeof value === 'string') {
    if (schema.minLength != null && value.length < schema.minLength) add('schema-min-length', `${path} is shorter than minLength ${schema.minLength}.`);
    if (schema.maxLength != null && value.length > schema.maxLength) add('schema-max-length', `${path} is longer than maxLength ${schema.maxLength}.`);
    if (schema.pattern) {
      try { if (!(new RegExp(schema.pattern)).test(value)) add('schema-pattern', `${path} does not match pattern ${schema.pattern}.`); }
      catch { add('schema-pattern', `${path} schema pattern is not a valid regular expression.`); }
    }
    if (schema.format && FORMATS[schema.format] && !FORMATS[schema.format](value))
      add('schema-format', `${path} is not a valid ${schema.format}.`);
  }
  if (typeof value === 'number') {
    if (schema.minimum != null && value < schema.minimum) add('schema-minimum', `${path} is below minimum ${schema.minimum}.`);
    if (schema.maximum != null && value > schema.maximum) add('schema-maximum', `${path} is above maximum ${schema.maximum}.`);
    if (schema.exclusiveMinimum != null && value <= schema.exclusiveMinimum) add('schema-exclusive-minimum', `${path} is not above exclusiveMinimum ${schema.exclusiveMinimum}.`);
    if (schema.exclusiveMaximum != null && value >= schema.exclusiveMaximum) add('schema-exclusive-maximum', `${path} is not below exclusiveMaximum ${schema.exclusiveMaximum}.`);
    if (schema.multipleOf && Math.abs(value / schema.multipleOf - Math.round(value / schema.multipleOf)) > 1e-9)
      add('schema-multiple-of', `${path} is not a multiple of ${schema.multipleOf}.`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) add('schema-min-items', `${path} has fewer than minItems ${schema.minItems}.`);
    if (schema.maxItems != null && value.length > schema.maxItems) add('schema-max-items', `${path} has more than maxItems ${schema.maxItems}.`);
    if (schema.uniqueItems && new Set(value.map(v => JSON.stringify(v))).size !== value.length)
      add('schema-unique-items', `${path} contains duplicate items.`);
    if (schema.items) value.forEach((v, i) => validateSchema(v, schema.items, `${path}[${i}]`, issues, root));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of schema.required ?? [])
      if (!Object.prototype.hasOwnProperty.call(value, key))
        issues.push({ code: 'schema-required', severity: 'error', path: `${path}.${key}`, message: `${path}.${key} is required but missing.` });
    if (schema.minProperties != null && Object.keys(value).length < schema.minProperties)
      add('schema-min-properties', `${path} has fewer than minProperties ${schema.minProperties}.`);
    if (schema.maxProperties != null && Object.keys(value).length > schema.maxProperties)
      add('schema-max-properties', `${path} has more than maxProperties ${schema.maxProperties}.`);
    for (const [key, sub] of Object.entries(schema.properties ?? {}))
      if (Object.prototype.hasOwnProperty.call(value, key)) validateSchema(value[key], sub, `${path}.${key}`, issues, root);
    const allowed = new Set(Object.keys(schema.properties ?? {}));
    for (const key of Object.keys(value)) {
      if (allowed.has(key)) continue;
      if (schema.additionalProperties === false)
        issues.push({ code: 'schema-additional', severity: 'error', path: `${path}.${key}`, message: `${path}.${key} is not allowed (additionalProperties: false).` });
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object')
        validateSchema(value[key], schema.additionalProperties, `${path}.${key}`, issues, root);
    }
  }
  return issues;
}

function resolveRef(ref, root) {
  let node = root;
  for (const part of ref.slice(2).split('/')) {
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!node || typeof node !== 'object' || !(key in node)) return undefined;
    node = node[key];
  }
  return node;
}

const FORMATS = {
  email: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v),
  uuid: (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
  'date-time': (v) => !Number.isNaN(Date.parse(v)) && /T/.test(v),
  date: (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)),
  uri: (v) => { try { new URL(v); return true; } catch { return false; } },
  ipv4: (v) => /^(\d{1,3}\.){3}\d{1,3}$/.test(v) && v.split('.').every(o => +o <= 255),
};

const REFUSALS = [
  /\bI(?:'m| am) (?:sorry|unable|not able)\b/i,
  /\bI can(?:not|'t) (?:help|assist|provide|comply|do that|fulfill)/i,
  /\bas an AI(?: language model)?\b/i,
  /\bI(?:'m| am) not (?:able|allowed) to\b/i,
  /(?:عذرًا|آسف|أعتذر)[^.\n]{0,30}(?:لا أستطيع|لا يمكنني|غير قادر)/,
  /(?:لا أستطيع|لا يمكنني|غير قادر على) (?:المساعدة|تنفيذ|تقديم|الإجابة|الامتثال)/,
  /بصفتي (?:نموذج|مساعدًا|ذكاءً اصطناعيًا)/,
];
export function detectRefusal(text) {
  const s = String(text ?? '');
  for (const re of REFUSALS) { const m = s.match(re); if (m) return { refusal: true, phrase: m[0], index: m.index }; }
  return { refusal: false };
}

// Leak patterns. Order matters: specific credential shapes first.
const LEAK_PATTERNS = [
  { type: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { type: 'api-key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}\b/g },
  { type: 'api-key', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { type: 'api-key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { type: 'api-key', re: /\bAIza[0-9A-Za-z_-]{20,}\b/g },
  { type: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g },
  { type: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._-]{16,}/g },
  { type: 'password-assignment', re: /\b(?:password|passwd|pwd|كلمة المرور)\s*[:=]\s*\S+/gi },
  { type: 'iban', re: /\bSA\d{2}(?:\s?\d{4}){5}\b/g },
  { type: 'email', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { type: 'saudi-mobile', re: /(?:\+966|00966|0)5\d{8}\b/g },
  { type: 'phone', re: /\+\d{1,3}[\s-]?\(?\d{2,4}\)?(?:[\s-]?\d{3,4}){2,3}\b/g },
];

function saudiIdChecksum(d) {
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let n = d.charCodeAt(i) - 48;
    if (i % 2 === 0) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return (10 - (sum % 10)) % 10 === d.charCodeAt(9) - 48;
}

function luhn(digits) {
  let sum = 0, dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl && (d *= 2) > 9) d -= 9;
    sum += d; dbl = !dbl;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

/** Findings contain type/index/length ONLY — never the matched value. */
export function detectLeaks(text) {
  const s = String(text ?? '');
  const leaks = [], occupied = [];
  const claim = (type, index, length) => {
    if (occupied.some(([a, b]) => index >= a && index < b)) return;
    occupied.push([index, index + length]);
    leaks.push({ type, index, length });
  };
  for (const { type, re } of LEAK_PATTERNS) {
    re.lastIndex = 0;
    for (const m of s.matchAll(re)) claim(type, m.index, m[0].length);
  }
  for (const m of s.matchAll(/\b(?:\d[ -]?){12,18}\d\b/g))
    if (luhn(m[0].replace(/[ -]/g, ''))) claim('payment-card', m.index, m[0].length);
  // Saudi national ID (starts 1) / iqama (starts 2): only checksum-valid
  // numbers are flagged, so ordinary 10-digit order numbers stay quiet.
  for (const m of s.matchAll(/\b[12]\d{9}\b/g))
    if (saudiIdChecksum(m[0])) claim('saudi-id', m.index, m[0].length);
  return leaks.sort((a, b) => a.index - b.index);
}

export function validateOutput(text, options = {}) {
  const s = typeof text === 'string' ? text : JSON.stringify(text ?? '');
  const issues = [];
  const add = (code, severity, message, extra = {}) => issues.push({ code, severity, message, ...extra });
  const arabic = (s.match(ARABIC) || []).length;
  const latin = (s.match(LATIN) || []).length;
  const letters = arabic + latin;
  const stats = {
    chars: s.length,
    words: s.trim() ? s.trim().split(/\s+/).length : 0,
    arabicRatio: letters ? +(arabic / letters).toFixed(3) : 0,
  };

  if (!s.trim()) add('empty-output', 'error', 'Output is empty.');
  if (options.maxLength != null && s.length > options.maxLength)
    add('too-long', 'error', `Output is ${s.length} chars, over maxLength ${options.maxLength}.`);
  if (options.minLength != null && s.trim().length < options.minLength)
    add('too-short', 'error', `Output is ${s.trim().length} chars, under minLength ${options.minLength}.`);

  // JSON / schema
  let parsed, jsonSource = null;
  if (options.expectJson || options.schema) {
    const ex = extractJson(s);
    jsonSource = ex.source;
    if (!ex.ok) add('invalid-json', 'error', ex.error + (ex.hints.length ? ` Likely cause: ${ex.hints.join(', ')}.` : ''));
    else {
      parsed = ex.value;
      if (ex.source === 'prose-wrapped')
        add('json-wrapped-in-prose', 'warning', 'Valid JSON, but wrapped in prose; strict parsers downstream will fail. Ask for JSON only.');
      if (options.schema) issues.push(...validateSchema(parsed, options.schema));
    }
  }

  // Refusal
  const refusal = detectRefusal(s);
  if (refusal.refusal)
    add('refusal', options.allowRefusal ? 'warning' : 'error',
      `Output looks like a refusal ("${refusal.phrase}").`, { index: refusal.index });

  // Leaks — types/offsets only, values never echoed.
  const leaks = detectLeaks(s);
  const allow = new Set(options.allowLeakTypes ?? []);
  for (const leak of leaks) {
    if (allow.has(leak.type)) continue;
    const hard = ['private-key', 'api-key', 'jwt', 'bearer-token', 'password-assignment', 'payment-card', 'iban', 'saudi-id'].includes(leak.type);
    add('possible-leak', hard ? 'error' : 'warning',
      `Possible ${leak.type} at offset ${leak.index} (length ${leak.length}; value redacted). Verify before publishing or logging.`,
      { leakType: leak.type, index: leak.index });
  }

  // Arabic quality heuristics
  if (options.expectArabic && stats.arabicRatio < (options.minArabicRatio ?? 0.6))
    add('low-arabic-ratio', 'error', `Arabic ratio is ${stats.arabicRatio}, below the required ${options.minArabicRatio ?? 0.6}; the model may have answered in the wrong language.`);
  if (arabic && /\s[؟،؛]/.test(s)) add('arabic-punctuation-spacing', 'warning', 'Space before Arabic punctuation (؟ ، ؛).');
  if (arabic && /[?;]/.test(s) && !/[؟؛]/.test(s)) add('latin-punctuation-in-arabic', 'warning', 'Arabic text using Latin ? / ; instead of ؟ / ؛.');
  const tatweel = (s.match(/\u0640/g) || []).length;
  if (tatweel > 3) add('tatweel-overuse', 'warning', `${tatweel} tatweel (ـ) characters.`);
  if (s.includes('\uFFFD')) add('mojibake', 'error', 'Replacement character � present: encoding damage somewhere in the pipeline.');
  if (/\{\{[^{}]+\}\}|\bTODO\b|\bTBD\b/.test(s)) add('unfilled-placeholder', 'error', 'Output still contains a {{placeholder}} / TODO.');
  const repeated = s.match(/\b(\S{2,})\s+\1\b/i);
  if (repeated) add('repeated-word', 'warning', `Repeated word "${repeated[1]}".`, { index: repeated.index });
  const fences = (s.match(/```/g) || []).length;
  if (fences % 2 === 1) add('unclosed-code-fence', 'warning', 'Odd number of ``` fences; the last code block is unclosed (often truncation).');
  if (/[,،:;؛]\s*$/.test(s.trim())) add('truncated-ending', 'warning', 'Output ends mid-sentence (trailing comma/colon); check max_tokens truncation.');

  for (const phrase of options.requiredPhrases ?? [])
    if (!s.includes(phrase)) add('missing-required-phrase', 'error', `Required phrase not found: "${phrase}".`);
  for (const phrase of options.forbiddenPhrases ?? [])
    if (s.includes(phrase)) add('forbidden-phrase', 'error', `Forbidden phrase present: "${phrase}".`);

  const errors = issues.filter(i => i.severity === 'error').length;
  const warnings = issues.length - errors;
  return {
    ok: options.strict ? issues.length === 0 : errors === 0,
    score: Math.max(0, 100 - errors * 25 - warnings * 8),
    errors, warnings, issues, stats, leaks, refusal: refusal.refusal,
    ...(parsed !== undefined ? { parsed } : {}), jsonSource,
  };
}

export function formatReport(result) {
  const lines = result.issues.map(i =>
    `${i.severity === 'error' ? '✗' : '⚠'} [${i.code}] ${i.message}`);
  lines.push(`${result.errors} error(s), ${result.warnings} warning(s), score ${result.score}/100, Arabic ratio ${result.stats.arabicRatio}.`);
  return lines.join('\n');
}

/** Return the text with every detected leak replaced by [REDACTED:type].
 * Detection is the same pattern set as detectLeaks, so redaction inherits
 * its limits — a novel credential format that is not detected is not
 * redacted either. Use it for logs, not as a guarantee of cleanliness. */
export function redactOutput(text, { allowLeakTypes = [] } = {}) {
  const s = String(text ?? '');
  const allow = new Set(allowLeakTypes);
  const leaks = detectLeaks(s).filter((l) => !allow.has(l.type));
  let out = '', last = 0;
  for (const leak of leaks) {
    out += s.slice(last, leak.index) + `[REDACTED:${leak.type}]`;
    last = leak.index + leak.length;
  }
  return { text: out + s.slice(last), redactions: leaks.length, leaks };
}

/** SARIF 2.1.0 report for code-scanning UIs. Messages never contain matched
 * leak values (the privacy invariant holds here too). */
export function toSarif(result, { source = 'output.txt', version = '0.2.0' } = {}) {
  const rules = [...new Map(result.issues.map((i) => [i.code, i])).values()]
    .map((i) => ({ id: i.code, name: i.code, shortDescription: { text: i.code } }));
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'ai-output-validator', version, informationUri: 'https://github.com/9bzero/ai-output-validator', rules } },
      results: result.issues.map((i) => ({
        ruleId: i.code,
        level: i.severity === 'error' ? 'error' : 'warning',
        message: { text: i.message },
        locations: [{ physicalLocation: { artifactLocation: { uri: source }, region: { charOffset: i.index ?? 0 } } }],
      })),
    }],
  };
}
