'use client';

import type { LeadCard as LeadCardData } from '../dashboard-data';
import { setLeadDragData } from '../assistant';
import { clinicDateTime, operationalMessage } from '../display';
import { StatusBadge, statusMeta } from '../ui';
import { CallCountChip, SourceChip } from './CallerChips';

export function MapPinIcon() {
  return <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 10c0 5.2-8 11-8 11S4 15.2 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" />
  </svg>;
}

/** SMS placeholder lead: someone texted and no lead or patient is on file for the number. */
export function UnknownTag() {
  return <span className="status-pill unknown-texter" title="Texted us; no lead on file for this number"><i aria-hidden="true">?</i>Unknown</span>;
}

export function BlockedTag() {
  return <span className="status-pill blocked"><i aria-hidden="true">⊘</i>Number blocked</span>;
}

/** 'Next: …' for open stages, 'Outcome: …' once booked or closed, the reason while it needs staff. */
function NextLine({ card }: { card: LeadCardData }) {
  if (card.stage === 'attention' && card.review_reason) return <span className="next attention-reason">Reason: {operationalMessage(card.review_reason)}</span>;
  const label = card.stage === 'closed' || card.stage === 'booked' ? 'Outcome' : 'Next';
  return <span className="next">{label}: {card.next_step ?? 'No planned action'}</span>;
}

type LeadCardProps = {
  card: LeadCardData;
  onOpen: () => void;
  dragging?: boolean;
  onDragStart?: () => void;
  onDragEnd?: () => void;
};

/** One board card = one caller (website lead, inbound caller, or both). */
export function LeadCard({ card, onOpen, dragging = false, onDragStart, onDragEnd }: LeadCardProps) {
  const paused = card.cadence_state === 'paused';
  return <button
    className={`lead-card ${dragging ? 'is-dragging' : ''} ${card.number_block ? 'is-blocked' : ''}`}
    type="button"
    draggable
    onDragStart={(event) => { setLeadDragData(event, card.id); onDragStart?.(); }}
    onDragEnd={onDragEnd}
    onClick={onOpen}
  >
    <strong>{card.full_name}</strong>
    <span className="location"><MapPinIcon />{card.location ?? 'Not assigned'}</span>
    <span className="card-tags">
      <StatusBadge stage={card.stage} paused={paused} />
      {card.number_block && <BlockedTag />}
      {card.unknown_texter && <UnknownTag />}
      <SourceChip kind={card.kind} />
      <CallCountChip count={card.call_count} />
    </span>
    {card.stage === 'cadence' && !paused && <span className="version">{card.cadence_version_name ?? 'Cadence'} · {card.cadence_progress ?? 0} of {card.cadence_total ?? 0}</span>}
    <NextLine card={card} />
    {card.last_call_at && <span className="last-call">Last call: {clinicDateTime(card.last_call_at)}</span>}
    <span className="sr-only">{statusMeta[card.stage].label}</span>
  </button>;
}
