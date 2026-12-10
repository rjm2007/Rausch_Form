import type { LeadDetail, LeadMessage, LeadStage, NumberBlock } from '../dashboard-data';
import { clinicDateTime } from '../display';
import { Alert, ConversationTabs, Empty, Panel, StatusBadge, StatusText } from '../ui';
import './lead.css';

// Splits the stored body around URLs so booking links stay clickable; CSS keeps the line breaks.
function MessageBody({ body }: { body: string }) {
  const parts = body.split(/(https?:\/\/[^\s]+)/g);
  return <p className="message-body">{parts.map((part, index) => /^https?:\/\//.test(part)
    ? <a key={index} href={part} target="_blank" rel="noopener noreferrer">{part}</a>
    : <span key={index}>{part}</span>)}</p>;
}

function deliveryLine(message: LeadMessage) {
  if (message.delivery_status === 'failed') return <span className="message-status failed">Failed{message.failure_reason ? `: ${message.failure_reason}` : ''}</span>;
  if (message.delivery_status === 'delivered') return <span className="message-status">Sent</span>;
  return null;
}

function Message({ message, patient }: { message: LeadMessage; patient: string }) {
  const sender = message.direction === 'outbound' ? 'Practice Team' : patient;
  return <div className={`message ${message.direction}${message.delivery_status === 'failed' ? ' failed' : ''}`}>
    <small>{sender} · {message.label} · {clinicDateTime(message.occurred_at)}</small>
    {message.body ? <MessageBody body={message.body} /> : <p className="message-body message-placeholder">{message.label} (text not stored)</p>}
    {deliveryLine(message)}
  </div>;
}

/** SMS tab: the read-only thread of texts sent and received (incl. Elliot, the SMS agent) + its needs-staff flag. */
export function SmsTab({ detail }: { detail: LeadDetail }) {
  const lead = detail.lead;
  const blocked = Boolean(lead.number_block as NumberBlock | null | undefined);
  const noTexts = Boolean(detail.sms_do_not_text);
  const lastText = detail.messages.at(-1)?.occurred_at ?? null;
  const needsStaff = detail.sms_needs_staff ?? null;
  return <>
    <ConversationTabs id={lead.id} active="sms" />
    <div className="conversation-layout">
      <Panel title="SMS conversation">
        {needsStaff && <Alert tone="warning">
          <strong>Needs staff</strong>
          <p>{needsStaff.reason}{needsStaff.best_time && !needsStaff.reason.toLowerCase().includes('best time') ? ` · Best time: ${needsStaff.best_time}` : ''}{needsStaff.at ? ` · Flagged ${clinicDateTime(needsStaff.at)}` : ''}</p>
        </Alert>}
        {detail.messages.length
          ? <div className="messages">{detail.messages.map((message) => <Message message={message} patient={lead.full_name} key={message.id} />)}</div>
          : <Empty title="No texts yet" body="Texts sent to or received from this lead will appear here." />}
      </Panel>
      <div className="stack">
        <Panel title="Conversation context">
          <dl className="detail-list">
            <div><dt>Status</dt><dd><StatusBadge stage={String(lead.stage ?? 'cadence') as LeadStage} paused={lead.cadence_state === 'paused'} /></dd></div>
            <div><dt>Next step</dt><dd>{String(lead.next_step ?? 'No planned event')}</dd></div>
            <div><dt>Needs staff</dt><dd><StatusText status={needsStaff ? 'Needs attention' : 'No'} /></dd></div>
            <div><dt>Consent</dt><dd><StatusText status={blocked ? 'Do not contact' : noTexts ? 'Do not text (opted out)' : 'Contact permitted'} /></dd></div>
            <div><dt>Last text</dt><dd>{lastText ? clinicDateTime(lastText) : 'No texts yet'}</dd></div>
          </dl>
        </Panel>
        <Panel title="About texts"><p className="muted">Only real texts sent through the practice number are listed, including patient replies and Elliot&apos;s answers.</p></Panel>
      </div>
    </div>
  </>;
}
