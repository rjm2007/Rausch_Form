'use client';

import { useMemo } from 'react';
import { withoutChip, type FilterChip } from '@/lib/lead-filters';
import type { LeadCard, LeadStage } from '../dashboard-data';
import Link, { useRouter } from '../nav';
import { Empty, PageTitle, Panel } from '../ui';
import { ActiveFilterChips } from './ActiveFilterChips';
import { FilterBar } from './FilterBar';
import { LeadBoard } from './LeadBoard';
import { LeadList } from './LeadList';
import { apiLocation, useLeadFilters } from './use-lead-filters';
import { usePagedCards } from './use-paged-cards';
import './leads.css';

type LeadsPageProps = {
  mode: 'board' | 'list';
  /** Clinic picked in the header (null = all); the URL `location` wins over it. */
  defaultLocation: string | null;
  locations: readonly string[];
  owners: string[];
  onAddLead: () => void;
  /** Saves a stage move; resolves to the updated card, or null when it failed (the board undoes the move). */
  onMove: (card: LeadCard, stage: LeadStage) => Promise<LeadCard | null>;
  /** Bump to refetch (e.g. after Add Lead). */
  refreshKey: number;
};

/** Lead Pipeline: shared filter bar over a paged board or an infinite list. Filters live in the URL. */
export function LeadsPage({ mode, defaultLocation, locations, owners, onAddLead, onMove, refreshKey }: LeadsPageProps) {
  const router = useRouter();
  const { filters, setFilters, search, setSearch, viewHref } = useLeadFilters();
  const apiFilters = useMemo(() => ({ ...filters, location: apiLocation(filters.location, defaultLocation) }), [filters, defaultLocation]);
  const { board, setBoard, list, failed, loadMoreColumn, loadMoreList, retry } = usePagedCards(mode, apiFilters, refreshKey);
  const shown = mode === 'board' ? board : list;

  const tools = <>
    <div className="segmented" aria-label="Lead view">
      <Link className={mode === 'list' ? 'selected' : ''} href={viewHref('list')}><span className="view-icon" aria-hidden="true">☷</span>List</Link>
      <Link className={mode === 'board' ? 'selected' : ''} href={viewHref('board')}><span className="view-icon" aria-hidden="true">▦</span>Board</Link>
    </div>
    <label className="search-field"><span aria-hidden="true">⌕</span><input aria-label="Filter leads by name or contact details" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search leads" /></label>
    <button className="primary" type="button" onClick={onAddLead}>Add Lead</button>
  </>;

  return <>
    <PageTitle title="Lead Pipeline" subtitle="Select a lead to open their workspace." tools={tools} />
    <FilterBar filters={filters} onChange={setFilters} locations={locations} defaultLocation={defaultLocation} owners={owners} staffCount={shown?.needs_staff_total ?? null} />
    <ActiveFilterChips filters={filters} onRemove={(key: FilterChip['key']) => setFilters(withoutChip(filters, key))} matchCount={shown ? shown.total : null} />
    {failed && !shown ? <Panel><div className="offline-state"><h2>Leads could not load</h2><p>Check the connection, then try again. No changes were made.</p><button className="primary" type="button" onClick={retry}>Try again</button></div></Panel>
      : mode === 'board' ? <LeadBoard board={board} setBoard={setBoard} smartDefault={filters.preset === 'smart'} onLoadMore={loadMoreColumn} onOpen={(card) => router.push(`/leads/${card.id}`)} onMove={onMove} />
        : list && list.total === 0 ? <Panel><Empty title="No matching leads" body="Try another date, status, location, owner or search term." /></Panel>
          : <LeadList list={list} onLoadMore={loadMoreList} />}
  </>;
}
