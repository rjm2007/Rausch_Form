// SMS agent (Elliot) in the lead SMS tab: text labels (F1) and the needs-staff flag (F2). Run:
//   node --experimental-strip-types --test tests/dashboard/sms-agent.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMessages, metadataFlag, smsNeedsStaff, storedTextLabel } from '../../lib/crm-shape.ts';
import type { SmsRow } from '../../lib/db.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n: number, direction: string, role: string, intent: string | null, at: string): SmsRow => ({
  id: id(n), lead_id: id(50), direction, role, intent, message: `text ${n}`, created_at: at,
});

describe('SMS text labels (F1)', () => {
  it('labels intro, Elliot, auto replies and patient replies', () => {
    const texts = [
      row(1, 'outbound', 'assistant', null, '2026-12-09T17:00:00Z'),
      row(2, 'inbound', 'user', null, '2026-12-09T17:05:00Z'),
      row(3, 'outbound', 'assistant', 'elliot', '2026-12-09T17:06:00Z'),
      row(4, 'inbound', 'user', 'anything', '2026-12-09T17:07:00Z'),
      row(5, 'outbound', 'assistant', 'elliot_auto', '2026-12-09T17:08:00Z'),
    ];
    const messages = buildMessages(texts, []);
    assert.deepEqual(messages.map((m) => [m.label, m.direction, m.delivery_status]), [
      ['Intro text', 'outbound', 'delivered'], ['Reply', 'inbound', 'received'], ['Elliot', 'outbound', 'delivered'],
      ['Reply', 'inbound', 'received'], ['Elliot', 'outbound', 'delivered'],
    ]);
  });
  it('is case/space tolerant and falls back to Text for unknown intents', () => {
    assert.equal(storedTextLabel({ direction: 'outbound', role: 'assistant', intent: ' Elliot ' }), 'Elliot');
    assert.equal(storedTextLabel({ direction: 'outbound', role: 'assistant', intent: '' }), 'Intro text');
    assert.equal(storedTextLabel({ direction: 'outbound', role: 'assistant', intent: 'reminder' }), 'Text');
    assert.equal(storedTextLabel({ direction: null, role: 'user', intent: 'elliot' }), 'Reply');
  });
});

describe('needs-staff flag (F2)', () => {
  it('parses leads.metadata.sms_needs_staff', () => {
    assert.deepEqual(smsNeedsStaff({ reason: 'Billing question', at: '2026-12-09T18:00:00Z', best_time: 'after 3 PM' }),
      { reason: 'Billing question', at: '2026-12-09T18:00:00Z', best_time: 'after 3 PM' });
    assert.deepEqual(smsNeedsStaff({ reason: 'Wants a call' }), { reason: 'Wants a call', at: null, best_time: null });
    assert.deepEqual(smsNeedsStaff({ at: '2026-12-09T18:00:00Z' }), { reason: 'Needs a staff follow-up', at: '2026-12-09T18:00:00Z', best_time: null });
  });
  it('is null when absent, cleared or malformed', () => {
    for (const raw of [null, undefined, {}, [], 'yes', 1, { reason: '  ' }]) assert.equal(smsNeedsStaff(raw), null);
  });
});

describe('consent: leads.metadata.do_not_text', () => {
  it('is true only for a real true value', () => {
    for (const raw of [true, 'true', ' TRUE ', 1]) assert.equal(metadataFlag(raw), true);
    for (const raw of [null, undefined, false, 'false', 0, {}, [], 'yes']) assert.equal(metadataFlag(raw), false);
  });
});
