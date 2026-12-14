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

/** Validate a value against a small JSON-Schema-like subset:
 *  type, required, properties, additionalProperties:false, items, enum,
 *  minLength/maxLength, pattern, minimum/maximum, minItems/maxItems,
 *  minProperties. Returns issues with JSON paths ($.items[0].name). */
export function validateSchema(value, schema, path = '$', issues = []) {
  if (!schema || typeof schema !== 'object') return issues;
  const add = (code, message) => issues.push({ code, severity: 'error', path, message });
  if (schema.enum && !schema.enum.some(v => JSON.stringify(v) === JSON.stringify(value))) {
    add('schema-enum', `${path} must be one of ${JSON.stringify(schema.enum)}.`); return issues;
  }
  const type = schema.type;
  if (type) {
    const actual = Array.isArray(value) ? 'array' : value === null ? 'null'
      : Number.isInteger(value) ? 'integer' : typeof value;
    const okType = type === actual || (type === 'number' && actual === 'integer');
    if (!okType) { add('schema-type', `${path} must be ${type}, got ${actual}.`); return issues; }
  }
  if (typeof value === 'string') {
    if (schema.minLength != null && value.length < schema.minLength) add('schema-min-length', `${path} is shorter than minLength ${schema.minLength}.`);
    if (schema.maxLength != null && value.length > schema.maxLength) add('schema-max-length', `${path} is longer than maxLength ${schema.maxLength}.`);
    if (schema.pattern && !(new RegExp(schema.pattern)).test(value)) add('schema-pattern', `${path} does not match pattern ${schema.pattern}.`);
  }
  if (typeof value === 'number') {
    if (schema.minimum != null && value < schema.minimum) add('schema-minimum', `${path} is below minimum ${schema.minimum}.`);
    if (schema.maximum != null && value > schema.maximum) add('schema-maximum', `${path} is above maximum ${schema.maximum}.`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) add('schema-min-items', `${path} has fewer than ${schema.minItems} items.`);
    if (schema.maxItems != null && value.length > schema.maxItems) add('schema-max-items', `${path} has more than ${schema.maxItems} items.`);
    if (schema.items) value.forEach((v, i) => validateSchema(v, schema.items, `${path}[${i}]`, issues));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of schema.required ?? [])
      if (!Object.prototype.hasOwnProperty.call(value, key))
        issues.push({ code: 'schema-required', severity: 'error', path: `${path}.${key}`, message: `${path}.${key} is required but missing.` });
    if (schema.minProperties != null && Object.keys(value).length < schema.minProperties)
      add('schema-min-properties', `${path} has fewer than ${schema.minProperties} properties.`);
    for (const [key, sub] of Object.entries(schema.properties ?? {}))
      if (Object.prototype.hasOwnProperty.call(value, key)) validateSchema(value[key], sub, `${path}.${key}`, issues);
    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(schema.properties ?? {}));
      for (const key of Object.keys(value))
        if (!allowed.has(key))
          issues.push({ code: 'schema-additional', severity: 'error', path: `${path}.${key}`, message: `${path}.${key} is not allowed (additionalProperties: false).` });
    }
  }
  return issues;
}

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
    const hard = ['private-key', 'api-key', 'jwt', 'bearer-token', 'password-assignment', 'payment-card', 'iban'].includes(leak.type);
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
