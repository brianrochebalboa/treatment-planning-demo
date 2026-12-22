/**
 * Demo data injector. Plans a day of simulated sessions from a story and an app catalog, and sends them to one Pendo app as the
 * events a browser running Pendo's web agent would send.
 *
 *   node --experimental-strip-types scripts/injector.ts check --story story.json --catalog catalog.json
 *   node --experimental-strip-types scripts/injector.ts plan  --story story.json --catalog catalog.json [--day N] [--wave N]
 *   node --experimental-strip-types scripts/injector.ts send  --story story.json --catalog catalog.json [--day N] [--wave N] --yes
 *
 * What arrives in Pendo:
 *   - page views, clicks, focus and change as ordinary raw events (types load, click, focus, change) carrying the element exactly as
 *     the catalog describes it, so Page rules and Feature rules match them the same way they match a real visitor;
 *   - track events ONLY for names listed in story.trackEvents. Anything else that asks for a track event is refused;
 *   - guide events only for guide and step ids Pendo already knows.
 *
 * The app key and blocked keys live in config.local.json next to the story (never committed):
 *   { "appKey": "<key of the dedicated demo app>", "blockedAppKeys": ["<shared or production keys>"] }
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { rng, pick, weighted } from './rng.ts';
import { chooseRules, type Catalog, type CatalogElement } from './tagging.ts';
import {
  Sequence, agentId, agentEvent, loadEvent, metaEvent, uiEvent, trackEvent, guideEvent, objectMetadataEvent, withFrustration, beaconOf, beaconRequest,
  type AgentEvent, type EventContext, type PendoTarget, type FrustrationType,
} from './pendo-wire.ts';

// ---------------------------------------------------------------------------------------------------------------------------------
// Story
// ---------------------------------------------------------------------------------------------------------------------------------
type Split = number | { guided: number; unguided: number };
export interface Step {
  load?: string; click?: string; type?: string; wait?: [number, number]; track?: string; props?: Record<string, unknown>;
  /** Show step n of the journey's guide (guided sessions only). */
  guide?: number; dismiss?: number;
  /** Leave the journey here with this probability. */
  exit?: Split;
  /** Get stuck on an element: rage clicks, maybe a help page, maybe giving up. */
  stuck?: { on: string; chance: Split; giveUp: Split; help?: string };
  object?: { type: string; id: string; metadata: Record<string, unknown> };
  /** PlanHarbor change: repeat a page for the same case. `runs` holds the odds of 1, 2, 3... runs; `again` is an unsuccessful run, `done` the last one. {run} is the run number. */
  loop?: { runs: { guided: number[]; unguided: number[] }; giveUp: { guided: number; unguided: number }; again: Step[]; done: Step[] };
  /** Run this step only with this probability, or only in guided or unguided sessions. */
  p?: number; only?: 'guided' | 'unguided';
}
export interface Journey { id: string; roles: string[]; weight: number; /** PlanHarbor change: only at these accounts. */ accounts?: string[]; guide?: string; flag?: { key: string; value: boolean }; steps: Step[];
  /** Balboa change: an AI assistant conversation at the end of the session (Agent Analytics), with this probability. */
  agent?: { p?: number; turns: [number, number]; react: { positive: number; negative: number } } }
/** Balboa change: the agent the conversations belong to, and what visitors ask it. */
export interface AgentStory { agentId: string; models: string[]; url: string; exchanges: { roles?: string[]; prompt: string; response: string; tools: string[]; suggested?: boolean; neg?: boolean }[] }
export interface Story {
  /** PlanHarbor change: `send` refuses to run until this is true. */
  sendEnabled?: boolean;
  /** PlanHarbor change: holidays, sent at weekend volume. */
  quietDays?: string[];
  /** PlanHarbor change: words for made-up case ids ({case}), one new id per session. */
  caseWords?: string[];
  /** PlanHarbor change: visitor metadata that differs by person, as value: share. */
  visitorMix?: Record<string, Record<string, number>>;
  story: string; subscriptionId: string; appId: string; seed: string; start: string; days: number; volume?: number;
  population: {
    size: number; idPrefix: string; holdoutPct?: number; visitsPerDay?: [number, number];
    accounts: { id: string; name: string; share: number; visitRate: number; visitRateAfterLaunch?: number; flags?: Record<string, boolean>; metadata?: Record<string, unknown> }[];
    roles: { role: string; share: number; metadata?: Record<string, unknown> }[];
  };
  agent?: AgentStory;
  guides?: { launch: string; /** PlanHarbor change: only accounts on these release versions can see guides. */ releases?: string[]; items: Record<string, { guideId: string; stepIds: string[] }> };
  /** The only names that may be sent as track events. */
  trackEvents: string[];
  pace?: { guided: number; unguided: number };
  /** Keep up to this many seconds of idle time between a visitor's requests so funnel time-to-complete reflects handle time. */
  keepGapsSeconds?: number;
  journeys: Journey[];
  /** Balboa change: named lists of record ids that exist on the demo site. {name} in a path or prop becomes one of them per session. */
  vars?: Record<string, string[]>;
}
interface Person { id: string; first: string; last: string; role: string; account: Story['population']['accounts'][number]; holdout: boolean; visitor: Record<string, unknown>; accountMeta: Record<string, unknown> }
interface Planned { offsetMs: number; kind: 'meta' | 'load' | 'click' | 'focus' | 'change' | 'track' | 'guide' | 'object' | 'agent'; url: string; key?: string; name?: string; props?: Record<string, unknown>; frustration?: FrustrationType[]; guide?: { type: 'guideSeen' | 'guideAdvanced' | 'guideDismissed'; guideId: string; stepId: string; durationMs: number }; object?: Step['object'] }
export interface Session { key: string; day: number; visitorId: string; accountId: string; journey: string; guided: boolean; completed: boolean; startFraction: number; durationMs: number; events: Planned[]; person: Person }

const DAY = 86_400_000;
const FIRST = ['Maya', 'Daniel', 'Elena', 'Priya', 'Tom', 'Aisha', 'Lucas', 'Noor', 'Owen', 'Sofia', 'Kenji', 'Amara', 'Felix', 'Ines', 'Jonas', 'Leila', 'Marco', 'Nadia', 'Oscar', 'Rosa', 'Samir', 'Tessa', 'Uma', 'Victor', 'Wren', 'Yara', 'Zane', 'Bea', 'Cal', 'Dara'];
const LAST = ['Okafor', 'Reyes', 'Marsh', 'Raman', 'Halvorsen', 'Bello', 'Castell', 'Dunmore', 'Eklund', 'Farrow', 'Granger', 'Hale', 'Ibarra', 'Jensen', 'Kowal', 'Lindqvist', 'Moreau', 'Novak', 'Ortega', 'Pryce', 'Quill', 'Rahim', 'Sato', 'Tran', 'Ueda', 'Vance', 'Whitlock', 'Yoon', 'Zamora', 'Abara'];

/** The whole population, fixed by the seed: the same people every day. */
export function people(story: Story): Person[] {
  const p = story.population, r = rng(`${story.seed}:people`), seen = new Set<string>(), out: Person[] = [];
  while (out.length < p.size) {
    const first = pick(r, FIRST), last = pick(r, LAST), id = `${p.idPrefix}${first}-${last}`.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    const rm = rng(`${story.seed}:mix:${id}`), mix = Object.fromEntries(Object.entries(story.visitorMix ?? {}).map(([k, m]) => [k, weighted(rm, Object.entries(m), x => x[1])[0]]));
    const account = weighted(r, p.accounts, a => a.share), role = weighted(r, p.roles, x => x.share);
    out.push({
      id, first, last, role: role.role, account, holdout: r() < (p.holdoutPct ?? 0.2),
      visitor: { firstName: first, lastName: last, full_name: `${first} ${last}`, role: role.role, ...(role.metadata ?? {}), ...mix, ...(account.flags ?? {}) },
      accountMeta: { name: account.name, ...(account.metadata ?? {}) },
    });
  }
  return out;
}

const split = (s: Split | undefined, guided: boolean) => s === undefined ? 0 : typeof s === 'number' ? s : guided ? s.guided : s.unguided;
const fill = (v: unknown, vars: Record<string, string>): unknown =>
  typeof v === 'string' ? v.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m) : v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, vars)])) : v;

/** PlanHarbor change: turn each loop into plain steps for this session. */
const expand = (steps: Step[], guided: boolean, r: () => number): Step[] => steps.flatMap(s => {
  if (!s.loop) return [s];
  const side = guided ? 'guided' : 'unguided', odds = s.loop.runs[side], runs = 1 + weighted(r, odds.map((w, i) => ({ w, i })), x => x.w).i;
  const number = (list: Step[], run: number) => list.map(x => x.props ? { ...x, props: Object.fromEntries(Object.entries(x.props).map(([k, v]) => [k, v === '{run}' ? run : v])) } : x);
  const out: Step[] = [];
  for (let i = 1; i < runs; i++) out.push(...number(s.loop.again, i));
  if (runs > 1 && r() < s.loop.giveUp[side]) return [...out, { wait: [1, 2], exit: 1 } as Step];
  return [...out, ...number(s.loop.done, runs)];
});
const allSteps = (steps: Step[]): Step[] => steps.flatMap(s => s.loop ? [...s.loop.again, ...s.loop.done] : [s]);

function planSession(story: Story, base: string, person: Person, j: Journey, guided: boolean, r: () => number, vars: Record<string, string>, agentSeed = ''): { events: Planned[]; completed: boolean } {
  const ev: Planned[] = [], pace = guided ? story.pace?.guided ?? 1 : story.pace?.unguided ?? 1, g = j.guide ? story.guides?.items[j.guide] : undefined;
  let t = 0, path = '/', completed = true;
  const url = () => base + path;
  const click = (key: string, frustration?: FrustrationType[]) => { t += Math.round(1000 + r() * 3000); ev.push({ offsetMs: t, kind: 'click', key, url: url(), frustration }); };
  ev.push({ offsetMs: 0, kind: 'meta', url: url() });
  for (const s of expand(j.steps, guided, r)) {
    if (s.only && (s.only === 'guided') !== guided) continue;
    if (s.p !== undefined && r() >= s.p) continue;
    if (s.load) { path = String(fill(s.load, vars)); ev.push({ offsetMs: t, kind: 'load', url: url(), props: { load_time: Math.round(300 + r() * 1500) } }); t += 400; }
    if (s.wait) t += Math.round((s.wait[0] + r() * (s.wait[1] - s.wait[0])) * 1000 * pace);
    if (s.click) click(s.click);
    // A typed field is a click on it first (what Features count), then focus and change. The typed text itself is never sent.
    if (s.type) { click(s.type); ev.push({ offsetMs: t + 200, kind: 'focus', key: s.type, url: url() }, { offsetMs: t + 900, kind: 'change', key: s.type, url: url() }); t += 1100; }
    if (s.track) { t += 60; ev.push({ offsetMs: t, kind: 'track', name: s.track, url: url(), props: fill(s.props ?? {}, vars) as Record<string, unknown> }); }
    if (s.object) { t += 40; ev.push({ offsetMs: t, kind: 'object', url: url(), object: fill(s.object, vars) as Step['object'] }); }
    if (s.guide !== undefined && guided && g?.guideId && g.stepIds[s.guide]) {
      const stepId = g.stepIds[s.guide], dwell = Math.round(3000 + r() * 5000);
      t += 50; ev.push({ offsetMs: t, kind: 'guide', url: url(), guide: { type: 'guideSeen', guideId: g.guideId, stepId, durationMs: 0 } });
      t += dwell; ev.push({ offsetMs: t, kind: 'guide', url: url(), guide: { type: r() < (s.dismiss ?? 0) ? 'guideDismissed' : 'guideAdvanced', guideId: g.guideId, stepId, durationMs: dwell } });
    }
    if (s.stuck && r() < split(s.stuck.chance, guided)) {
      for (let i = 0; i < 4; i++) { t += 230; ev.push({ offsetMs: t, kind: 'click', key: s.stuck.on, url: url(), frustration: i === 3 ? ['rageClick'] : undefined }); }
      click(s.stuck.on, ['deadClick']);
      if (s.stuck.help) { const back = path; t += Math.round(1500 + r() * 3500); path = s.stuck.help; ev.push({ offsetMs: t, kind: 'load', url: url(), props: { load_time: 600 } }); t += Math.round((30 + r() * 60) * 1000 * pace); if (r() >= split(s.stuck.giveUp, guided)) { path = back; ev.push({ offsetMs: t, kind: 'load', url: url(), props: { load_time: 500 } }); t += 400; } else { completed = false; break; } }
      else if (r() < split(s.stuck.giveUp, guided)) { completed = false; break; }
    }
    if (s.exit !== undefined && r() < split(s.exit, guided)) { completed = false; break; }
  }
  // Balboa change: an AI assistant conversation, from its own random source so the rest of the plan (and sent.json keys) never move.
  if (j.agent && story.agent && agentSeed) {
    const ra = rng(agentSeed), a = story.agent, cfg = j.agent;
    if (ra() < (cfg.p ?? 1)) {
      const mine = a.exchanges.filter(x => !x.roles || x.roles.includes(person.role)), conv = 'conv_' + Math.floor(ra() * 36 ** 10).toString(36);
      const turns = cfg.turns[0] + Math.floor(ra() * (cfg.turns[1] - cfg.turns[0] + 1)), model = pick(ra, a.models), at = base + a.url;
      const used = new Set<number>(); let msg = 0; t += 1500;
      for (let i = 0; i < turns && used.size < mine.length; i++) {
        let n = Math.floor(ra() * mine.length); while (used.has(n)) n = (n + 1) % mine.length; used.add(n);
        const x = mine[n], id = () => `msg_${conv.slice(5)}_${++msg}`, common = { agentId: a.agentId, conversationId: conv };
        ev.push({ offsetMs: t, kind: 'agent', name: 'prompt', url: at, props: { ...common, messageId: id(), content: fill(x.prompt, vars), suggestedPrompt: !!x.suggested } });
        t += Math.round(1200 + ra() * 2600);
        const respId = id();
        ev.push({ offsetMs: t, kind: 'agent', name: 'agent_response', url: at, props: { ...common, messageId: respId, content: fill(x.response, vars), agentModelsUsed: [model], toolsUsed: x.tools } });
        t += Math.round(6000 + ra() * 20000);
        const roll = ra();
        // Balboa change: a reply where the agent can't help draws mostly negative reactions.
        const pos = x.neg ? 0.05 : cfg.react.positive, neg = x.neg ? 0.6 : cfg.react.negative;
        if (roll < pos + neg) { ev.push({ offsetMs: t, kind: 'agent', name: 'user_reaction', url: at, props: { ...common, messageId: respId, content: roll < pos ? 'positive' : 'negative' } }); t += 1500; }
      }
    }
  }
  return { events: ev.sort((a, b) => a.offsetMs - b.offsetMs), completed };
}

/** Every session of one simulated day. The same (seed, day) always gives the same plan. */
export function planDay(story: Story, catalog: Catalog, day: number): Session[] {
  const date = Date.parse(story.start) + day * DAY, launch = story.guides?.launch ? Date.parse(story.guides.launch) : Infinity, ready = Object.values(story.guides?.items ?? {}).every(g => g.guideId && g.stepIds.length), launched = date >= launch && ready; // PlanHarbor change: no guide effect without a real guide
  const weekend = [0, 6].includes(new Date(date).getUTCDay()) || story.quietDays?.includes(new Date(date).toISOString().slice(0, 10)) ? 0.15 : 1, base = catalog.appBaseUrl.replace(/\/$/, ''), out: Session[] = [];
  const [lo, hi] = story.population.visitsPerDay ?? [1, 3];
  let n = 0;
  for (const person of people(story)) {
    const r = rng(`${story.seed}:${day}:${person.id}`);
    const rate = launched && person.account.visitRateAfterLaunch !== undefined ? person.account.visitRateAfterLaunch : person.account.visitRate;
    if (r() > Math.min(1, rate * weekend * (story.volume ?? 1))) continue;
    const mine = story.journeys.filter(j => j.roles.includes(person.role) && (!j.accounts || j.accounts.includes(person.account.id)) && (!j.flag || !!person.account.flags?.[j.flag.key] === j.flag.value));
    if (!mine.length) continue;
    const visits = lo + Math.floor(r() * (hi - lo + 1)), clock = { at: r() * 0.2 };
    for (let k = 0; k < visits; k++) {
      const j = weighted(r, mine, x => x.weight), canSee = !story.guides?.releases || story.guides.releases.includes(String(person.account.metadata?.release_version)), guided = launched && !person.holdout && canSee && !!j.guide;
      const w = story.caseWords ?? ['CASE'], g = day * 220 + n;
      const vars = { case: `${w[g % w.length]}-${10 + Math.floor(g / w.length) % 90}`, doc: `REC-${100000 + day * 2000 + n++}`, visitor: person.id, account: person.account.id, role: person.role, ...Object.fromEntries(Object.entries(story.vars ?? {}).map(([k, list]) => [k, pick(r, list)])) }; // Balboa change: story.vars
      const made = planSession(story, base, person, j, guided, r, vars, `${story.seed}:agent:${day}:${person.id}:${k}`), durationMs = made.events.at(-1)!.offsetMs + 2000;
      // One person's sessions follow each other and never overlap: interleaved attempts would scramble funnels.
      const startFraction = Math.min(0.999, clock.at); clock.at += durationMs / (3 * 3_600_000) + 0.02 + r() * 0.15;
      out.push({ key: `${day}:${person.id}:${j.id}:${k}`, day, visitorId: person.id, accountId: person.account.id, journey: j.id, guided, completed: made.completed, startFraction, durationMs, events: made.events, person });
    }
  }
  return out.sort((a, b) => a.startFraction - b.startFraction);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Raw events
// ---------------------------------------------------------------------------------------------------------------------------------
/** The clicked element as the agent would report it: itself and every parent up to BODY, with only attributes Pendo collects. */
export function targetOf(e: CatalogElement, customAttribute: string): PendoTarget {
  const node = (tag: string, id = '', classes: string[] = [], attrs: Record<string, string> = {}, parentElem?: PendoTarget): PendoTarget =>
    ({ tag: tag.toUpperCase(), id, cls: classes.join(' '), title: attrs.title ?? null, attrs, myIndex: 0, childIndex: 0, parentElem });
  let parent: PendoTarget = node('BODY');
  for (const a of [...(e.ancestors ?? [])].reverse()) parent = node(a.tag, a.id, a.classes, a.attrs ?? {}, parent);
  const attrs = { ...(e.attrs ?? {}), ...(e.pendoId ? { [customAttribute]: e.pendoId } : {}) };
  return { ...node(e.tag, e.id, e.classes, attrs, parent), txt: e.text ?? '' };
}

export function toWire(story: Story, catalog: Catalog, s: Session, startMs: number, rand: () => number): AgentEvent[] {
  const attr = catalog.customAttribute ?? 'data-pendo-id', byKey = new Map(catalog.elements.map(e => [e.key, e]));
  const tabId = agentId(rand), sessionId = agentId(rand), seq = new Sequence();
  const ctx = (url: string): EventContext => ({ visitorId: s.visitorId, accountId: s.accountId, url, tabId, frameId: tabId, sessionId });
  return s.events.map(e => {
    const time = startMs + e.offsetMs, c = ctx(e.url);
    switch (e.kind) {
      case 'meta': return metaEvent(time, c, s.person.visitor, s.person.accountMeta, seq);
      case 'load': return loadEvent(time, c, Number(e.props?.load_time ?? 800), seq);
      case 'track':
        if (!story.trackEvents.includes(e.name!)) throw new Error(`"${e.name}" is not a designated track event (story.trackEvents). Model it as a click or page view, or designate it.`);
        return trackEvent(e.name!, time, c, e.props ?? {}, seq);
      case 'object': return objectMetadataEvent(time, c, e.object!, seq);
      case 'guide': return guideEvent(e.guide!.type, time, c, e.guide!, seq);
      case 'agent': return agentEvent(e.name as 'prompt' | 'agent_response' | 'user_reaction', time, c, e.props ?? {}, seq);
      default: {
        const el = byKey.get(e.key!);
        if (!el) throw new Error(`Element "${e.key}" is not in the catalog`);
        const ev = uiEvent(e.kind, time, c, targetOf(el, attr), seq);
        return e.frustration?.length ? withFrustration(ev, e.frustration) : ev;
      }
    }
  });
}

// A Pendo page rule as a test on a URL path: the rule for /documents/process/<anything> matches /documents/process/123.
// Balboa change: GitHub Pages apps route with hash fragments, which Pendo records as /repo#!/page, so a #!/ or #/ route stays in the match.
export const pageMatches = (rule: string, path: string) =>
  new RegExp('^' + rule.replace(/^\/\/\*/, '').replace(/\/$/, '').split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/?#]+') + '/?$').test(path.replace(/\?.*$/, '').replace(/#(?!!?\/).*$/, '') || '/');

/** Everything the story refers to must exist and be taggable. Returns problems in plain words. */
export function check(story: Story, catalog: Catalog): string[] {
  const rules = chooseRules(catalog), bad = [...rules.problems], keys = new Set(catalog.elements.map(e => e.key)), attr = catalog.customAttribute ?? 'data-pendo-id';
  const declared = new Set((catalog.trackEvents ?? []).map(t => t.name));
  for (const j of story.journeys) allSteps(j.steps).forEach((s, i) => {
    const at = `${j.id} step ${i + 1}`;
    for (const k of [s.click, s.type, s.stuck?.on].filter(Boolean) as string[]) if (!keys.has(k)) bad.push(`${at}: element "${k}" is not in the catalog`);
    for (const p of [s.load, s.stuck?.help].filter(Boolean) as string[]) { const path = p.replace(/\{\w+\}/g, 'x'); if (!rules.pages.some(r => pageMatches(r.rule, path))) bad.push(`${at}: page "${p}" matches no page rule`); }
    if (s.track && !story.trackEvents.includes(s.track)) bad.push(`${at}: "${s.track}" is not in story.trackEvents (only designated names are sent as track events)`);
    if (s.track && declared.size && !declared.has(s.track)) bad.push(`${at}: the app does not send track event "${s.track}" (catalog.trackEvents)`);
    if (s.guide !== undefined && !j.guide) bad.push(`${at}: guide step without a journey guide`);
  });
  return bad;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------------------------------------------------------------
const BATCH = 20, SPAN_MS = 20_000;

/**
 * Pendo files events on the day they arrive and re-times each request so its newest event lands at the moment of arrival. So a day's
 * sessions are placed in the last `windowMs` before now, each visitor's events go out in time order, cut into requests of at most
 * SPAN_MS of activity, and each request waits as long as the activity it carries. Visitors are independent and are sent side by side.
 */
export async function send(story: Story, catalog: Catalog, sessions: Session[], opt: { appKey: string; blocked: string[]; windowMs: number; statePath: string; fetchImpl?: typeof fetch; pause?: (ms: number) => Promise<void> }) {
  if (!opt.appKey) throw new Error('No app key. Put the demo app key in config.local.json.');
  if (opt.blocked.includes(opt.appKey)) throw new Error('Refusing to send: this app key is on the blocked list.');
  const sent: Record<string, number> = existsSync(opt.statePath) ? JSON.parse(readFileSync(opt.statePath, 'utf8')) : {};
  // Balboa change: a session's agent events are tracked under "<key>:agent", so a session sent before conversations existed
  // gets only its conversation on a re-run, and nothing is sent twice.
  const hasAgent = (s: Session) => s.events.some(e => e.kind === 'agent');
  for (const s of sessions) if (s.key in sent && hasAgent(s) && !(`${s.key}:agent` in sent)) s.events = s.events.filter(e => e.kind === 'agent' || e.kind === 'meta');
  const todo = sessions.filter(s => !(s.key in sent) || (hasAgent(s) && !(`${s.key}:agent` in sent))), now = Date.now(), byVisitor = new Map<string, AgentEvent[]>();
  for (const s of todo) {
    const start = Math.min(now - opt.windowMs + s.startFraction * opt.windowMs, now - s.durationMs - 1000);
    const list = byVisitor.get(s.visitorId) ?? [];
    list.push(...toWire(story, catalog, s, start, rng(`${story.seed}:${s.key}`)));
    byVisitor.set(s.visitorId, list);
  }
  const doFetch = opt.fetchImpl ?? fetch, pause = opt.pause ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const gapCap = (story.keepGapsSeconds ?? 0) * 1000, totals: Record<string, number> = {};
  const sendVisitor = async (list: AgentEvent[]) => {
    list.sort((a, b) => a.browser_time - b.browser_time);
    for (let i = 0; i < list.length;) {
      let j = i;
      while (j < list.length && j - i < BATCH && list[j].browser_time - list[i].browser_time <= SPAN_MS) j++;
      const batch = list.slice(i, j), idle = gapCap && i > 0 ? Math.min(gapCap, Math.max(0, batch[0].browser_time - list[i - 1].browser_time)) : 0;
      if (i > 0) await pause(batch.at(-1)!.browser_time - batch[0].browser_time + 250 + idle);
      for (const beacon of ['ptm', 'track', 'guide', 'agentic'] as const) {
        const evs = batch.filter(e => beaconOf(e) === beacon);
        if (!evs.length) continue;
        const req = await beaconRequest(beacon, opt.appKey, evs, Math.max(...evs.map(e => e.browser_time)));
        let res: Response | undefined;
        for (let attempt = 0; !res; attempt++) {
          try { res = await doFetch(req.url, { method: req.method, body: req.body, headers: req.body ? { 'content-type': 'application/json' } : undefined }); if (res.status >= 500 && attempt < 5) res = undefined; }
          catch (err) { if (attempt >= 5) throw err; }
          if (!res) await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
        }
        if (!res.ok) throw new Error(`${beacon} request failed: HTTP ${res.status}`);
        for (const e of evs) totals[e.type] = (totals[e.type] ?? 0) + 1;
      }
      i = j;
    }
  };
  const queue = [...byVisitor.values()];
  await Promise.all(Array.from({ length: 400 }, async () => { for (let l = queue.shift(); l; l = queue.shift()) await sendVisitor(l); }));
  for (const s of todo) { sent[s.key] = sent[s.key] ?? now; if (hasAgent(s)) sent[`${s.key}:agent`] = now; }
  mkdirSync(dirname(opt.statePath), { recursive: true });
  writeFileSync(opt.statePath, JSON.stringify(sent, null, 1));
  return { sessions: todo.length, skippedAlreadySent: sessions.length - todo.length, eventsByType: totals };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------------------------------------------------------------
if (process.argv[1]?.endsWith('injector.ts')) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (n: string, d?: string) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : d; };
  const storyPath = opt('story'), catalogPath = opt('catalog');
  if (!['check', 'plan', 'send'].includes(cmd) || !storyPath || !catalogPath) { console.log('usage: injector.ts check|plan|send --story story.json --catalog catalog.json [--day N] [--wave N] [--window-hours H] [--yes]'); process.exit(1); }
  const story = JSON.parse(readFileSync(storyPath, 'utf8')) as Story, catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as Catalog;
  const problems = check(story, catalog);
  if (problems.length) { console.error('Not ready:\n' + problems.map(p => '  - ' + p).join('\n')); process.exit(2); }
  if (cmd === 'check') { console.log('Story and catalog agree: every element has a unique rule, every page a page rule, every track event is designated.'); process.exit(0); }
  const day = opt('day') !== undefined ? Number(opt('day')) : Math.floor((Date.now() - Date.parse(story.start)) / DAY);
  if (opt('day') === undefined && (day < 0 || day >= story.days)) { console.log(`Day ${day} is outside the run (0 to ${story.days - 1} from ${story.start}). Nothing to do.`); process.exit(0); }
  const wave = opt('wave');
  if (wave) story.seed = `${story.seed}:wave${wave}`; // an extra pass over the same day with different visits
  const sessions = planDay(story, catalog, day);
  if (wave) for (const s of sessions) s.key = `w${wave}:${s.key}`;
  const count: Record<string, number> = {}, tracks: Record<string, number> = {};
  for (const s of sessions) for (const e of s.events) { count[e.kind] = (count[e.kind] ?? 0) + 1; if (e.kind === 'track') tracks[e.name!] = (tracks[e.name!] ?? 0) + 1; }
  console.log(`Day ${day} (${new Date(Date.parse(story.start) + day * DAY).toISOString().slice(0, 10)}), story ${story.story}, subscription ${story.subscriptionId}, app ${story.appId}`);
  console.log(`${sessions.length} sessions from ${new Set(sessions.map(s => s.visitorId)).size} visitors`);
  console.log('raw events:   ' + ['load', 'click', 'focus', 'change', 'meta', 'object', 'guide', 'agent'].map(k => `${k} ${count[k] ?? 0}`).join(', '));
  console.log('track events: ' + (Object.entries(tracks).map(([k, v]) => `${k} ${v}`).join(', ') || 'none') + `   (designated: ${story.trackEvents.join(', ') || 'none'})`);
  for (const j of story.journeys) for (const g of [false, true]) { const a = sessions.filter(s => s.journey === j.id && s.guided === g); if (a.length) console.log(`journey ${j.id} ${g ? 'guided  ' : 'unguided'}: ${a.length} attempts, ${Math.round(100 * a.filter(s => s.completed).length / a.length)}% complete`); }
  // PlanHarbor change: runs of the repeated page per case.
  const runs = (list: Session[]) => { const n = list.map(s => s.events.filter(e => e.kind === 'track' && e.name === 'prior_dose_run').length).filter(Boolean); return n.length ? `${(n.reduce((a, b) => a + b, 0) / n.length).toFixed(2)} runs per case (${n.length} cases)` : 'no cases'; };
  console.log(`prior-dose check, saw guide: ${runs(sessions.filter(s => s.guided))}; did not see guide: ${runs(sessions.filter(s => !s.guided))}`);
  if (cmd === 'plan') { console.log('\nDry run only. Nothing was sent.'); process.exit(0); }
  if (story.sendEnabled !== true) { console.error('Sending is locked: story.sendEnabled is not true.'); process.exit(3); }
  const cfgPath = join(dirname(storyPath), 'config.local.json'), cfg = existsSync(cfgPath) ? JSON.parse(readFileSync(cfgPath, 'utf8')) : {};
  const key: string = cfg.appKey ?? '';
  console.log(`\nTarget app key ends in ...${key.slice(-4)} (${(cfg.blockedAppKeys ?? []).length} blocked keys on file)`);
  if (!rest.includes('--yes')) { console.log('Nothing sent. Confirm the key with the user, then re-run with --yes.'); process.exit(0); }
  console.log(await send(story, catalog, sessions, { appKey: key, blocked: cfg.blockedAppKeys ?? [], windowMs: Number(opt('window-hours', '3')) * 3_600_000, statePath: join(dirname(storyPath), 'state', 'sent.json') }));
}
