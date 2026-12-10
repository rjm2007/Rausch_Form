// SMS agent test chat (sandbox): request building, reply parsing, chat storage and the server proxy helpers. Run:
//   node --experimental-strip-types --test tests/dashboard/sms-test.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addTexts, applyReply, buildRequest, chatClockNow, chatNow, CLOCK_JUMPS, heldNote, jumpClock, MAX_NEW_TEXTS, PHOTO_TEXT, defaultSetup, gateLabel, MAX_TEXT_CHARS, MAX_TURNS, newChat, normalizeClock, pacificWall,
  parseReply, parseStoredChats, pendingTexts, quickClock, replyErrorMessage, resetChat, SCENARIOS, sendProblem, serializeChats,
  setupProblems, setupSummary, soonVisit, splitBurst, totals, transcript, isNightWall, liveClockLabel, modelLabel, DEFAULT_MODEL, MODELS, type Chat, type Setup,
} from '../../components/dashboard/sms-test/sms-test-data.ts';
import { BACKEND_PATH, parseBody, proxyConfig, relay } from '../../lib/sms-test-proxy.ts';

let n = 0;
const id = () => `id-${++n}`;
const chatWith = (change: Partial<Setup> = {}): Chat => newChat('chat-1', 1000, { ...defaultSetup(), ...change });
const okReply = (replies: string[], extra: Record<string, unknown> = {}) => parseReply({
  replies, gate: { blocked_by: null, note: '' }, would_do: [], needs_staff: null, tools: [],
  usage: { input_tokens: 1200, output_tokens: 80, cached_tokens: 1000, est_usd: 0.0012 }, clock_used: '2026-12-10T10:00', model: 'gpt-5.6-luna', ...extra,
});

describe('scenario + request building', () => {
  it('has the 8 contract kinds', () => {
    assert.deepEqual(SCENARIOS.map((s) => s.value), ['new_person', 'lead_intro_sent', 'lead_called_no_answer', 'lead_callback', 'lead_not_interested', 'patient_upcoming', 'patient_past_only', 'shared_phone']);
  });

  it('builds the exact contract shape for a lead, first text', () => {
    const chat = addTexts(chatWith({ referral: ' knee ' }), ['hi there'], id, 2000);
    const request = buildRequest(chat)!;
    assert.deepEqual(request, {
      scenario: { kind: 'lead_intro_sent', first_name: 'Sam', last_name: 'Tester', clinic: 'Laguna Niguel', service: 'Physical Therapy', referral: 'knee' },
      clock: { mode: 'now' }, history: [], new_texts: ['hi there'],
    });
  });

  it('adds upcoming_visit only where it applies, second_person for shared phone, model and memory when set', () => {
    const visit = { days_from_now: 0, time: '14:30', clinician: ' Pat ', clinic: 'Dana Point' };
    const up = buildRequest(addTexts(chatWith({ kind: 'patient_upcoming', visit, model: 'gpt-6-luna', memory_summary: ' asked price ' }), ['x'], id, 1))!;
    assert.deepEqual(up.scenario.upcoming_visit, { days_from_now: 0, time: '14:30', clinician: 'Pat', clinic: 'Dana Point' });
    assert.equal(up.model, 'gpt-6-luna');
    assert.equal(up.memory_summary, 'asked price');
    const past = buildRequest(addTexts(chatWith({ kind: 'patient_past_only', visit }), ['x'], id, 1))!;
    assert.equal(past.scenario.upcoming_visit, undefined);
    assert.equal('model' in past, false);
    const shared = buildRequest(addTexts(chatWith({ kind: 'shared_phone', second_first_name: ' Alex ', shared_visit: false }), ['x'], id, 1))!;
    assert.deepEqual(shared.scenario.second_person, { first_name: 'Alex' });
    assert.equal(shared.scenario.upcoming_visit, undefined);
    const sharedVisit = buildRequest(addTexts(chatWith({ kind: 'shared_phone', shared_visit: true }), ['x'], id, 1))!;
    assert.ok(sharedVisit.scenario.upcoming_visit);
  });

  it('fixed clock sends iso_pacific; history at = each turn\'s clock_used (both modes)', () => {
    let chat = addTexts(chatWith({ clock_mode: 'fixed', clock_at: '2026-12-13T23:00:41' }), ['hi', 'there'], id, 5000);
    chat = applyReply(chat, okReply(['Hello!'], { clock_used: '2026-12-13T23:00:00-08:00' }), id, 6000);
    chat = addTexts(chat, ['book me'], id, 7000);
    const request = buildRequest(chat)!;
    assert.deepEqual(request.clock, { mode: 'fixed', iso_pacific: '2026-12-13T23:00' });
    const at = '2026-12-13T23:00:00-08:00';
    assert.deepEqual(request.history, [{ role: 'user', text: 'hi', at }, { role: 'user', text: 'there', at }, { role: 'assistant', text: 'Hello!', at }]);
    assert.deepEqual(request.new_texts, ['book me']);
    const now = applyReply(addTexts(chatWith(), ['hi'], id, 1), okReply(['yo'], { clock_used: '2026-12-10T10:01:05-08:00' }), id, 2);
    assert.deepEqual(buildRequest(addTexts(now, ['ok'], id, 3))!.history.map((h) => h.at), ['2026-12-10T10:01:05-08:00', '2026-12-10T10:01:05-08:00']);
  });

  it('echoes the opaque state per chat; reset and new chat drop it', () => {
    let chat = addTexts(chatWith(), ['book tue 10'], id, 1);
    assert.equal('state' in buildRequest(chat)!, false);
    chat = applyReply(chat, okReply(['Confirm Tue 10 AM?'], { state: { pending: ['abc'] } }), id, 2);
    chat = addTexts(chat, ['yes'], id, 3);
    assert.deepEqual(buildRequest(chat)!.state, { pending: ['abc'] });
    const kept = applyReply(chat, okReply(['ok']), id, 4); // a reply without state keeps the last one
    assert.deepEqual(kept.state, { pending: ['abc'] });
    assert.deepEqual(parseStoredChats(serializeChats([kept]))[0].state, { pending: ['abc'] });
    const cleared = resetChat(kept, 5);
    assert.equal(cleared.state, null);
    assert.equal('state' in buildRequest(addTexts(cleared, ['hi'], id, 6))!, false);
    assert.equal(newChat('n', 1).state, null);
    assert.equal(parseReply({ state: [1] }).state, null);
  });

  it('night hold: note before the 8 AM reply; photo text; burst cap', () => {
    const reply = okReply(['Morning! Here are times...'], { gate: { blocked_by: 'quiet_hours_hold', note: '' }, clock_used: '2026-12-11T08:00:00-08:00' });
    assert.equal(heldNote(reply), 'Held until 8:00 AM Pacific');
    assert.equal(heldNote(okReply(['x'])), '');
    const chat = applyReply(addTexts(chatWith(), ['hi at 11pm'], id, 1), reply, id, 2);
    assert.deepEqual(chat.messages.map((m) => [m.role, m.text]), [['user', 'hi at 11pm'], ['note', 'Held until 8:00 AM Pacific'], ['assistant', 'Morning! Here are times...']]);
    assert.deepEqual(buildRequest(addTexts(chatWith(), [PHOTO_TEXT], id, 1))!.new_texts, ['[photo]']);
    assert.match(sendProblem(chatWith(), Array.from({ length: MAX_NEW_TEXTS + 1 }, () => 'x')), /at most 10/);
  });

  it('a burst goes as several new_texts answered once; notes never reach history', () => {
    let chat = addTexts(chatWith(), splitBurst('hi\n\n  is this rausch? \nmove my visit\n'), id, 1);
    assert.deepEqual(buildRequest(chat)!.new_texts, ['hi', 'is this rausch?', 'move my visit']);
    chat = applyReply(chat, parseReply({ replies: [], gate: { blocked_by: 'stop', note: 'opted out' } }), id, 2);
    assert.equal(chat.messages.at(-1)!.role, 'note');
    assert.deepEqual(pendingTexts(chat), []);
    assert.equal(buildRequest(chat), null);
    chat = addTexts(chat, ['START'], id, 3);
    const request = buildRequest(chat)!;
    assert.deepEqual(request.history.map((h) => h.role), ['user', 'user', 'user']);
    assert.deepEqual(request.new_texts, ['START']);
  });

  it('a failed reply leaves the texts pending so Retry resends them', () => {
    const chat = addTexts(addTexts(chatWith(), ['one'], id, 1), ['two'], id, 2);
    assert.deepEqual(pendingTexts(chat), ['one', 'two']);
  });
});

describe('setup checks and caps', () => {
  it('flags missing names, bad clock, bad visit', () => {
    assert.deepEqual(setupProblems(defaultSetup()), []);
    assert.deepEqual(setupProblems({ ...defaultSetup(), kind: 'new_person', first_name: '' }), []);
    assert.ok(setupProblems({ ...defaultSetup(), first_name: ' ' }).length);
    assert.ok(setupProblems({ ...defaultSetup(), clock_mode: 'fixed', clock_at: '2026-02-30T10:00' }).length);
    assert.ok(setupProblems({ ...defaultSetup(), kind: 'patient_upcoming', visit: { days_from_now: 1, time: '25:00', clinician: '', clinic: 'Dana Point' } }).length);
    assert.ok(setupProblems({ ...defaultSetup(), kind: 'shared_phone', second_first_name: '' }).length);
    assert.ok(setupProblems({ ...defaultSetup(), model: 'gpt-4o' }).length);
  });

  it('refuses over-long texts and full chats, never cuts', () => {
    const chat = chatWith();
    assert.equal(sendProblem(chat, ['ok']), '');
    assert.match(sendProblem(chat, ['x'.repeat(MAX_TEXT_CHARS + 1)]), /at most 1600/);
    const full = addTexts(chat, Array.from({ length: MAX_TURNS }, () => 'x'), id, 1);
    assert.match(sendProblem(full, ['one more']), /test limit/);
    const big = addTexts(chat, Array.from({ length: 30 }, () => 'y'.repeat(1500)), id, 1);
    assert.match(sendProblem(big, ['z'.repeat(1000)]), /too long/);
  });

  it('normalizes datetime-local values', () => {
    assert.equal(normalizeClock('2026-12-10T09:05:33'), '2026-12-10T09:05');
    assert.equal(normalizeClock(''), null);
    assert.equal(normalizeClock('2026-13-01T09:00'), null);
  });
});

describe('Pacific clock helpers', () => {
  const now = new Date('2026-12-10T20:30:00Z'); // Thu Dec 10, 12:30 PM PST
  it('reads Pacific wall time', () => {
    assert.equal(pacificWall(now), '2026-12-10T12:30');
    assert.equal(pacificWall(new Date('2026-07-01T06:15:00Z')), '2026-06-30T23:15'); // PDT
  });
  it('quick buttons', () => {
    assert.equal(quickClock('tonight', now), '2026-12-10T23:00');
    assert.equal(quickClock('plus3', now), '2026-12-13T12:30');
    assert.equal(quickClock('sunday', now), '2026-12-13T10:00');
    assert.equal(quickClock('sunday', new Date('2026-12-13T18:00:00Z')), '2026-12-20T10:00'); // on a Sunday: next one
  });
  it('under-12-hours visit follows the chat clock and crosses midnight', () => {
    assert.deepEqual(soonVisit(defaultSetup(), now), { days_from_now: 0, time: '15:30' });
    const late = { ...defaultSetup(), clock_mode: 'fixed' as const, clock_at: '2026-12-10T22:50' };
    assert.equal(chatNow(late, now), '2026-12-10T22:50');
    assert.deepEqual(soonVisit(late, now), { days_from_now: 1, time: '02:00' });
  });
});

describe('move the clock forward mid-chat', () => {
  const now = new Date('2026-12-10T20:30:00Z'); // Thu Dec 10, 12:30 PM PST
  const answered = (change: Partial<Setup> = {}, clockUsed = '2026-12-10T12:30:05-08:00') =>
    applyReply(addTexts(chatWith(change), ['hi'], id, 1), okReply(['Hello!'], { clock_used: clockUsed }), id, 2);
  const moved = (chat: Chat, jump: Parameters<typeof jumpClock>[1], at = now) => {
    const next = jumpClock(chat, jump, at, id, 9);
    assert.equal(typeof next, 'object', String(next));
    return next as Chat;
  };

  it('has the four jumps', () => {
    assert.deepEqual(CLOCK_JUMPS.map((item) => item.label), ['+1 hour', '+1 day', '+3 days', '+1 week']);
  });

  it('"now" chat: switches to fixed at the last clock_used + jump, adds a divider, keeps history at', () => {
    const chat = moved(answered(), '3d');
    assert.equal(chat.setup.clock_mode, 'fixed');
    assert.equal(chat.setup.clock_at, '2026-12-13T12:30');
    const note = chat.messages.at(-1)!;
    assert.equal(note.role, 'note');
    assert.equal(note.jump, true);
    assert.equal(note.text, 'Clock moved forward 3 days: now Sun, Dec 13, 12:30 PM Pacific');
    const request = buildRequest(addTexts(chat, ['still there?'], id, 10))!;
    assert.deepEqual(request.clock, { mode: 'fixed', iso_pacific: '2026-12-13T12:30' });
    assert.deepEqual(request.history, [
      { role: 'user', text: 'hi', at: '2026-12-10T12:30:05-08:00' }, { role: 'assistant', text: 'Hello!', at: '2026-12-10T12:30:05-08:00' },
    ]); // the divider never reaches the backend; old turns keep their clock
    assert.deepEqual(request.new_texts, ['still there?']);
  });

  it('"now" chat later in real time: starts from the real Pacific time, never earlier', () => {
    const later = new Date('2026-12-10T23:00:00Z'); // 3:00 PM PST, after the last turn
    assert.equal(chatClockNow(answered(), later), '2026-12-10T15:00');
    assert.equal(moved(answered(), '1h', later).setup.clock_at, '2026-12-10T16:00');
  });

  it('fixed chat: adds to the fixed clock; jumps stack; a night hold (08:00 next day) is never undone', () => {
    let chat = answered({ clock_mode: 'fixed', clock_at: '2026-12-11T10:00' }, '2026-12-11T10:00:00-08:00');
    chat = moved(moved(chat, '1d'), '1w');
    assert.equal(chat.setup.clock_at, '2026-12-19T10:00');
    assert.equal(chat.messages.filter((message) => message.jump).length, 2);
    const night = answered({ clock_mode: 'fixed', clock_at: '2026-12-11T23:00' }, '2026-12-12T08:00:00-08:00');
    assert.equal(moved(night, '1h').setup.clock_at, '2026-12-12T09:00');
    assert.equal(moved(answered({ clock_mode: 'fixed', clock_at: '2026-12-31T23:30' }, '2026-12-31T23:30:00-08:00'), '1h').setup.clock_at, '2027-01-01T00:30');
  });

  it('refuses before the first text, while texts wait, past the 2-year window, unknown jump', () => {
    assert.match(String(jumpClock(chatWith(), '1d', now, id, 9)), /set the clock in the chat setup/);
    assert.match(String(jumpClock(addTexts(answered(), ['again'], id, 3), '1d', now, id, 9)), /Wait for Elliot/);
    const far = answered({ clock_mode: 'fixed', clock_at: '2028-11-25T10:00' }, '2028-11-25T10:00:00-08:00');
    assert.match(String(jumpClock(far, '1w', now, id, 9)), /2 years/);
    assert.match(String(jumpClock(answered(), 'x' as never, now, id, 9)), /Pick how far/);
    const chat = answered();
    jumpClock(chat, '1d', now, id, 9);
    assert.equal(chat.setup.clock_mode, 'now'); // pure: the input chat is unchanged
  });

  it('transcript keeps turn details with the reply; storage keeps the divider flag', () => {
    let chat = answered();
    chat = { ...chat, turns: [{ ...chat.turns[0], would_do: [{ tool: 'book_appointment', summary: 'Tue 10 AM', pretend: true }] }] };
    chat = moved(chat, '3d');
    chat = applyReply(addTexts(chat, ['hey'], id, 11), okReply(['Hi again']), id, 12);
    const text = transcript(chat);
    assert.match(text, /Elliot: Hello!\n {2}\[would do\] book_appointment: Tue 10 AM\n\(Clock moved forward 3 days: now Sun, Dec 13, 12:30 PM Pacific\)\nPatient: hey\nElliot: Hi again/);
    const stored = parseStoredChats(serializeChats([chat]))[0];
    assert.equal(stored.messages.filter((message) => message.jump).length, 1);
    assert.equal(stored.setup.clock_at, '2026-12-13T12:30');
  });
});

describe('reply parsing and side panel data', () => {
  it('parses the contract response defensively', () => {
    const reply = parseReply({
      replies: [' Hi Sam! ', '', 7], gate: { blocked_by: null, note: '' }, state: { a: 1 }, tool_notes: ' appt 9 pending ',
      would_do: [{ tool: 'book_appointment', summary: 'Book Tue 10:00 with Pat', pretend: true }, 'junk'],
      needs_staff: { reason: 'Billing question' }, tools: ['check_availability_v2'],
      usage: { input_tokens: 10, output_tokens: 2, cached_tokens: 0, est_usd: 0.0001 }, clock_used: 'x', model: 'm',
    });
    assert.deepEqual(reply.replies, ['Hi Sam!', '7']);
    assert.deepEqual(reply.would_do, [{ tool: 'book_appointment', summary: 'Book Tue 10:00 with Pat', pretend: true }]);
    assert.deepEqual(reply.needs_staff, { reason: 'Billing question' });
    assert.deepEqual(reply.state, { a: 1 });
    assert.equal(reply.tool_notes, 'appt 9 pending');
    const empty = parseReply(null);
    assert.deepEqual(empty.replies, []);
    assert.equal(empty.gate.blocked_by, null);
    assert.equal(empty.usage.est_usd, 0);
  });

  it('records turns, totals and a copyable transcript', () => {
    let chat = addTexts(chatWith(), ['book me tuesday'], id, 1);
    chat = applyReply(chat, okReply(['Tue 10 AM works?'], { would_do: [{ tool: 'book_appointment', summary: 'Tue 10 AM', pretend: true }] }), id, 2);
    chat = addTexts(chat, ['help'], id, 3);
    chat = applyReply(chat, okReply(['Rausch PT help line...'], { gate: { blocked_by: 'help', note: '' } }), id, 4);
    assert.equal(chat.turns.length, 2);
    assert.deepEqual(chat.turns[0].sent, ['book me tuesday']);
    assert.equal(totals(chat).input_tokens, 2400);
    const text = transcript(chat);
    assert.match(text, /Patient: book me tuesday\nElliot: Tue 10 AM works\?\n {2}\[would do\] book_appointment: Tue 10 AM/);
    assert.match(text, /\[code\] HELP handled by code/);
    assert.match(text, /sandbox, nothing sent or saved/);
  });

  it('gate labels in plain words', () => {
    assert.match(gateLabel({ blocked_by: 'stop', note: '' }), /STOP handled by code/);
    assert.match(gateLabel({ blocked_by: 'emergency_911', note: 'night' }), /911.*night/);
    assert.equal(gateLabel({ blocked_by: null, note: 'x' }), '');
    assert.match(gateLabel({ blocked_by: 'new_thing', note: '' }), /new_thing/);
  });

  it('night hold side-panel note: one short sentence, no double period, no repeated "Held until"', () => {
    const note = 'Night hours (9 PM-8 AM Pacific): nothing is sent now. Elliot would send this at 8:00 AM Pacific (Fri Dec 11).';
    const label = gateLabel({ blocked_by: 'quiet_hours_hold', note });
    assert.equal(label, note);
    assert.doesNotMatch(label, /\.\./);
    assert.doesNotMatch(label, /Held until/);
    assert.match(gateLabel({ blocked_by: 'quiet_hours_hold', note: '' }), /Night hours/);
    assert.doesNotMatch(gateLabel({ blocked_by: 'stop', note: 'This number opted out.' }), /\.\./);
  });

  it('header clock shows the Pacific time now (updating) or the fixed clock', () => {
    const now = new Date('2026-12-10T14:54:00Z'); // 6:54 AM Pacific (PST, UTC-8)
    assert.equal(liveClockLabel(defaultSetup(), now), 'Now: Thu, Dec 10, 6:54 AM Pacific (night hours: replies held until 8 AM)');
    assert.equal(liveClockLabel(defaultSetup(), new Date('2026-12-10T18:00:00Z')), 'Now: Thu, Dec 10, 10:00 AM Pacific');
    const fixed = { ...defaultSetup(), clock_mode: 'fixed' as const, clock_at: '2026-12-14T10:00' };
    assert.equal(liveClockLabel(fixed, now), 'Clock set to: Mon, Dec 14, 10:00 AM Pacific');
    assert.equal(liveClockLabel({ ...fixed, clock_at: '2026-12-14T23:00' }, now), 'Clock set to: Mon, Dec 14, 11:00 PM Pacific (night hours: replies held until 8 AM)');
    assert.equal(isNightWall('2026-12-14T21:00'), true);
    assert.equal(isNightWall('2026-12-14T08:00'), false);
    assert.equal(isNightWall('2026-12-14T07:59'), true);
  });

  it('model label: the model the reply used, else the chosen one, else the default name (never "default" alone)', () => {
    assert.equal(modelLabel(defaultSetup()), `${DEFAULT_MODEL} (default)`);
    assert.equal(modelLabel(defaultSetup(), 'gpt-5.6-luna'), 'gpt-5.6-luna');
    assert.equal(modelLabel({ ...defaultSetup(), model: 'gpt-6.1-terra' }), 'gpt-6.1-terra');
    assert.equal(modelLabel({ ...defaultSetup(), model: 'gpt-6.1-terra' }, 'gpt-6.1-terra'), 'gpt-6.1-terra');
    assert.match(setupSummary(defaultSetup()), /Model: gpt-5\.6-luna \(default\)/);
    assert.match(setupSummary(defaultSetup(), 'gpt-5.6-luna'), /Model: gpt-5\.6-luna$/);
    assert.doesNotMatch(setupSummary(defaultSetup()), /Model: default/);
    assert.equal(MODELS[0].label, `Default (${DEFAULT_MODEL})`);
  });

  it('error messages', () => {
    assert.match(replyErrorMessage(404), /turned off/);
    assert.match(replyErrorMessage(503), /OPENAI_API_KEY/);
    assert.equal(replyErrorMessage(503, 'The AI key (OPENAI_API_KEY) is not set on the server.'), 'The AI key (OPENAI_API_KEY) is not set on the server.');
    assert.equal(replyErrorMessage(400, 'Model not allowed.'), 'Model not allowed.');
    assert.match(replyErrorMessage(429), /Too many/);
    assert.equal(replyErrorMessage(422, 'Too many turns.'), 'Too many turns.');
    assert.match(replyErrorMessage(500), /Retry/);
  });
});

describe('chat storage', () => {
  it('round-trips and survives junk', () => {
    let chat = addTexts(chatWith({ kind: 'patient_upcoming' }), ['hi'], id, 10);
    chat = applyReply(chat, okReply(['hey']), id, 20);
    const back = parseStoredChats(serializeChats([chat]));
    assert.deepEqual(back, [chat]);
    assert.deepEqual(parseStoredChats(null), []);
    assert.deepEqual(parseStoredChats('{not json'), []);
    assert.deepEqual(parseStoredChats('{"a":1}'), []);
    const fixed = parseStoredChats(JSON.stringify([null, { id: '' }, { id: 'ok', setup: { kind: 'bogus', model: 'evil' }, messages: [{ id: 'm', role: 'hacker', text: 'x' }] }]));
    assert.equal(fixed.length, 1);
    assert.equal(fixed[0].setup.kind, 'lead_intro_sent');
    assert.equal(fixed[0].setup.model, '');
    assert.deepEqual(fixed[0].messages, []);
  });
  it('keeps the newest chats first, reset clears texts only', () => {
    const a = newChat('a', 1), b = newChat('b', 5);
    assert.deepEqual(parseStoredChats(serializeChats([a, b])).map((c) => c.id), ['b', 'a']);
    const used = addTexts(chatWith({ first_name: 'Zed' }), ['x'], id, 9);
    const cleared = resetChat(used, 10);
    assert.deepEqual(cleared.messages, []);
    assert.equal(cleared.setup.first_name, 'Zed');
  });
});

describe('server proxy helpers', () => {
  it('feature off without a key; default backend url on the compose network', () => {
    assert.equal(proxyConfig({}), null);
    assert.equal(proxyConfig({ SMS_TEST_KEY: '  ' }), null);
    assert.deepEqual(proxyConfig({ SMS_TEST_KEY: 'k' }), { key: 'k', url: `http://api:8000${BACKEND_PATH}` });
    assert.equal(proxyConfig({ SMS_TEST_KEY: 'k', SMS_TEST_BACKEND_URL: 'http://localhost:8000/' })!.url, 'http://localhost:8000/api/v1/sms/test-chat/reply');
    assert.equal(proxyConfig({ SMS_TEST_KEY: 'k', SMS_TEST_BACKEND_URL: 'file:///etc' }), null);
  });
  it('validates the body', () => {
    assert.equal(parseBody('nope').ok, false);
    assert.equal(parseBody('[]').ok, false);
    assert.equal(parseBody('{"scenario":{}}').ok, false);
    assert.equal(parseBody('x'.repeat(200_001)).ok, false);
    const request = buildRequest(addTexts(chatWith(), ['hi'], id, 1))!;
    assert.equal(parseBody(JSON.stringify(request)).ok, true);
  });
  it('relays backend answers without leaking details on auth errors', () => {
    assert.deepEqual(relay(200, { replies: [] }), { status: 200, body: { replies: [] } });
    assert.equal(relay(404, {}).status, 404);
    assert.deepEqual(relay(401, { detail: 'bad key abc' }), { status: 502, body: { detail: 'The dashboard and the SMS agent server keys do not match.' } });
    assert.deepEqual(relay(429, { detail: 'slow down' }), { status: 429, body: { detail: 'slow down' } });
    assert.equal(relay(500, { detail: 'The test chat failed. Try again.' }).status, 502);
    assert.equal(relay(500, null).status, 502);
    assert.deepEqual(relay(503, { detail: 'no key' }), { status: 503, body: { detail: 'no key' } });
  });
});
