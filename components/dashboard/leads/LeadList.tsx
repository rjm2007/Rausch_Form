'use client';

import Link from '../nav';
import { clinicDateTime } from '../display';
import { formatPhone } from '../page-parts';
import { StatusBadge } from '../ui';
import { useInfiniteScroll } from '../use-infinite-scroll';
import { CallCountChip, SourceChip } from './CallerChips';
import { BlockedTag, UnknownTag } from './LeadCard';
import { LoadingMore } from './BoardColumn';
import type { PagedList } from './use-paged-cards';

const HEADS = ['Lead', 'Status', 'Owner', 'Source', 'Next step', 'Last contact', ''];
const SKELETON_ROWS = 3;

function SkeletonRows({ count }: { count: number }) {
  return Array.from({ length: count }, (_, row) => <tr className="skeleton-row" key={`skeleton-${row}`} aria-hidden="true">
    {HEADS.map((head, cell) => <td key={cell}>{head && <span className="skeleton" style={{ width: cell === 0 ? '70%' : '55%', height: 12 }} />}</td>)}
  </tr>);
}

/** Lead table that keeps loading rows as the page scrolls (no pager). */
export function LeadList({ list, onLoadMore }: { list: PagedList | null; onLoadMore: () => void }) {
  const sentinel = useInfiniteScroll({ root: null, enabled: !!list?.next_cursor && !list.loadingMore && !list.error, onLoadMore });
  return <section className="panel lead-list-panel" aria-busy={!list || list.loadingMore}>
    <div className="table-scroll lead-list">
      <table>
        <thead><tr>{HEADS.map((head, index) => <th key={index}>{head}</th>)}</tr></thead>
        <tbody>
          {list?.items.map((card) => <tr key={card.id} className={`row-${card.stage} ${card.number_block ? 'row-blocked' : ''}`}>
            <td><strong>{card.full_name}</strong><small>{formatPhone(card.phone) ?? card.display_id}</small></td>
            <td><span className="card-tags"><StatusBadge stage={card.stage} paused={card.cadence_state === 'paused'} />{card.number_block && <BlockedTag />}{card.unknown_texter && <UnknownTag />}</span></td>
            <td>{card.owner ?? 'Unassigned'}</td>
            <td><span className="card-tags"><SourceChip kind={card.kind} /><CallCountChip count={card.call_count} /></span></td>
            <td>{card.next_step ?? 'No planned action'}</td>
            <td>{clinicDateTime(card.last_activity_at)}</td>
            <td><Link className="row-link" href={`/leads/${card.id}`} aria-label={`Open ${card.full_name}`}>→</Link></td>
          </tr>)}
          {(!list || list.loadingMore) && <SkeletonRows count={SKELETON_ROWS} />}
        </tbody>
      </table>
    </div>
    <div ref={sentinel} className="scroll-sentinel" aria-hidden="true" />
    {list && <footer className="list-footer">
      {list.next_cursor
        ? <span>Showing <b>{list.items.length}</b> of {list.total} · keeps loading as you scroll</span>
        : <span>All {list.total} shown</span>}
      {list.loadingMore && <LoadingMore />}
      {list.error && <span className="load-error">Could not load more. <button type="button" className="text-button" onClick={onLoadMore}>Try again</button></span>}
    </footer>}
  </section>;
}
