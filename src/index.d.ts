export interface OutputIssue { code: string; severity: 'error' | 'warning'; message: string; index?: number; path?: string; leakType?: string; }
export interface Leak { type: string; index: number; length: number; } // never carries the value
export interface Schema {
  type?: string | string[];
  const?: unknown;
  $ref?: string;
  anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[]; not?: Schema;
  format?: string; multipleOf?: number; uniqueItems?: boolean;
  exclusiveMinimum?: number; exclusiveMaximum?: number; maxProperties?: number;
  $defs?: Record<string, Schema>;
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean | Schema;
  items?: Schema;
  enum?: unknown[];
  minLength?: number; maxLength?: number; pattern?: string;
  minimum?: number; maximum?: number;
  minItems?: number; maxItems?: number; minProperties?: number;
}
export interface ValidateOptions {
  strict?: boolean; expectJson?: boolean; schema?: Schema;
  expectArabic?: boolean; minArabicRatio?: number;
  allowRefusal?: boolean; allowLeakTypes?: string[];
  minLength?: number; maxLength?: number;
  requiredPhrases?: string[]; forbiddenPhrases?: string[];
}
export interface ValidateResult {
  ok: boolean; score: number; errors: number; warnings: number;
  issues: OutputIssue[];
  stats: { chars: number; words: number; arabicRatio: number };
  leaks: Leak[]; refusal: boolean; parsed?: unknown; jsonSource: string | null;
}
export declare function validateOutput(text: string, options?: ValidateOptions): ValidateResult;
export declare function extractJson(text: string): { ok: boolean; value: unknown; source: string | null; error?: string; hints: string[] };
export declare function validateSchema(value: unknown, schema: Schema, path?: string, issues?: OutputIssue[]): OutputIssue[];
export declare function detectRefusal(text: string): { refusal: boolean; phrase?: string; index?: number };
export declare function detectLeaks(text: string): Leak[];
export declare function redactOutput(text: string, options?: { allowLeakTypes?: string[] }): { text: string; redactions: number; leaks: Leak[] };
export declare function toSarif(result: ValidateResult, options?: { source?: string; version?: string }): object;
export declare function formatReport(result: ValidateResult): string;
