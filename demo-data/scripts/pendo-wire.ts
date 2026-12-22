/**
 * Pendo's web agent on the wire: the events it sends and the requests that carry them, built exactly as agent 2.345.0 builds them, so
 * events the injector sends for a mocked visitor are indistinguishable in Pendo from a real visitor's.
 *
 * The shapes are copied from Raw Events in a real subscription (an `identify`, `meta`, `load`, `focus` and `change` from the Studio's
 * own agent) and from the agent's source (`@pendo/agent`): a batch is a JSON array, zlib-deflated, then base64url-encoded (`jzb`), and
 * goes to `<host>/data/<beacon>.gif/<apiKey>?v=<version>&ct=<now>&jzb=…`, or is POSTed as `{"events": jzb}` when it is too long for a
 * query string. Fields Pendo adds on receipt (`receivedTime`, `remoteIp`, `userAgent`, `location`, `id`…) are never sent.
 *
 * Track events are the exception, not the rule: everything a browser records by itself (load, click, focus, change, meta, identify)
 * goes out as that raw event on the ptm beacon, and only names the story designates go out as `track`. Frustration is the agent's own too: it decides on the
 * visitor's device and writes the verdict onto the click or page load (`frustrationTypes`, and `errorClickLog` for an error click), so
 * Pendo's rage, dead and error click charts count only events that carry it (`withFrustration`). Session replay rides on `/data/rec`
 * (`pendo-replay-wire.ts`) and is tied to these events by the `recordingId` they carry.
 *
 * Pure apart from `CompressionStream` (Deno and Node 18+), so the edge functions and the tests use the same code.
 */

export const AGENT_VERSION = '2.345.0';

/**
 * What the agent's FrustrationEvent module can call a click or a page load (agent 2.345.0, read from its source):
 *  - `rageClick`: the 4th click in a row, each within 1000 ms and 30 px of the one before it;
 *  - `deadClick`: a click on something that is not a link, field or text selection, with no page change (DOM mutation, scroll, selection,
 *    full-screen or visibility change) within 500 ms;
 *  - `errorClick`: a click whose target (or the active element) is followed within 100 ms by a script error; it also carries the error
 *    text in `errorClickLog` (cut at 1500 characters), and only when the app's `errorClickLogging` flag is on;
 *  - `uTurn`: a page load back on the page the visitor was on two loads ago, within 7 s of leaving it.
 */
export type FrustrationType = 'rageClick' | 'deadClick' | 'errorClick' | 'uTurn';
export const DATA_HOST = 'https://data.pendo.io';
/** The agent switches to POST when the encoded batch would make the URL longer than this. */
export const URL_MAX_JZB = 1_900;

export type Beacon = 'ptm' | 'track' | 'guide' | 'poll' | 'agentic';

/** One element of a click, focus or change target, and its parents up to `BODY`: what Pendo's Feature rules match against. */
export interface PendoTarget {
  tag: string;
  id: string;
  cls: string;
  title: string | null;
  attrs: Record<string, string>;
  myIndex: number;
  childIndex: number;
  /** Text of the element itself; absent on its parents. */
  txt?: string;
  parentElem?: PendoTarget;
}

/** Where an event happens and who does it: the fields every event carries. */
export interface EventContext {
  visitorId: string;
  accountId: string;
  url: string;
  tabId: string;
  frameId: string;
  sessionId: string;
  channel?: string;
  recordingId?: string;
}

export interface AgentEvent {
  track_event_name?:string;
  eventProperties?:Record<string,unknown>;
  type: string;
  browser_time: number;
  visitor_id: string;
  account_id: string;
  url: string;
  props: Record<string, unknown>;
  parentTabId: null;
  tabId: string;
  frameId: string;
  sessionId: string;
  utm: { channel: string };
  sequence: number;
  bytes: number;
  recordingId?: string;
  recordingSessionId?: string;
  /** The agent's verdict on a click or page load (`FrustrationType`); added after the event is built, so `bytes` does not count it. */
  frustrationTypes?: FrustrationType[];
  /** An `errorClick`'s error text, as the agent writes it: "Uncaught Error: <message>". */
  errorClickLog?: string;
}

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A 16-character id like the agent's `tabId`, `frameId` and `sessionId`, from a random source (seeded in the generator). */
export function agentId(random: () => number): string {
  let id = '';
  for (let at = 0; at < 16; at += 1) id += ID_CHARS[Math.floor(random() * ID_CHARS.length) % ID_CHARS.length];
  return id;
}

/** Counts events per tab, as the agent's `sequence` does. `from` carries on after a session's own events (a survey shown at its end). */
export class Sequence {
  private next: number;
  constructor(next = 0) { this.next = next; }
  take(): number { return this.next++; }
}

function finish(type: string, time: number, context: EventContext, props: Record<string, unknown>, sequence: Sequence): AgentEvent {
  const event: AgentEvent = {
    type,
    browser_time: Math.round(time),
    visitor_id: context.visitorId,
    account_id: context.accountId,
    url: context.url,
    props,
    parentTabId: null,
    tabId: context.tabId,
    frameId: context.frameId,
    sessionId: context.sessionId,
    utm: { channel: context.channel ?? 'Direct' },
    sequence: sequence.take(),
    bytes: 0,
    // The recorder marks every one of the visitor's events with the recording they happened in, except `identify` (agent `_markEvents`).
    ...(context.recordingId && type !== 'identify' ? { recordingId: context.recordingId, recordingSessionId: context.recordingId } : {}),
  };
  // The agent reports each event's own size; measured with a placeholder of the field's width.
  event.bytes = utf8Length(JSON.stringify({ ...event, bytes: 1000 }));
  return event;
}

/**
 * The event as the agent sends it once it has called it frustrating: the same event with `frustrationTypes` (and `errorClickLog` for an
 * error click). `bytes` stays as it was built: the agent measures an event before the verdict is added (a real error click in agent
 * 2.345.0 reports the same size as the click beside it without one).
 */
export function withFrustration(event: AgentEvent, types: readonly FrustrationType[], errorMessage?: string): AgentEvent {
  const known = event.frustrationTypes ?? [];
  const merged = [...known, ...types.filter((type) => !known.includes(type))];
  const result: AgentEvent = { ...event, frustrationTypes: merged };
  if (merged.includes('errorClick')) {
    const message = (errorMessage ?? event.errorClickLog ?? 'Script error.').replace(/^Uncaught Error: /, '');
    result.errorClickLog = `Uncaught Error: ${message}`.slice(0, 1500);
  }
  return result;
}

export function loadEvent(time: number, context: EventContext, loadTimeMs: number, sequence: Sequence): AgentEvent {
  return finish('load', time, context, { load_time: loadTimeMs }, sequence);
}

/** A visitor taking an identity: from anonymous on first load, or from one account to another (a consultant working in two). */
export function identifyEvent(time: number, context: EventContext, previous: { visitorId: string; accountId: string }, sequence: Sequence): AgentEvent {
  return finish('identify', time, context, {
    old_visitor_id: previous.visitorId,
    old_account_id: previous.accountId,
    visitor_id: context.visitorId,
    account_id: context.accountId,
  }, sequence);
}

/** The metadata the snippet passes to `pendo.initialize`, as the agent sends it. `date` is the agent's dd/MM/yyyy. */
export function metaEvent(time: number, context: EventContext, visitor: Record<string, unknown>, account: Record<string, unknown>, sequence: Sequence): AgentEvent {
  const day = new Date(time);
  const date = `${String(day.getUTCDate()).padStart(2, '0')}/${String(day.getUTCMonth() + 1).padStart(2, '0')}/${day.getUTCFullYear()}`;
  return finish('meta', time, context, {
    visitor: { id: context.visitorId, ...visitor },
    account: { id: context.accountId, ...account },
    parentAccount: {},
    date,
    version: `${AGENT_VERSION}_prod-io`,
  }, sequence);
}

/** A click, focus, change or submit on an element. */
export function uiEvent(type: 'click' | 'focus' | 'change' | 'submit', time: number, context: EventContext, target: PendoTarget, sequence: Sequence): AgentEvent {
  return finish(type, time, context, { target }, sequence);
}

/** Matches pendo.track(name, properties, eventProperties), including object-identifying event properties. */
export function trackEvent(name:string,time:number,context:EventContext,properties:Record<string,unknown>,sequence:Sequence):AgentEvent {
  const event={...finish('track',time,context,properties,sequence),track_event_name:name,eventProperties:{...properties}};
  event.bytes=utf8Length(JSON.stringify({...event,bytes:1000}));
  return event;
}

/** What `pendo.objectMetadata(objectId, type, metadata)` records: descriptive attributes of one business object, on the ptm beacon. */
export function objectMetadataEvent(time: number, context: EventContext, object: { id: string; type: string; metadata: Record<string, unknown> }, sequence: Sequence): AgentEvent {
  return finish('objectMetadata', time, context, { objectId: object.id, type: object.type, metadata: object.metadata }, sequence);
}

export type GuideEventType = 'guideSeen' | 'guideAdvanced' | 'guideDismissed' | 'guideActivity';

/** A guide event, as the agent's `createGuideEvent` builds it. `reason` is how the guide came up ("auto", "badge", "launcher"…). */
export function guideEvent(type: GuideEventType, time: number, context: EventContext, guide: {
  guideId: string; stepId: string; reason?: string; durationMs?: number; language?: string;
  destinationStepId?: string; dismissCount?: number; uiElement?: { id: string; type: string; actions: unknown[] };
}, sequence: Sequence): AgentEvent {
  // As the agent's `ug`/`og`/`rg` build them: a step seen carries `reason` (how it came up); an advance or dismissal carries
  // `seen_reason` instead, never both. Every one carries `duration`: 0 when seen, the time on the step when it is left (the agent's
  // `pg` fills it from the step's last-seen time), which is what Pendo's time on guide and its completions are counted from.
  const leaving = type === 'guideAdvanced' || type === 'guideDismissed';
  const props: Record<string, unknown> = {
    guide_id: guide.guideId,
    guide_step_id: guide.stepId,
    ...(leaving ? { seen_reason: guide.reason ?? 'auto' } : { reason: guide.reason ?? 'auto' }),
    ...(guide.language ? { language: guide.language } : {}),
  };
  if (type === 'guideAdvanced' && guide.destinationStepId) props.destination_step_id = guide.destinationStepId;
  if (typeof guide.dismissCount === 'number' && (type === 'guideAdvanced' || type === 'guideDismissed')) props.dismiss_count = guide.dismissCount;
  if (type === 'guideActivity' && guide.uiElement) {
    props.ui_element_id = guide.uiElement.id;
    props.ui_element_type = guide.uiElement.type;
    props.ui_element_actions = guide.uiElement.actions;
  }
  props.duration = Math.max(0, Math.round(guide.durationMs ?? 0));
  return finish(type, time, context, props, sequence);
}

/** As the agent's poll `response` builds it; `poll_type` only when the guide's poll has one (a Sentiment survey's items do not). */
export function pollResponseEvent(time: number, context: EventContext, poll: { guideId: string; stepId: string; pollId: string; response: number | string; pollType?: string; durationMs?: number }, sequence: Sequence): AgentEvent {
  return finish('pollResponse', time, context, {
    guide_id: poll.guideId,
    guide_step_id: poll.stepId,
    poll_id: poll.pollId,
    poll_response: poll.response,
    ...(poll.pollType ? { poll_type: poll.pollType } : {}),
    ...(typeof poll.durationMs === 'number' ? { duration: Math.round(poll.durationMs) } : {}),
  }, sequence);
}

// ---------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
  return bytes;
}

async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const output = new Response(bytes as BodyInit).body!.pipeThrough(stream);
  return new Uint8Array(await new Response(output).arrayBuffer());
}

/** The agent's `compress(value, "binary")`: JSON, UTF-8, zlib deflate, as bytes (the body of a `/data/rec` POST). */
export async function deflateJson(value: unknown): Promise<Uint8Array> {
  const json = typeof value === 'string' ? value : JSON.stringify(value);
  return through(new TextEncoder().encode(json), new CompressionStream('deflate'));
}

/** The agent's `compress`: JSON, UTF-8, zlib deflate, base64url. */
export async function jzb(value: unknown): Promise<string> {
  const json = typeof value === 'string' ? value : JSON.stringify(value);
  return base64Url(await through(new TextEncoder().encode(json), new CompressionStream('deflate')));
}

/** The reverse, for tests and for reading back what was sent. */
export async function unjzb(encoded: string): Promise<unknown> {
  const bytes = await through(fromBase64Url(encoded), new DecompressionStream('deflate'));
  return JSON.parse(new TextDecoder().decode(bytes));
}

export interface BeaconRequest {
  method: 'GET' | 'POST';
  url: string;
  body?: string;
}

/**
 * The `ct` a request carries. Pendo stamps what a request holds with its server clock at arrival minus `ct`, added to each event's own
 * `browser_time`: so an event's time in Pendo is only where it happened when `ct` is the clock of the moment of sending. A session with a
 * replay (`shift` set) sends that clock minus its one shift for every beacon and chunk, so its events, its guide events and its replay
 * (whose own times are `browser_time`s too) all land in one time frame, and the event log beside the replay follows the replay.
 * A session sent late has a shift too (`pendo-live.ts` `shiftLate`: from one moment shared by the whole send, so it lands around the moment of
 * sending), never one fixed `ct`: a fixed `ct` stamps each beacon by when its own request arrived, and a session's beacons and chunks are sent
 * seconds apart. Everything else keeps `sentAt`, the time the agent
 * would have sent it: what Pendo counts on the day it arrives.
 */
export function clockOf(sentAt: number, shift: number | undefined, now: number): number {
  return shift === undefined ? sentAt : now - shift;
}

/**
 * The request the agent would make for a batch: a GET with `jzb` in the query when it is short enough, else a POST of `{"events": jzb}`
 * with the encoded length as `s`. `ct` is the client clock at send time; for an event sent later than it happened, pass the time it
 * would have been sent (`sentAt`), so the gap between `ct` and `browser_time` is what a real browser's would be.
 */
export async function beaconRequest(beacon: Beacon, apiKey: string, events: readonly AgentEvent[], sentAt: number, host: string = DATA_HOST): Promise<BeaconRequest> {
  const encoded = await jzb(events);
  const base = `${host}/data/${beacon==='track'?'ptm':beacon}.gif/${apiKey}`;
  const track=beacon==='track'?'&type=track':'';
  if (encoded.length <= URL_MAX_JZB) {
    return { method: 'GET', url: `${base}?v=${AGENT_VERSION}&ct=${Math.round(sentAt)}${track}&jzb=${encoded}` };
  }
  return { method: 'POST', url: `${base}?v=${AGENT_VERSION}&ct=${Math.round(sentAt)}${track}&s=${encoded.length}`, body: JSON.stringify({ events: encoded }) };
}

/** Agent Analytics: what `pendo.trackAgent(type, props)` records (props: agentId, conversationId, messageId, content, …), on `agentic.gif`. */
export function agentEvent(type: 'prompt' | 'agent_response' | 'user_reaction', time: number, context: EventContext, props: Record<string, unknown>, sequence: Sequence): AgentEvent {
  return finish(type, time, context, props, sequence);
}

// ---------------------------------------------------------------------------
// Agent Analytics' server-side Conversations API
// ---------------------------------------------------------------------------

/**
 * One agent event as Pendo's Conversations API takes it (`POST <data host>/data/agentic`, header `x-pendo-integration-key` with the
 * app's Track Event shared secret): `{ type, visitor_id, account_id?, timestamp, props, context? }`. Read from Pendo's own
 * agent-analytics setup guide (path D) and the event validator in Agent Analytics' setup, which says: `messageId` a string (a reaction
 * reuses the response's), `toolsUsed` an array, a reaction's `content` exactly "positive", "negative" or "unreact" with free text in
 * `agentUserReactionComments`, an integer timestamp in milliseconds, never older than 7 days and never more than 30 minutes ahead.
 */
export interface ConversationBody {
  type: 'prompt' | 'agent_response' | 'user_reaction';
  visitor_id: string;
  account_id?: string;
  timestamp: number;
  props: Record<string, unknown>;
  context?: { userAgent?: string; url?: string };
}

/** The properties only the beacon path carries (ours, not Pendo's), left out of a Conversations API event. */
const BEACON_ONLY_PROPS = new Set(['intent']);

export function conversationBody(event: Pick<AgentEvent, 'type' | 'visitor_id' | 'account_id' | 'browser_time' | 'props' | 'url'>, userAgent?: string): ConversationBody {
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event.props)) {
    if (BEACON_ONLY_PROPS.has(key)) continue;
    // A flag is sent only when it is true (the guide says "omit it, never a placeholder"); `toolsUsed` is always an array.
    if (key === 'fileUploaded' && value !== true) continue;
    props[key] = key === 'toolsUsed' ? (Array.isArray(value) ? value : []) : value;
  }
  return {
    type: event.type as ConversationBody['type'],
    visitor_id: event.visitor_id,
    ...(event.account_id ? { account_id: event.account_id } : {}),
    timestamp: Math.round(event.browser_time),
    props,
    ...(userAgent || event.url ? { context: { ...(userAgent ? { userAgent } : {}), ...(event.url ? { url: event.url } : {}) } } : {}),
  };
}

/** Where a region's Conversations API is (`https://data.eu.pendo.io/data/agentic`). */
export function conversationsEndpoint(host: string = DATA_HOST): string {
  return `${host}/data/agentic`;
}

/** Which beacon an event goes on. */
export function beaconOf(event: Pick<AgentEvent, 'type'>): Beacon {
  if(event.type==='track')return 'track';
  if (event.type === 'prompt' || event.type === 'agent_response' || event.type === 'user_reaction') return 'agentic';
  if (event.type.startsWith('guide')) return 'guide';
  if (event.type === 'pollResponse') return 'poll';
  return 'ptm';
}
