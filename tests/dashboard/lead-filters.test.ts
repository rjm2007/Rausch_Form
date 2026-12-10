// Unit tests for the lead / call filter URL mapping and date presets. Run:
//   node --experimental-strip-types --test tests/dashboard/lead-filters.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_LEAD_FILTERS, filterChips, isClinicDay, isDefaultLeadFilters, parseLeadFilters, resolveDateRange, serializeLeadFilters, smartRecentFrom,
  withoutChip, type LeadFilters,
} from '../../lib/lead-filters.ts';
import { DEFAULT_CALL_FILTERS, parseCallFilters, serializeCallFilters } from '../../lib/call-filters.ts';

const parse = (query: string) => parseLeadFilters(new URLSearchParams(query));

describe('parseLeadFilters / serializeLeadFilters', () => {
  it('empty URL = defaults, and defaults serialize to nothing', () => {
    assert.deepEqual(parse(''), DEFAULT_LEAD_FILTERS);
    assert.equal(serializeLeadFilters(DEFAULT_LEAD_FILTERS).toString(), '');
    assert.ok(isDefaultLeadFilters(DEFAULT_LEAD_FILTERS));
  });

  it('round-trips every field', () => {
    const f: LeadFilters = {
      preset: 'custom', field: 'created', from: '2026-11-01', to: '2026-11-30', source: 'inbound', status: ['attention', 'booked'],
      location: 'Dana Point', owner: 'Unassigned', q: 'pat', staff: true,
    };
    const query = serializeLeadFilters(f).toString();
    assert.equal(query, 'date=custom&field=created&from=2026-11-01&to=2026-11-30&source=inbound&status=attention%2Cbooked&location=Dana+Point&owner=Unassigned&q=pat&staff=1');
    assert.deepEqual(parse(query), f);
  });

  it("treats location=all (any case) as no location filter", () => {
    assert.equal(parse('location=all').location, null);
    assert.equal(parse('location=ALL').location, null);
    assert.equal(parse('location=Dana%20Point').location, 'Dana Point');
    assert.equal(parseCallFilters(new URLSearchParams('location=All')).location, null);
  });

  it('ignores bad values (status=foo, date=bar, from=2026-13-40) and keeps board order for status', () => {
    const f = parse('status=foo,closed,new,closed&date=bar&from=2026-13-40&source=x&field=y');
    assert.deepEqual(f.status, ['new', 'closed']);
    assert.equal(f.preset, 'smart');
    assert.equal(f.from, null);
    assert.equal(f.source, 'all');
    assert.equal(f.field, 'activity');
  });

  it('from/to only count for a custom range', () => {
    assert.equal(parse('date=last7&from=2026-11-01').from, null);
    assert.equal(parse('date=custom&from=2026-11-01').from, '2026-11-01');
  });

  it('date=custom with no valid from/to falls back to the default preset', () => {
    assert.equal(parse('date=custom').preset, 'smart');
    assert.equal(parse('date=custom&from=2026-13-40').preset, 'smart');
    assert.equal(parse('date=custom&to=2026-11-02').preset, 'custom');
  });

  it('legacy links: stage= -> status, search= -> q; status= wins over stage=', () => {
    assert.deepEqual(parse('stage=attention').status, ['attention']);
    assert.equal(parse('view=list&search=%20kim%20').q, 'kim');
    assert.deepEqual(parse('stage=attention&status=new').status, ['new']);
  });
});

describe('dates', () => {
  it('validates real calendar days', () => {
    assert.ok(isClinicDay('2026-02-28'));
    assert.ok(!isClinicDay('2026-02-30'));
    assert.ok(!isClinicDay('2026-13-01'));
    assert.ok(!isClinicDay('2026-1-01'));
  });

  it('resolves presets to inclusive clinic-day ranges', () => {
    const today = '2026-12-07';
    const range = (preset: LeadFilters['preset']) => resolveDateRange({ preset, from: null, to: null }, today);
    assert.deepEqual(range('smart'), { from: null, to: null });
    assert.deepEqual(range('all'), { from: null, to: null });
    assert.deepEqual(range('today'), { from: today, to: today });
    assert.deepEqual(range('yesterday'), { from: '2026-12-06', to: '2026-12-06' });
    assert.deepEqual(range('last7'), { from: '2026-12-01', to: today });
    assert.deepEqual(range('last30'), { from: '2026-11-08', to: today });
    assert.deepEqual(range('this_month'), { from: '2026-12-01', to: today });
    assert.deepEqual(range('last_month'), { from: '2026-11-01', to: '2026-11-30' });
    assert.deepEqual(resolveDateRange({ preset: 'last_month', from: null, to: null }, '2026-01-15'), { from: '2025-12-01', to: '2025-12-31' });
    assert.deepEqual(resolveDateRange({ preset: 'last_month', from: null, to: null }, '2026-03-31'), { from: '2026-02-01', to: '2026-02-28' });
  });

  it('custom range: swaps from > to, keeps a single day, ignores bad days', () => {
    assert.deepEqual(resolveDateRange({ preset: 'custom', from: '2026-11-09', to: '2026-11-03' }, '2026-12-07'), { from: '2026-11-03', to: '2026-11-09' });
    assert.deepEqual(resolveDateRange({ preset: 'custom', from: '2026-11-03', to: '2026-11-03' }, '2026-12-07'), { from: '2026-11-03', to: '2026-11-03' });
    assert.deepEqual(resolveDateRange({ preset: 'custom', from: 'nope', to: '2026-11-03' }, '2026-12-07'), { from: null, to: '2026-11-03' });
  });

  it('smart default window is the last 30 clinic days, today included', () => {
    assert.equal(smartRecentFrom('2026-12-07'), '2026-11-08');
  });
});

describe('chips', () => {
  it('lists only non-default filters and removes one at a time', () => {
    const f = parse('date=last7&source=outbound&status=booked&q=kim');
    assert.deepEqual(filterChips(f).map((c) => c.label), ['Last activity: Last 7 days', 'Source: Outbound', 'Status: Booked', 'Search: “kim”']);
    const cleared = withoutChip(withoutChip(f, 'date'), 'status');
    assert.equal(serializeLeadFilters(cleared).toString(), 'source=outbound&q=kim');
    assert.deepEqual(filterChips(DEFAULT_LEAD_FILTERS), []);
  });
  it('custom range chip reads as dates', () => {
    assert.equal(filterChips(parse('date=custom&field=created&from=2026-11-03&to=2026-11-09'))[0].label, 'Created: Nov 3 – Nov 9');
  });
});

describe('call filters', () => {
  it('defaults to the last 7 days, all directions', () => {
    assert.deepEqual(parseCallFilters(new URLSearchParams('')), DEFAULT_CALL_FILTERS);
    assert.equal(serializeCallFilters(DEFAULT_CALL_FILTERS).toString(), '');
  });
  it('round-trips and drops bad values (no smart preset on Calls)', () => {
    const f = parseCallFilters(new URLSearchParams('direction=inbound&date=custom&from=2026-11-01&to=2026-11-02&outcome=booked,bogus,no_answer&location=Dana%20Point&q=pat'));
    assert.deepEqual(f, { direction: 'inbound', preset: 'custom', from: '2026-11-01', to: '2026-11-02', outcome: ['booked', 'no_answer'], location: 'Dana Point', q: 'pat' });
    assert.deepEqual(parseCallFilters(serializeCallFilters(f)), f);
    assert.equal(parseCallFilters(new URLSearchParams('date=smart&direction=sideways')).preset, 'last7');
  });
  it('date=custom with no valid from/to falls back to the last 7 days', () => {
    assert.equal(parseCallFilters(new URLSearchParams('date=custom')).preset, 'last7');
    assert.equal(parseCallFilters(new URLSearchParams('date=custom&from=bad')).preset, 'last7');
    assert.equal(parseCallFilters(new URLSearchParams('date=custom&from=2026-11-01')).preset, 'custom');
  });
});

describe('needs staff / unknown filter (SMS agent)', () => {
  it('staff=1 (or true) turns it on; anything else is off; default is off and not in the URL', () => {
    assert.equal(DEFAULT_LEAD_FILTERS.staff, false);
    assert.equal(parse('staff=1').staff, true);
    assert.equal(parse('staff=TRUE').staff, true);
    assert.equal(parse('staff=0').staff, false);
    assert.equal(parse('staff=yes').staff, false);
    assert.equal(serializeLeadFilters({ ...DEFAULT_LEAD_FILTERS, staff: false }).toString(), '');
    assert.equal(serializeLeadFilters({ ...DEFAULT_LEAD_FILTERS, staff: true }).toString(), 'staff=1');
  });

  it('shows a removable chip', () => {
    const f = { ...DEFAULT_LEAD_FILTERS, staff: true };
    assert.ok(!isDefaultLeadFilters(f));
    assert.deepEqual(filterChips(f), [{ key: 'staff', label: 'Needs staff / Unknown' }]);
    assert.deepEqual(withoutChip(f, 'staff'), DEFAULT_LEAD_FILTERS);
  });
});
