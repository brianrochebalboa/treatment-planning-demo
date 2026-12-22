/**
 * Chooses a Pendo Page rule for every page and a Feature rule for every element in the app catalog.
 *
 * Feature rules prefer what Pendo's web agent collects from a click by default (tag, id, class, text, and the attributes title, href,
 * tabindex; name and value on buttons; name on inputs and textareas; src and alt on images), and fall back to a custom
 * attribute (data-pendo-id) only when nothing default identifies the element uniquely and stably. A rule is accepted only if, across
 * the whole catalog, it matches the element it is for and no other.
 *
 * Usage: node --experimental-strip-types scripts/tagging.ts <catalog.json> [--out rules.json]
 */
import { readFileSync, writeFileSync } from 'node:fs';

export interface Ancestor { tag: string; id?: string; classes?: string[]; attrs?: Record<string, string> }
export interface CatalogElement {
  /** Stable key used by journeys in the story (never shown to Pendo). */
  key: string;
  /** Feature name in Pendo: "[Area] - [Element]". */
  name: string;
  /** Path pattern of the page(s) it is on, or "*" for global chrome such as navigation. */
  page: string;
  tag: string; id?: string; classes?: string[]; text?: string; attrs?: Record<string, string>;
  /** Nearest first, up to but not including BODY. */
  ancestors?: Ancestor[];
  /** Custom attribute value (data-pendo-id). Always set in the app as the fallback, used in a rule only when needed. */
  pendoId?: string;
  /** The same control repeated per row or card: one rule is expected to match every copy. */
  repeated?: boolean;
  /** Text changes with data or language: do not build a rule on it. */
  textDynamic?: boolean;
  /** Force the custom attribute (for example when the designer must anchor a guide to exactly this node). */
  forceCustom?: boolean;
}
export interface CatalogPage { name: string; path: string; rule?: string }
export interface Catalog {
  appBaseUrl: string; customAttribute?: string; pages: CatalogPage[]; elements: CatalogElement[];
  trackEvents?: { name: string; props?: string[] }[];
}
interface Compound { tag?: string; id?: string; classes?: string[]; attr?: [string, string]; contains?: string }
interface Candidate { scope?: Compound; target: Compound; source: 'default' | 'custom'; why: string }
export interface FeatureRule { key: string; name: string; page: string; rule: string; source: 'default' | 'custom'; why: string }

/** Attributes the agent collects without any app setting, by tag. */
const DEFAULT_ATTRS: Record<string, string[]> = {
  '*': ['title', 'href'], button: ['name', 'value'], input: ['name'], textarea: ['name'], img: ['alt', 'src'],
};
/** An id or class a build tool or framework generated, or a utility class that says how something looks rather than what it is. */
const unstable = (s: string) =>
  /\d{3,}|^:r|^radix-|^headlessui-|^css-|^sc-|^jsx-|^_|__|[:\[\]\/%]|^(?:[a-z]{1,3}-)?(?:p|m|w|h|px|py|pt|pb|pl|pr|mx|my|mt|mb|ml|mr|gap|flex|grid|text|bg|border|rounded|shadow|font|items|justify|space|inline|block|hidden|relative|absolute|overflow|cursor|transition|opacity|z|top|left|right|bottom|min|max|ring|outline|leading|tracking|truncate|whitespace|col|row|order|grow|shrink|basis|self|place|content|object|fill|stroke|sr|group|peer|animate|duration|ease|scale|rotate|translate|underline|uppercase|lowercase|capitalize|italic|antialiased|container|table|size)(?:-|$)/.test(s);
/** An attribute value that carries a record id or other run of digits will not be the same on the next visit. */
const dynamicValue = (v: string) => /\d{3,}|^:r|\{|\$/.test(v);
const stableClasses = (c?: string[]) => (c ?? []).filter(x => !unstable(x));
const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

const show = (c: Compound) =>
  (c.tag ?? '') + (c.id ? `#${c.id}` : '') + (c.classes ?? []).map(x => `.${x}`).join('') +
  (c.attr ? `[${c.attr[0]}="${esc(c.attr[1])}"]` : '') + (c.contains ? `:contains("${esc(c.contains)}")` : '');
export const selector = (c: Candidate) => (c.scope ? show(c.scope) + ' ' : '') + show(c.target);

function matchesNode(c: Compound, n: { tag: string; id?: string; classes?: string[]; attrs?: Record<string, string>; text?: string }) {
  if (c.tag && c.tag.toLowerCase() !== n.tag.toLowerCase()) return false;
  if (c.id && c.id !== n.id) return false;
  if (c.classes && !c.classes.every(x => (n.classes ?? []).includes(x))) return false;
  if (c.attr && (n.attrs ?? {})[c.attr[0]] !== c.attr[1]) return false;
  if (c.contains && !(n.text ?? '').includes(c.contains)) return false;
  return true;
}
const withCustom = (e: CatalogElement, attr: string) => ({ ...e, attrs: { ...(e.attrs ?? {}), ...(e.pendoId ? { [attr]: e.pendoId } : {}) } });
export function matches(c: Candidate, e: CatalogElement, attr: string) {
  if (!matchesNode(c.target, withCustom(e, attr))) return false;
  return !c.scope || (e.ancestors ?? []).some(a => matchesNode(c.scope!, a));
}

function candidates(e: CatalogElement, attr: string): Candidate[] {
  const out: Candidate[] = [], tag = e.tag.toLowerCase(), cls = stableClasses(e.classes);
  const custom: Candidate | undefined = e.pendoId ? { target: { attr: [attr, e.pendoId] }, source: 'custom', why: `custom attribute ${attr}` } : undefined;
  if (e.forceCustom && custom) return [custom];
  if (e.id && !unstable(e.id)) out.push({ target: { id: e.id }, source: 'default', why: 'static id' });
  for (const k of [...(DEFAULT_ATTRS[tag] ?? []), ...DEFAULT_ATTRS['*']]) {
    const v = e.attrs?.[k];
    if (v && !dynamicValue(v) && !(k === 'href' && /^(#|javascript:)/.test(v))) out.push({ target: { tag, attr: [k, v] }, source: 'default', why: `${k} attribute` });
  }
  const scopes = (e.ancestors ?? []).filter(a => a.id && !unstable(a.id)).slice(0, 2).map(a => ({ id: a.id! }));
  for (const scope of scopes) {
    for (const k of [...(DEFAULT_ATTRS[tag] ?? []), ...DEFAULT_ATTRS['*']]) {
      const v = e.attrs?.[k];
      if (v && !dynamicValue(v)) out.push({ scope, target: { tag, attr: [k, v] }, source: 'default', why: `${k} attribute inside #${scope.id}` });
    }
    if (cls.length) out.push({ scope, target: { tag, classes: cls.slice(0, 2) }, source: 'default', why: `class inside #${scope.id}` });
  }
  if (cls.length) out.push({ target: { tag, classes: cls.slice(0, 2) }, source: 'default', why: 'semantic class' });
  if (e.text && !e.textDynamic && e.text.length <= 40) {
    for (const scope of scopes) out.push({ scope, target: { tag, contains: e.text }, source: 'default', why: `text inside #${scope.id}` });
    out.push({ target: { tag, contains: e.text }, source: 'default', why: 'element text (needs text capture on; breaks if the label is reworded or translated)' });
  }
  if (custom) out.push(custom);
  return out;
}

// Page rule from a route pattern: /documents/process/{id} becomes the rule for that path with a wildcard. Path only, so any host matches.
export function pageRule(path: string): string {
  const p = path.replace(/\{[^}]*\}|:[A-Za-z_]+|\$[A-Za-z_]+/g, '*').replace(/\/+$/, '');
  return '//*' + (p === '' ? '/' : p);
}

export function chooseRules(catalog: Catalog): { pages: { name: string; rule: string }[]; features: FeatureRule[]; problems: string[] } {
  const attr = catalog.customAttribute ?? 'data-pendo-id', problems: string[] = [], features: FeatureRule[] = [];
  const pages = catalog.pages.map(p => ({ name: p.name, rule: p.rule ?? pageRule(p.path) }));
  for (const a of pages) for (const b of pages) if (a !== b && a.rule === b.rule) problems.push(`pages "${a.name}" and "${b.name}" share the rule ${a.rule}`);
  const keys = new Set<string>();
  for (const e of catalog.elements) {
    if (keys.has(e.key)) problems.push(`element key "${e.key}" is used twice`);
    keys.add(e.key);
    // A rule is good when it matches this element and nothing else in the catalog (copies of a repeated control share one key).
    const chosen = candidates(e, attr).find(c => catalog.elements.every(o => o.key === e.key || !matches(c, o, attr)));
    if (!chosen) { problems.push(`no unique rule for "${e.key}" (${e.name}): give it a ${attr} or a static id`); continue; }
    features.push({ key: e.key, name: e.name, page: e.page, rule: selector(chosen), source: chosen.source, why: chosen.why });
  }
  return { pages, features, problems };
}

if (process.argv[1]?.endsWith('tagging.ts')) {
  const file = process.argv[2];
  if (!file) { console.error('usage: tagging.ts <catalog.json> [--out rules.json]'); process.exit(1); }
  const catalog = JSON.parse(readFileSync(file, 'utf8')) as Catalog;
  const r = chooseRules(catalog), out = process.argv.indexOf('--out');
  const custom = r.features.filter(f => f.source === 'custom');
  console.log(`${r.pages.length} page rules, ${r.features.length} feature rules: ${r.features.length - custom.length} on default attributes, ${custom.length} on ${catalog.customAttribute ?? 'data-pendo-id'}`);
  if (custom.length) console.log(`Custom attribute needed for: ${custom.map(f => f.key).join(', ')}\n-> turn on collection of "${catalog.customAttribute ?? 'data-pendo-id'}" for the app BEFORE sending data (it is not retroactive).`);
  for (const p of r.problems) console.log('PROBLEM: ' + p);
  if (out > 0) { writeFileSync(process.argv[out + 1], JSON.stringify({ pages: r.pages, features: r.features }, null, 2)); console.log('written ' + process.argv[out + 1]); }
  else console.log(JSON.stringify({ pages: r.pages, features: r.features }, null, 2));
  if (r.problems.length) process.exit(2);
}
