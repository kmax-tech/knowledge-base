/**
 * The handle standard — grammar and slugifier.
 *
 * Spec (Prägeort): docs/handle-standard.md. The Python twin lives in
 * accessio/handle_naming.py; both must pass the shared parity fixtures at
 * tests/fixtures/slug-parity.json (deliberate duplication across the repo
 * boundary, guarded by tests instead of imports).
 */

/** Grammar: lowercase kebab, 2-40 chars, starts alphanumeric. */
export const HANDLE_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

export const HANDLE_MAX_LENGTH = 40;

export function isValidHandle(handle: string): boolean {
  return HANDLE_RE.test(handle);
}

/** German umlauts transliterate to their digraphs BEFORE the ASCII fold —
 * NFKD alone would strip the diaeresis ("über" → "uber", we want "ueber"). */
const TRANSLITERATIONS: ReadonlyArray<[RegExp, string]> = [
  [/ä/g, "ae"],
  [/ö/g, "oe"],
  [/ü/g, "ue"],
  [/Ä/g, "ae"],
  [/Ö/g, "oe"],
  [/Ü/g, "ue"],
  [/ß/g, "ss"],
];

/**
 * Derive a grammar-conforming handle from free text (title, filename stem).
 *
 * Pipeline: umlaut digraphs → NFKD ASCII fold → lowercase → non-[a-z0-9-]
 * to "-" → collapse runs → trim hyphens → cap at `maxLength` (cut at a
 * hyphen boundary where possible, never ending on a hyphen). Pass Infinity
 * to analyze a stem's full shape before deciding where to cut.
 *
 * Returns "" when nothing survives (caller decides the fallback).
 */
export function slugifyHandle(
  text: string,
  maxLength: number = HANDLE_MAX_LENGTH
): string {
  let s = text;
  for (const [pattern, replacement] of TRANSLITERATIONS) {
    s = s.replace(pattern, replacement);
  }
  s = s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x00-\x7F]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (s.length > maxLength) {
    const cut = s.lastIndexOf("-", maxLength);
    s = cut >= 2 ? s.slice(0, cut) : s.slice(0, maxLength);
    s = s.replace(/-$/, "");
  }
  return s;
}
