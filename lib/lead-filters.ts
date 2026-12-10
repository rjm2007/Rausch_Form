// Lead board/list filters: the URL <-> LeadFilters mapping and the date presets.
// Isomorphic (browser and server, no 'server-only'); node:test runs it directly:
//   node --experimental-strip-types --test tests/dashboard/lead-filters.test.ts
// All days are clinic days (America/Los_Angeles) as 'YYYY-MM-DD'.

import { LEAD_STAGES, type LeadStage } from '../components/dashboard/dashboard-data.ts';

export type DatePreset = 'smart' | 'all' | 'today' | 'yesterday' | 'last7' | 'last30' | 'last60' | 'last90' | 'this_month' | 'last_month' | 'custom';
export type DateField = 'created' | 'activity';
export type SourceFilter = 'all' | 'inbound' | 'outbound';

export type LeadFilters = {
  preset: DatePreset;
  field: DateField;
  /** Custom range only: inclusive clinic days. */
  from: string | null;
  to: string | null;
  source: SourceFilter;
  /** [] = every stage. */
  status: LeadStage[];
  location: string | null;
  owner: string | null;
  q: string;
  /** Only cards the SMS agent flagged for staff (leads.metadata.sms_needs_staff) or unknown texters (placeholder leads). URL `staff=1`. */
  staff: boolean;
};

export const DEFAULT_LEAD_FILTERS: LeadFilters = {
  preset: 'smart', field: 'activity', from: null, to: null, source: 'all', status: [], location: null, owner: null, q: '', staff: false,
};

export const DATE_PRESETS: readonly DatePreset[] = ['smart', 'all', 'today', 'yesterday', 'last7', 'last30', 'last60', 'last90', 'this_month', 'last_month', 'custom'];
const SOURCES: readonly SourceFilter[] = ['all', 'inbound', 'outbound'];
const FIELDS: readonly DateField[] = ['created', 'activity'];

export const PRESET_LABEL: Record<DatePreset, string> = {
  smart: 'Smart default', all: 'All time', today: 'Today', yesterday: 'Yesterday', last7: 'Last 7 days', last30: 'Last 30 days',
  last60: 'Last 60 days', last90: 'Last 90 days', this_month: 'This month', last_month: 'Last month', custom: 'Custom range',
};

export const STAGE_LABEL: Record<LeadStage, string> = {
  new: 'New', cadence: 'In Cadence', attention: 'Needs Attention', booked: 'Booked', closed: 'Closed',
};

const SOURCE_LABEL: Record<SourceFilter, string> = { all: 'All sources', inbound: 'Inbound', outbound: 'Outbound' };
const FIELD_LABEL: Record<DateField, string> = { created: 'Created', activity: 'Last activity' };

/** Smart default: open stages show all time; booked/closed only within this many clinic days (today included). */
export const SMART_RECENT_DAYS = 30;
/** Stages the smart default limits by date. */
export const SMART_LIMITED_STAGES: readonly LeadStage[] = ['booked', 'closed'];

// ---- Days ----

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar day 'YYYY-MM-DD' (rejects 2026-13-40, 2026-02-30). */
export function isClinicDay(value: string | null | undefined): value is string {
  const match = DAY.exec(value ?? '');
  if (!match) return false;
  const [y, m, d] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** A day shifted by whole days (calendar arithmetic). */
export function shiftDay(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Clinic day of an instant. */
export function clinicDayOf(at: Date | string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
}

const monthStart = (day: string) => `${day.slice(0, 8)}01`;

/**
 * Inclusive clinic-day range of the date filter; null ends are open. 'smart' and 'all' have no
 * single range (smart is applied per stage, see SMART_RECENT_DAYS). A custom range with from > to is swapped.
 */
export function resolveDateRange(f: Pick<LeadFilters, 'preset' | 'from' | 'to'>, todayClinicDay: string): { from: string | null; to: string | null } {
  const today = todayClinicDay;
  switch (f.preset) {
    case 'smart':
    case 'all': return { from: null, to: null };
    case 'today': return { from: today, to: today };
    case 'yesterday': { const day = shiftDay(today, -1); return { from: day, to: day }; }
    case 'last7': return { from: shiftDay(today, -6), to: today };
    case 'last30': return { from: shiftDay(today, -29), to: today };
    case 'last60': return { from: shiftDay(today, -59), to: today };
    case 'last90': return { from: shiftDay(today, -89), to: today };
    case 'this_month': return { from: monthStart(today), to: today };
    case 'last_month': {
      const end = shiftDay(monthStart(today), -1);
      return { from: monthStart(end), to: end };
    }
    case 'custom': {
      const from = isClinicDay(f.from) ? f.from : null;
      const to = isClinicDay(f.to) ? f.to : null;
      return from && to && from > to ? { from: to, to: from } : { from, to };
    }
  }
}

/** First clinic day the smart default still shows booked/closed cards for. */
export function smartRecentFrom(todayClinicDay: string): string {
  return shiftDay(todayClinicDay, -(SMART_RECENT_DAYS - 1));
}

// ---- URL ----

type Params = Pick<URLSearchParams, 'get'>;

const oneOf = <T extends string>(list: readonly T[], value: string | null): T | null => (value && (list as readonly string[]).includes(value) ? (value as T) : null);
const text = (value: string | null) => (value ?? '').trim();

/** Comma list of stages; unknown values dropped, duplicates removed, board order kept. */
export function parseStages(value: string | null): LeadStage[] {
  const wanted = new Set(text(value).split(',').map((s) => s.trim()));
  return LEAD_STAGES.filter((stage) => wanted.has(stage));
}

/** 'all' (any case) is the header's "All Locations" choice, i.e. no location filter. */
export function parseLocation(value: string | null): string | null {
  const location = text(value);
  return location && location.toLowerCase() !== 'all' ? location : null;
}

/**
 * URL -> filters. Unknown or bad values fall back to the default (also date=custom with no valid from/to). Legacy links:
 * `stage=<s>` (status tiles) -> status [s]; `search=<x>` (header search) -> q.
 */
export function parseLeadFilters(params: Params): LeadFilters {
  const from = isClinicDay(params.get('from')) ? params.get('from') : null;
  const to = isClinicDay(params.get('to')) ? params.get('to') : null;
  const asked = oneOf(DATE_PRESETS, params.get('date'));
  // A custom range with no valid day would show everything; fall back to the default instead.
  const preset = asked && !(asked === 'custom' && !from && !to) ? asked : DEFAULT_LEAD_FILTERS.preset;
  const status = params.get('status') != null ? parseStages(params.get('status')) : parseStages(params.get('stage'));
  return {
    preset,
    field: oneOf(FIELDS, params.get('field')) ?? DEFAULT_LEAD_FILTERS.field,
    from: preset === 'custom' ? from : null,
    to: preset === 'custom' ? to : null,
    source: oneOf(SOURCES, params.get('source')) ?? DEFAULT_LEAD_FILTERS.source,
    status,
    location: parseLocation(params.get('location')),
    owner: text(params.get('owner')) || null,
    q: text(params.get('q') ?? params.get('search')),
    staff: ['1', 'true'].includes(text(params.get('staff')).toLowerCase()),
  };
}

/** Filters -> URL params, omitting defaults (so the plain board URL stays clean). Stable key order. */
export function serializeLeadFilters(f: LeadFilters): URLSearchParams {
  const out = new URLSearchParams();
  if (f.preset !== DEFAULT_LEAD_FILTERS.preset) out.set('date', f.preset);
  if (f.field !== DEFAULT_LEAD_FILTERS.field) out.set('field', f.field);
  if (f.preset === 'custom') {
    if (isClinicDay(f.from)) out.set('from', f.from);
    if (isClinicDay(f.to)) out.set('to', f.to);
  }
  if (f.source !== DEFAULT_LEAD_FILTERS.source) out.set('source', f.source);
  const status = LEAD_STAGES.filter((stage) => f.status.includes(stage));
  if (status.length) out.set('status', status.join(','));
  if (f.location) out.set('location', f.location);
  if (f.owner) out.set('owner', f.owner);
  if (f.q.trim()) out.set('q', f.q.trim());
  if (f.staff) out.set('staff', '1');
  return out;
}

/** True when every filter is at its default (Clear filters hidden). */
export function isDefaultLeadFilters(f: LeadFilters): boolean {
  return serializeLeadFilters(f).toString() === '';
}

const shortDay = (day: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(new Date(`${day}T00:00:00Z`));

/** 'Nov 3 – Nov 9', 'Nov 3', 'From Nov 3', 'Until Nov 9'. */
export function customRangeLabel(from: string | null, to: string | null): string {
  if (from && to) return from === to ? shortDay(from) : `${shortDay(from)} – ${shortDay(to)}`;
  if (from) return `From ${shortDay(from)}`;
  if (to) return `Until ${shortDay(to)}`;
  return PRESET_LABEL.custom;
}

export type FilterChip = { key: keyof LeadFilters | 'date'; label: string };

/** Label of the SMS "needs staff / unknown texter" filter (button and chip). */
export const STAFF_FILTER_LABEL = 'Needs staff / Unknown';

/** Active (non-default) filters as removable chips, in filter-bar order. */
export function filterChips(f: LeadFilters): FilterChip[] {
  const chips: FilterChip[] = [];
  if (f.preset !== DEFAULT_LEAD_FILTERS.preset || f.field !== DEFAULT_LEAD_FILTERS.field) {
    const range = f.preset === 'custom' ? customRangeLabel(f.from, f.to) : PRESET_LABEL[f.preset];
    chips.push({ key: 'date', label: f.preset === 'all' || f.preset === 'smart' ? range : `${FIELD_LABEL[f.field]}: ${range}` });
  }
  if (f.source !== 'all') chips.push({ key: 'source', label: `Source: ${SOURCE_LABEL[f.source]}` });
  if (f.status.length) chips.push({ key: 'status', label: `Status: ${LEAD_STAGES.filter((s) => f.status.includes(s)).map((s) => STAGE_LABEL[s]).join(', ')}` });
  if (f.location) chips.push({ key: 'location', label: `Location: ${f.location}` });
  if (f.owner) chips.push({ key: 'owner', label: `Owner: ${f.owner}` });
  if (f.q.trim()) chips.push({ key: 'q', label: `Search: “${f.q.trim()}”` });
  if (f.staff) chips.push({ key: 'staff', label: STAFF_FILTER_LABEL });
  return chips;
}

/** Filters with one chip removed (reset to its default). */
export function withoutChip(f: LeadFilters, key: FilterChip['key']): LeadFilters {
  if (key === 'date') return { ...f, preset: DEFAULT_LEAD_FILTERS.preset, field: DEFAULT_LEAD_FILTERS.field, from: null, to: null };
  return { ...f, [key]: DEFAULT_LEAD_FILTERS[key] };
}
