// Board / list cards: ONE card per caller. Pure (no database, no 'server-only'), so node:test runs it:
//   node --experimental-strip-types --test tests/dashboard/crm-cards.test.ts
// lib/crm.ts loads the rows (lib/db.ts loadCardRows) and calls these functions.
//
// Grouping (key = last 10 phone digits; rows without one are their own card):
// - Inbound calls on one phone split into callers with callerGroups (family lines never merge).
// - A caller group joins the NEWEST website lead on that phone when the phone has one named
//   caller, or the caller's name equals the lead's name. Two website leads never merge.
// Stage:
// - outbound: the lead's stored stage, visit-aware (leadFromRow).
// - inbound: attention if any call is open (crm_status <> 'complete'); else booked if a call's
//   visit is still live; else closed.
// - both: attention if any inbound call is open; else booked if the lead is booked or an inbound
//   call's visit is live; else the lead's stage.

import { emptyStageCounts, LEAD_STAGES, type BoardPage, type CallerKind, type CardPage, type Lead, type LeadCard, type LeadStage, type LeadStats, type StageColumn } from '../components/dashboard/dashboard-data.ts';
import { addDays, callerGroups, clinicDay, clinicTimeToUtc, isSingleCallerPhone, normalizeName, phoneLast10, phoneSearchDigits, smsNeedsStaff, stageWithVisits, timeOf, type LiveVisitIndex } from './crm-shape.ts';
import { resolveDateRange, smartRecentFrom, SMART_LIMITED_STAGES, type LeadFilters } from './lead-filters.ts';
import type { CallStatsRow, CardRows, InboundCallRow, LeadRow } from './db.ts';


const str = (v: unknown) => (v == null ? '' : String(v));
const shortId = (id: string) => id.replace(/-/g, '').slice(0, 6).toUpperCase();
const VISIT_CANCELLED = 'Visit cancelled';

// ---- Single rows -> Lead (also used by the lead detail and Add Lead) ----

/** queue_status (+ lead_outcome) -> dashboard stage */
export function stageFor(queueStatus: string, outcome: string | null): LeadStage {
  if (queueStatus === 'new') return 'new';
  if (queueStatus === 'message_sent' || queueStatus === 'in_progress') return 'cadence';
  if (queueStatus === 'manual_follow_up') return 'attention';
  if (queueStatus === 'complete') return outcome === 'booked' ? 'booked' : 'closed';
  return 'attention';
}

function nextStep(stage: LeadStage, row: LeadRow): string {
  if (stage === 'new') return 'Intro text, then scheduling call';
  if (stage === 'cadence') return Number(row.call_attempts ?? 0) > 0 ? 'Follow-up call' : 'Scheduling call';
  if (stage === 'attention') return row.callback_requested_at ? 'Call back at requested time' : 'Staff follow-up';
  if (stage === 'booked') return 'Appointment confirmed';
  return 'Outreach complete';
}

/** `hasLiveVisit`: see stageWithVisits (undefined = the lead has no linked visit rows). */
export function leadFromRow(row: LeadRow, hasLiveVisit?: boolean): Lead {
  const { stage, visitCancelled } = stageWithVisits(stageFor(str(row.queue_status), row.lead_outcome ?? null), hasLiveVisit);
  return {
    id: row.id,
    display_id: `RPT-${shortId(row.id)}`,
    full_name: str(row.full_name) || 'Unknown',
    phone: row.phone ?? null,
    email: row.email ?? null,
    source: str(row.source_campaign) || 'website_form',
    status: str(row.queue_status),
    stage,
    cadence_state: stage === 'booked' || stage === 'closed' ? 'completed' : 'active',
    needs_review: stage === 'attention',
    review_reason: stage === 'attention' ? (str(row.callback_notes) || str(row.notes) || 'Needs staff follow-up') : null,
    next_event_id: null,
    next_step: visitCancelled ? VISIT_CANCELLED : nextStep(stage, row),
    next_channel: stage === 'new' ? 'sms' : stage === 'cadence' ? 'call' : null,
    next_scheduled_for: row.callback_requested_at ?? null,
    created_at: str(row.created_at),
    last_contacted_at: row.last_called_at ?? row.sms_sent_at ?? null,
    location: row.preferred_location ?? undefined,
    cadence_progress: Number(row.call_attempts ?? 0),
    cadence_total: 3,
    cadence_version_name: 'Rausch outreach',
    owner: 'Unassigned',
    lead_type: (row.service_of_interest ?? undefined) as Lead['lead_type'],
    is_test: false,
    number_block: null,
  };
}

/** One inbound call as a Lead (the newest call of an inbound-only group is the card's base). */
export function leadFromInbound(row: InboundCallRow, hasLiveVisit?: boolean): Lead {
  const stored: LeadStage = row.crm_status === 'complete' ? (row.appointment_id ? 'booked' : 'closed') : 'attention';
  const { stage, visitCancelled } = stageWithVisits(stored, hasLiveVisit);
  const number = str(row.caller_number);
  return {
    id: row.id,
    display_id: `IN-${shortId(row.id)}`,
    full_name: str(row.caller_name) || (number ? `Inbound ${number}` : 'Inbound caller'),
    phone: number || null,
    email: null,
    source: 'inbound_call',
    status: str(row.crm_status),
    stage,
    cadence_state: 'completed',
    needs_review: stage === 'attention',
    review_reason: stage === 'attention' ? str(row.notes) || 'Inbound call needs follow-up' : null,
    next_event_id: null,
    next_step: visitCancelled ? VISIT_CANCELLED
      : stage === 'attention' ? 'Staff follow-up' : stage === 'booked' ? 'Appointment confirmed' : 'Call handled',
    next_channel: null,
    next_scheduled_for: null,
    created_at: str(row.started_at ?? row.created_at),
    last_contacted_at: row.ended_at ?? row.started_at ?? null,
    location: row.location ?? undefined,
    cadence_progress: 0,
    cadence_total: 0,
    owner: 'Unassigned',
    lead_type: (row.route ?? 'General inquiry') as Lead['lead_type'],
    is_test: false,
    number_block: null,
  };
}

// ---- SMS agent flags ----

/**
 * Name prefixes of the SMS agent's placeholder lead for a texter with no lead on file. Same values as the
 * backend app/db/leads.py PLACEHOLDER_NAME_PREFIXES: current "Unknown texter ***1234", old "Text from ***1234".
 */
export const PLACEHOLDER_NAME_PREFIXES: readonly string[] = ['Unknown texter ***', 'Text from ***'];

/** True for the SMS agent's placeholder lead (metadata.placeholder, or its placeholder name). */
export function isUnknownTexter(row: Pick<LeadRow, 'full_name' | 'sms_placeholder'> | null): boolean {
  if (!row) return false;
  if (row.sms_placeholder === true) return true;
  const name = str(row.full_name);
  return PLACEHOLDER_NAME_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** True when the SMS agent asked staff to follow up (leads.metadata.sms_needs_staff has a reason or time). */
export const leadNeedsStaff = (row: Pick<LeadRow, 'sms_needs_staff'> | null): boolean => !!row && smsNeedsStaff(row.sms_needs_staff) !== null;

/** The 'Needs staff / Unknown' filter: SMS needs-staff flag or unknown texter. */
export const isStaffCard = (record: Pick<CardRecord, 'card'>): boolean => !!(record.card.sms_needs_staff || record.card.unknown_texter);

// ---- Cards ----

/** A card plus what filtering, search and stage moves need (never sent to the browser). */
export type CardRecord = {
  card: LeadCard;
  lead: LeadRow | null;
  /** The group's inbound calls, newest first. */
  calls: InboundCallRow[];
  /** True when an inbound call's visit is still live (decides Booked vs Closed for inbound callers). */
  inboundLiveVisit: boolean;
  /** Lower-case names, email and display id, for search. */
  text: string;
  /** Phone digits of the lead and every call, for search. */
  digits: string[];
  activityMs: number;
  firstSeenMs: number;
};

/** When an inbound call happened. */
export const inboundCallTime = (call: Pick<InboundCallRow, 'started_at' | 'created_at'>): string | null => call.started_at ?? call.created_at;

/** Normalized ISO string, or null for missing / unparsable values. */
function isoOf(value: string | null | undefined): string | null {
  const ms = timeOf(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function latest(values: Array<string | null | undefined>): string | null {
  let best: string | null = null;
  for (const value of values) {
    const iso = isoOf(value);
    if (iso && (!best || iso > best)) best = iso;
  }
  return best;
}

function earliest(values: Array<string | null | undefined>): string | null {
  let best: string | null = null;
  for (const value of values) {
    const iso = isoOf(value);
    if (iso && (!best || iso < best)) best = iso;
  }
  return best;
}

const newestCallFirst = (a: InboundCallRow, b: InboundCallRow) => timeOf(inboundCallTime(b)) - timeOf(inboundCallTime(a)) || b.id.localeCompare(a.id);
const isOpen = (call: Pick<InboundCallRow, 'crm_status'>) => call.crm_status !== 'complete';

/** Visit facts of a group's inbound calls. undefined (no visit rows) counts as live, as in leadFromInbound. */
function inboundVisits(calls: InboundCallRow[], live: LiveVisitIndex): { hasVisit: boolean; live: boolean } {
  const withVisit = calls.filter((call) => call.appointment_id);
  return { hasVisit: withVisit.length > 0, live: withVisit.some((call) => live.byAppointment.get(call.appointment_id!) !== false) };
}

/** Sets the stage and every field that follows from it. */
function withStage(base: Lead, stage: LeadStage, nextStepText: string, reviewReason: string | null): Lead {
  return {
    ...base,
    stage,
    cadence_state: stage === 'booked' || stage === 'closed' ? 'completed' : base.cadence_state,
    needs_review: stage === 'attention',
    review_reason: stage === 'attention' ? reviewReason : null,
    next_step: nextStepText,
    next_channel: stage === 'new' ? 'sms' : stage === 'cadence' ? 'call' : null,
  };
}

const openCallReason = (calls: InboundCallRow[]) => str(calls.find(isOpen)?.notes).trim() || 'Inbound call needs follow-up';

/** The card's Lead fields; `leadStage` is the website lead's own stage (before inbound calls), null for inbound-only. */
type BuiltCard = { lead: Lead; leadStage: LeadStage | null; inboundLiveVisit: boolean };

function inboundOnlyCard(calls: InboundCallRow[], live: LiveVisitIndex): BuiltCard {
  const newest = calls[0];
  const visits = inboundVisits(calls, live);
  const base = leadFromInbound(newest);
  const named = calls.find((call) => str(call.caller_name).trim());
  const stage: LeadStage = calls.some(isOpen) ? 'attention' : visits.hasVisit && visits.live ? 'booked' : 'closed';
  const step = stage === 'attention' ? 'Staff follow-up'
    : stage === 'booked' ? 'Appointment confirmed' : visits.hasVisit ? VISIT_CANCELLED : 'Call handled';
  const lead = withStage({
    ...base,
    full_name: named ? str(named.caller_name).trim() : base.full_name,
    location: calls.find((call) => str(call.location).trim())?.location ?? undefined,
    status: newest.crm_status ?? '',
  }, stage, step, openCallReason(calls));
  return { lead, leadStage: null, inboundLiveVisit: visits.hasVisit && visits.live };
}

function mergedCard(row: LeadRow, calls: InboundCallRow[], live: LiveVisitIndex): BuiltCard {
  const base = leadFromRow(row, live.byLead.get(row.id));
  if (!calls.length) return { lead: base, leadStage: base.stage, inboundLiveVisit: false };
  const visits = inboundVisits(calls, live);
  const inboundLiveVisit = visits.hasVisit && visits.live;
  let lead: Lead;
  if (calls.some(isOpen)) lead = withStage(base, 'attention', 'Staff follow-up', openCallReason(calls));
  else if (base.stage === 'booked' || inboundLiveVisit) lead = withStage(base, 'booked', 'Appointment confirmed', null);
  else lead = base;
  return { lead: { ...lead, last_contacted_at: latest([base.last_contacted_at, ...calls.map((c) => c.ended_at ?? c.started_at)]) }, leadStage: base.stage, inboundLiveVisit };
}

/** Stages a card may be dropped on. Inbound callers never enter New / In Cadence, and never land where the stage would bounce back. */
export function allowedStages(kind: CallerKind, inboundLiveVisit: boolean): LeadStage[] {
  return kind === 'inbound' ? ['attention', inboundLiveVisit ? 'booked' : 'closed'] : [...LEAD_STAGES];
}

function makeRecord(lead: LeadRow | null, calls: InboundCallRow[], stats: CallStatsRow | undefined, live: LiveVisitIndex): CardRecord {
  const sorted = [...calls].sort(newestCallFirst);
  const kind: CallerKind = lead ? (sorted.length ? 'both' : 'outbound') : 'inbound';
  const built = lead ? mergedCard(lead, sorted, live) : inboundOnlyCard(sorted, live);
  const callTimes = sorted.map(inboundCallTime);
  const lastCallAt = latest([stats?.last_call_at, ...callTimes]);
  const firstSeen = earliest([lead?.created_at, ...callTimes]) ?? new Date(0).toISOString();
  const lastActivity = latest([lead?.created_at, lead?.last_called_at, lead?.sms_sent_at, lastCallAt]) ?? firstSeen;
  const card: LeadCard = {
    ...built.lead,
    created_at: lead ? built.lead.created_at : firstSeen,
    kind,
    lead_stage: built.leadStage,
    call_count: Number(stats?.call_count ?? 0) + sorted.length,
    last_call_at: lastCallAt,
    last_activity_at: lastActivity,
    first_seen_at: firstSeen,
    // A lead whose visits were all cancelled shows as Closed; Booked would only bounce back, so it is not offered.
    allowed_stages: allowedStages(kind, built.inboundLiveVisit).filter((stage) => !(stage === 'booked' && built.lead.next_step === VISIT_CANCELLED)),
    sms_needs_staff: leadNeedsStaff(lead),
    unknown_texter: isUnknownTexter(lead),
  };
  const names = [lead?.full_name, ...sorted.map((call) => call.caller_name)];
  return {
    card, lead, calls: sorted, inboundLiveVisit: built.inboundLiveVisit,
    text: [...names, lead?.email, card.display_id].map((v) => str(v).toLowerCase()).filter(Boolean).join('\n'),
    digits: [lead?.phone, ...sorted.map((call) => call.caller_number)].map((p) => str(p).replace(/\D/g, '')).filter(Boolean),
    activityMs: timeOf(lastActivity),
    firstSeenMs: timeOf(firstSeen),
  };
}

const newestLeadFirst = (a: LeadRow, b: LeadRow) => timeOf(b.created_at) - timeOf(a.created_at) || b.id.localeCompare(a.id);

/** Every card, unsorted. One per website lead, plus one per inbound caller that did not join a lead. */
export function buildCards(rows: CardRows, live: LiveVisitIndex): CardRecord[] {
  const stats = new Map(rows.callStats.map((row) => [row.lead_id, row]));
  const leadsByPhone = new Map<string, LeadRow[]>();
  for (const lead of rows.leads) {
    const key = phoneLast10(lead.phone);
    if (key) leadsByPhone.set(key, [...(leadsByPhone.get(key) ?? []), lead]);
  }
  const callsByPhone = new Map<string, InboundCallRow[]>();
  const records: CardRecord[] = [];
  for (const call of rows.inboundCalls) {
    const key = phoneLast10(call.caller_number);
    if (key) callsByPhone.set(key, [...(callsByPhone.get(key) ?? []), call]);
    else records.push(makeRecord(null, [call], undefined, live));
  }

  const mergedInto = new Map<string, InboundCallRow[]>();
  for (const [key, calls] of callsByPhone) {
    const owner = [...(leadsByPhone.get(key) ?? [])].sort(newestLeadFirst)[0];
    const singleCaller = isSingleCallerPhone(calls);
    for (const group of callerGroups(calls)) {
      const groupName = normalizeName(group.find((call) => str(call.caller_name).trim())?.caller_name);
      const joins = owner && (singleCaller || (groupName !== '' && groupName === normalizeName(owner.full_name)));
      if (joins) mergedInto.set(owner.id, group);
      else records.push(makeRecord(null, group, undefined, live));
    }
  }
  for (const lead of rows.leads) records.push(makeRecord(lead, mergedInto.get(lead.id) ?? [], stats.get(lead.id), live));
  return records;
}

/** The card holding this website lead id or inbound call id, or null. */
export function findCard(records: CardRecord[], id: string): CardRecord | null {
  return records.find((r) => r.card.id === id || r.lead?.id === id || r.calls.some((call) => call.id === id)) ?? null;
}

// ---- Filters ----

/** Search over names (any call in the group), email, display id and phone digits (any format). */
export function matchesSearch(record: CardRecord, q: string): boolean {
  const query = q.trim().toLowerCase();
  if (!query) return true;
  if (record.text.includes(query)) return true;
  const digits = phoneSearchDigits(query);
  return digits !== null && record.digits.some((d) => d.includes(digits));
}

/** Start of a clinic day as epoch ms (DST-safe). */
const dayStartMs = (day: string) => Date.parse(clinicTimeToUtc(day, '00:00'));

type DateWindow = { fromMs: number; toMs: number };

function dateWindow(range: { from: string | null; to: string | null }): DateWindow | null {
  if (!range.from && !range.to) return null;
  return {
    fromMs: range.from ? dayStartMs(range.from) : Number.NEGATIVE_INFINITY,
    toMs: range.to ? dayStartMs(addDays(range.to, 1)) : Number.POSITIVE_INFINITY,
  };
}

const fieldMs = (record: CardRecord, filters: Pick<LeadFilters, 'field'>) => (filters.field === 'created' ? record.firstSeenMs : record.activityMs);
const inWindow = (ms: number, w: DateWindow) => ms >= w.fromMs && ms < w.toMs;

/** A compiled filter: `base` = source/location/owner/search; `date` = date preset (smart is per stage); `status` = status list. */
export type CardMatcher = { base: (r: CardRecord) => boolean; date: (r: CardRecord) => boolean; status: (r: CardRecord) => boolean };

/**
 * True when the smart default's 30-day limit on booked/closed applies. A search under the smart
 * default looks at all time, so an older booked/closed patient is still found by name or phone.
 */
export const smartLimitApplies = (filters: Pick<LeadFilters, 'preset' | 'q'>) => filters.preset === 'smart' && !filters.q.trim();

export function cardMatcher(filters: LeadFilters, todayClinicDay: string): CardMatcher {
  const smartLimit = smartLimitApplies(filters);
  const window = dateWindow(resolveDateRange(filters, todayClinicDay));
  const recentFromMs = dayStartMs(smartRecentFrom(todayClinicDay));
  return {
    base: (r) => (filters.source === 'all' || r.card.kind === 'both' || r.card.kind === filters.source)
      && (!filters.location || r.card.location === filters.location)
      && (!filters.owner || (r.card.owner ?? 'Unassigned') === filters.owner)
      && matchesSearch(r, filters.q)
      && (!filters.staff || isStaffCard(r)),
    date: (r) => {
      if (smartLimit) return !SMART_LIMITED_STAGES.includes(r.card.stage) || fieldMs(r, filters) >= recentFromMs;
      return !window || inWindow(fieldMs(r, filters), window);
    },
    status: (r) => !filters.status.length || filters.status.includes(r.card.stage),
  };
}

export function countByStage(records: CardRecord[]): Record<LeadStage, number> {
  const counts = emptyStageCounts();
  for (const r of records) counts[r.card.stage]++;
  return counts;
}

// ---- Sort and keyset paging ----

export class CursorError extends Error {}

const toBase64Url = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function fromBase64Url(value: string): string {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0)));
}

/** base64url('<iso time>|<id>'); a missing time is encoded as '' and sorts last. */
export function encodeCursor(at: string | null, id: string): string {
  return toBase64Url(`${at ?? ''}|${id}`);
}

/** Throws CursorError for anything that is not a cursor this API produced. */
export function decodeCursor(cursor: string): { atMs: number; id: string } {
  let text: string;
  try {
    if (!/^[A-Za-z0-9_-]{1,400}$/.test(cursor)) throw new Error('charset');
    text = fromBase64Url(cursor);
  } catch {
    throw new CursorError('Bad cursor.');
  }
  const split = text.lastIndexOf('|');
  const atText = text.slice(0, Math.max(split, 0));
  const atMs = atText === '' ? Number.NEGATIVE_INFINITY : Date.parse(atText);
  const id = text.slice(split + 1);
  if (split < 0 || Number.isNaN(atMs) || !/^[0-9A-Za-z-]{1,64}$/.test(id)) throw new CursorError('Bad cursor.');
  return { atMs, id };
}

/** Sort key of a keyset-paged row: time (missing = -Infinity, sorts last) and id. */
export type PageKey = { atMs: number; at: string | null; id: string };

/** Newest first, then id descending: a total order, so pages never overlap or skip. */
export const compareKeys = (a: PageKey, b: PageKey) => (b.atMs - a.atMs) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/** One page after `cursor` of a list already sorted with {@link compareKeys}. */
export function pageSorted<T>(sorted: T[], keyOf: (row: T) => PageKey, cursor: string | null, limit: number): { items: T[]; next_cursor: string | null } {
  let start = 0;
  if (cursor) {
    const after = decodeCursor(cursor);
    const index = sorted.findIndex((row) => compareKeys({ atMs: after.atMs, at: null, id: after.id }, keyOf(row)) < 0);
    start = index === -1 ? sorted.length : index;
  }
  const items = sorted.slice(start, start + limit);
  const last = items.at(-1);
  const more = start + limit < sorted.length;
  return { items, next_cursor: more && last ? encodeCursor(keyOf(last).at, keyOf(last).id) : null };
}

export const MAX_PAGE_LIMIT = 100;

/**
 * `cursor` and `limit` query params of a paged GET. limit must be a whole number 1..100
 * (default `defaultLimit`); the cursor must decode. Returns an error text for a 400 otherwise.
 */
export function parsePageParams(params: Pick<URLSearchParams, 'get'>, defaultLimit: number): { cursor: string | null; limit: number } | { error: string } {
  const rawLimit = params.get('limit');
  const limit = rawLimit == null || rawLimit === '' ? defaultLimit : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) return { error: `limit must be a whole number from 1 to ${MAX_PAGE_LIMIT}.` };
  const cursor = params.get('cursor') || null;
  if (cursor) {
    try {
      decodeCursor(cursor);
    } catch {
      return { error: 'The cursor is not valid. Reload the list.' };
    }
  }
  return { cursor, limit };
}

const cardKey = (r: CardRecord): PageKey => ({ atMs: r.activityMs, at: r.card.last_activity_at, id: r.card.id });

/** Newest activity first, then id descending. */
export function sortCards(records: CardRecord[]): CardRecord[] {
  return [...records].sort((a, b) => compareKeys(cardKey(a), cardKey(b)));
}

/** One page after `cursor` of a list sorted with {@link sortCards}. */
export function pageCards(sorted: CardRecord[], cursor: string | null, limit: number): { items: LeadCard[]; next_cursor: string | null } {
  const page = pageSorted(sorted, cardKey, cursor, limit);
  return { items: page.items.map((r) => r.card), next_cursor: page.next_cursor };
}

// ---- Board and list pages ----

/** Cards matching every filter except 'Needs staff / Unknown' itself that are staff cards (the filter's count). */
export function needsStaffTotal(records: CardRecord[], filters: LeadFilters, todayClinicDay: string): number {
  const m = cardMatcher({ ...filters, staff: false }, todayClinicDay);
  return records.filter((r) => isStaffCard(r) && m.base(r) && m.date(r) && m.status(r)).length;
}

function stageTotals(records: CardRecord[], m: CardMatcher) {
  const base = records.filter(m.base);
  const dated = base.filter(m.date);
  return { dated, perStage: countByStage(dated), allTime: countByStage(base) };
}

/** First page of every column. Columns hidden by the Status filter are empty with hidden=true. */
export function buildBoardPage(records: CardRecord[], filters: LeadFilters, todayClinicDay: string, limit: number): BoardPage {
  const m = cardMatcher(filters, todayClinicDay);
  const { dated, perStage, allTime } = stageTotals(records, m);
  const sorted = sortCards(dated);
  const columns = Object.fromEntries(LEAD_STAGES.map((stage): [LeadStage, StageColumn] => {
    const hidden = filters.status.length > 0 && !filters.status.includes(stage);
    if (hidden) return [stage, { items: [], next_cursor: null, total: 0, hidden }];
    return [stage, { ...pageCards(sorted.filter((r) => r.card.stage === stage), null, limit), total: perStage[stage], hidden }];
  })) as Record<LeadStage, StageColumn>;
  return {
    columns,
    total: LEAD_STAGES.reduce((n, stage) => n + (columns[stage].hidden ? 0 : perStage[stage]), 0),
    total_per_stage: perStage,
    all_time_per_stage: smartLimitApplies(filters) ? allTime : null,
    needs_staff_total: needsStaffTotal(records, filters, todayClinicDay),
  };
}

/** One page of the list (all visible stages) or of one board column (`stage`). */
export function buildCardsPage(records: CardRecord[], filters: LeadFilters, todayClinicDay: string, opts: { stage: LeadStage | null; cursor: string | null; limit: number }): CardPage {
  const m = cardMatcher(filters, todayClinicDay);
  const { dated, perStage, allTime } = stageTotals(records, m);
  const matching = sortCards(dated.filter((r) => m.status(r) && (!opts.stage || r.card.stage === opts.stage)));
  return {
    ...pageCards(matching, opts.cursor, opts.limit),
    total: matching.length,
    total_per_stage: perStage,
    all_time_per_stage: smartLimitApplies(filters) ? allTime : null,
    needs_staff_total: needsStaffTotal(records, filters, todayClinicDay),
  };
}

/** Every matching card in list order (CSV export). */
export function filteredCards(records: CardRecord[], filters: LeadFilters, todayClinicDay: string): LeadCard[] {
  const m = cardMatcher(filters, todayClinicDay);
  return sortCards(records.filter((r) => m.base(r) && m.date(r) && m.status(r))).map((r) => r.card);
}

// ---- Snapshot stats and export ----

export const SOURCE_LABEL: Record<CallerKind, string> = { outbound: 'Outbound', inbound: 'Inbound', both: 'Outbound + Inbound' };

export const STATS_DAYS = 14;

export function leadStats(records: CardRecord[], todayClinicDay: string): LeadStats {
  const days = Array.from({ length: STATS_DAYS }, (_, i) => addDays(todayClinicDay, i - (STATS_DAYS - 1)));
  const byDay = new Map(days.map((day) => [day, 0]));
  let contacted = 0;
  for (const r of records) {
    if (r.card.call_count > 0 || r.card.last_contacted_at) contacted++;
    const day = clinicDay(new Date(r.firstSeenMs));
    if (byDay.has(day)) byDay.set(day, byDay.get(day)! + 1);
  }
  return { total: records.length, contacted, created_by_day: days.map((day) => ({ day, count: byDay.get(day)! })) };
}

// ---- Stage moves ----

/** What a move writes: the website lead's stage (via leadPatchForStage) and inbound crm_status values. */
export type StageMovePlan = { leadId: string | null; leadStage: LeadStage | null; inbound: Array<{ id: string; crm_status: string }> };

/**
 * The writes for moving a card, or null when the stage is not allowed for it.
 * - outbound: the lead only.
 * - both: the lead, and (unless the target is Needs Attention) the group's open calls -> complete,
 *   so the card does not bounce back to Needs Attention.
 * - inbound: Needs Attention -> the newest call 'manual_follow_up'; Booked/Closed -> open calls 'complete'.
 * A website lead already in the target stage is not rewritten (leadPatchForStage would reset its outcome,
 * e.g. a no_answer or cancelled-visit lead to not_interested); only its open calls are completed.
 */
export function planStageMove(record: CardRecord, stage: LeadStage): StageMovePlan | null {
  if (!record.card.allowed_stages.includes(stage)) return null;
  const completeOpen = record.calls.filter(isOpen).map((call) => ({ id: call.id, crm_status: 'complete' }));
  if (record.lead) {
    const inbound = stage === 'attention' ? [] : completeOpen;
    if (stage === record.card.lead_stage) return { leadId: null, leadStage: null, inbound };
    return { leadId: record.lead.id, leadStage: stage, inbound };
  }
  if (stage === 'attention') return { leadId: null, leadStage: null, inbound: [{ id: record.calls[0].id, crm_status: 'manual_follow_up' }] };
  return { leadId: null, leadStage: null, inbound: completeOpen };
}
