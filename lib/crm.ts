import "server-only";
import {
  type BoardPage, type CallOutcome, type CallPage, type CallRow, type CardPage, type Lead, type LeadCard, type LeadDetail,
  type LeadStage, type Snapshot,
} from "@/components/dashboard/dashboard-data";
import {
  addDays, buildAppointmentContext, bookedMetrics, callDuration, callOutcome, clinicDay, clinicTimeToUtc, buildMessages, buildTimeline,
  callSessionFromInbound, callSessionFromLog, linkedVisitsById, buildLiveVisitIndex, inboundCallOutcome, inboundCancelledIds, isSingleCallerPhone,
  newestFirst, phoneLast10, pickNextVisit, smsNeedsStaff, metadataFlag, timeOf, toCalendarAppointments, toClinicians, toClinics, visitCaseResolver,
} from "@/lib/crm-shape";
import {
  buildBoardPage, buildCards, buildCardsPage, compareKeys, countByStage, filteredCards, findCard, inboundCallTime, leadFromRow,
  leadStats, pageSorted, planStageMove, SOURCE_LABEL, type CardRecord, type PageKey,
} from "@/lib/crm-cards";
import { CALL_OUTCOMES, type CallFilters } from "@/lib/call-filters";
import { resolveDateRange, STAGE_LABEL, type LeadFilters } from "@/lib/lead-filters";
import {
  applyStageMove, insertLead, loadCallRows, loadCardGroupRows, loadCardRows, loadCaseAppointments, loadInboundCallsForAppointments,
  loadCallTranscripts, loadLeadActivity, loadLeadNotifications, loadReferenceRows, loadSnapshotRows, loadVisitLinks, APPOINTMENT_WINDOW_DAYS,
  type AppointmentRow, type CallLogRow, type CardRows, type InboundCallListRow, type LeadPatch, type OutboundCallListRow, type SmsRow,
} from "@/lib/db";
import { PREFERRED_LOCATIONS } from "@/lib/inquiry-schema";

// Loads rows (lib/db.ts) and hands them to the pure mappers (lib/crm-shape.ts, lib/crm-cards.ts)
// to build the dashboard's Snapshot / board / list / calls / LeadDetail shapes. Only orchestration
// and the lead write rules live here.

const TZ = "America/Los_Angeles";
const LOCATIONS: readonly string[] = PREFERRED_LOCATIONS;
/** Location for a staff-added lead whose form value is not a known clinic. */
const DEFAULT_LEAD_LOCATION = "Laguna Niguel";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (v: unknown) => (v == null ? "" : String(v));
const today = () => clinicDay(new Date());
/** Start of a clinic day as an ISO instant. */
const dayStartIso = (day: string) => clinicTimeToUtc(day, "00:00");

// ---- Writes ----

/** dashboard stage → fields to write on leads */
function leadPatchForStage(stage: LeadStage): LeadPatch {
  const updated_at = new Date().toISOString();
  switch (stage) {
    case "new": return { queue_status: "new", lead_outcome: null, call_attempts: 0, sms_sent_at: null, updated_at };
    case "cadence": return { queue_status: "message_sent", updated_at };
    case "attention": return { queue_status: "manual_follow_up", lead_outcome: "manual", updated_at };
    case "booked": return { queue_status: "complete", lead_outcome: "booked", updated_at };
    case "closed": return { queue_status: "complete", lead_outcome: "not_interested", updated_at };
  }
}

// ---- Cards ----

async function loadAllCards(): Promise<CardRecord[]> {
  const [rows, visitLinks] = await Promise.all([loadCardRows(), loadVisitLinks()]);
  return buildCards(rows, buildLiveVisitIndex(visitLinks));
}

/** The card holding a website lead id or any inbound call id of its group, with the group's rows. */
async function loadCardRecord(id: string): Promise<{ record: CardRecord; rows: CardRows } | null> {
  if (!UUID.test(id)) return null;
  const [rows, visitLinks] = await Promise.all([loadCardGroupRows(id), loadVisitLinks()]);
  if (!rows) return null;
  const record = findCard(buildCards(rows, buildLiveVisitIndex(visitLinks)), id);
  return record ? { record, rows } : null;
}

export async function buildBoard(filters: LeadFilters, limit: number): Promise<BoardPage> {
  return buildBoardPage(await loadAllCards(), filters, today(), limit);
}

/** Throws CursorError (lib/crm-cards.ts) for a malformed cursor. */
export async function buildCardPage(filters: LeadFilters, page: { stage: LeadStage | null; cursor: string | null; limit: number }): Promise<CardPage> {
  return buildCardsPage(await loadAllCards(), filters, today(), page);
}

const CSV_HEADER = ["Lead", "Status", "Source", "Calls", "Owner", "Location", "Last activity"];

/** One CSV cell: quoted, and a leading = + - @ is neutralised so spreadsheets never run it as a formula. */
function csvCell(value: string | number): string {
  const text = String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

const clinicStamp = (iso: string) => new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
}).format(new Date(iso)).replace(",", "");

/** The filtered list as CSV (only what the list shows: no phones, emails or transcripts). */
export async function buildCardsCsv(filters: LeadFilters): Promise<string> {
  const cards = filteredCards(await loadAllCards(), filters, today());
  const lines = cards.map((card) => [
    card.full_name, STAGE_LABEL[card.stage], SOURCE_LABEL[card.kind], card.call_count, card.owner ?? "Unassigned", card.location ?? "",
    clinicStamp(card.last_activity_at),
  ].map(csvCell).join(","));
  return [CSV_HEADER.map(csvCell).join(","), ...lines].join("\r\n") + "\r\n";
}

export type StageMoveResult = { ok: true; card: LeadCard } | { ok: false; reason: "not_found" | "not_allowed" };

/**
 * Moves a card (website lead, merged caller or inbound caller) to a stage. The group is rebuilt
 * from the database first, so the move always writes the rows the card is made of; every write
 * is in one transaction (lib/crm-cards.ts planStageMove has the rules). Returns the rebuilt card.
 */
export async function setCardStage(id: string, stage: LeadStage): Promise<StageMoveResult> {
  const found = await loadCardRecord(id);
  if (!found) return { ok: false, reason: "not_found" };
  const plan = planStageMove(found.record, stage);
  if (!plan) return { ok: false, reason: "not_allowed" };
  const written = await applyStageMove({
    lead: plan.leadId ? { id: plan.leadId, patch: leadPatchForStage(stage) } : null,
    inbound: plan.inbound,
  });
  if (!written) return { ok: false, reason: "not_found" };
  const after = await loadCardRecord(found.record.card.id);
  return after ? { ok: true, card: after.record.card } : { ok: false, reason: "not_found" };
}

// ---- Snapshot (counts and metrics only; the lists are paged) ----

/** The live part of the dashboard snapshot. cadence/templates/providers stay demo (see dashboard-client.ts). */
export type LiveSnapshot = Omit<Snapshot, "cadence" | "templates" | "providers">;

/** Website lead id + every inbound call id of a card (call logs and texts are keyed by either). */
const memberIds = (record: CardRecord) => [...(record.lead ? [record.lead.id] : []), ...record.calls.map((call) => call.id)];

export async function buildRealSnapshot(): Promise<LiveSnapshot> {
  const day = today();
  const appointmentsFrom = addDays(day, -APPOINTMENT_WINDOW_DAYS);
  const rows = await loadSnapshotRows(appointmentsFrom, { fromIso: dayStartIso(day), toIso: dayStartIso(addDays(day, 1)) });
  const records = buildCards(rows, buildLiveVisitIndex(rows.visitLinks));
  const cards = records.map((record) => record.card);
  const counts = countByStage(records);
  const appointments = toCalendarAppointments(rows.appointments, buildAppointmentContext(rows));
  const clinics = toClinics(rows.clinics);
  const locations = clinics.length ? clinics.map((clinic) => clinic.label) : LOCATIONS;
  const clinicOfLabel = new Map(clinics.map((clinic) => [clinic.label, clinic.name]));
  const caseOfVisit = visitCaseResolver(rows.visitLinks, rows.inboundCalls);
  const notifications = rows.notifications.map((n) => ({ ...n, case_id: n.lead_id ?? caseOfVisit(n.appointment_id) }));
  const perLocation = locations.map((location) => {
    const local = records.filter((record) => record.card.location === location);
    const ids = new Set(local.flatMap(memberIds));
    const clinic = clinicOfLabel.get(location) ?? location;
    const metrics = bookedMetrics(
      local.map((record) => record.card),
      rows.callLogs.filter((c) => ids.has(str(c.lead_id))),
      {
        conversations: rows.smsMessages.filter((m) => ids.has(str(m.lead_id))),
        notifications: notifications.filter((n) => n.case_id !== null && ids.has(n.case_id)),
      },
      appointments.filter((a) => a.clinic === clinic),
    );
    return { location, metrics, counts: countByStage(local), stats: leadStats(local, day) };
  });
  const byLocation = <T>(pick: (entry: (typeof perLocation)[number]) => T) => Object.fromEntries(perLocation.map((entry) => [entry.location, pick(entry)]));
  return {
    counts,
    counts_by_location: byLocation((entry) => entry.counts),
    lead_stats: leadStats(records, day),
    lead_stats_by_location: byLocation((entry) => entry.stats),
    calls_today: rows.callsToday,
    appointments, clinics,
    appointments_from: appointmentsFrom,
    clinicians: toClinicians(rows.clinicians),
    metrics: bookedMetrics(cards, rows.callLogs, { conversations: rows.smsMessages, notifications }, appointments),
    metrics_by_location: byLocation((entry) => entry.metrics),
    system: { provider_queue: 0, handoff_queue: counts.attention, unknown_events: 0, review_queue: counts.attention },
    generated_at: new Date().toISOString(),
  };
}

// ---- Calls page ----

type CallEntry = { row: CallRow; key: PageKey };

const callKey = (id: string, at: string | null): PageKey => {
  const ms = timeOf(at);
  return { atMs: ms, at: Number.isFinite(ms) ? new Date(ms).toISOString() : null, id };
};

function inboundCallRow(row: InboundCallListRow, visits: ReturnType<typeof linkedVisitsById>): CallEntry {
  const at = inboundCallTime(row);
  return {
    key: callKey(row.id, at),
    row: {
      id: row.id, direction: "inbound", started_at: at, duration_seconds: callDuration(row.duration_seconds, row.started_at, row.ended_at),
      ...inboundCallOutcome(row, row.appointment_id ? visits.get(row.appointment_id) : null),
      caller_name: str(row.caller_name).trim() || null, caller_phone: row.caller_number, location: row.location,
      // Any call id of a group opens the whole caller's case (lib/crm.ts loadCardRecord).
      case_id: row.id,
      transcript_href: `/leads/${row.id}/conversations/calls?call=${encodeURIComponent(row.id)}`,
      has_transcript: row.has_transcript,
    },
  };
}

function outboundCallRow(row: OutboundCallListRow): CallEntry {
  const at = row.started_at ?? row.called_at ?? row.created_at;
  return {
    key: callKey(row.id, at),
    row: {
      id: row.id, direction: "outbound", started_at: at, duration_seconds: callDuration(row.duration_seconds, row.started_at, row.ended_at),
      ...callOutcome({ call_status: row.call_status, outcome: row.outcome, analysed: row.analysed_outcome }),
      caller_name: row.lead_id ? str(row.full_name).trim() || null : null, caller_phone: row.phone, location: row.location,
      case_id: row.lead_id,
      transcript_href: row.lead_id ? `/leads/${row.lead_id}/conversations/calls?call=${encodeURIComponent(row.id)}` : null,
      has_transcript: row.has_transcript,
    },
  };
}

/** One page of calls, newest first. Throws CursorError (lib/crm-cards.ts) for a malformed cursor. */
export async function buildCallPage(filters: CallFilters, page: { cursor: string | null; limit: number }): Promise<CallPage> {
  const range = resolveDateRange(filters, today());
  const rows = await loadCallRows({
    direction: filters.direction,
    fromIso: range.from ? dayStartIso(range.from) : null,
    toIso: range.to ? dayStartIso(addDays(range.to, 1)) : null,
    location: filters.location,
    q: filters.q,
  });
  const visits = linkedVisitsById(rows.visits);
  const all = [...rows.inbound.map((row) => inboundCallRow(row, visits)), ...rows.outbound.map(outboundCallRow)];
  const outcome_counts = Object.fromEntries(CALL_OUTCOMES.map((o) => [o, 0])) as Record<CallOutcome, number>;
  for (const entry of all) outcome_counts[entry.row.outcome]++;
  const matching = all
    .filter((entry) => !filters.outcome.length || filters.outcome.includes(entry.row.outcome))
    .sort((a, b) => compareKeys(a.key, b.key));
  const { items, next_cursor } = pageSorted(matching, (entry) => entry.key, page.cursor, page.limit);
  return { items: items.map((entry) => entry.row), next_cursor, total: matching.length, outcome_counts };
}

// ---- Lead detail ----

/**
 * Calls, visits and texts of one card. A website lead brings its own AI calls and texts plus the
 * inbound calls merged into its card; an inbound caller brings its group's calls. Visits come from
 * lead_id and the calls' appointment ids (whole reschedule chains); an inbound-only caller on a
 * single-caller phone also gets unlinked visits on that phone (LW-3).
 * `linkedInbound` = the case's calls plus every inbound call that touched one of its visits.
 */
async function loadCaseRows(record: CardRecord, groupRows: CardRows) {
  const leadId = record.lead?.id ?? null;
  const inboundCalls = record.calls;
  const appointmentIds = inboundCalls.flatMap((call) => (call.appointment_id ? [call.appointment_id] : []));
  const phone = leadId ? null : phoneLast10(record.card.phone);
  const [activity, appointments] = await Promise.all([
    leadId ? loadLeadActivity(leadId) : Promise.resolve({ callLogs: [] as CallLogRow[], smsMessages: [] as SmsRow[], smsNeedsStaff: null as unknown, smsDoNotText: null as unknown }),
    loadCaseAppointments({ leadId, appointmentIds, phoneLast10: phone && isSingleCallerPhone(groupRows.inboundCalls) ? phone : null }),
  ]);
  const touching = await loadInboundCallsForAppointments(appointments.map((a: AppointmentRow) => a.id));
  const own = new Set(inboundCalls.map((call) => call.id));
  const linkedInbound = [...inboundCalls, ...touching.filter((call) => !own.has(call.id))];
  return { ...activity, inboundCalls, appointments, linkedInbound };
}

/** `id` may be the website lead id or any inbound call id of the caller's group. */
export async function buildRealLeadDetail(id: string): Promise<LeadDetail | null> {
  const found = await loadCardRecord(id);
  if (!found) return null;
  const { record } = found;
  const card = record.card;
  const [reference, caseRows] = await Promise.all([loadReferenceRows(), loadCaseRows(record, found.rows)]);
  const [notifications, transcripts] = await Promise.all([
    loadLeadNotifications(record.lead?.id ?? null, caseRows.appointments.map((a) => a.id)),
    loadCallTranscripts(caseRows.callLogs.map((call) => call.id), caseRows.inboundCalls.map((call) => call.id)),
  ]);

  const ctx = buildAppointmentContext({
    ...reference, appointments: caseRows.appointments, leads: record.lead ? [record.lead] : [], inboundCalls: caseRows.linkedInbound, callLogs: caseRows.callLogs,
  });
  const appointments = newestFirst(toCalendarAppointments(caseRows.appointments, ctx), (a) => a.start_utc);
  const visits = linkedVisitsById(caseRows.appointments);
  const calls = newestFirst(
    [
      ...caseRows.callLogs.map((call) => callSessionFromLog(call, transcripts.callLogs.get(call.id))),
      ...caseRows.inboundCalls.map((call) => callSessionFromInbound(call, call.appointment_id ? visits.get(call.appointment_id) : null, transcripts.inbound.get(call.id))),
    ],
    (call) => call.started_at,
  );
  const messages = buildMessages(caseRows.smsMessages, notifications);
  const timeline = buildTimeline({
    leadId: card.id,
    submitted: record.lead ? { at: card.created_at, source: card.source, detail: [card.lead_type, card.location].filter(Boolean).join(" · ") || null } : null,
    calls, messages, appointments,
    cancelledAt: new Map(caseRows.appointments.flatMap((a) => (a.cancelled_at ? [[a.id, a.cancelled_at] as const] : []))),
    cancelledByInbound: inboundCancelledIds(caseRows.linkedInbound, visits),
  });

  return {
    lead: { ...card, timezone: TZ, do_not_contact: false, notes: record.lead?.notes ?? record.calls[0]?.notes ?? null },
    caller: record.calls.length ? {
      kind: card.kind,
      phone: card.phone,
      call_count: card.call_count,
      first_call_at: calls.length ? new Date(Math.min(...calls.map((call) => timeOf(call.started_at)).filter(Number.isFinite))).toISOString() : null,
      last_call_at: card.last_call_at,
    } : null,
    events: [], messages, sms_needs_staff: smsNeedsStaff(caseRows.smsNeedsStaff), sms_do_not_text: metadataFlag(caseRows.smsDoNotText), calls, appointments,
    next_visit_id: pickNextVisit(appointments, new Date())?.id ?? null,
    timeline, history: [], cadence_actions: [], cadence_version: null,
  };
}

export async function createLeadFromDashboard(body: Record<string, unknown>): Promise<Lead> {
  const fullName = `${str(body.first_name).trim()} ${str(body.last_name).trim()}`.trim();
  const phone = str(body.phone).trim();
  if (!fullName || !/^\+\d{11,15}$/.test(phone)) throw new Error("Enter a full name and a valid phone number.");
  const location = LOCATIONS.includes(str(body.location)) ? str(body.location) : DEFAULT_LEAD_LOCATION;
  const row = await insertLead({
    full_name: fullName, phone, email: body.email ? str(body.email).trim().toLowerCase() : null,
    service_of_interest: str(body.lead_type) || "Physical Therapy", preferred_location: location,
    source_campaign: body.referred_by ? `Dashboard · ${str(body.referred_by)}` : "Dashboard",
    queue_status: "new", call_attempts: 0,
  });
  return leadFromRow(row);
}

