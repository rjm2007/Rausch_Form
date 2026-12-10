// Unit tests for one-card-per-caller grouping, stages, filters, paging and stage-move plans. Run:
//   node --experimental-strip-types --test tests/dashboard/crm-cards.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildBoardPage, buildCards, buildCardsPage, decodeCursor, encodeCursor, filteredCards, findCard, isUnknownTexter, leadStats, pageCards, parsePageParams,
  planStageMove, sortCards, CursorError, type CardRecord,
} from '../../lib/crm-cards.ts';
import { buildLiveVisitIndex } from '../../lib/crm-shape.ts';
import { DEFAULT_LEAD_FILTERS, type LeadFilters } from '../../lib/lead-filters.ts';
import type { CallStatsRow, InboundCallRow, LeadRow, VisitLinkRow } from '../../lib/db.ts';

// ---- Fixtures (fictional) ----

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TODAY = '2026-12-07';

function lead(over: Partial<LeadRow> & { id: string }): LeadRow {
  return {
    full_name: 'Lee Example', phone: null, email: null, service_of_interest: 'Physical Therapy', preferred_location: 'Laguna Niguel',
    source_campaign: 'website_form', queue_status: 'new', lead_outcome: null, call_attempts: 0, last_called_at: null, sms_sent_at: null,
    callback_requested_at: null, callback_notes: null, notes: null, created_at: '2026-11-30T17:00:00+00:00', ...over,
  };
}

function call(over: Partial<InboundCallRow> & { id: string }): InboundCallRow {
  return {
    call_id: `call-${over.id}`, crm_status: 'complete', appointment_id: null, caller_name: null, caller_number: null, location: null,
    route: null, notes: null, duration_seconds: 60, started_at: '2026-12-01T18:00:00+00:00',
    ended_at: '2026-12-01T18:01:00+00:00', created_at: '2026-12-01T18:00:00+00:00', ...over,
  };
}

function cards(input: { leads?: LeadRow[]; calls?: InboundCallRow[]; stats?: CallStatsRow[]; visits?: VisitLinkRow[] }): CardRecord[] {
  return buildCards({ leads: input.leads ?? [], inboundCalls: input.calls ?? [], callStats: input.stats ?? [] }, buildLiveVisitIndex(input.visits ?? []));
}

const filters = (over: Partial<LeadFilters> = {}): LeadFilters => ({ ...DEFAULT_LEAD_FILTERS, preset: 'all', ...over });
const byId = (records: CardRecord[], id: string) => findCard(records, id)!.card;

// ---- Grouping ----

describe('buildCards grouping', () => {
  it('one card per caller: calls on one phone in any format become one inbound card keyed by the newest call', () => {
    const records = cards({ calls: [
      call({ id: uuid(1), caller_name: 'Pat', caller_number: '+1 (949) 555-0100', started_at: '2026-11-01T18:00:00Z' }),
      call({ id: uuid(2), caller_name: 'pat ', caller_number: '9495550100', started_at: '2026-12-02T18:00:00Z' }),
    ] });
    assert.equal(records.length, 1);
    const card = records[0].card;
    assert.equal(card.id, uuid(2));
    assert.equal(card.kind, 'inbound');
    assert.equal(card.call_count, 2);
    assert.equal(card.first_seen_at, '2026-11-01T18:00:00.000Z');
    assert.equal(card.last_call_at, '2026-12-02T18:00:00.000Z');
    assert.equal(card.created_at, card.first_seen_at);
  });

  it('rows with no or short phone are never grouped', () => {
    const records = cards({ calls: [call({ id: uuid(1) }), call({ id: uuid(2), caller_number: '12345' }), call({ id: uuid(3), caller_number: '12345' })] });
    assert.equal(records.length, 3);
  });

  it('merges a single-caller phone into the newest website lead only ("Outbound + Inbound")', () => {
    const records = cards({
      leads: [
        lead({ id: uuid(10), full_name: 'Robin Old', phone: '+19495550100', created_at: '2026-10-01T00:00:00Z' }),
        lead({ id: uuid(11), full_name: 'Robin New', phone: '(949) 555-0100', created_at: '2026-11-01T00:00:00Z' }),
      ],
      calls: [call({ id: uuid(1), caller_name: 'Someone', caller_number: '9495550100' })],
      stats: [{ lead_id: uuid(11), call_count: 2, last_call_at: '2026-11-02T00:00:00Z' }],
    });
    assert.equal(records.length, 2, 'two website leads never merge, the call joins one of them');
    assert.equal(byId(records, uuid(11)).kind, 'both');
    assert.equal(byId(records, uuid(11)).call_count, 3);
    assert.equal(byId(records, uuid(10)).kind, 'outbound');
    assert.equal(byId(records, uuid(1)).id, uuid(11), 'any call id finds its card');
  });

  it('family line: only the caller whose name matches joins the lead; others (and blank names) stay separate', () => {
    const phone = '+19495550111';
    const records = cards({
      leads: [lead({ id: uuid(10), full_name: 'Alice Doe', phone })],
      calls: [
        call({ id: uuid(1), caller_name: 'alice doe', caller_number: phone }),
        call({ id: uuid(2), caller_name: 'Bob Doe', caller_number: phone }),
        call({ id: uuid(3), caller_name: null, caller_number: phone }),
      ],
    });
    assert.equal(records.length, 3);
    assert.equal(byId(records, uuid(1)).id, uuid(10));
    assert.equal(byId(records, uuid(2)).kind, 'inbound');
    assert.equal(byId(records, uuid(3)).kind, 'inbound');
    assert.notEqual(byId(records, uuid(2)).id, byId(records, uuid(3)).id);
  });

  it('search covers any call name in the group, phone digits in any format, email and display id', () => {
    const records = cards({
      leads: [lead({ id: uuid(10), full_name: 'Robin Lee', email: 'robin@example.test', phone: '+19495550100' })],
      calls: [call({ id: uuid(1), caller_name: 'Robin L', caller_number: '949-555-0100' })],
    });
    const hit = (q: string) => buildCardsPage(records, filters({ q }), TODAY, { stage: null, cursor: null, limit: 25 }).total;
    assert.equal(hit('robin l'), 1);
    assert.equal(hit('(949) 555-01'), 1);
    assert.equal(hit('EXAMPLE.TEST'), 1);
    assert.equal(hit(records[0].card.display_id.toLowerCase()), 1);
    assert.equal(hit("x' or 1=1 --"), 0);
  });

  it('phone search with a US country code (+1 / 1...) finds numbers stored as 10 digits', () => {
    const records = cards({ calls: [call({ id: uuid(1), caller_name: 'Pat', caller_number: '9495550100' })] });
    const hit = (q: string) => buildCardsPage(records, filters({ q }), TODAY, { stage: null, cursor: null, limit: 25 }).total;
    assert.equal(hit('+1 949 555 0100'), 1);
    assert.equal(hit('19495550100'), 1);
    assert.equal(hit('1-949-555-0100'), 1);
    assert.equal(hit('29495550100'), 0, 'only a leading 1 is a country code');
  });
});

// ---- Stages ----

describe('card stages and allowed moves', () => {
  it('inbound-only: attention when any call is open, else booked with a live visit, else closed', () => {
    const open = cards({ calls: [call({ id: uuid(1), caller_number: '9495550100', crm_status: 'follow_up' }), call({ id: uuid(2), caller_number: '9495550100' })] });
    assert.equal(open[0].card.stage, 'attention');
    assert.deepEqual(open[0].card.allowed_stages, ['attention', 'closed']);

    const visits: VisitLinkRow[] = [{ id: uuid(50), lead_id: null, rescheduled_from_id: null, status: 'scheduled' }];
    const booked = cards({ calls: [call({ id: uuid(1), appointment_id: uuid(50) })], visits });
    assert.equal(booked[0].card.stage, 'booked');
    assert.deepEqual(booked[0].card.allowed_stages, ['attention', 'booked']);

    const cancelled = cards({ calls: [call({ id: uuid(1), appointment_id: uuid(50) })], visits: [{ ...visits[0], status: 'cancelled' }] });
    assert.equal(cancelled[0].card.stage, 'closed');
    assert.equal(cancelled[0].card.next_step, 'Visit cancelled');
  });

  it('both: an open inbound call wins, then a booked lead or live inbound visit, else the lead stage', () => {
    const phone = '+19495550100';
    const base = lead({ id: uuid(10), phone, queue_status: 'message_sent' });
    assert.equal(cards({ leads: [base], calls: [call({ id: uuid(1), caller_number: phone, crm_status: 'manual_follow_up' })] })[0].card.stage, 'attention');
    assert.equal(cards({ leads: [base], calls: [call({ id: uuid(1), caller_number: phone })] })[0].card.stage, 'cadence');
    const visits: VisitLinkRow[] = [{ id: uuid(50), lead_id: null, rescheduled_from_id: null, status: 'scheduled' }];
    assert.equal(cards({ leads: [base], calls: [call({ id: uuid(1), caller_number: phone, appointment_id: uuid(50) })], visits })[0].card.stage, 'booked');
    assert.equal(cards({ leads: [base], calls: [call({ id: uuid(1), caller_number: phone })] })[0].card.allowed_stages.length, 5);
  });

  it('lead_stage: the website lead\'s own stage, even while an open inbound call shows the card in Needs Attention', () => {
    const phone = '+19495550100';
    const booked = lead({ id: uuid(10), phone, queue_status: 'complete', lead_outcome: 'booked' });
    const [merged] = cards({ leads: [booked], calls: [call({ id: uuid(1), caller_number: phone, crm_status: 'manual_follow_up' })] });
    assert.equal(merged.card.stage, 'attention');
    assert.equal(merged.card.lead_stage, 'booked');
    const [closed] = cards({ leads: [lead({ id: uuid(11), phone, queue_status: 'complete', lead_outcome: 'not_interested' })], calls: [call({ id: uuid(2), caller_number: phone, crm_status: 'follow_up' })] });
    assert.equal(closed.card.stage, 'attention');
    assert.equal(closed.card.lead_stage, 'closed');
    assert.equal(cards({ leads: [lead({ id: uuid(12) })] })[0].card.lead_stage, 'new');
    assert.equal(cards({ calls: [call({ id: uuid(3), caller_number: phone, crm_status: 'follow_up' })] })[0].card.lead_stage, null);
  });

  it('a lead whose visits were all cancelled is Closed and cannot be dropped on Booked (it would bounce back)', () => {
    const booked = lead({ id: uuid(10), queue_status: 'complete', lead_outcome: 'booked' });
    const cancelled: VisitLinkRow[] = [{ id: uuid(50), lead_id: uuid(10), rescheduled_from_id: null, status: 'cancelled' }];
    const [gone] = cards({ leads: [booked], visits: cancelled });
    assert.equal(gone.card.stage, 'closed');
    assert.equal(gone.card.next_step, 'Visit cancelled');
    assert.equal(gone.card.allowed_stages.includes('booked'), false);
    assert.deepEqual(gone.card.allowed_stages, ['new', 'cadence', 'attention', 'closed']);
    assert.equal(planStageMove(gone, 'booked'), null);
    const live: VisitLinkRow[] = [{ id: uuid(51), lead_id: uuid(10), rescheduled_from_id: null, status: 'scheduled' }];
    assert.equal(cards({ leads: [booked], visits: live })[0].card.stage, 'booked');
    assert.equal(cards({ leads: [lead({ id: uuid(11) })] })[0].card.allowed_stages.includes('booked'), true, 'a new lead can still be marked Booked');
  });

  it('activity is the newest of created, last call, sms and inbound calls', () => {
    const [record] = cards({
      leads: [lead({ id: uuid(10), phone: '9495550100', created_at: '2026-11-01T00:00:00Z', sms_sent_at: '2026-11-03T00:00:00Z' })],
      calls: [call({ id: uuid(1), caller_number: '9495550100', started_at: '2026-11-05T00:00:00Z' })],
    });
    assert.equal(record.card.last_activity_at, '2026-11-05T00:00:00.000Z');
    assert.equal(record.card.first_seen_at, '2026-11-01T00:00:00.000Z');
  });
});

describe('planStageMove', () => {
  const phone = '+19495550100';
  it('outbound: lead only', () => {
    const [record] = cards({ leads: [lead({ id: uuid(10) })] });
    assert.deepEqual(planStageMove(record, 'closed'), { leadId: uuid(10), leadStage: 'closed', inbound: [] });
  });
  it('both: leaving Needs Attention completes the open inbound calls; moving to it leaves them', () => {
    const [record] = cards({
      leads: [lead({ id: uuid(10), phone, queue_status: 'message_sent' })],
      calls: [call({ id: uuid(1), caller_number: phone, crm_status: 'follow_up' }), call({ id: uuid(2), caller_number: phone })],
    });
    assert.deepEqual(planStageMove(record, 'new'), { leadId: uuid(10), leadStage: 'new', inbound: [{ id: uuid(1), crm_status: 'complete' }] });
    assert.deepEqual(planStageMove(record, 'attention')?.inbound, []);
  });
  it('both: a lead already in the target stage is not rewritten; only its open calls are completed', () => {
    const open = (id: number) => call({ id: uuid(id), caller_number: phone, crm_status: 'follow_up' });
    const [cancelledVisit] = cards({
      leads: [lead({ id: uuid(10), phone, queue_status: 'complete', lead_outcome: 'booked' })],
      calls: [open(1)],
      visits: [{ id: uuid(50), lead_id: uuid(10), rescheduled_from_id: null, status: 'cancelled' }],
    });
    assert.equal(cancelledVisit.card.stage, 'attention');
    assert.equal(cancelledVisit.card.lead_stage, 'closed', 'booked with a cancelled visit counts as Closed');
    assert.deepEqual(planStageMove(cancelledVisit, 'closed'), { leadId: null, leadStage: null, inbound: [{ id: uuid(1), crm_status: 'complete' }] });
    const [noAnswer] = cards({ leads: [lead({ id: uuid(11), phone, queue_status: 'complete', lead_outcome: 'no_answer' })], calls: [open(2)] });
    assert.equal(noAnswer.card.lead_stage, 'closed');
    assert.deepEqual(planStageMove(noAnswer, 'closed'), { leadId: null, leadStage: null, inbound: [{ id: uuid(2), crm_status: 'complete' }] });
    assert.deepEqual(planStageMove(noAnswer, 'cadence'), { leadId: uuid(11), leadStage: 'cadence', inbound: [{ id: uuid(2), crm_status: 'complete' }] });
  });
  it('inbound: New / In Cadence refused; attention flags the newest call; closed completes open calls', () => {
    const [record] = cards({ calls: [
      call({ id: uuid(1), caller_number: phone, crm_status: 'manual_follow_up', started_at: '2026-11-01T00:00:00Z' }),
      call({ id: uuid(2), caller_number: phone, started_at: '2026-12-01T00:00:00Z' }),
    ] });
    assert.equal(planStageMove(record, 'new'), null);
    assert.equal(planStageMove(record, 'cadence'), null);
    assert.equal(planStageMove(record, 'booked'), null, 'no live visit: Booked would bounce back');
    assert.deepEqual(planStageMove(record, 'closed')?.inbound, [{ id: uuid(1), crm_status: 'complete' }]);
    assert.deepEqual(planStageMove(record, 'attention')?.inbound, [{ id: uuid(2), crm_status: 'manual_follow_up' }]);
  });
});

// ---- Filters, paging, board ----

function manyLeads(n: number): CardRecord[] {
  return cards({ leads: Array.from({ length: n }, (_, i) => lead({
    id: uuid(1000 + i), full_name: `Load Test ${i}`, phone: `+1555700${String(i).padStart(4, '0')}`,
    created_at: new Date(Date.UTC(2026, 11, 7, 12) - i * 3_600_000 * 30).toISOString(),
    queue_status: ['new', 'message_sent', 'manual_follow_up', 'complete', 'complete'][i % 5], lead_outcome: i % 5 === 3 ? 'booked' : null,
    preferred_location: i % 2 ? 'Dana Point' : 'Laguna Niguel',
  })) });
}

describe('paging', () => {
  it('walks every card exactly once with no overlap, newest first', () => {
    const records = sortCards(manyLeads(53));
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = pageCards(records, cursor, 10);
      seen.push(...page.items.map((c) => c.id));
      cursor = page.next_cursor;
    } while (cursor);
    assert.equal(seen.length, 53);
    assert.equal(new Set(seen).size, 53);
    assert.deepEqual(seen, records.map((r) => r.card.id));
  });
  it('ties on time are ordered by id and stay stable across pages', () => {
    const records = sortCards(cards({ leads: [1, 2, 3, 4, 5].map((n) => lead({ id: uuid(n), created_at: '2026-12-01T00:00:00Z' })) }));
    const first = pageCards(records, null, 2);
    const second = pageCards(records, first.next_cursor, 2);
    assert.deepEqual([...first.items, ...second.items].map((c) => c.id), [uuid(5), uuid(4), uuid(3), uuid(2)]);
  });
  it('cursor round-trips and rejects junk', () => {
    assert.deepEqual(decodeCursor(encodeCursor('2026-12-01T00:00:00.000Z', uuid(1))), { atMs: Date.parse('2026-12-01T00:00:00.000Z'), id: uuid(1) });
    for (const bad of ['%%%', 'abc', encodeCursor('not a date', uuid(1)), encodeCursor('2026-12-01T00:00:00Z', "x'; drop")]) {
      assert.throws(() => decodeCursor(bad), CursorError, bad);
    }
  });
  it('parsePageParams: default, range and cursor checks', () => {
    const p = (q: string) => parsePageParams(new URLSearchParams(q), 25);
    assert.deepEqual(p(''), { cursor: null, limit: 25 });
    assert.deepEqual(p('limit=100'), { cursor: null, limit: 100 });
    for (const bad of ['limit=0', 'limit=101', 'limit=2.5', 'limit=abc', 'cursor=zz!']) assert.ok('error' in p(bad), bad);
  });
});

describe('board and list pages', () => {
  const records = manyLeads(60);

  it('board: true totals per column, first page per column, hidden columns for the Status filter', () => {
    const board = buildBoardPage(records, filters({ status: ['new', 'booked'] }), TODAY, 5);
    assert.equal(board.columns.new.total, 12);
    assert.equal(board.columns.new.items.length, 5);
    assert.ok(board.columns.new.next_cursor);
    assert.equal(board.columns.cadence.hidden, true);
    assert.equal(board.columns.cadence.items.length, 0);
    assert.equal(board.total, 24);
    assert.equal(board.all_time_per_stage, null);
  });

  it('list: stage + cursor pages one column; totals respect location and source', () => {
    const page = buildCardsPage(records, filters({ location: 'Dana Point' }), TODAY, { stage: null, cursor: null, limit: 100 });
    assert.equal(page.total, 30);
    assert.equal(buildCardsPage(records, filters({ source: 'inbound' }), TODAY, { stage: null, cursor: null, limit: 25 }).total, 0);
    const column = buildCardsPage(records, filters(), TODAY, { stage: 'closed', cursor: null, limit: 5 });
    assert.ok(column.items.every((c) => c.stage === 'closed'));
    assert.equal(column.total, 12);
  });

  it('owner: Unassigned matches everyone, anyone else matches nobody', () => {
    assert.equal(filteredCards(records, filters({ owner: 'Unassigned' }), TODAY).length, 60);
    assert.equal(filteredCards(records, filters({ owner: 'Somebody' }), TODAY).length, 0);
  });

  it('smart default: open stages all time, booked/closed only in the last 30 clinic days, with all-time counts', () => {
    const smart = buildBoardPage(records, { ...DEFAULT_LEAD_FILTERS }, TODAY, 25);
    assert.ok(smart.all_time_per_stage);
    assert.equal(smart.total_per_stage.new, smart.all_time_per_stage.new);
    assert.ok(smart.total_per_stage.closed < smart.all_time_per_stage.closed);
    const cutoff = Date.parse('2026-11-08T08:00:00Z'); // Nov 8 00:00 PST = first of the 30 days ending Dec 7
    for (const stage of ['booked', 'closed'] as const) {
      assert.ok(smart.columns[stage].items.every((c) => Date.parse(c.last_activity_at) >= cutoff));
    }
  });

  it('smart default + search: booked/closed older than 30 days are still found; an explicit preset still limits', () => {
    const old = cards({ leads: [lead({ id: uuid(1), full_name: 'Quinn Archive', queue_status: 'complete', lead_outcome: 'booked', created_at: '2026-06-01T17:00:00Z' })] });
    const smart = (q: string) => buildCardsPage(old, { ...DEFAULT_LEAD_FILTERS, q }, TODAY, { stage: null, cursor: null, limit: 25 });
    assert.equal(smart('').total, 0);
    assert.notEqual(smart('').all_time_per_stage, null);
    assert.equal(smart('quinn').total, 1);
    assert.equal(smart('quinn').all_time_per_stage, null, 'no "last 30 days" note while searching all time');
    assert.equal(buildBoardPage(old, { ...DEFAULT_LEAD_FILTERS, q: 'quinn' }, TODAY, 25).columns.booked.total, 1);
    assert.equal(filteredCards(old, { ...DEFAULT_LEAD_FILTERS, preset: 'last30', q: 'quinn' }, TODAY).length, 0);
  });

  it('date presets use clinic days: Today at 11:30 PM PT is still today', () => {
    const [late] = cards({ leads: [lead({ id: uuid(1), created_at: '2026-12-08T07:30:00Z' })] }); // Dec 7, 11:30 PM PST
    assert.equal(filteredCards([late], filters({ preset: 'today' }), TODAY).length, 1);
    assert.equal(filteredCards([late], filters({ preset: 'yesterday' }), TODAY).length, 0);
    assert.equal(filteredCards([late], filters({ preset: 'custom', from: '2026-12-07', to: '2026-12-07' }), TODAY).length, 1);
    assert.equal(filteredCards([late], filters({ preset: 'custom', from: '2026-12-09', to: '2026-12-07' }), TODAY).length, 1, 'from > to is swapped');
  });

  it('created vs last activity field', () => {
    const [record] = cards({ leads: [lead({ id: uuid(1), created_at: '2026-09-01T18:00:00Z', last_called_at: '2026-12-07T18:00:00Z' })] });
    assert.equal(filteredCards([record], filters({ preset: 'today', field: 'activity' }), TODAY).length, 1);
    assert.equal(filteredCards([record], filters({ preset: 'today', field: 'created' }), TODAY).length, 0);
  });

  it('lead stats: 14 clinic days of created counts', () => {
    const stats = leadStats(records, TODAY);
    assert.equal(stats.total, 60);
    assert.equal(stats.created_by_day.length, 14);
    assert.equal(stats.created_by_day.at(-1)!.day, TODAY);
  });
});

describe('SMS agent: needs staff / unknown texter', () => {
  const flagged = lead({ id: uuid(901), full_name: 'Pat Flagged', phone: '9495550901', queue_status: 'manual_follow_up',
    sms_needs_staff: { reason: 'wants a callback', at: '2026-12-06T18:00:00Z' } });
  const unknownNew = lead({ id: uuid(902), full_name: 'Unknown texter ***0902', phone: '9495550902', queue_status: 'manual_follow_up', sms_placeholder: true });
  const unknownOld = lead({ id: uuid(903), full_name: 'Text from ***0903', phone: '9495550903', queue_status: 'manual_follow_up' });
  const cleared = lead({ id: uuid(904), full_name: 'Sam Cleared', phone: '9495550904', sms_needs_staff: null });
  const emptyFlag = lead({ id: uuid(905), full_name: 'Kim Empty', phone: '9495550905', sms_needs_staff: {} });
  const plain = lead({ id: uuid(906), full_name: 'Lee Plain', phone: '9495550906' });
  const records = cards({ leads: [flagged, unknownNew, unknownOld, cleared, emptyFlag, plain] });

  it('marks needs-staff and unknown-texter cards (new name, old name, metadata.placeholder)', () => {
    assert.equal(byId(records, uuid(901)).sms_needs_staff, true);
    assert.equal(byId(records, uuid(901)).unknown_texter, false);
    assert.equal(byId(records, uuid(902)).unknown_texter, true);
    assert.equal(byId(records, uuid(903)).unknown_texter, true);
    for (const n of [904, 905, 906]) {
      assert.equal(byId(records, uuid(n)).sms_needs_staff, false);
      assert.equal(byId(records, uuid(n)).unknown_texter, false);
    }
    assert.equal(isUnknownTexter({ full_name: 'Pat Placeholder', sms_placeholder: true }), true);
    assert.equal(isUnknownTexter({ full_name: 'Text from mom', sms_placeholder: null }), false);
    assert.equal(isUnknownTexter(null), false);
  });

  it('staff filter keeps only those cards, and both pages report the count', () => {
    const want = [uuid(901), uuid(902), uuid(903)].sort();
    const list = buildCardsPage(records, filters({ staff: true }), TODAY, { stage: null, cursor: null, limit: 50 });
    assert.deepEqual(list.items.map((c) => c.id).sort(), want);
    assert.equal(list.total, 3);
    assert.equal(list.needs_staff_total, 3);
    const all = buildCardsPage(records, filters(), TODAY, { stage: null, cursor: null, limit: 50 });
    assert.equal(all.total, 6);
    assert.equal(all.needs_staff_total, 3);
    const board = buildBoardPage(records, filters({ staff: true }), TODAY, 25);
    assert.equal(board.total, 3);
    assert.equal(board.needs_staff_total, 3);
    assert.deepEqual(filteredCards(records, filters({ staff: true }), TODAY).map((c) => c.id).sort(), want);
  });

  it('count follows the other filters (search, status)', () => {
    assert.equal(buildCardsPage(records, filters({ q: 'flagged' }), TODAY, { stage: null, cursor: null, limit: 50 }).needs_staff_total, 1);
    assert.equal(buildCardsPage(records, filters({ status: ['new'] }), TODAY, { stage: null, cursor: null, limit: 50 }).needs_staff_total, 0);
  });
});
