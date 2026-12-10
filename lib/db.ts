import "server-only";
import postgres from "postgres";
import { phoneLast10, phoneSearchDigits } from "@/lib/crm-shape";

// The ONLY module that reads or writes the Rausch database (leads, inbound calls,
// appointments, call logs, SMS). Pages and API routes call these functions and never
// touch a database client directly. Backed by plain Postgres (`postgres` driver) on the
// server-only DATABASE_URL. Rows come back through json_agg/row_to_json, so dates, times
// and numbers have exactly the JSON shapes PostgREST (Supabase) returned before.

// ---- Row shapes (only the columns the dashboard and form use) ----

export type LeadRow = {
  id: string;
  full_name: string | null;
  phone: string | null;
  email: string | null;
  service_of_interest: string | null;
  preferred_location: string | null;
  source_campaign: string | null;
  queue_status: string | null;
  lead_outcome: string | null;
  call_attempts: number | null;
  last_called_at: string | null;
  sms_sent_at: string | null;
  callback_requested_at: string | null;
  callback_notes: string | null;
  notes: string | null;
  created_at: string | null;
  /** Raw leads.metadata.sms_needs_staff (card reads only; parsed by crm-shape smsNeedsStaff). */
  sms_needs_staff?: unknown;
  /** leads.metadata.placeholder = true: the SMS agent's placeholder lead for a texter with no lead (card reads only). */
  sms_placeholder?: boolean | null;
};

export type InboundCallRow = {
  id: string;
  call_id: string | null;
  crm_status: string | null;
  appointment_id: string | null;
  caller_name: string | null;
  caller_number: string | null;
  location: string | null;
  route: string | null;
  notes: string | null;
  duration_seconds: number | null;
  started_at: string | null;
  ended_at: string | null;
  created_at: string | null;
};

export type AppointmentRow = {
  id: string;
  lead_id: string | null;
  tebra_appointment_id: string | null;
  patient_name: string | null;
  patient_phone: string | null;
  service: string | null;
  location: string | null;
  tebra_service_location_id: string | null;
  appointment_date: string | null;
  appointment_time: string | null;
  end_time: string | null;
  status: string | null;
  visit_type: string | null;
  duration_minutes: number | null;
  tebra_provider_id: number | null;
  provider_name: string | null;
  rescheduled_from_id: string | null;
  created_at: string | null;
  updated_at: string | null;
  cancelled_at: string | null;
};

/** The few columns needed to tell whether a case still has a live visit (all time). */
export type VisitLinkRow = Pick<AppointmentRow, "id" | "lead_id" | "rescheduled_from_id" | "status">;

export type ClinicRow = { tebra_location_id: number; name: string; tebra_location_name: string | null; lead_location_label: string | null };
export type ClinicianRow = { tebra_provider_id: number; full_name: string; degree: string | null; active: boolean };
export type VisitTypeRow = { code: string; label: string | null; duration_minutes: number | null };

/** Lookup tables every appointment mapping needs (all small). */
export type ReferenceRows = { clinics: ClinicRow[]; clinicians: ClinicianRow[]; visitTypes: VisitTypeRow[] };

/** Snapshot needs only what the metrics count. */
export type CallLogSummaryRow = { lead_id: string | null; call_status: string | null; outcome: string | null; duration_seconds: number | null };
/** structured_output is the post-call analysis JSON written by the backend webhook (shape in lib/crm-shape.ts). */
export type CallLogRow = CallLogSummaryRow & {
  id: string; called_at: string | null; created_at: string | null; notes: string | null;
  call_direction: string | null; structured_output: Record<string, unknown> | null;
  /** Vapi call start/end (migration 009); null on rows logged before it. */
  started_at: string | null; ended_at: string | null;
};

/** Raw transcript jsonb by row id (shape checked in lib/crm-shape.ts parseTranscript). Rows without one are left out. */
export type CallTranscripts = { callLogs: Map<string, unknown>; inbound: Map<string, unknown> };

/** Snapshot needs only what the SMS metrics count. */
export type NotificationSummaryRow = {
  lead_id: string | null; appointment_id: string | null; notification_type: string | null; channel: string | null; status: string | null;
};
/** An SMS the backend tried to send (booking/reschedule/cancel confirmations, intro texts). */
export type NotificationRow = NotificationSummaryRow & { id: string; error: string | null; created_at: string | null };

export type SmsSummaryRow = { lead_id: string | null; direction: string | null; role: string | null };
/** intent: null = intro text (scheduler), 'elliot' / 'elliot_auto' = SMS agent reply. The new `status` column (migration 011) is NOT read. */
export type SmsRow = SmsSummaryRow & { id: string; message: string | null; created_at: string | null; intent: string | null };

export type LeadPatch = Partial<Pick<LeadRow, "queue_status" | "lead_outcome" | "call_attempts" | "sms_sent_at">> & { updated_at: string };
/** One board stage move: the website lead's new fields and/or new inbound crm_status values, written together. */
export type StageMoveWrite = { lead: { id: string; patch: LeadPatch } | null; inbound: Array<{ id: string; crm_status: string }> };
export type NewLead = {
  full_name: string;
  phone: string;
  email: string | null;
  service_of_interest: string;
  preferred_location: string;
  source_campaign: string | null;
  queue_status: "new";
  call_attempts: number;
};

/** Outbound AI calls per website lead (call_logs GROUP BY lead_id). */
export type CallStatsRow = { lead_id: string; call_count: number; last_call_at: string | null };

/** What the board cards are built from (lib/crm-cards.ts). No transcripts. */
export type CardRows = { leads: LeadRow[]; inboundCalls: InboundCallRow[]; callStats: CallStatsRow[] };

/** Everything one dashboard refresh needs, loaded in one call. Leads are only counted, never shipped whole. */
export type SnapshotRows = ReferenceRows & CardRows & {
  appointments: AppointmentRow[];
  /** Every appointment ever (4 small columns), for the booked-vs-cancelled lead stage. */
  visitLinks: VisitLinkRow[];
  callLogs: CallLogSummaryRow[];
  smsMessages: SmsSummaryRow[];
  /** SMS sends logged by the backend in the activity window. */
  notifications: NotificationSummaryRow[];
  /** Inbound + outbound calls whose call time falls on today (clinic day). */
  callsToday: number;
};

/** Row-level Calls page filters (lib/call-filters.ts resolves presets to instants first). */
export type CallRowQuery = {
  direction: "all" | "inbound" | "outbound";
  /** Inclusive start / exclusive end (ISO); null = open. */
  fromIso: string | null;
  toIso: string | null;
  location: string | null;
  /** Trimmed search text; '' = none. */
  q: string;
};

/** An inbound call for the Calls page (no transcript text). */
export type InboundCallListRow = Pick<InboundCallRow, "id" | "crm_status" | "appointment_id" | "caller_name" | "caller_number" | "location" | "route" | "duration_seconds" | "started_at" | "ended_at" | "created_at"> & { has_transcript: boolean };
/** An outbound AI call for the Calls page, with its lead's name/phone/location (no transcript text). */
export type OutboundCallListRow = Pick<CallLogRow, "id" | "lead_id" | "call_status" | "outcome" | "duration_seconds" | "started_at" | "ended_at" | "called_at" | "created_at"> & {
  analysed_outcome: string | null; has_transcript: boolean; full_name: string | null; phone: string | null; location: string | null;
};
/** Visit facts an inbound call outcome needs (the visits it points at plus their reschedule children). */
export type VisitFactRow = Pick<AppointmentRow, "id" | "status" | "created_at" | "rescheduled_from_id">;
export type CallListRows = { inbound: InboundCallListRow[]; outbound: OutboundCallListRow[]; visits: VisitFactRow[] };

/** A staff login (table staff_users). password_hash is bcrypt. */
export type StaffUserRow = { id: string; email: string; password_hash: string; full_name: string | null; active: boolean };

// ---- Column lists (no select *) ----

const LEAD_COLUMNS = ["id", "full_name", "phone", "email", "service_of_interest", "preferred_location", "source_campaign", "queue_status", "lead_outcome", "call_attempts", "last_called_at", "sms_sent_at", "callback_requested_at", "callback_notes", "notes", "created_at"];
const INBOUND_COLUMNS = ["id", "call_id", "crm_status", "appointment_id", "caller_name", "caller_number", "location", "route", "notes", "duration_seconds", "started_at", "ended_at", "created_at"];
const APPOINTMENT_COLUMNS = [
  "id", "lead_id", "tebra_appointment_id", "patient_name", "patient_phone", "service", "location", "tebra_service_location_id",
  "appointment_date", "appointment_time", "end_time", "status", "visit_type", "duration_minutes", "tebra_provider_id", "provider_name",
  "rescheduled_from_id", "created_at", "updated_at", "cancelled_at",
];
const CALL_SUMMARY_COLUMNS = ["lead_id", "call_status", "outcome", "duration_seconds"];
const CALL_COLUMNS = ["id", "called_at", "created_at", "notes", "call_direction", "structured_output", "started_at", "ended_at", ...CALL_SUMMARY_COLUMNS];
const SMS_SUMMARY_COLUMNS = ["lead_id", "direction", "role"];
const SMS_COLUMNS = ["id", "message", "created_at", "intent", ...SMS_SUMMARY_COLUMNS];

/**
 * Two small SMS-agent values from leads.metadata (column exists since migration 005; no migration 011 needed),
 * added to the card reads only: the needs-staff flag object and the placeholder boolean.
 */
function leadSmsFlags(db: Sql): Fragment {
  return db`metadata->'sms_needs_staff' as sms_needs_staff, (metadata->>'placeholder') = 'true' as sms_placeholder`;
}

/** Snapshot call/SMS metrics cover this many recent days, so the tables are never read in full. */
export const ACTIVITY_WINDOW_DAYS = 90;
/** The calendar shows visits from this many days before today (clinic time) onward. */
export const APPOINTMENT_WINDOW_DAYS = 120;

// ---- Postgres implementation ----

type Sql = postgres.Sql;
type Fragment = postgres.PendingQuery<postgres.Row[]>;

// One small pool per server process (kept on globalThis so dev hot reloads do not leak pools).
const g = globalThis as typeof globalThis & { __rauschSql?: Sql };

function sql(): Sql {
  if (g.__rauschSql) return g.__rauschSql;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Missing DATABASE_URL.");
  g.__rauschSql = postgres(url, { max: 5, idle_timeout: 30, connect_timeout: 10, max_lifetime: 60 * 30, onnotice: () => {} });
  return g.__rauschSql;
}

function fail(label: string, error: unknown): never {
  throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
}

/** All rows of `inner` as PostgREST-style JSON objects, in the query's order. One round trip. */
async function readAll<T>(label: string, inner: Fragment): Promise<T[]> {
  try {
    const [row] = await sql()`select coalesce(json_agg(t), '[]'::json) as rows from (${inner}) t`;
    return (row?.rows ?? []) as T[];
  } catch (error) {
    fail(label, error);
  }
}

/** First row of `inner` as a JSON object, or null. */
async function readOne<T>(label: string, inner: Fragment): Promise<T | null> {
  try {
    const [row] = await sql()`select row_to_json(t) as row from (${inner}) t limit 1`;
    return (row?.row ?? null) as T | null;
  } catch (error) {
    fail(label, error);
  }
}

/** Drops undefined keys (supabase-js did this via JSON.stringify). */
function defined<T extends object>(patch: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
}

function windowStart(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

/**
 * SQL for the last 10 digits of a phone column, so '+1 (949) 555-0100' and '9495550100' match.
 * Migration 010 indexes exactly this expression on leads.phone and inbound_calls.caller_number.
 */
function last10(db: Sql, column: string): Fragment {
  return db`right(regexp_replace(${db(column)}, '[^0-9]', '', 'g'), 10)`;
}

/** Active clinics, all clinicians and visit types. */
export async function loadReferenceRows(): Promise<ReferenceRows> {
  const db = sql();
  const [clinics, clinicians, visitTypes] = await Promise.all([
    readAll<ClinicRow>("clinics", db`select tebra_location_id, name, tebra_location_name, lead_location_label
      from clinics where active order by tebra_location_id`),
    readAll<ClinicianRow>("clinicians", db`select tebra_provider_id, full_name, degree, active from clinicians order by full_name`),
    readAll<VisitTypeRow>("visit_types", db`select code, label, duration_minutes from visit_types order by code`),
  ]);
  return { clinics, clinicians, visitTypes };
}

/** Narrow lead / inbound rows and per-lead call stats for the board cards (about 1k rows; no transcripts). */
export async function loadCardRows(): Promise<CardRows> {
  const db = sql();
  const [leads, inboundCalls, callStats] = await Promise.all([
    readAll<LeadRow>("leads", db`select ${db(LEAD_COLUMNS)}, ${leadSmsFlags(db)} from leads order by created_at desc, id`),
    readAll<InboundCallRow>("inbound_calls", db`select ${db(INBOUND_COLUMNS)} from inbound_calls order by created_at desc, id`),
    readAll<CallStatsRow>("call_logs", db`select lead_id, count(*)::int as call_count,
        max(coalesce(started_at, called_at, created_at)) as last_call_at
      from call_logs where lead_id is not null group by lead_id order by lead_id`),
  ]);
  return { leads, inboundCalls, callStats };
}

/**
 * The rows of the caller group that holds `id` (a website lead id or an inbound call id): every
 * lead and inbound call on the same phone (last 10 digits), so lib/crm-cards.ts can rebuild the
 * card with the same grouping rules as the board. A row with no usable phone is alone.
 * null when the id is unknown.
 */
export async function loadCardGroupRows(id: string): Promise<CardRows | null> {
  const db = sql();
  const [lead, call] = await Promise.all([getLead(id), getInboundCall(id)]);
  if (!lead && !call) return null;
  const key = phoneLast10(lead ? lead.phone : call!.caller_number);
  let leads: LeadRow[] = lead ? [lead] : [];
  let inboundCalls: InboundCallRow[] = call ? [call] : [];
  if (key) {
    [leads, inboundCalls] = await Promise.all([
      readAll<LeadRow>("leads", db`select ${db(LEAD_COLUMNS)}, ${leadSmsFlags(db)} from leads where ${last10(db, "phone")} = ${key} order by created_at desc, id`),
      loadInboundCallsByPhone(key),
    ]);
  }
  const leadIds = leads.map((row) => row.id);
  const callStats = leadIds.length
    ? await readAll<CallStatsRow>("call_logs", db`select lead_id, count(*)::int as call_count,
        max(coalesce(started_at, called_at, created_at)) as last_call_at
      from call_logs where lead_id = any(${leadIds}::uuid[]) group by lead_id order by lead_id`)
    : [];
  return { leads, inboundCalls, callStats };
}

/** Every appointment ever (4 small columns): which visit chains are still live. */
export async function loadVisitLinks(): Promise<VisitLinkRow[]> {
  const db = sql();
  return readAll<VisitLinkRow>("appointments", db`select id, lead_id, rescheduled_from_id, status from appointments order by id`);
}

/**
 * `appointmentsFrom` (YYYY-MM-DD, clinic time) is the first calendar day loaded; see APPOINTMENT_WINDOW_DAYS.
 * `today` is the clinic day as [start, next day start) ISO instants, for calls_today.
 */
export async function loadSnapshotRows(appointmentsFrom: string, today: { fromIso: string; toIso: string }): Promise<SnapshotRows> {
  const db = sql();
  const since = windowStart(ACTIVITY_WINDOW_DAYS);
  const [reference, cardRows, appointments, visitLinks, callLogs, smsMessages, notifications, todayCalls] = await Promise.all([
    loadReferenceRows(),
    loadCardRows(),
    // Every status (cancelled and old rescheduled slots show on the calendar); metrics filter later.
    readAll<AppointmentRow>("appointments", db`select ${db(APPOINTMENT_COLUMNS)} from appointments
      where appointment_date >= ${appointmentsFrom}::date
      order by appointment_date, appointment_time, id`),
    loadVisitLinks(),
    readAll<CallLogSummaryRow>("call_logs", db`select ${db(CALL_SUMMARY_COLUMNS)} from call_logs where created_at >= ${since} order by id`),
    readAll<SmsSummaryRow>("sms_conversations", db`select ${db(SMS_SUMMARY_COLUMNS)} from sms_conversations where created_at >= ${since} order by id`),
    readAll<NotificationSummaryRow>("notification_log", db`select lead_id, appointment_id, notification_type, channel, status
      from notification_log where channel = 'sms' and created_at >= ${since} order by id`),
    readOne<{ n: number }>("calls_today", db`select
      (select count(*) from inbound_calls
        where coalesce(started_at, created_at) >= ${today.fromIso} and coalesce(started_at, created_at) < ${today.toIso})
      + (select count(*) from call_logs
        where coalesce(started_at, called_at, created_at) >= ${today.fromIso} and coalesce(started_at, called_at, created_at) < ${today.toIso}) as n`),
  ]);
  return { ...reference, ...cardRows, appointments, visitLinks, callLogs, smsMessages, notifications, callsToday: Number(todayCalls?.n ?? 0) };
}

/** `like` pattern that matches `text` anywhere, with the wildcards % _ and the escape character escaped. */
function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * Calls for the Calls page, filtered row by row in SQL (direction, call time range, location,
 * name/phone search). Call time = inbound coalesce(started_at, created_at); outbound
 * coalesce(started_at, called_at, created_at) (both indexed in migration 010). Transcripts are
 * never read, only whether one exists. Outcome filtering and paging happen in lib/crm.ts.
 */
export async function loadCallRows(query: CallRowQuery): Promise<CallListRows> {
  const db = sql();
  const name = query.q ? containsPattern(query.q.toLowerCase()) : null;
  const digits = phoneSearchDigits(query.q);
  const digitPattern = digits ? containsPattern(digits) : null;
  const inRange = (at: Fragment) => db`${query.fromIso ? db`${at} >= ${query.fromIso}` : db`true`}
    and ${query.toIso ? db`${at} < ${query.toIso}` : db`true`}`;
  const inboundAt = db`coalesce(i.started_at, i.created_at)`;
  const outboundAt = db`coalesce(c.started_at, c.called_at, c.created_at)`;
  const [inbound, outbound] = await Promise.all([
    query.direction === "outbound" ? Promise.resolve([]) : readAll<InboundCallListRow>("inbound_calls", db`
      select i.id, i.crm_status, i.appointment_id, i.caller_name, i.caller_number, i.location, i.route, i.duration_seconds,
        i.started_at, i.ended_at, i.created_at, (i.transcript is not null) as has_transcript
      from inbound_calls i
      where ${inRange(inboundAt)}
        and ${query.location ? db`i.location = ${query.location}` : db`true`}
        and ${name ? db`(lower(i.caller_name) like ${name} escape '\\'
          ${digitPattern ? db`or regexp_replace(i.caller_number, '[^0-9]', '', 'g') like ${digitPattern} escape '\\'` : db``})` : db`true`}
      order by ${inboundAt} desc nulls last, i.id desc`),
    query.direction === "inbound" ? Promise.resolve([]) : readAll<OutboundCallListRow>("call_logs", db`
      select c.id, c.lead_id, c.call_status, c.outcome, c.structured_output->>'outcome' as analysed_outcome, c.duration_seconds,
        c.started_at, c.ended_at, c.called_at, c.created_at, (c.transcript is not null) as has_transcript,
        l.full_name, l.phone, l.preferred_location::text as location
      from call_logs c left join leads l on l.id = c.lead_id
      where ${inRange(outboundAt)}
        and ${query.location ? db`l.preferred_location::text = ${query.location}` : db`true`}
        and ${name ? db`(lower(l.full_name) like ${name} escape '\\'
          ${digitPattern ? db`or regexp_replace(l.phone, '[^0-9]', '', 'g') like ${digitPattern} escape '\\'` : db``})` : db`true`}
      order by ${outboundAt} desc nulls last, c.id desc`),
  ]);
  const visitIds = [...new Set(inbound.flatMap((row) => (row.appointment_id ? [row.appointment_id] : [])))];
  const visits = visitIds.length
    ? await readAll<VisitFactRow>("appointments", db`select id, status, created_at, rescheduled_from_id from appointments
        where id = any(${visitIds}::uuid[]) or rescheduled_from_id = any(${visitIds}::uuid[]) order by id`)
    : [];
  return { inbound, outbound, visits };
}

export async function getLead(id: string): Promise<LeadRow | null> {
  const db = sql();
  return readOne<LeadRow>("leads", db`select ${db(LEAD_COLUMNS)}, ${leadSmsFlags(db)} from leads where id = ${id}`);
}

export async function getInboundCall(id: string): Promise<InboundCallRow | null> {
  const db = sql();
  return readOne<InboundCallRow>("inbound_calls", db`select ${db(INBOUND_COLUMNS)} from inbound_calls where id = ${id}`);
}

/** AI calls and texts for one website lead (all time; one lead has few rows). */
export async function loadLeadActivity(leadId: string): Promise<{ callLogs: CallLogRow[]; smsMessages: SmsRow[]; smsNeedsStaff: unknown; smsDoNotText: unknown }> {
  const db = sql();
  const [callLogs, smsMessages, smsFlags] = await Promise.all([
    readAll<CallLogRow>("call_logs", db`select ${db(CALL_COLUMNS)} from call_logs where lead_id = ${leadId} order by created_at, id`),
    readAll<SmsRow>("sms_conversations", db`select ${db(SMS_COLUMNS)} from sms_conversations where lead_id = ${leadId} order by created_at, id`),
    loadLeadSmsFlags(leadId),
  ]);
  return { callLogs, smsMessages, ...smsFlags };
}

/**
 * Raw leads.metadata.sms_needs_staff ({reason, at, best_time}, written by the SMS agent) and
 * leads.metadata.do_not_text (STOP / "stop texting me") for ONE lead. Single-lead query only (never in the
 * snapshot). A read error gives nulls so the page still loads.
 */
async function loadLeadSmsFlags(leadId: string): Promise<{ smsNeedsStaff: unknown; smsDoNotText: unknown }> {
  const db = sql();
  try {
    const row = await readOne<{ flag: unknown; dnt: unknown }>("leads", db`select metadata->'sms_needs_staff' as flag, metadata->'do_not_text' as dnt from leads where id = ${leadId}`);
    return { smsNeedsStaff: row?.flag ?? null, smsDoNotText: row?.dnt ?? null };
  } catch {
    return { smsNeedsStaff: null, smsDoNotText: null };
  }
}

/** Every inbound call from a phone number (matched on its last 10 digits), newest first. */
export async function loadInboundCallsByPhone(phoneKey: string): Promise<InboundCallRow[]> {
  const db = sql();
  return readAll<InboundCallRow>("inbound_calls", db`select ${db(INBOUND_COLUMNS)} from inbound_calls
    where ${last10(db, "caller_number")} = ${phoneKey} order by created_at desc, id`);
}

/**
 * The visits that belong to one case: rows with this lead_id or one of `appointmentIds`,
 * plus every row reached through rescheduled_from_id in either direction (A -> B -> C).
 * When `phoneLast10` is given and nothing else matched, unlinked visits (lead_id null)
 * for that phone are used instead.
 */
export async function loadCaseAppointments(match: { leadId: string | null; appointmentIds: string[]; phoneLast10: string | null }): Promise<AppointmentRow[]> {
  const db = sql();
  const linked = await readAll<AppointmentRow>("appointments", db`
    with recursive chain(id) as (
      select id from appointments
        where (${match.leadId}::uuid is not null and lead_id = ${match.leadId}::uuid) or id = any(${match.appointmentIds}::uuid[])
      union
      select a.id from chain c
        join appointments x on x.id = c.id
        join appointments a on a.rescheduled_from_id = x.id or a.id = x.rescheduled_from_id
    )
    select ${db(APPOINTMENT_COLUMNS)} from appointments where id in (select id from chain)
    order by appointment_date, appointment_time, id`);
  if (linked.length || !match.phoneLast10) return linked;
  return readAll<AppointmentRow>("appointments", db`select ${db(APPOINTMENT_COLUMNS)} from appointments
    where lead_id is null and ${last10(db, "patient_phone")} = ${match.phoneLast10}
    order by appointment_date, appointment_time, id`);
}

/** Inbound calls linked to any of these visits (e.g. a reschedule or cancel call on a website lead's visit). */
export async function loadInboundCallsForAppointments(appointmentIds: string[]): Promise<InboundCallRow[]> {
  if (!appointmentIds.length) return [];
  const db = sql();
  return readAll<InboundCallRow>("inbound_calls", db`select ${db(INBOUND_COLUMNS)} from inbound_calls
    where appointment_id = any(${appointmentIds}::uuid[]) order by created_at desc, id`);
}

/**
 * Full transcripts for the calls of one open case. Kept out of the snapshot and the call
 * lists so the 60s poll never carries transcript text. Empty id lists skip the query.
 */
export async function loadCallTranscripts(callLogIds: string[], inboundIds: string[]): Promise<CallTranscripts> {
  const db = sql();
  type TranscriptRow = { id: string; transcript: unknown };
  const read = (table: "call_logs" | "inbound_calls", ids: string[]) => (ids.length
    ? readAll<TranscriptRow>(table, db`select id, transcript from ${db(table)}
        where id = any(${ids}::uuid[]) and transcript is not null`)
    : Promise.resolve([]));
  const [callLogs, inbound] = await Promise.all([read("call_logs", callLogIds), read("inbound_calls", inboundIds)]);
  const byId = (rows: TranscriptRow[]) => new Map(rows.map((row) => [row.id, row.transcript]));
  return { callLogs: byId(callLogs), inbound: byId(inbound) };
}

/** SMS send attempts logged by the backend for a lead or any of its visits, oldest first. */
export async function loadLeadNotifications(leadId: string | null, appointmentIds: string[]): Promise<NotificationRow[]> {
  const db = sql();
  return readAll<NotificationRow>("notification_log", db`select id, lead_id, appointment_id, notification_type, channel, status,
      payload->>'error' as error, created_at
    from notification_log
    where channel = 'sms' and ((${leadId}::uuid is not null and lead_id = ${leadId}::uuid) or appointment_id = any(${appointmentIds}::uuid[]))
    order by created_at, id`);
}

/**
 * Writes one stage move in a single transaction. Returns false (nothing written) when the lead
 * or any inbound call no longer exists.
 */
export async function applyStageMove(write: StageMoveWrite): Promise<boolean> {
  const updatedAt = new Date().toISOString();
  class Missing extends Error {}
  try {
    await sql().begin(async (tx) => {
      if (write.lead) {
        const rows = await tx`update leads set ${tx(defined(write.lead.patch))} where id = ${write.lead.id} returning id`;
        if (!rows.length) throw new Missing();
      }
      const byStatus = new Map<string, string[]>();
      for (const { id, crm_status } of write.inbound) byStatus.set(crm_status, [...(byStatus.get(crm_status) ?? []), id]);
      for (const [status, ids] of byStatus) {
        const rows = await tx`update inbound_calls set crm_status = ${status}, updated_at = ${updatedAt}
          where id = any(${ids}::uuid[]) returning id`;
        if (rows.length !== ids.length) throw new Missing();
      }
    });
    return true;
  } catch (error) {
    if (error instanceof Missing) return false;
    fail("stage move", error);
  }
}

export async function insertLead(row: NewLead): Promise<LeadRow> {
  const db = sql();
  let created: LeadRow | undefined;
  try {
    // A data-modifying CTE must be top level, so this does not go through readOne.
    const [result] = await db`with ins as (insert into leads ${db(defined(row))} returning ${db(LEAD_COLUMNS)})
      select row_to_json(ins) as row from ins`;
    created = result?.row as LeadRow | undefined;
  } catch (error) {
    fail("leads", error);
  }
  if (!created) throw new Error("leads: insert returned no row");
  return created;
}

// ---- Staff logins (auth reads these; nothing else does) ----

/** Case-insensitive email lookup. Includes the bcrypt hash: never log or return it to a client. */
export async function findStaffUserByEmail(email: string): Promise<StaffUserRow | null> {
  const db = sql();
  try {
    const [row] = await db<StaffUserRow[]>`select id::text as id, email, password_hash, full_name, active
      from staff_users where lower(email) = lower(${email}) limit 1`;
    return row ?? null;
  } catch (error) {
    fail("staff_users", error);
  }
}

/** The signed-in user, or null when the account was removed or deactivated. */
export async function getActiveStaffUser(id: string): Promise<{ id: string; email: string; full_name: string | null } | null> {
  const db = sql();
  try {
    const [row] = await db<{ id: string; email: string; full_name: string | null }[]>`select id::text as id, email, full_name
      from staff_users where id = ${id} and active limit 1`;
    return row ?? null;
  } catch (error) {
    fail("staff_users", error);
  }
}
