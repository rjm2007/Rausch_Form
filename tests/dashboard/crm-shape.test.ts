// Unit tests for the pure CRM mappers. Run:
//   node --experimental-strip-types --test tests/dashboard/crm-shape.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addDays, bookedMetrics, buildAppointmentContext, buildLiveVisitIndex, buildMessages, buildTimeline, callDuration, callFacts, callOutcome,
  callerGroups, callSessionFromInbound, callSessionFromLog, callsOfSameCaller, clinicDay, clinicTimeToUtc, inboundCallOutcome, inboundCancelledIds, newestFirst,
  normalizeStatus, phoneLast10, pickNextVisit, resolveCaseHref, smsFailureReason, stageWithVisits, textDeliveryCounts, toCalendarAppointments,
  visitCaseResolver, OTHER_LOCATION,
} from '../../lib/crm-shape.ts';
import type { AppointmentRow, CallLogRow, ClinicianRow, ClinicRow, InboundCallRow, LeadRow, NotificationRow, SmsRow, VisitTypeRow } from '../../lib/db.ts';

// ---- Fixtures (fictional) ----

const clinics: ClinicRow[] = [
  { tebra_location_id: 1, name: 'Laguna Niguel', tebra_location_name: 'Rausch Physical Therapy, Inc', lead_location_label: 'Laguna Niguel' },
  { tebra_location_id: 7, name: 'Dana Point', tebra_location_name: 'Rausch Dana Point', lead_location_label: 'Dana Point' },
  { tebra_location_id: 30, name: 'Fort Fitness - Laguna Hills', tebra_location_name: 'Rausch Physical Therapy - Fort F', lead_location_label: 'Fort Fitness - Laguna Hills' },
];
const clinicians: ClinicianRow[] = [{ tebra_provider_id: 3708, full_name: 'Alex Tester', degree: 'DPT', active: true }];
const visitTypes: VisitTypeRow[] = [
  { code: 'evaluation', label: 'Evaluation', duration_minutes: 60 },
  { code: 'follow_up', label: 'Follow up', duration_minutes: 45 },
];

const noTexts = { conversations: [], notifications: [] };

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function appt(over: Partial<AppointmentRow> & { id: string }): AppointmentRow {
  return {
    lead_id: null, tebra_appointment_id: null, patient_name: 'Pat Example', patient_phone: null, service: 'Physical Therapy',
    location: 'Laguna Niguel', tebra_service_location_id: '1', appointment_date: '2026-12-10', appointment_time: '07:00:00',
    end_time: null, status: 'scheduled', visit_type: 'evaluation', duration_minutes: null, tebra_provider_id: 3708,
    provider_name: 'Alex Tester', rescheduled_from_id: null, created_at: '2026-12-01T18:00:00+00:00', updated_at: null, cancelled_at: null,
    ...over,
  };
}

function lead(over: Partial<LeadRow> & { id: string }): LeadRow {
  return {
    full_name: 'Lee Example', phone: null, email: null, service_of_interest: 'Physical Therapy', preferred_location: 'Laguna Niguel',
    source_campaign: 'website_form', queue_status: 'new', lead_outcome: null, call_attempts: 0, last_called_at: null, sms_sent_at: null,
    callback_requested_at: null, callback_notes: null, notes: null, created_at: '2026-11-30T17:00:00+00:00', ...over,
  };
}

function inbound(over: Partial<InboundCallRow> & { id: string }): InboundCallRow {
  return {
    call_id: 'call-x', crm_status: 'complete', appointment_id: null, caller_name: null, caller_number: null, location: null,
    route: 'new_appointment', notes: null, duration_seconds: null, started_at: '2026-12-01T18:00:00+00:00',
    ended_at: '2026-12-01T18:03:30+00:00', created_at: '2026-12-01T18:00:00+00:00', ...over,
  };
}

function context(rows: AppointmentRow[], leads: LeadRow[] = [], inboundCalls: InboundCallRow[] = [], callLogs: Array<{ lead_id: string | null }> = []) {
  return buildAppointmentContext({ clinics, clinicians, visitTypes, appointments: rows, leads, inboundCalls, callLogs });
}

// ---- Time ----

describe('clinic time', () => {
  it('converts LA wall clock to UTC in winter (PST) and summer (PDT)', () => {
    assert.equal(clinicTimeToUtc('2026-12-10', '07:00'), '2026-12-10T15:00:00.000Z');
    assert.equal(clinicTimeToUtc('2026-07-10', '07:00'), '2026-07-10T14:00:00.000Z');
  });
  it('handles the DST change days', () => {
    assert.equal(clinicTimeToUtc('2026-03-08', '09:00'), '2026-03-08T16:00:00.000Z');
    assert.equal(clinicTimeToUtc('2026-11-01', '09:00'), '2026-11-01T17:00:00.000Z');
  });
  it('gives the LA calendar day near midnight UTC', () => {
    assert.equal(clinicDay(new Date('2026-12-08T03:30:00Z')), '2026-12-07');
  });
});

// ---- Appointments ----

describe('toCalendarAppointments', () => {
  it('maps clinician, clinic, visit label, duration and end time', () => {
    const [a] = toCalendarAppointments([appt({ id: uuid(1) })], context([]));
    assert.equal(a.clinician_name, 'Alex Tester');
    assert.equal(a.clinician_id, 3708);
    assert.equal(a.clinic, 'Laguna Niguel');
    assert.equal(a.visit_label, 'Evaluation');
    assert.equal(a.duration_minutes, 60);
    assert.equal(a.end_utc, '2026-12-10T16:00:00.000Z');
    assert.equal(a.date, '2026-12-10');
  });
  it('uses 45 minutes for a follow up and the stored length when present', () => {
    const rows = [appt({ id: uuid(1), visit_type: 'follow_up' }), appt({ id: uuid(2), duration_minutes: 30 })];
    assert.deepEqual(toCalendarAppointments(rows, context([])).map((a) => a.duration_minutes), [45, 30]);
  });
  it('falls back to provider_name, then null (Unassigned) — never a clinic name', () => {
    const rows = [
      appt({ id: uuid(1), tebra_provider_id: 9999, provider_name: 'Sam Other' }),
      appt({ id: uuid(2), tebra_provider_id: null, provider_name: null }),
    ];
    const [named, none] = toCalendarAppointments(rows, context([]));
    assert.equal(named.clinician_name, 'Sam Other');
    assert.equal(none.clinician_name, null);
    assert.equal(none.clinician_id, null);
  });
  it('matches the clinic by location id, then name/label/Tebra name, else Other location', () => {
    const rows = [
      appt({ id: uuid(1), tebra_service_location_id: '30', location: null }),
      appt({ id: uuid(2), tebra_service_location_id: null, location: 'rausch dana point' }),
      appt({ id: uuid(3), tebra_service_location_id: null, location: 'Irvine' }),
    ];
    assert.deepEqual(toCalendarAppointments(rows, context([])).map((a) => a.clinic), ['Fort Fitness - Laguna Hills', 'Dana Point', OTHER_LOCATION]);
  });
  it('normalises status and links reschedule chains both ways', () => {
    assert.deepEqual([null, 'confirmed', 'cancelled', 'rescheduled', 'no_show'].map(normalizeStatus), ['scheduled', 'scheduled', 'cancelled', 'rescheduled', 'scheduled']);
    const rows = [
      appt({ id: uuid(1), status: 'rescheduled' }),
      appt({ id: uuid(2), status: 'rescheduled', rescheduled_from_id: uuid(1) }),
      appt({ id: uuid(3), rescheduled_from_id: uuid(2) }),
    ];
    const [a, b, c] = toCalendarAppointments(rows, context(rows));
    assert.equal(a.rescheduled_to_id, uuid(2));
    assert.equal(b.rescheduled_to_id, uuid(3));
    assert.equal(c.rescheduled_from_id, uuid(2));
    assert.equal(c.rescheduled_to_id, null);
  });
});

describe('resolveCaseHref and booked_by', () => {
  it('uses lead_id first', () => {
    const row = appt({ id: uuid(1), lead_id: uuid(50) });
    assert.equal(resolveCaseHref(row, context([row])), `/leads/${uuid(50)}`);
    assert.equal(toCalendarAppointments([row], context([row]))[0].booked_by, 'Outbound AI agent');
  });
  it('links an inbound booking through inbound_calls.appointment_id', () => {
    const row = appt({ id: uuid(1) });
    const ctx = context([row], [], [inbound({ id: uuid(60), appointment_id: uuid(1) })]);
    assert.equal(resolveCaseHref(row, ctx), `/leads/${uuid(60)}`);
    assert.equal(toCalendarAppointments([row], ctx)[0].booked_by, 'Inbound AI agent');
  });
  it('follows the rescheduled_from chain before guessing by phone', () => {
    const rows = [appt({ id: uuid(1), lead_id: uuid(50) }), appt({ id: uuid(2), rescheduled_from_id: uuid(1), patient_phone: '+19495550100' })];
    const ctx = context(rows, [lead({ id: uuid(51), phone: '9495550100' })]);
    assert.equal(toCalendarAppointments(rows, ctx)[1].case_href, `/leads/${uuid(50)}`);
  });
  it('matches one lead by the last 10 phone digits', () => {
    const row = appt({ id: uuid(1), patient_phone: '+1 (949) 555-0100' });
    assert.equal(resolveCaseHref(row, context([row], [lead({ id: uuid(51), phone: '+19495550100' })])), `/leads/${uuid(51)}`);
  });
  it('returns null when two leads share the phone (family line)', () => {
    const row = appt({ id: uuid(1), patient_phone: '+19495550100' });
    const leads = [lead({ id: uuid(51), phone: '9495550100' }), lead({ id: uuid(52), phone: '+1 949 555 0100' })];
    assert.equal(resolveCaseHref(row, context([row], leads)), null);
  });
  it('uses the newest inbound call of one caller, but not two different callers', () => {
    const row = appt({ id: uuid(1), patient_phone: '+19495550100' });
    const sameCaller = [
      inbound({ id: uuid(61), caller_number: '9495550100', caller_name: 'Kim', started_at: '2026-12-01T10:00:00Z' }),
      inbound({ id: uuid(62), caller_number: '9495550100', caller_name: 'kim', started_at: '2026-12-02T10:00:00Z' }),
    ];
    assert.equal(resolveCaseHref(row, context([row], [], sameCaller)), `/leads/${uuid(62)}`);
    const twoCallers = [sameCaller[0], { ...sameCaller[1], caller_name: 'Jo' }];
    assert.equal(resolveCaseHref(row, context([row], [], twoCallers)), null);
  });
  it('returns null with no link at all', () => {
    const row = appt({ id: uuid(1) });
    assert.equal(resolveCaseHref(row, context([row])), null);
    assert.equal(toCalendarAppointments([row], context([row]))[0].booked_by, null);
  });
  it('keeps two named callers on one phone apart', () => {
    const self = inbound({ id: uuid(61), caller_name: 'Kim' });
    const byPhone = [inbound({ id: uuid(62), caller_name: 'KIM ' }), inbound({ id: uuid(63), caller_name: 'Jo' }), inbound({ id: uuid(64), caller_name: null })];
    assert.deepEqual(callsOfSameCaller(self, byPhone).map((c) => c.id), [uuid(61), uuid(62)]);
  });
  it('family line: a nameless call never merges Alice and Bob', () => {
    const alice = inbound({ id: uuid(65), caller_name: 'Alice' });
    const bob = inbound({ id: uuid(66), caller_name: 'Bob' });
    const blank = inbound({ id: uuid(67), caller_name: '' });
    const blank2 = inbound({ id: uuid(68), caller_name: null });
    const byPhone = [alice, bob, blank, blank2];
    assert.deepEqual(callsOfSameCaller(blank, byPhone).map((c) => c.id), [uuid(67), uuid(68)]);
    assert.deepEqual(callsOfSameCaller(alice, byPhone).map((c) => c.id), [uuid(65)]);
    assert.deepEqual(callsOfSameCaller(bob, byPhone).map((c) => c.id), [uuid(66)]);
  });
  it('callerGroups splits a phone the same way as callsOfSameCaller', () => {
    const alice = inbound({ id: uuid(65), caller_name: 'Alice' });
    const alice2 = inbound({ id: uuid(69), caller_name: ' ALICE' });
    const bob = inbound({ id: uuid(66), caller_name: 'Bob' });
    const blank = inbound({ id: uuid(67), caller_name: null });
    const ids = (groups: InboundCallRow[][]) => groups.map((g) => g.map((c) => c.id));
    assert.deepEqual(ids(callerGroups([alice, bob, blank, alice2])), [[uuid(65), uuid(69)], [uuid(66)], [uuid(67)]]);
    assert.deepEqual(ids(callerGroups([alice, blank])), [[uuid(65), uuid(67)]]);
    assert.deepEqual(callerGroups([]), []);
    for (const self of [alice, bob, blank]) {
      const group = callerGroups([alice, bob, blank, alice2]).find((g) => g.includes(self))!;
      assert.deepEqual(new Set(group.map((c) => c.id)), new Set(callsOfSameCaller(self, [alice, bob, blank, alice2]).map((c) => c.id)));
    }
  });
  it('one named caller: blank-name calls on the phone are the same person', () => {
    const alice = inbound({ id: uuid(65), caller_name: 'Alice' });
    const blank = inbound({ id: uuid(67), caller_name: null });
    assert.deepEqual(callsOfSameCaller(blank, [alice, blank]).map((c) => c.id), [uuid(65), uuid(67)]);
    assert.deepEqual(callsOfSameCaller(alice, [blank]).map((c) => c.id), [uuid(65), uuid(67)]);
  });
  it('reads phone digits safely', () => {
    assert.equal(phoneLast10('+91 98205 31234'), '9820531234');
    assert.equal(phoneLast10('12345'), null);
    assert.equal(phoneLast10(null), null);
  });
});

describe('booking_call_href', () => {
  it('links an outbound booking to the calls tab when the lead has a call log', () => {
    const row = appt({ id: uuid(1), lead_id: uuid(50) });
    const [visit] = toCalendarAppointments([row], context([row], [], [], [{ lead_id: uuid(50) }]));
    assert.equal(visit.booking_call_href, `/leads/${uuid(50)}/conversations/calls`);
  });
  it('hides the link when the outbound lead has no call log', () => {
    const row = appt({ id: uuid(1), lead_id: uuid(50) });
    const [visit] = toCalendarAppointments([row], context([row], [], [], [{ lead_id: uuid(51) }, { lead_id: null }]));
    assert.equal(visit.booking_call_href, null);
  });
  it('deep-links the inbound call that booked the visit', () => {
    const row = appt({ id: uuid(1) });
    const [visit] = toCalendarAppointments([row], context([row], [], [inbound({ id: uuid(60), appointment_id: uuid(1) })]));
    assert.equal(visit.booking_call_href, `/leads/${uuid(60)}/conversations/calls?call=${uuid(60)}`);
  });
});

describe('pickNextVisit and booked metrics', () => {
  const now = new Date('2026-12-07T20:00:00Z');
  const rows = [
    appt({ id: uuid(1), status: 'rescheduled', appointment_date: '2026-12-08' }),
    appt({ id: uuid(2), status: 'rescheduled', appointment_date: '2026-12-09', rescheduled_from_id: uuid(1) }),
    appt({ id: uuid(3), appointment_date: '2026-12-12', rescheduled_from_id: uuid(2) }),
    appt({ id: uuid(4), status: 'cancelled', appointment_date: '2026-12-08' }),
  ];
  const visits = toCalendarAppointments(rows, context(rows));

  it('chain A->B->C: the hero is C and only C counts as booked', () => {
    assert.equal(pickNextVisit(visits, now)?.id, uuid(3));
    assert.equal(bookedMetrics([], [], noTexts, visits).booked_appointments, 1);
  });
  it('shows the last past visit when nothing is upcoming, null when only cancels', () => {
    const past = toCalendarAppointments([appt({ id: uuid(5), appointment_date: '2026-11-02' }), appt({ id: uuid(6), appointment_date: '2026-11-20' })], context([]));
    assert.equal(pickNextVisit(past, now)?.id, uuid(6));
    assert.equal(pickNextVisit(visits.filter((v) => v.status !== 'scheduled'), now), null);
  });
  it('keeps "booked leads" (stage) separate from "booked visits"', () => {
    const m = bookedMetrics([{ stage: 'booked', needs_review: false }, { stage: 'new', needs_review: false }], [], noTexts, visits);
    assert.equal(m.booked_rate, 50);
    assert.equal(m.booked_appointments, 1);
  });
  it('sorts newest first with mixed timestamp formats', () => {
    const sorted = newestFirst([{ at: '2026-12-01T10:00:00+00:00' }, { at: '2026-12-01T10:30:00.000Z' }, { at: null }], (r) => r.at);
    assert.deepEqual(sorted.map((r) => r.at), ['2026-12-01T10:30:00.000Z', '2026-12-01T10:00:00+00:00', null]);
  });
});

describe('lead stage vs. visits', () => {
  it('follows reschedule chains, also through rows without lead_id', () => {
    const index = buildLiveVisitIndex([
      { id: uuid(1), lead_id: uuid(50), rescheduled_from_id: null, status: 'rescheduled' },
      { id: uuid(2), lead_id: null, rescheduled_from_id: uuid(1), status: 'scheduled' },
      { id: uuid(3), lead_id: uuid(51), rescheduled_from_id: null, status: 'cancelled' },
      { id: uuid(4), lead_id: uuid(52), rescheduled_from_id: null, status: 'rescheduled' },
      { id: uuid(5), lead_id: null, rescheduled_from_id: uuid(4), status: 'cancelled' },
      { id: uuid(6), lead_id: uuid(51), rescheduled_from_id: null, status: null },
      { id: uuid(7), lead_id: uuid(53), rescheduled_from_id: null, status: 'cancelled' },
    ]);
    assert.equal(index.byLead.get(uuid(50)), true);
    assert.equal(index.byLead.get(uuid(51)), true, 'one cancelled + one live visit is still booked');
    assert.equal(index.byLead.get(uuid(52)), false, 'rescheduled then cancelled');
    assert.equal(index.byLead.get(uuid(53)), false);
    assert.equal(index.byLead.get(uuid(99)), undefined);
    assert.equal(index.byAppointment.get(uuid(1)), true);
    assert.equal(index.byAppointment.get(uuid(5)), false);
  });
  it("shows a 'booked' lead whose visits are all cancelled as closed; never touches other stages", () => {
    assert.deepEqual(stageWithVisits('booked', false), { stage: 'closed', visitCancelled: true });
    assert.deepEqual(stageWithVisits('booked', true), { stage: 'booked', visitCancelled: false });
    assert.deepEqual(stageWithVisits('booked', undefined), { stage: 'booked', visitCancelled: false });
    assert.deepEqual(stageWithVisits('attention', false), { stage: 'attention', visitCancelled: false });
  });
  it('shifts calendar days across month and DST edges', () => {
    assert.equal(addDays('2026-12-07', -120), '2026-08-09');
    assert.equal(addDays('2026-03-08', 1), '2026-03-09');
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  });
});

// ---- Calls ----

describe('calls', () => {
  it('maps raw statuses to plain outcomes', () => {
    const cases: Array<[Parameters<typeof callOutcome>[0], string]> = [
      [{ call_status: 'assistant-said-end-call-phrase', outcome: 'booked' }, 'Booked'],
      [{ call_status: 'voicemail', outcome: 'voicemail' }, 'No answer'],
      [{ call_status: 'silence-timed-out', outcome: 'no_answer' }, 'No answer'],
      [{ call_status: 'assistant-forwarded-call', outcome: 'info_given' }, 'Needs staff'],
      [{ call_status: 'customer-ended-call', outcome: 'info_given', analysed: 'callback_requested' }, 'Needs staff'],
      [{ call_status: 'customer-ended-call', outcome: 'not_interested' }, 'Answered'],
      [{ outcome: 'complete', booked: true }, 'Booked'],
      [{ outcome: 'manual_follow_up' }, 'Needs staff'],
    ];
    for (const [input, label] of cases) assert.equal(callOutcome(input).outcome_label, label, JSON.stringify(input));
  });
  it('computes duration from start/end when the stored one is 0 or null', () => {
    assert.equal(callDuration(95), 95);
    assert.equal(callDuration(0, '2026-12-01T18:00:00Z', '2026-12-01T18:03:30Z'), 210);
    assert.equal(callDuration(null), null);
    assert.equal(callDuration(null, '2026-12-01T18:00:00Z', null), null);
  });
  it('reads key facts from structured_output', () => {
    const facts = callFacts({ outcome: 'booked', reason: 'Wants an evaluation.', booked_date: '2026-11-02', booked_time: '13:00', booked_clinician: 'Alex Tester' });
    assert.deepEqual(facts.map((f) => f.label), ['Booked for', 'Clinician', 'Reason']);
    assert.match(facts[0].value, /Nov 2, 1:00\s?PM/);
    assert.deepEqual(callFacts(null), []);
    assert.deepEqual(callFacts('not json'), []);
  });
  it('builds sessions from call_logs and inbound_calls', () => {
    const log: CallLogRow = {
      id: uuid(70), lead_id: uuid(50), called_at: '2026-12-01T18:00:00Z', created_at: null, notes: null, call_direction: 'outbound', started_at: null, ended_at: null,
      call_status: 'assistant-said-end-call-phrase', outcome: 'booked', duration_seconds: 0, structured_output: { reason: 'Booked an eval.' },
    };
    const session = callSessionFromLog(log);
    assert.equal(session.outcome, 'booked');
    assert.equal(session.duration_seconds, null);
    assert.equal(session.summary, 'Booked an eval.');
    assert.equal(session.transcript, null);
    assert.equal(callSessionFromLog({ ...log, notes: '[auto-fallback] customer-did-not-answer', structured_output: null }).summary, null);
    const inboundSession = callSessionFromInbound(inbound({ id: uuid(60), appointment_id: uuid(1), location: 'Dana Point' }));
    assert.equal(inboundSession.direction, 'inbound');
    assert.equal(inboundSession.duration_seconds, 210);
    assert.deepEqual(inboundSession.facts, [{ label: 'Request', value: 'New appointment' }, { label: 'Location', value: 'Dana Point' }]);
  });
  it('inbound outcome: the route decides before the linked visit', () => {
    const cases: Array<[Partial<InboundCallRow>, string]> = [
      [{ route: 'new_appointment', appointment_id: uuid(1) }, 'Booked'],
      [{ route: null, appointment_id: uuid(1) }, 'Booked'],
      [{ route: 'reschedule', appointment_id: uuid(1) }, 'Rescheduled'],
      [{ route: 'cancel', appointment_id: uuid(1) }, 'Cancelled'],
      [{ route: 'reschedule', appointment_id: null, crm_status: 'manual_follow_up' }, 'Needs staff'],
      [{ route: 'cancel', appointment_id: null, crm_status: 'complete' }, 'Answered'],
      [{ route: 'new_appointment', appointment_id: null, crm_status: 'complete' }, 'Answered'],
    ];
    for (const [over, label] of cases) {
      assert.equal(inboundCallOutcome(inbound({ id: uuid(61), ...over })).outcome_label, label, JSON.stringify(over));
    }
    // Evidence from the linked visit decides, so a failed reschedule/cancel is never shown as done.
    const visit = (over: Partial<{ status: string; created_at: string; moved: boolean }>) => ({ status: 'scheduled', created_at: '2026-11-30T17:00:00Z', moved: false, ...over });
    const callAt = '2026-12-01T17:00:00Z';
    const withVisit: Array<[Partial<InboundCallRow>, ReturnType<typeof visit>, string]> = [
      [{ route: 'reschedule', crm_status: 'manual_follow_up' }, visit({}), 'Needs staff'],
      [{ route: 'reschedule', crm_status: 'complete' }, visit({ moved: true }), 'Rescheduled'],
      [{ route: 'cancel', crm_status: 'manual_follow_up' }, visit({}), 'Needs staff'],
      [{ route: 'cancel', crm_status: 'complete' }, visit({ status: 'cancelled' }), 'Cancelled'],
      [{ route: null, crm_status: 'complete' }, visit({ status: 'cancelled' }), 'Cancelled'],
      [{ route: null, crm_status: 'complete' }, visit({ status: 'cancelled', created_at: '2026-12-01T17:05:00Z' }), 'Booked'],
      [{ route: 'new_appointment', crm_status: 'complete' }, visit({ status: 'cancelled' }), 'Booked'],
      [{ route: null, crm_status: 'complete' }, visit({}), 'Booked'],
    ];
    for (const [over, v, label] of withVisit) {
      const row = inbound({ id: uuid(63), appointment_id: uuid(1), started_at: callAt, ...over });
      assert.equal(inboundCallOutcome(row, v).outcome_label, label, JSON.stringify({ over, v }));
    }
    assert.equal(inboundCallOutcome(inbound({ id: uuid(64), route: 'cancel', appointment_id: uuid(1), crm_status: 'manual_follow_up' })).outcome_label, 'Needs staff');
    const cancelRow = inbound({ id: uuid(65), route: null, appointment_id: uuid(1), started_at: callAt, crm_status: 'complete' });
    assert.deepEqual([...inboundCancelledIds([cancelRow], new Map([[uuid(1), visit({ status: 'cancelled' })]]))], [uuid(1)]);
    assert.deepEqual([...inboundCancelledIds([cancelRow], new Map([[uuid(1), visit({})]]))], []);
    const moved = callSessionFromInbound(inbound({ id: uuid(62), route: 'reschedule', appointment_id: uuid(2) }));
    assert.deepEqual([moved.outcome, moved.outcome_label], ['rescheduled', 'Rescheduled']);
    const timeline = buildTimeline({
      leadId: uuid(62), submitted: null, calls: [moved], messages: [], appointments: [], cancelledAt: new Map(), cancelledByInbound: new Set(),
    });
    assert.equal(timeline[0].title, 'Inbound call · Rescheduled');
    assert.notEqual(timeline[0].tone, 'success');
  });
});

// ---- Texts and timeline ----

describe('messages', () => {
  const texts: SmsRow[] = [{ id: uuid(80), lead_id: uuid(50), direction: 'outbound', role: 'assistant', message: 'Hi there', created_at: '2026-11-30T17:01:00Z', intent: null }];
  const notifications: NotificationRow[] = [
    { id: uuid(81), lead_id: uuid(50), appointment_id: null, notification_type: 'sms_lead_intro', channel: 'sms', status: 'sent', error: null, created_at: '2026-11-30T17:01:00Z' },
    { id: uuid(82), lead_id: uuid(50), appointment_id: uuid(1), notification_type: 'sms_appointment_booked', channel: 'sms', status: 'failed', error: 'Twilio error status=400 code=21408 to=***7790', created_at: '2026-12-01T18:05:00Z' },
    { id: uuid(83), lead_id: null, appointment_id: uuid(1), notification_type: 'sms_appointment_cancelled', channel: 'sms', status: 'sent', error: null, created_at: '2026-12-02T18:05:00Z' },
  ];
  it('merges log texts, skips duplicate sent intros, keeps failures with a plain reason', () => {
    const messages = buildMessages(texts, notifications);
    assert.deepEqual(messages.map((m) => [m.label, m.delivery_status]), [
      ['Intro text', 'delivered'], ['Booking confirmation', 'failed'], ['Cancellation confirmation', 'delivered'],
    ]);
    assert.ok(messages[1].failure_reason && !/\d{4}/.test(messages[1].failure_reason));
  });
  it('counts SMS sends by status like the thread: no fake 100%', () => {
    const counts = textDeliveryCounts({ conversations: texts, notifications });
    assert.deepEqual(counts, { sent: 3, delivered: 2, failed: 1, pending: 0 });
    const queued = { ...notifications[2], status: 'queued' };
    assert.equal(textDeliveryCounts({ conversations: [], notifications: [queued] }).pending, 1);
    const m = bookedMetrics([], [], { conversations: texts, notifications }, []);
    assert.deepEqual([m.messages_sent, m.messages_delivered, m.messages_failed, m.messages_pending, m.messages_delivery_rate], [3, 2, 1, 0, 67]);
    assert.equal(bookedMetrics([], [], noTexts, []).messages_delivery_rate, null);
  });
  it('finds the case of a logged text through its visit, the moved-from visit or the inbound call', () => {
    const caseOf = visitCaseResolver(
      [
        { id: uuid(1), lead_id: uuid(50), rescheduled_from_id: null },
        { id: uuid(2), lead_id: null, rescheduled_from_id: uuid(1) },
        { id: uuid(3), lead_id: null, rescheduled_from_id: null },
        { id: uuid(4), lead_id: null, rescheduled_from_id: uuid(5) },
        { id: uuid(5), lead_id: null, rescheduled_from_id: uuid(4) },
      ],
      [{ id: uuid(60), appointment_id: uuid(3) }],
    );
    assert.equal(caseOf(uuid(2)), uuid(50));
    assert.equal(caseOf(uuid(3)), uuid(60));
    assert.equal(caseOf(uuid(4)), null);
    assert.equal(caseOf(null), null);
  });
  it('never leaks the raw error', () => {
    assert.equal(smsFailureReason('Twilio error status=400 body={"code":21408,"message":"... +91982053XXXX"}'), smsFailureReason('code 21408'));
    assert.equal(smsFailureReason('boom +19495550100'), 'The text could not be sent');
    assert.equal(smsFailureReason('code=30099'), 'The text could not be sent (Twilio error 30099)');
  });
});

describe('buildTimeline', () => {
  const rows = [
    appt({ id: uuid(1), lead_id: uuid(50), status: 'rescheduled', created_at: '2026-12-01T18:00:00Z' }),
    appt({ id: uuid(2), lead_id: uuid(50), status: 'cancelled', appointment_date: '2026-12-11', rescheduled_from_id: uuid(1), created_at: '2026-12-02T18:00:00Z', cancelled_at: '2026-12-03T18:00:00Z' }),
  ];
  const appointments = toCalendarAppointments(rows, context(rows));
  const call = callSessionFromLog({
    id: uuid(70), lead_id: uuid(50), called_at: '2026-12-01T17:55:00Z', created_at: null, notes: 'Booked.', call_direction: 'outbound', started_at: null, ended_at: null,
    call_status: 'assistant-said-end-call-phrase', outcome: 'booked', duration_seconds: 120, structured_output: null,
  });
  const timeline = buildTimeline({
    leadId: uuid(50),
    submitted: { at: '2026-11-30T17:00:00Z', source: 'Dashboard · Dr. Ref', detail: 'Physical Therapy · Laguna Niguel' },
    calls: [call],
    messages: buildMessages([], [{ id: uuid(82), lead_id: uuid(50), appointment_id: uuid(1), notification_type: 'sms_appointment_booked', channel: 'sms', status: 'failed', error: 'code=21408', created_at: '2026-12-01T18:05:00Z' }]),
    appointments,
    cancelledAt: new Map(rows.flatMap((r) => (r.cancelled_at ? [[r.id, r.cancelled_at] as const] : []))),
    cancelledByInbound: new Set<string>(),
  });

  it('is newest first with every source', () => {
    assert.deepEqual(timeline.map((e) => e.title), [
      'Visit cancelled', 'Visit rescheduled', 'Booking confirmation failed', 'Visit booked', 'AI call · Booked', 'Lead submitted',
    ]);
    assert.deepEqual([...new Set(timeline.map((e) => e.category))].sort(), ['bookings', 'calls', 'lead', 'texts']);
  });
  it('sets actors, tones and deep links', () => {
    const byTitle = new Map(timeline.map((e) => [e.title, e]));
    assert.equal(byTitle.get('Lead submitted')?.actor, 'Added by staff');
    assert.equal(byTitle.get('AI call · Booked')?.actor, 'Outbound AI agent');
    assert.equal(byTitle.get('AI call · Booked')?.link?.href, `/leads/${uuid(50)}/conversations/calls?call=${uuid(70)}`);
    assert.equal(byTitle.get('Booking confirmation failed')?.tone, 'danger');
    assert.equal(byTitle.get('Visit cancelled')?.link?.href, `/appointments?date=2026-12-11&appt=${uuid(2)}`);
    assert.match(byTitle.get('Visit rescheduled')?.detail ?? '', /^Moved from /);
    assert.equal(timeline.some((e) => e.category === 'staff'), false);
  });
  it('cancel actor: never the booker; the inbound agent only when an inbound cancel call links the visit', () => {
    const byTitle = new Map(timeline.map((e) => [e.title, e]));
    assert.equal(byTitle.get('Visit cancelled')?.actor, 'Not recorded');
    const cancelCalls = [inbound({ id: uuid(90), route: 'cancel', appointment_id: uuid(2) }), inbound({ id: uuid(91), route: 'reschedule', appointment_id: uuid(1) })];
    assert.deepEqual([...inboundCancelledIds(cancelCalls)], [uuid(2)]);
    const withInbound = buildTimeline({
      leadId: uuid(50), submitted: null, calls: [], messages: [], appointments,
      cancelledAt: new Map(), cancelledByInbound: inboundCancelledIds(cancelCalls),
    });
    assert.equal(withInbound.find((e) => e.title === 'Visit cancelled')?.actor, 'Inbound AI agent');
  });
});
