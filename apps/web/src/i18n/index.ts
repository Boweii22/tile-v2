import { en, type Key } from './en.ts';

const languages: Record<string, Partial<Record<Key, string>>> = { en };

/** Pick the first supported language the browser prefers, else English. */
function choose(): Partial<Record<Key, string>> {
  const prefs = typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language];
  for (const p of prefs) {
    const hit = languages[p] ?? languages[p.split('-')[0] ?? ''];
    if (hit) return hit;
  }
  return en;
}

const active = choose();

/** Translate a key, filling {placeholders}. Missing translations fall back to English. */
export function t(key: Key, vars: Record<string, string | number> = {}): string {
  const s = active[key] ?? en[key];
  return s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}
