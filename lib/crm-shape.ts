// Pure mapping from database rows (lib/db.ts) to the dashboard shapes
// (components/dashboard/dashboard-data.ts). No database access and no 'server-only'
// import, so node:test can run it directly:
//   node --experimental-strip-types --test tests/dashboard/crm-shape.test.ts
// Only type imports from lib/db.ts (erased at runtime).

import type {
  AppointmentStatus, CalendarAppointment, CallOutcome, CallOutcomeLabel, CallSession, Clinic, Clinician,
  LeadMessage, LeadStage, Metrics, SmsNeedsStaff, TimelineEntry, TranscriptMessage,
} from '../components/dashboard/dashboard-data.ts';
import { calendarHref } from '../components/dashboard/calendar/calendar-url.ts';
import type {
  AppointmentRow, CallLogRow, CallLogSummaryRow, ClinicianRow, ClinicRow, InboundCallRow, LeadRow, NotificationRow, SmsRow, VisitLinkRow, VisitTypeRow,
} from './db.ts';

export const CLINIC_TZ = 'America/Los_Angeles';
export const OTHER_LOCATION = 'Other location';

/** Visit length when visit_types has no row for the type; 30 min only for old v1 rows with no length or type. */
const FALLBACK_VISIT_MINUTES: Record<string, number> = { evaluation: 60, follow_up: 45 };
const V1_VISIT_MINUTES = 30;

const str = (v: unknown): string => (v == null ? '' : String(v));
const norm = (v: unknown): string => str(v).trim().toLowerCase();
/** Caller/lead name as compared for grouping: trimmed, lower case. */
export const normalizeName = (name: string | null | undefined): string => norm(name);

/** Last 10 digits of a phone number, or null when it has fewer than 10 digits. */
export function phoneLast10(phone: string | null | undefined): string | null {
  const digits = str(phone).replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : null;
}

const PHONE_LIKE = /^[\d\s()+.-]+$/;

/**
 * Digits to search phones for, or null when the query is not phone-like or too short (< 3 digits).
 * A US country code is dropped ('+1 555 010 0100' -> '5550100100') so 10-digit stored numbers match.
 */
export function phoneSearchDigits(q: string): string | null {
  const query = q.trim();
  if (!PHONE_LIKE.test(query)) return null;
  const digits = query.replace(/\D/g, '');
  const local = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return local.length >= 3 ? local : null;
}

// ---- Time (clinic wall clock <-> UTC) ----

/** appointment_date + appointment_time (LA wall clock) -> UTC ISO. Correct across DST changes. */
export function clinicTimeToUtc(date: string, time: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = (time || '09:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const offset = (at: number) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: CLINIC_TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(at));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute')) - at;
  };
  // Second pass fixes guesses that land on the other side of a DST change.
  const first = guess - offset(guess);
  return new Date(guess - offset(first)).toISOString();
}

/** Clinic-time calendar day (YYYY-MM-DD) of an instant. */
export function clinicDay(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: CLINIC_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** A YYYY-MM-DD day shifted by whole days (calendar arithmetic, no timezone involved). */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** 'Mon, Nov 2, 1:00 PM' in clinic time. */
export function clinicDateTimeLabel(iso: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: CLINIC_TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}

// ---- Appointments ----

/** Lookup tables and cross-row links needed to map an appointment. Build once with {@link buildAppointmentContext}. */
export type AppointmentContext = {
  clinicsById: Map<number, ClinicRow>;
  clinicsByName: Map<string, ClinicRow>;
  cliniciansById: Map<number, ClinicianRow>;
  visitTypes: Map<string, VisitTypeRow>;
  /** appointment id -> the id of the row that replaced it. */
  rescheduledTo: Map<string, string>;
  /** appointment id -> rescheduled_from_id, for walking a chain back to its first booking. */
  rescheduledFrom: Map<string, string>;
  /** appointment id -> newest inbound call that booked it. */
  inboundByAppointment: Map<string, InboundCallRow>;
  /** Known website leads (ids) and both lead kinds by phone, for 'View case' links. */
  leadIds: Set<string>;
  leadsByPhone: Map<string, string[]>;
  inboundByPhone: Map<string, InboundCallRow[]>;
  /** Website leads with at least one AI call log, so 'View booking call' never opens an empty calls tab. */
  leadsWithCalls: Set<string>;
};

/**
 * Indexes the reference tables and links once per request.
 * `leads` / `inboundCalls` / `callLogs` may be empty when only the clinic/clinician lookups matter.
 */
export function buildAppointmentContext(input: {
  clinics: ClinicRow[]; clinicians: ClinicianRow[]; visitTypes: VisitTypeRow[];
  appointments: AppointmentRow[]; leads: LeadRow[]; inboundCalls: InboundCallRow[];
  callLogs: Array<Pick<CallLogSummaryRow, 'lead_id'>>;
}): AppointmentContext {
  const clinicsByName = new Map<string, ClinicRow>();
  for (const clinic of input.clinics) {
    for (const name of [clinic.name, clinic.lead_location_label, clinic.tebra_location_name]) {
      if (name && !clinicsByName.has(norm(name))) clinicsByName.set(norm(name), clinic);
    }
  }
  const rescheduledTo = new Map<string, string>();
  const rescheduledFrom = new Map<string, string>();
  for (const row of input.appointments) {
    if (!row.rescheduled_from_id) continue;
    rescheduledTo.set(row.rescheduled_from_id, row.id);
    rescheduledFrom.set(row.id, row.rescheduled_from_id);
  }
  const inboundByAppointment = new Map<string, InboundCallRow>();
  const inboundByPhone = new Map<string, InboundCallRow[]>();
  for (const call of newestFirst(input.inboundCalls, (c) => c.started_at ?? c.created_at)) {
    if (call.appointment_id && !inboundByAppointment.has(call.appointment_id)) inboundByAppointment.set(call.appointment_id, call);
    const phone = phoneLast10(call.caller_number);
    if (phone) inboundByPhone.set(phone, [...(inboundByPhone.get(phone) ?? []), call]);
  }
  const leadsByPhone = new Map<string, string[]>();
  for (const lead of input.leads) {
    const phone = phoneLast10(lead.phone);
    if (phone) leadsByPhone.set(phone, [...(leadsByPhone.get(phone) ?? []), lead.id]);
  }
  return {
    clinicsById: new Map(input.clinics.map((c) => [c.tebra_location_id, c])),
    clinicsByName,
    cliniciansById: new Map(input.clinicians.map((c) => [c.tebra_provider_id, c])),
    visitTypes: new Map(input.visitTypes.map((v) => [v.code, v])),
    rescheduledTo, rescheduledFrom, inboundByAppointment,
    leadIds: new Set(input.leads.map((l) => l.id)),
    leadsByPhone, inboundByPhone,
    leadsWithCalls: new Set(input.callLogs.flatMap((call) => (call.lead_id ? [call.lead_id] : []))),
  };
}

/** Active clinics for the calendar columns and the location picker. */
export function toClinics(rows: ClinicRow[]): Clinic[] {
  return rows.map((row) => ({ name: row.name, tebra_location_id: row.tebra_location_id, label: row.lead_location_label || row.name }));
}

export function toClinicians(rows: ClinicianRow[]): Clinician[] {
  return rows.map((row) => ({ tebra_provider_id: row.tebra_provider_id, full_name: row.full_name, degree: row.degree || null, active: row.active }));
}

/** DB status -> UI status. Anything that is not cancelled or an old rescheduled slot is a live visit. */
export function normalizeStatus(status: string | null): AppointmentStatus {
  const value = norm(status);
  if (value === 'cancelled') return 'cancelled';
  if (value === 'rescheduled') return 'rescheduled';
  return 'scheduled';
}

/** Clinic by Tebra service location id, then by name / lead label / Tebra location name; null when unknown. */
export function clinicFor(row: AppointmentRow, ctx: AppointmentContext): ClinicRow | null {
  const byId = ctx.clinicsById.get(Number(row.tebra_service_location_id));
  return byId ?? ctx.clinicsByName.get(norm(row.location)) ?? null;
}

/** Clinician by Tebra provider id, then the stored provider name, else null ('Unassigned'). */
export function clinicianFor(row: AppointmentRow, ctx: AppointmentContext): { id: number | null; name: string | null } {
  const known = row.tebra_provider_id == null ? undefined : ctx.cliniciansById.get(row.tebra_provider_id);
  const name = known?.full_name || str(row.provider_name).trim() || null;
  return { id: name ? row.tebra_provider_id ?? null : null, name };
}

const clockMinutes = (time: string) => { const [h, m] = time.split(':').map(Number); return h * 60 + m; };

/** Stored length -> visit type length -> end_time minus start -> v1 default. */
export function visitMinutes(row: AppointmentRow, ctx: Pick<AppointmentContext, 'visitTypes'>): number {
  if (row.duration_minutes && row.duration_minutes > 0) return row.duration_minutes;
  const type = norm(row.visit_type);
  const byType = ctx.visitTypes.get(type)?.duration_minutes || FALLBACK_VISIT_MINUTES[type];
  if (byType) return byType;
  if (row.end_time && row.appointment_time) {
    const span = clockMinutes(row.end_time) - clockMinutes(row.appointment_time);
    if (span > 0) return span;
  }
  return V1_VISIT_MINUTES;
}

/** 'evaluation' -> 'Evaluation' (from visit_types.label), unknown codes title-cased, none -> 'Visit'. */
export function visitLabel(visitType: string | null, ctx: Pick<AppointmentContext, 'visitTypes'>): string {
  const code = norm(visitType);
  const label = ctx.visitTypes.get(code)?.label;
  if (label) return label;
  if (!code) return 'Visit';
  const words = code.replace(/[_-]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Who booked it: an inbound call that links the visit, else the outbound agent for website leads. */
export function bookedBy(row: AppointmentRow, ctx: AppointmentContext): CalendarAppointment['booked_by'] {
  if (ctx.inboundByAppointment.has(row.id)) return 'Inbound AI agent';
  if (row.lead_id) return 'Outbound AI agent';
  return null;
}

/**
 * The lead workspace a visit belongs to ('/leads/<id>'), or null to hide 'View case'. In order:
 * 1. appointments.lead_id;
 * 2. the inbound call whose appointment_id is this visit;
 * 3. the visit it was rescheduled from (exact link, so it wins over a phone guess);
 * 4. a phone match on the last 10 digits: one website lead, else one inbound caller.
 *    Two different people on the same phone (family line) -> null, never a guess.
 */
export function resolveCaseHref(row: AppointmentRow, ctx: AppointmentContext, rowsById?: Map<string, AppointmentRow>, seen = new Set<string>()): string | null {
  if (row.lead_id) return `/leads/${row.lead_id}`;
  const inbound = ctx.inboundByAppointment.get(row.id);
  if (inbound) return `/leads/${inbound.id}`;
  const previous = row.rescheduled_from_id ? rowsById?.get(row.rescheduled_from_id) : undefined;
  if (previous && !seen.has(previous.id)) {
    seen.add(row.id);
    const href = resolveCaseHref(previous, ctx, rowsById, seen);
    if (href) return href;
  }
  const phone = phoneLast10(row.patient_phone);
  if (!phone) return null;
  const leads = ctx.leadsByPhone.get(phone) ?? [];
  if (leads.length) return leads.length === 1 ? `/leads/${leads[0]}` : null;
  const calls = ctx.inboundByPhone.get(phone) ?? [];
  return calls.length && isSingleCallerPhone(calls) ? `/leads/${calls[0].id}` : null;
}

/** True when every named inbound call on a phone gives the same caller name (blank names ignored). */
export function isSingleCallerPhone(calls: Array<Pick<InboundCallRow, 'caller_name'>>): boolean {
  return new Set(calls.map((call) => norm(call.caller_name)).filter(Boolean)).size <= 1;
}

/**
 * Inbound calls from the same phone that belong to the same caller as `self`. Same rule as
 * {@link resolveCaseHref}: when the phone has at most one distinct named caller, every call on
 * it is that person (blank names included). On a family line with two or more named callers,
 * only calls with exactly the same name (ignoring case; blank matches blank) are kept, so a
 * nameless call never merges Alice's and Bob's cases. `self` is always included, first when the list lacks it.
 */
export function callsOfSameCaller(self: InboundCallRow, byPhone: InboundCallRow[]): InboundCallRow[] {
  const all = byPhone.some((call) => call.id === self.id) ? byPhone : [self, ...byPhone];
  if (isSingleCallerPhone(all)) return all;
  const name = norm(self.caller_name);
  return all.filter((call) => call.id === self.id || norm(call.caller_name) === name);
}

/**
 * Splits the inbound calls of ONE phone into callers, with the same rule as
 * {@link callsOfSameCaller}: one group when the phone has at most one named caller, else one
 * group per normalized name (blank names together). Input order is kept inside each group.
 */
export function callerGroups<T extends Pick<InboundCallRow, 'caller_name'>>(calls: T[]): T[][] {
  if (isSingleCallerPhone(calls)) return calls.length ? [calls] : [];
  const byName = new Map<string, T[]>();
  for (const call of calls) {
    const name = normalizeName(call.caller_name);
    byName.set(name, [...(byName.get(name) ?? []), call]);
  }
  return [...byName.values()];
}

/** Ids of visits an inbound call cancelled (see {@link inboundCallOutcome}; `visits` = {@link linkedVisitsById}). */
export function inboundCancelledIds(
  calls: Array<Pick<InboundCallRow, 'route' | 'appointment_id' | 'crm_status' | 'started_at'>>,
  visits?: Map<string, LinkedVisit>,
): Set<string> {
  return new Set(calls.flatMap((call) => (
    call.appointment_id && inboundCallOutcome(call, visits?.get(call.appointment_id)).outcome === 'cancelled' ? [call.appointment_id] : []
  )));
}

/** What the appointments rows say about a visit an inbound call points at. */
export type LinkedVisit = { status: string | null; created_at: string | null; moved: boolean };

/** Visit facts by appointment id; `moved` = a reschedule replaced the visit (status rescheduled, or a child row points back at it). */
export function linkedVisitsById(rows: Array<Pick<AppointmentRow, 'id' | 'status' | 'created_at' | 'rescheduled_from_id'>>): Map<string, LinkedVisit> {
  const parents = new Set(rows.flatMap((row) => (row.rescheduled_from_id ? [row.rescheduled_from_id] : [])));
  return new Map(rows.map((row) => [row.id, { status: row.status, created_at: row.created_at, moved: /reschedul/.test(norm(row.status)) || parents.has(row.id) }]));
}

/**
 * Where 'View booking call' goes: the inbound call that links this visit (deep link to that call,
 * opened in the caller's own case, which always lists it), else the calls tab of the website lead
 * the outbound agent booked for, when that lead has a call log. null hides the link.
 */
export function bookingCallHref(row: AppointmentRow, ctx: AppointmentContext, caseHref: string | null): string | null {
  const inbound = ctx.inboundByAppointment.get(row.id);
  if (inbound) return `/leads/${inbound.id}/conversations/calls?call=${encodeURIComponent(inbound.id)}`;
  const leadHasCalls = !!row.lead_id && ctx.leadsWithCalls.has(row.lead_id);
  if (bookedBy(row, ctx) === 'Outbound AI agent' && caseHref && leadHasCalls) return `${caseHref}/conversations/calls`;
  return null;
}

/** One appointments row as the calendar shows it. */
export function toCalendarAppointment(row: AppointmentRow, ctx: AppointmentContext, rowsById?: Map<string, AppointmentRow>): CalendarAppointment {
  const date = str(row.appointment_date).slice(0, 10);
  const duration = visitMinutes(row, ctx);
  const startUtc = clinicTimeToUtc(date, str(row.appointment_time).slice(0, 5));
  const clinician = clinicianFor(row, ctx);
  const visitType = norm(row.visit_type);
  const caseHref = resolveCaseHref(row, ctx, rowsById);
  return {
    id: row.id,
    tebra_appointment_id: row.tebra_appointment_id || null,
    lead_id: row.lead_id,
    case_href: caseHref,
    patient_name: str(row.patient_name).trim() || 'Patient',
    date,
    start_utc: startUtc,
    end_utc: new Date(Date.parse(startUtc) + duration * 60_000).toISOString(),
    duration_minutes: duration,
    clinic: clinicFor(row, ctx)?.name ?? OTHER_LOCATION,
    clinician_id: clinician.id,
    clinician_name: clinician.name,
    visit_type: visitType,
    visit_label: visitLabel(visitType, ctx),
    service: str(row.service).trim() || 'Physical Therapy',
    status: normalizeStatus(row.status),
    rescheduled_from_id: row.rescheduled_from_id,
    rescheduled_to_id: ctx.rescheduledTo.get(row.id) ?? null,
    booked_at: row.created_at,
    booked_by: bookedBy(row, ctx),
    booking_call_href: bookingCallHref(row, ctx, caseHref),
  };
}

/** Maps a set of rows, resolving reschedule chains inside the set. */
export function toCalendarAppointments(rows: AppointmentRow[], ctx: AppointmentContext): CalendarAppointment[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return rows.map((row) => toCalendarAppointment(row, ctx, byId));
}

/**
 * The visit the lead's hero card shows: the earliest live visit that has not ended yet,
 * else the latest past live visit (shown as 'Last visit'), else null.
 */
export function pickNextVisit(appointments: CalendarAppointment[], now: Date): CalendarAppointment | null {
  const live = appointments.filter(isBookedVisit).sort((a, b) => compareTime(a.start_utc, b.start_utc));
  return live.find((a) => Date.parse(a.end_utc) >= now.getTime()) ?? live.at(-1) ?? null;
}

// ---- Lead stage vs. visits ----

/** For each lead id / appointment id: does its case still have a live visit? Missing key = no linked visit rows. */
export type LiveVisitIndex = { byLead: Map<string, boolean>; byAppointment: Map<string, boolean> };

/**
 * Groups visits into reschedule chains (A -> B -> C, linked by rescheduled_from_id, either
 * direction) and marks each chain live when any visit in it is still scheduled. A lead is live
 * when any chain holding one of its visits is live, so a reschedule row without lead_id still counts.
 */
export function buildLiveVisitIndex(rows: VisitLinkRow[]): LiveVisitIndex {
  const parent = new Map<string, string>();
  const root = (id: string): string => {
    let at = id;
    while (parent.has(at) && parent.get(at) !== at) at = parent.get(at)!;
    parent.set(id, at);
    return at;
  };
  for (const row of rows) if (!parent.has(row.id)) parent.set(row.id, row.id);
  for (const row of rows) {
    if (row.rescheduled_from_id) parent.set(root(row.id), root(row.rescheduled_from_id));
  }
  const liveChain = new Set(rows.filter((row) => normalizeStatus(row.status) === 'scheduled').map((row) => root(row.id)));
  const byAppointment = new Map(rows.map((row) => [row.id, liveChain.has(root(row.id))]));
  const byLead = new Map<string, boolean>();
  for (const row of rows) {
    if (row.lead_id) byLead.set(row.lead_id, (byLead.get(row.lead_id) ?? false) || byAppointment.get(row.id)!);
  }
  return { byLead, byAppointment };
}

/**
 * The stage the dashboard shows, given the stored stage and whether the lead's linked visits
 * include a live one (undefined = no linked visit rows: stored stage kept). A 'booked' lead whose
 * visits were all cancelled shows as 'closed' with `visitCancelled`. Display only; never written back.
 */
export function stageWithVisits(stage: LeadStage, hasLiveVisit: boolean | undefined): { stage: LeadStage; visitCancelled: boolean } {
  return stage === 'booked' && hasLiveVisit === false ? { stage: 'closed', visitCancelled: true } : { stage, visitCancelled: false };
}

/**
 * Finds the case (website lead id, or inbound call id for an inbound-only lead) a visit belongs
 * to: the visit's lead_id, else the inbound call that made it, else the same for the visit it
 * was moved from. null when nothing links it. Used to put logged texts under a clinic's metrics.
 */
export function visitCaseResolver(
  visitLinks: Array<Pick<VisitLinkRow, 'id' | 'lead_id' | 'rescheduled_from_id'>>,
  inboundCalls: Array<Pick<InboundCallRow, 'id' | 'appointment_id'>>,
): (appointmentId: string | null) => string | null {
  const links = new Map(visitLinks.map((row) => [row.id, row]));
  const callOf = new Map(inboundCalls.flatMap((call) => (call.appointment_id ? [[call.appointment_id, call.id] as const] : [])));
  return (appointmentId) => {
    const seen = new Set<string>();
    for (let at = appointmentId; at && !seen.has(at); at = links.get(at)?.rescheduled_from_id ?? null) {
      seen.add(at);
      const owner = links.get(at)?.lead_id ?? callOf.get(at);
      if (owner) return owner;
    }
    return null;
  };
}

// ---- Metrics: one definition of "booked" ----

/** "Booked visits": live visits only. Old rescheduled slots and cancellations never count. */
export function isBookedVisit(appointment: Pick<CalendarAppointment, 'status'>): boolean {
  return appointment.status === 'scheduled';
}

type MetricLead = { stage: string; needs_review: boolean };
type MetricCall = { call_status: string | null; outcome: string | null; duration_seconds: number | null };
type MetricText = { direction: string | null; role: string | null };
type MetricNotification = Pick<NotificationRow, 'channel' | 'notification_type' | 'status'>;
/** Texts for the SMS metrics: stored conversation texts plus the backend's send log. */
export type MetricTexts = { conversations: MetricText[]; notifications: MetricNotification[] };

/**
 * SMS send counts, counted the same way as the lead's SMS thread ({@link buildMessages}):
 * outbound conversation texts were sent; each logged send counts once by its status (a sent
 * intro is skipped because its conversation row already counts). 'sent' / 'delivered' = sent
 * without error, 'failed' / 'undelivered' = failed, anything else (queued) = pending.
 */
export function textDeliveryCounts(texts: MetricTexts): { sent: number; delivered: number; failed: number; pending: number } {
  let delivered = texts.conversations.filter((m) => m.direction === 'outbound' || m.role === 'assistant').length;
  let failed = 0;
  let pending = 0;
  for (const n of texts.notifications.filter(isShownLogText)) {
    const delivery = textDelivery(n.status);
    if (delivery === 'failed') failed++;
    else if (delivery === 'pending') pending++;
    else delivered++;
  }
  return { sent: delivered + failed + pending, delivered, failed, pending };
}

/**
 * Metrics for one set of leads. booked_appointments = booked visits ({@link isBookedVisit});
 * booked_rate = share of leads in stage 'booked'. Both Home and Analytics read these.
 */
export function bookedMetrics(leads: MetricLead[], calls: MetricCall[], texts: MetricTexts, appointments: Array<Pick<CalendarAppointment, 'status'>>): Metrics {
  const sms = textDeliveryCounts(texts);
  const completed = calls.filter((c) => /complete|ended|answered|booked/i.test(str(c.call_status) + str(c.outcome)));
  const seconds = calls.reduce((n, c) => n + Number(c.duration_seconds ?? 0), 0);
  const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : null);
  return {
    total_leads: leads.length, messages_sent: sms.sent, messages_delivered: sms.delivered, messages_failed: sms.failed,
    messages_pending: sms.pending, messages_delivery_rate: pct(sms.delivered, sms.sent),
    calls_completed: completed.length, calls_completion_rate: pct(completed.length, calls.length),
    calls_reached_rate: pct(completed.length, calls.length), voice_minutes: Math.round(seconds / 60), voice_seconds: seconds,
    voice_cost: 0, calls_logged: calls.length, booked_appointments: appointments.filter(isBookedVisit).length,
    staff_handoffs: leads.filter((l) => l.stage === 'attention').length,
    review_rate: pct(leads.filter((l) => l.needs_review).length, leads.length),
    booked_rate: pct(leads.filter((l) => l.stage === 'booked').length, leads.length),
  };
}

// ---- Calls ----

const OUTCOME_LABEL: Record<CallOutcome, CallOutcomeLabel> = {
  booked: 'Booked', rescheduled: 'Rescheduled', cancelled: 'Cancelled', no_answer: 'No answer', needs_staff: 'Needs staff', answered: 'Answered',
};
const NO_ANSWER = /^(no[_-]?answer|voicemail|busy|customer-did-not-answer|customer-busy|silence-timed-out|twilio-failed-to-connect-call)$/;
const NEEDS_STAFF = /^(manual|manual_follow_up|follow_up|needs_staff|transfer_requested|callback_requested|assistant-forwarded-call)$/;

/**
 * Plain outcome of a call. Checks the analysed outcome, then the stored outcome, then the
 * Vapi ended reason. Inbound calls pass crm_status as `outcome` and `booked` when they made a visit.
 */
export function callOutcome(input: { call_status?: string | null; outcome?: string | null; analysed?: string | null; booked?: boolean }): { outcome: CallOutcome; outcome_label: CallOutcomeLabel } {
  const values = [input.analysed, input.outcome, input.call_status].map(norm).filter(Boolean);
  let outcome: CallOutcome = 'answered';
  if (input.booked || values.includes('booked')) outcome = 'booked';
  else if (values.some((v) => NEEDS_STAFF.test(v))) outcome = 'needs_staff';
  else if (values.some((v) => NO_ANSWER.test(v))) outcome = 'no_answer';
  return { outcome, outcome_label: OUTCOME_LABEL[outcome] };
}

/** Seconds on the call: the stored length when > 0, else ended_at - started_at, else null ('—'). */
export function callDuration(durationSeconds: number | null | undefined, startedAt?: string | null, endedAt?: string | null): number | null {
  if (durationSeconds && durationSeconds > 0) return Math.round(durationSeconds);
  if (startedAt && endedAt) {
    const span = Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000);
    if (Number.isFinite(span) && span > 0) return span;
  }
  return null;
}

/** call_logs.structured_output as written by the backend's post-call analysis. Every field may be missing. */
export type CallAnalysis = {
  outcome?: string | null; reason?: string | null;
  booked_date?: string | null; booked_time?: string | null; booked_clinician?: string | null;
  callback_time_text?: string | null; do_not_call_requested?: boolean | null;
};

function asAnalysis(value: unknown): CallAnalysis {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as CallAnalysis) : {};
}

/** Key facts for the call summary card, from the structured output. Empty when nothing was captured. */
export function callFacts(structured: unknown): Array<{ label: string; value: string }> {
  const a = asAnalysis(structured);
  const facts: Array<{ label: string; value: string }> = [];
  const date = str(a.booked_date).trim();
  const time = str(a.booked_time).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    facts.push({ label: 'Booked for', value: /^\d{1,2}:\d{2}/.test(time) ? clinicDateTimeLabel(clinicTimeToUtc(date, time)) : date });
  }
  if (str(a.booked_clinician).trim()) facts.push({ label: 'Clinician', value: str(a.booked_clinician).trim() });
  if (str(a.callback_time_text).trim()) facts.push({ label: 'Callback asked for', value: str(a.callback_time_text).trim() });
  if (a.do_not_call_requested === true) facts.push({ label: 'Do not call', value: 'Caller asked not to be called again' });
  if (str(a.reason).trim()) facts.push({ label: 'Reason', value: str(a.reason).trim() });
  return facts;
}

const TRANSCRIPT_ROLE: Record<string, TranscriptMessage['role']> = { agent: 'agent', patient: 'patient' };

/**
 * call_logs.transcript / inbound_calls.transcript (jsonb [{role, text, t}], written by the backend)
 * -> transcript lines. Lines with an unknown role or empty text are dropped; a t that is not a
 * finite number >= 0 becomes null (the UI hides the offset). Not a list, or nothing usable -> null.
 */
export function parseTranscript(raw: unknown): TranscriptMessage[] | null {
  if (!Array.isArray(raw)) return null;
  const messages = raw.flatMap((item): TranscriptMessage[] => {
    if (!item || typeof item !== 'object') return [];
    const { role, text, t } = item as Record<string, unknown>;
    const speaker = typeof role === 'string' ? TRANSCRIPT_ROLE[role] : undefined;
    const line = typeof text === 'string' ? text.trim() : '';
    if (!speaker || !line) return [];
    return [{ role: speaker, text: line, at_seconds: typeof t === 'number' && Number.isFinite(t) && t >= 0 ? t : null }];
  });
  return messages.length ? messages : null;
}

/** call_logs.notes written by the backend when no analysis ran ('[auto-fallback] <ended reason>'): not a summary. */
const MACHINE_NOTE = /^\[auto-fallback\]/i;

/** An outbound AI call (call_logs row) as a call session. `transcript` = the raw call_logs.transcript jsonb. */
export function callSessionFromLog(row: CallLogRow, transcript?: unknown): CallSession {
  const analysis = asAnalysis(row.structured_output);
  return {
    id: row.id,
    direction: norm(row.call_direction) === 'inbound' ? 'inbound' : 'outbound',
    started_at: str(row.started_at ?? row.called_at ?? row.created_at),
    duration_seconds: callDuration(row.duration_seconds, row.started_at, row.ended_at),
    ...callOutcome({ call_status: row.call_status, outcome: row.outcome, analysed: analysis.outcome }),
    summary: (MACHINE_NOTE.test(str(row.notes).trim()) ? '' : str(row.notes).trim()) || str(analysis.reason).trim() || null,
    facts: callFacts(row.structured_output),
    transcript: parseTranscript(transcript),
  };
}

const ROUTE_LABEL: Record<string, string> = { new_appointment: 'New appointment', reschedule: 'Reschedule', cancel: 'Cancel' };

/**
 * Outcome of an inbound call. A 'reschedule' / 'cancel' call counts as Rescheduled / Cancelled only
 * when the visit really moved / was cancelled (`visit`, from {@link linkedVisitsById}); with no visit
 * info it is trusted unless staff follow-up was needed. A call with no route whose visit was cancelled
 * before the call started was a cancel call; a visit created during the call is Booked even if staff
 * cancelled it later. Everything else falls back to {@link callOutcome} on crm_status.
 */
export function inboundCallOutcome(
  row: Pick<InboundCallRow, 'route' | 'appointment_id' | 'crm_status' | 'started_at'>,
  visit?: LinkedVisit | null,
): { outcome: CallOutcome; outcome_label: CallOutcomeLabel } {
  const route = norm(row.route);
  const needsStaff = /manual|follow/.test(norm(row.crm_status));
  if (row.appointment_id) {
    if (/reschedul/.test(route) && (visit ? visit.moved : !needsStaff)) {
      return { outcome: 'rescheduled', outcome_label: OUTCOME_LABEL.rescheduled };
    }
    const visitCancelled = visit ? /cancel/.test(norm(visit.status)) : false;
    const cancelCall = /cancel/.test(route) ? (visit ? visitCancelled : !needsStaff)
      : !route && visitCancelled && isBefore(visit?.created_at, row.started_at);
    if (cancelCall) return { outcome: 'cancelled', outcome_label: OUTCOME_LABEL.cancelled };
  }
  const makesVisit = !route || route === 'new_appointment';
  return callOutcome({ outcome: row.crm_status, booked: makesVisit && Boolean(row.appointment_id) });
}

/** True when both times are known and `a` is strictly earlier than `b`. */
function isBefore(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = a ? Date.parse(a) : NaN;
  const y = b ? Date.parse(b) : NaN;
  return Number.isFinite(x) && Number.isFinite(y) && x < y;
}

/** An inbound call (inbound_calls row) as a call session. `transcript` = the raw inbound_calls.transcript jsonb. */
export function callSessionFromInbound(row: InboundCallRow, visit?: LinkedVisit | null, transcript?: unknown): CallSession {
  const facts: Array<{ label: string; value: string }> = [];
  const route = norm(row.route);
  if (route) facts.push({ label: 'Request', value: ROUTE_LABEL[route] ?? visitLabel(route, { visitTypes: new Map() }) });
  if (str(row.location).trim()) facts.push({ label: 'Location', value: str(row.location).trim() });
  return {
    id: row.id,
    direction: 'inbound',
    started_at: str(row.started_at ?? row.created_at),
    duration_seconds: callDuration(row.duration_seconds, row.started_at, row.ended_at),
    ...inboundCallOutcome(row, visit),
    summary: str(row.notes).trim() || null,
    facts,
    transcript: parseTranscript(transcript),
  };
}

// ---- Texts ----

const NOTIFICATION_LABEL: Record<string, string> = {
  sms_lead_intro: 'Intro text',
  sms_appointment_booked: 'Booking confirmation',
  sms_appointment_rescheduled: 'Reschedule confirmation',
  sms_appointment_cancelled: 'Cancellation confirmation',
};

/** Twilio error code -> plain reason. The raw error is never shown (it can hold a phone number). */
const TWILIO_REASON: Record<string, string> = {
  '21211': 'The phone number is not valid',
  '21408': 'Texting to this phone number’s country or region is not turned on',
  '21610': 'The patient replied STOP and opted out of texts',
  '21612': 'This phone number cannot receive texts from the clinic number',
  '21614': 'The phone number is not a mobile number',
  '30003': 'The phone was unreachable',
  '30005': 'The phone number does not exist',
  '30006': 'The number is a landline or cannot receive texts',
  '30007': 'The carrier blocked the text',
};

/** Delivery state of a notification_log status. */
export function textDelivery(status: string | null | undefined): 'delivered' | 'failed' | 'pending' {
  const value = norm(status);
  if (value === 'failed' || value === 'undelivered') return 'failed';
  if (value === 'sent' || value === 'delivered') return 'delivered';
  return 'pending';
}

/**
 * Logged SMS sends shown in the thread and counted in the metrics. A sent intro is skipped
 * because sms_conversations already has it with the body; a failed intro has no conversation row.
 */
function isShownLogText(n: MetricNotification): boolean {
  return n.channel === 'sms' && !(n.notification_type === 'sms_lead_intro' && textDelivery(n.status) !== 'failed');
}

/** Plain-language reason for a failed send, with no phone digits. */
export function smsFailureReason(error: string | null | undefined): string {
  const code = /\b(2\d{4}|3\d{4})\b/.exec(str(error))?.[1];
  if (code && TWILIO_REASON[code]) return TWILIO_REASON[code];
  return code ? `The text could not be sent (Twilio error ${code})` : 'The text could not be sent';
}

/**
 * The lead's SMS thread, oldest first: stored conversation texts plus the logged sends
 * from notification_log ({@link isShownLogText} drops duplicate intros).
 */
/** SMS agent intents (sms_conversations.intent) shown as 'Elliot'. */
const ELLIOT_INTENTS = new Set(['elliot', 'elliot_auto']);

/** Label of a stored text: inbound 'Reply', SMS agent 'Elliot', no intent 'Intro text', anything else 'Text'. */
export function storedTextLabel(m: Pick<SmsRow, 'direction' | 'role' | 'intent'>): string {
  if (m.direction === 'inbound' || m.role === 'user') return 'Reply';
  const intent = norm(m.intent);
  if (!intent) return 'Intro text';
  return ELLIOT_INTENTS.has(intent) ? 'Elliot' : 'Text';
}

/** A leads.metadata boolean (do_not_text ...): true / "true" / 1 -> true; anything else false. */
export function metadataFlag(raw: unknown): boolean {
  return raw === true || raw === 1 || (typeof raw === 'string' && raw.trim().toLowerCase() === 'true');
}

/** Parses leads.metadata.sms_needs_staff (set by the SMS agent's handoff_to_staff); null when absent or cleared. */
export function smsNeedsStaff(raw: unknown): SmsNeedsStaff | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const flag = raw as Record<string, unknown>;
  const reason = str(flag.reason).trim();
  const at = str(flag.at).trim() || null;
  const bestTime = str(flag.best_time).trim() || null;
  if (!reason && !at) return null;
  return { reason: reason || 'Needs a staff follow-up', at, best_time: bestTime };
}

export function buildMessages(texts: SmsRow[], notifications: NotificationRow[]): LeadMessage[] {
  const fromTexts = texts.map((m): LeadMessage => {
    const inbound = m.direction === 'inbound' || m.role === 'user';
    return {
      id: m.id, direction: inbound ? 'inbound' : 'outbound', occurred_at: str(m.created_at),
      body: str(m.message) || null, label: storedTextLabel(m),
      delivery_status: inbound ? 'received' : 'delivered', failure_reason: null,
    };
  });
  const fromLog = notifications
    .filter(isShownLogText)
    .map((n): LeadMessage => {
      const failed = textDelivery(n.status) === 'failed';
      return {
        id: n.id, direction: 'outbound', occurred_at: str(n.created_at), body: null,
        label: NOTIFICATION_LABEL[str(n.notification_type)] ?? 'Text',
        delivery_status: failed ? 'failed' : 'delivered', failure_reason: failed ? smsFailureReason(n.error) : null,
      };
    });
  return [...fromTexts, ...fromLog].sort((a, b) => compareTime(a.occurred_at, b.occurred_at) || a.id.localeCompare(b.id));
}

// ---- Timeline ----

export type TimelineInput = {
  leadId: string;
  /** Website leads get a 'Lead submitted' entry; inbound-only leads start at their first call. */
  submitted: { at: string; source: string; detail: string | null } | null;
  calls: CallSession[];
  messages: LeadMessage[];
  appointments: CalendarAppointment[];
  /** appointment id -> appointments.cancelled_at (not part of CalendarAppointment). */
  cancelledAt: Map<string, string>;
  /** Visits an inbound call cancelled ({@link inboundCancelledIds}); other cancels have no recorded actor. */
  cancelledByInbound: Set<string>;
};

const CALL_TONE: Record<CallOutcome, TimelineEntry['tone']> = {
  booked: 'success', rescheduled: 'warning', cancelled: 'warning', no_answer: 'default', needs_staff: 'warning', answered: 'default',
};

function visitWhen(a: CalendarAppointment): string {
  return clinicDateTimeLabel(a.start_utc);
}

function visitDetail(a: CalendarAppointment): string {
  return [a.visit_label, visitWhen(a), a.clinician_name ?? 'Unassigned', a.clinic].join(' · ');
}

/** 'Website form' / 'Added by staff' / 'Inbound call' from leads.source_campaign. */
export function submittedBy(source: string): string {
  if (/^dashboard/i.test(source)) return 'Added by staff';
  if (source === 'inbound_call') return 'Inbound call';
  return 'Website form';
}

/**
 * The lead's Activity tab, newest first: lead submitted, AI calls with outcome, texts sent or
 * failed, visits booked / rescheduled / cancelled. 'staff' stays empty until stage changes are
 * recorded somewhere (there is no audit table yet).
 */
export function buildTimeline(input: TimelineInput): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  if (input.submitted) {
    entries.push({
      id: `${input.leadId}-submitted`, category: 'lead', occurred_at: input.submitted.at, title: 'Lead submitted',
      detail: input.submitted.detail, actor: submittedBy(input.submitted.source), tone: 'default', link: null,
    });
  }
  for (const call of input.calls) {
    entries.push({
      id: `call-${call.id}`, category: 'calls', occurred_at: call.started_at,
      title: `${call.direction === 'inbound' ? 'Inbound call' : 'AI call'} · ${call.outcome_label}`,
      detail: call.summary, actor: call.direction === 'inbound' ? 'Inbound AI agent' : 'Outbound AI agent',
      tone: CALL_TONE[call.outcome],
      link: { label: 'View transcript', href: `/leads/${input.leadId}/conversations/calls?call=${encodeURIComponent(call.id)}` },
    });
  }
  for (const message of input.messages) {
    const failed = message.delivery_status === 'failed';
    const inbound = message.direction === 'inbound';
    entries.push({
      id: `text-${message.id}`, category: 'texts', occurred_at: message.occurred_at,
      title: inbound ? 'Text received' : `${message.label} ${failed ? 'failed' : 'sent'}`,
      detail: failed ? message.failure_reason : message.body, actor: inbound ? 'Patient' : 'Automated text',
      tone: failed ? 'danger' : 'default',
      link: { label: 'View texts', href: `/leads/${input.leadId}/conversations/sms` },
    });
  }
  const byId = new Map(input.appointments.map((a) => [a.id, a]));
  for (const visit of input.appointments) {
    const link = { label: 'View in calendar', href: calendarHref({ date: visit.date, appt: visit.id }) };
    const actor = visit.booked_by ?? 'Tebra';
    if (visit.booked_at) {
      const previous = visit.rescheduled_from_id ? byId.get(visit.rescheduled_from_id) : undefined;
      entries.push(previous
        ? { id: `visit-${visit.id}`, category: 'bookings', occurred_at: visit.booked_at, title: 'Visit rescheduled',
            detail: `Moved from ${visitWhen(previous)} to ${visitDetail(visit)}`, actor, tone: 'warning', link }
        : { id: `visit-${visit.id}`, category: 'bookings', occurred_at: visit.booked_at, title: 'Visit booked',
            detail: visitDetail(visit), actor, tone: 'success', link });
    }
    if (visit.status === 'cancelled') {
      entries.push({
        id: `visit-${visit.id}-cancelled`, category: 'bookings', occurred_at: input.cancelledAt.get(visit.id) ?? visit.booked_at ?? visit.start_utc,
        title: 'Visit cancelled', detail: visitDetail(visit),
        actor: input.cancelledByInbound.has(visit.id) ? 'Inbound AI agent' : 'Not recorded', tone: 'danger', link,
      });
    }
  }
  return entries.sort((a, b) => compareTime(b.occurred_at, a.occurred_at) || a.id.localeCompare(b.id));
}

// ---- Helpers ----

/** Epoch ms of a timestamp; missing or bad values sort as the oldest. Postgres and JS ISO forms mix safely. */
export function timeOf(iso: string | null | undefined): number {
  const ms = Date.parse(str(iso));
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

/** Ascending comparator for timestamps; two missing values compare equal. */
export function compareTime(a: string | null | undefined, b: string | null | undefined): number {
  const diff = timeOf(a) - timeOf(b);
  return Number.isNaN(diff) ? 0 : diff;
}

/** Copy sorted newest first by the given timestamp (missing timestamps last). */
export function newestFirst<T>(rows: T[], at: (row: T) => string | null | undefined): T[] {
  return [...rows].sort((a, b) => compareTime(at(b), at(a)));
}
