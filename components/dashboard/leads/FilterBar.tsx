'use client';

import { DATE_PRESETS, DEFAULT_LEAD_FILTERS, isDefaultLeadFilters, STAFF_FILTER_LABEL, type LeadFilters, type SourceFilter } from '@/lib/lead-filters';
import { SelectMenu } from '../dashboard-controls';
import { DateFilter } from './DateFilter';
import { MapPinIcon } from './LeadCard';
import { StatusMultiSelect } from './StatusMultiSelect';
import { ALL_LOCATIONS } from './use-lead-filters';

const ALL_LOCATIONS_LABEL = 'All Locations';
const ALL_OWNERS_LABEL = 'All Owners';
const UNASSIGNED = 'Unassigned';
const SOURCES: ReadonlyArray<{ value: SourceFilter; label: string }> = [
  { value: 'all', label: 'All' }, { value: 'inbound', label: 'Inbound' }, { value: 'outbound', label: 'Outbound' },
];

type FilterBarProps = {
  filters: LeadFilters;
  onChange: (filters: LeadFilters) => void;
  locations: readonly string[];
  /** The header's clinic; shown (and used) when the URL has no location. null = all. */
  defaultLocation: string | null;
  owners: readonly string[];
  /** Leads matching the other filters that need staff (SMS) or are unknown texters; null while loading. */
  staffCount: number | null;
};

/** Shared Board/List filters: date, source, status, location, owner, needs staff / unknown texter. */
export function FilterBar({ filters, onChange, locations, defaultLocation, owners, staffCount }: FilterBarProps) {
  const set = (patch: Partial<LeadFilters>) => onChange({ ...filters, ...patch });
  const shownLocation = filters.location === ALL_LOCATIONS ? null : filters.location ?? defaultLocation;
  const ownerOptions = Array.from(new Set([UNASSIGNED, ...owners]));

  function pickLocation(label: string) {
    if (label !== ALL_LOCATIONS_LABEL) { set({ location: label }); return; }
    // "All" must override a clinic picked in the header, so it is written to the URL then.
    set({ location: defaultLocation ? ALL_LOCATIONS : null });
  }

  return <div className="filter-bar" role="toolbar" aria-label="Lead filters">
    <DateFilter
      value={{ preset: filters.preset, field: filters.field, from: filters.from, to: filters.to }}
      onChange={(date) => set(date)}
      presets={DATE_PRESETS}
      showFieldToggle
    />
    <div className="filter-seg" role="group" aria-label="Source">
      <span className="filter-seg-label">Source</span>
      {SOURCES.map((source) => <button key={source.value} type="button" aria-pressed={filters.source === source.value} className={filters.source === source.value ? 'selected' : ''} onClick={() => set({ source: source.value })}>{source.label}</button>)}
    </div>
    <StatusMultiSelect value={filters.status} onChange={(status) => set({ status })} />
    <SelectMenu
      className={`filter-control fbar-select ${shownLocation ? 'on' : ''}`}
      ariaLabel="Filter leads by location"
      icon={<MapPinIcon />}
      value={shownLocation ?? ALL_LOCATIONS_LABEL}
      onChange={pickLocation}
      options={[ALL_LOCATIONS_LABEL, ...locations].map((label) => ({ value: label, label }))}
    />
    <SelectMenu
      className={`filter-control fbar-select ${filters.owner ? 'on' : ''}`}
      ariaLabel="Filter leads by owner"
      value={filters.owner ?? ALL_OWNERS_LABEL}
      onChange={(owner) => set({ owner: owner === ALL_OWNERS_LABEL ? null : owner })}
      options={[ALL_OWNERS_LABEL, ...ownerOptions].map((label) => ({ value: label, label }))}
    />
    <button
      type="button"
      className={`fbtn staff-filter ${filters.staff ? 'on' : ''}`}
      aria-pressed={filters.staff}
      title="Leads the SMS agent flagged for staff, and texters with no lead on file"
      onClick={() => set({ staff: !filters.staff })}
    >
      {STAFF_FILTER_LABEL}{staffCount !== null && <span className="fbtn-count" aria-label={`${staffCount} leads`}>{staffCount}</span>}
    </button>
    {!isDefaultLeadFilters(filters) && <button type="button" className="text-button filter-clear" onClick={() => onChange(DEFAULT_LEAD_FILTERS)}>Clear filters</button>}
  </div>;
}
