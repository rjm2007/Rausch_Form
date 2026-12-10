// SMS agent test chat (sandbox): pure logic, no React and no browser globals, so node --test can run it.
// The page is SmsTestPage.tsx; the server route is app/api/crm/sms-test-chat/reply (it adds the secret key
// and forwards to the backend POST /api/v1/sms/test-chat/reply, spec: tests/sms_agent/TESTCHAT_SPEC.md).
// Chats live only in this browser (localStorage). The backend is stateless: every reply call sends the
// chat's setup, history and the new text(s). Nothing is texted and nothing is saved on the server.

export const REPLY_URL = '/api/crm/sms-test-chat/reply';
// Versioned so a later change to the stored shape starts clean instead of crashing on old data.
export const STORAGE_KEY = 'rausch-sms-test-chats-v1';
export const MAX_CHATS = 30;
// Same limits as the backend (it refuses bigger requests); checked here first so the page explains why.
export const MAX_TURNS = 60;
export const MAX_TEXT_CHARS = 1600;
export const MAX_CHAT_CHARS = 40_000;
export const MAX_NEW_TEXTS = 10; // one burst
export const MAX_VISIT_DAYS = 60;
/** A new text exactly this = a photo-only MMS (the backend's MMS gate answers it). */
export const PHOTO_TEXT = '[photo]';
export const CLINIC_TZ = 'America/Los_Angeles';

export type ScenarioKind =
  | 'new_person' | 'lead_intro_sent' | 'lead_called_no_answer' | 'lead_callback' | 'lead_not_interested'
  | 'patient_upcoming' | 'patient_past_only' | 'shared_phone';

export const SCENARIOS: ReadonlyArray<{ value: ScenarioKind; label: string; hint: string }> = [
  { value: 'new_person', label: 'Someone new (not in our system)', hint: 'Elliot has no lead for this phone and must ask for details.' },
  { value: 'lead_intro_sent', label: 'Lead who got our intro text', hint: 'Filled in the website form; we already texted them.' },
  { value: 'lead_called_no_answer', label: 'Lead we called, no answer', hint: 'Our call agent tried and nobody picked up.' },
  { value: 'lead_callback', label: 'Lead who asked for a call back', hint: 'They asked us to call them later.' },
  { value: 'lead_not_interested', label: 'Lead who said not interested', hint: 'They said no earlier and now text back.' },
  { value: 'patient_upcoming', label: 'Patient with an upcoming visit', hint: 'Has a booked visit (set the day and time below).' },
  { value: 'patient_past_only', label: 'Past patient, nothing booked', hint: 'Came before; no visit on the calendar.' },
  { value: 'shared_phone', label: 'Shared phone (two people)', hint: 'Two people use this number, e.g. a parent and a child.' },
];

export const CLINICS = ['Laguna Niguel', 'Dana Point', 'Mission Viejo'] as const;
export const SERVICES = ['Physical Therapy', 'Rx Massage', 'Pelvic Health PT', 'StretchFix', 'Wellness Program', 'Chiropractic Services', 'General inquiry', 'Other'] as const;
// '' = the server's default model (SMS_AGENT_MODEL, gpt-5.6-luna on the server since Dec 10). The page shows the
// model the backend says it used once a reply came back; before that, DEFAULT_MODEL + "(default)".
export const DEFAULT_MODEL = 'gpt-5.6-luna';
export const MODELS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: `Default (${DEFAULT_MODEL})` },
  { value: 'gpt-5.6-luna', label: 'gpt-5.6-luna' },
  { value: 'gpt-6.1-terra', label: 'gpt-6.1-terra' },
  { value: 'gpt-6-luna', label: 'gpt-6-luna' },
  { value: 'gpt-5.6-terra', label: 'gpt-5.6-terra' },
];

export type Visit = { days_from_now: number; time: string; clinician: string; clinic: string };
export type Setup = {
  kind: ScenarioKind;
  first_name: string;
  last_name: string;
  clinic: string;
  service: string;
  referral: string;
  visit: Visit;
  /** shared_phone only: does the first person have a booked visit too (patient_upcoming always has one). */
  shared_visit: boolean;
  second_first_name: string;
  clock_mode: 'now' | 'fixed';
  /** Pacific wall time YYYY-MM-DDTHH:MM, used when clock_mode = fixed. */
  clock_at: string;
  model: string;
  memory_summary: string;
};

export type Role = 'user' | 'assistant' | 'note';
/** clock: the turn's clock_used (ISO, Pacific) once answered; sent back as history[].at.
 * jump: a "Clock moved forward" divider note (never sent; skipped when matching turns in the transcript). */
export type Message = { id: string; role: Role; text: string; at: number; clock?: string; jump?: true };
/** Opaque per-chat sandbox state from the last response (pending confirm, pretend visits, opt-out...). */
export type SandboxState = Record<string, unknown>;
export type Gate = { blocked_by: string | null; note: string };
export type WouldDo = { tool: string; summary: string; pretend: boolean };
export type Usage = { input_tokens: number; output_tokens: number; cached_tokens: number; est_usd: number };
export type Reply = {
  replies: string[]; gate: Gate; would_do: WouldDo[]; needs_staff: { reason: string } | null;
  tools: string[]; usage: Usage; clock_used: string; model: string; state: SandboxState | null; tool_notes: string | null;
};
/** One answered request: what the patient sent and what came back (except the texts, which are messages). */
export type Turn = Omit<Reply, 'replies' | 'state'> & { id: string; at: number; sent: string[]; reply_count: number };
export type Chat = { id: string; title: string; setup: Setup; messages: Message[]; turns: Turn[]; state: SandboxState | null; created: number; updated: number };

export type WireRequest = {
  scenario: {
    kind: ScenarioKind; first_name: string; last_name?: string; clinic: string; service: string; referral?: string;
    upcoming_visit?: Visit; second_person?: { first_name: string };
  };
  clock: { mode: 'now' | 'fixed'; iso_pacific?: string };
  model?: string;
  history: { role: 'user' | 'assistant'; text: string; at?: string }[];
  new_texts: string[];
  memory_summary?: string;
  state?: SandboxState;
};

export const EMPTY_USAGE: Usage = { input_tokens: 0, output_tokens: 0, cached_tokens: 0, est_usd: 0 };

// --- setup ---------------------------------------------------------------------------------------

export function defaultSetup(): Setup {
  return {
    kind: 'lead_intro_sent', first_name: 'Sam', last_name: 'Tester', clinic: 'Laguna Niguel', service: 'Physical Therapy', referral: '',
    visit: { days_from_now: 2, time: '10:00', clinician: '', clinic: 'Laguna Niguel' },
    shared_visit: false, second_first_name: 'Alex', clock_mode: 'now', clock_at: '', model: '', memory_summary: '',
  };
}

export const hasVisit = (setup: Setup) => setup.kind === 'patient_upcoming' || (setup.kind === 'shared_phone' && setup.shared_visit);
export const scenarioLabel = (kind: ScenarioKind) => SCENARIOS.find((item) => item.value === kind)?.label ?? kind;

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;

function realDate(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** datetime-local may add seconds; the contract is minutes only. null when not a real date and time. */
export function normalizeClock(value: string | null | undefined): string | null {
  const short = (value ?? '').trim().slice(0, 16);
  const match = CLOCK.exec(short);
  return match && realDate(+match[1], +match[2], +match[3]) ? short : null;
}

/** Problems in plain words; empty when the chat can start. */
export function setupProblems(setup: Setup): string[] {
  const problems: string[] = [];
  if (!SCENARIOS.some((item) => item.value === setup.kind)) problems.push('Pick who is texting.');
  if (setup.kind !== 'new_person' && !setup.first_name.trim()) problems.push('Enter a first name.');
  if (!(CLINICS as readonly string[]).includes(setup.clinic)) problems.push('Pick a clinic.');
  if (!setup.service.trim()) problems.push('Pick a service.');
  if (hasVisit(setup)) {
    const days = setup.visit.days_from_now;
    if (!Number.isInteger(days) || days < 0 || days > MAX_VISIT_DAYS) problems.push(`Visit days ahead must be a whole number from 0 to ${MAX_VISIT_DAYS}.`);
    if (!TIME.test(setup.visit.time)) problems.push('Pick the visit time.');
    if (!(CLINICS as readonly string[]).includes(setup.visit.clinic)) problems.push('Pick the visit clinic.');
  }
  if (setup.kind === 'shared_phone' && !setup.second_first_name.trim()) problems.push('Enter the second person’s first name.');
  if (setup.clock_mode === 'fixed' && !normalizeClock(setup.clock_at)) problems.push('Pick a day and time for the clock, or choose Now.');
  if (setup.model && !MODELS.some((item) => item.value === setup.model)) problems.push('Pick a model from the list.');
  return problems;
}

// --- Pacific clock helpers -----------------------------------------------------------------------

/** Pacific wall time of an instant as YYYY-MM-DDTHH:MM. */
export function pacificWall(instant: Date): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: CLINIC_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Wall-time arithmetic in whole days/minutes (no DST math needed: it is a wall clock, not an instant). */
function shiftWall(wall: string, days: number, minutes = 0): string {
  const [day, time] = wall.split('T');
  const [y, m, d] = day.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days, hh, mm + minutes));
  return date.toISOString().slice(0, 16);
}

function weekday(wall: string): number {
  const [y, m, d] = wall.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export type QuickClock = 'tonight' | 'sunday' | 'plus3';
export const QUICK_CLOCKS: ReadonlyArray<{ value: QuickClock; label: string }> = [
  { value: 'tonight', label: 'Tonight 11 PM' },
  { value: 'sunday', label: 'Sunday 10 AM' },
  { value: 'plus3', label: '3 days later' },
];

/** Quick clock choices, from the Pacific time of `now`. */
export function quickClock(choice: QuickClock, now: Date): string {
  const wall = pacificWall(now);
  if (choice === 'tonight') return `${wall.slice(0, 10)}T23:00`;
  if (choice === 'plus3') return shiftWall(wall, 3);
  const ahead = (7 - weekday(wall)) % 7 || 7; // the next Sunday, never today
  return `${shiftWall(wall, ahead).slice(0, 10)}T10:00`;
}

/** The chat's "now" as Pacific wall time: the fixed clock, or the real time. */
export function chatNow(setup: Setup, now: Date): string {
  return (setup.clock_mode === 'fixed' && normalizeClock(setup.clock_at)) || pacificWall(now);
}

// --- move the clock forward mid-chat ----------------------------------------------------------------

export type ClockJump = '1h' | '1d' | '3d' | '1w';
export const CLOCK_JUMPS: ReadonlyArray<{ value: ClockJump; label: string; words: string; minutes: number }> = [
  { value: '1h', label: '+1 hour', words: '1 hour', minutes: 60 },
  { value: '1d', label: '+1 day', words: '1 day', minutes: 1440 },
  { value: '3d', label: '+3 days', words: '3 days', minutes: 3 * 1440 },
  { value: '1w', label: '+1 week', words: '1 week', minutes: 7 * 1440 },
];
/** The backend refuses a fixed clock more than 730 days from the real now; stay a little inside that. */
export const MAX_CLOCK_AHEAD_DAYS = 720;

/** Where the chat's clock is now (Pacific wall): the setup clock (fixed, or the real time), but never earlier
 * than the last turn's clock_used (a night hold answers at 08:00 the next morning). */
export function chatClockNow(chat: Chat, now: Date): string {
  const base = chatNow(chat.setup, now);
  const last = normalizeClock(chat.turns.at(-1)?.clock_used);
  return last && last > base ? last : base;
}

/** Moves the chat's clock forward (never back): the setup switches to a fixed clock at the new time, so later
 * turns use it, and a divider note goes in the thread. Earlier texts keep their own clock (history[].at), so the
 * backend sees the gap. Returns the problem in plain words instead when it cannot move now. */
export function jumpClock(chat: Chat, jump: ClockJump, now: Date, newId: () => string, at: number): Chat | string {
  const step = CLOCK_JUMPS.find((item) => item.value === jump);
  if (!step) return 'Pick how far to move the clock.';
  if (!started(chat)) return 'Before the first text, set the clock in the chat setup.';
  if (pendingTexts(chat).length) return 'Wait for Elliot’s reply (or press Retry) before moving the clock.';
  const to = shiftWall(chatClockNow(chat, now), 0, step.minutes);
  if (to > shiftWall(pacificWall(now), MAX_CLOCK_AHEAD_DAYS)) return 'The test clock cannot go more than about 2 years ahead. Start a new chat instead.';
  const note: Message = { id: newId(), role: 'note', text: `Clock moved forward ${step.words}: now ${wallLabel(to)} Pacific`, at, jump: true };
  return { ...chat, setup: { ...chat.setup, clock_mode: 'fixed', clock_at: to }, messages: [...chat.messages, note], updated: at };
}

/** "Starts in under 12 hours": a visit 3 hours after the chat's clock, on the 15 minutes. */
export function soonVisit(setup: Setup, now: Date): Pick<Visit, 'days_from_now' | 'time'> {
  const base = chatNow(setup, now);
  const target = shiftWall(base, 0, 180);
  const minutes = Number(target.slice(14, 16));
  const rounded = shiftWall(target, 0, (15 - (minutes % 15)) % 15);
  const [b, t] = [base.slice(0, 10), rounded.slice(0, 10)];
  const days = Math.round((Date.parse(`${t}T00:00Z`) - Date.parse(`${b}T00:00Z`)) / 86_400_000);
  return { days_from_now: days, time: rounded.slice(11, 16) };
}

/** Night hours (9 PM-8 AM Pacific): Elliot's replies are held until 8 AM. */
export function isNightWall(wall: string): boolean {
  const hour = Number(wall.slice(11, 13));
  return hour >= 21 || hour < 8;
}

/** Header clock, so a tester in another time zone sees the Pacific time Elliot uses: the real Pacific time now
 * ("Now: Thu, Dec 10, 6:54 AM Pacific"), or the fixed clock ("Clock set to: ..."); "night hours" when 9 PM-8 AM. */
export function liveClockLabel(setup: Setup, now: Date): string {
  const fixed = setup.clock_mode === 'fixed' ? normalizeClock(setup.clock_at) : null;
  const wall = fixed ?? pacificWall(now);
  const night = isNightWall(wall) ? ' (night hours: replies held until 8 AM)' : '';
  return `${fixed ? 'Clock set to' : 'Now'}: ${wallLabel(wall)} Pacific${night}`;
}

/** The model of the latest reply (what the backend really used), else the chosen one, else the default. */
export function modelLabel(setup: Setup, used?: string | null): string {
  return (used ?? '').trim() || setup.model || `${DEFAULT_MODEL} (default)`;
}

export function clockLabel(setup: Setup): string {
  const at = setup.clock_mode === 'fixed' ? normalizeClock(setup.clock_at) : null;
  if (!at) return 'Clock: now';
  return `Clock: ${wallLabel(at)} PT`;
}

export function wallLabel(wall: string): string {
  const [day, time] = wall.split('T');
  const [y, m, d] = day.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${date}, ${hh % 12 || 12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}`;
}

export function setupSummary(setup: Setup, modelUsed?: string | null): string {
  const parts = [scenarioLabel(setup.kind)];
  const name = `${setup.first_name} ${setup.last_name}`.trim();
  if (name) parts.push(name);
  parts.push(setup.clinic, setup.service);
  if (setup.referral.trim()) parts.push(`referral: ${setup.referral.trim()}`);
  if (hasVisit(setup)) {
    const v = setup.visit;
    parts.push(`visit in ${v.days_from_now} day${v.days_from_now === 1 ? '' : 's'} at ${v.time}${v.clinician.trim() ? ` with ${v.clinician.trim()}` : ''} (${v.clinic})`);
  }
  if (setup.kind === 'shared_phone') parts.push(`second person: ${setup.second_first_name.trim()}`);
  parts.push(clockLabel(setup), `Model: ${modelLabel(setup, modelUsed)}`);
  return parts.join(' · ');
}

export function defaultTitle(setup: Setup): string {
  const name = setup.kind === 'new_person' ? '' : `${setup.first_name} ${setup.last_name}`.trim();
  return name || scenarioLabel(setup.kind);
}

// --- chats ---------------------------------------------------------------------------------------

export function newChat(id: string, now: number, setup: Setup = defaultSetup()): Chat {
  return { id, title: defaultTitle(setup), setup, messages: [], turns: [], state: null, created: now, updated: now };
}

export function resetChat(chat: Chat, now: number): Chat {
  return { ...chat, messages: [], turns: [], state: null, updated: now };
}

export function updateSetup(chat: Chat, setup: Setup, now: number): Chat {
  return { ...chat, setup, title: defaultTitle(setup), updated: now };
}

export const started = (chat: Chat) => chat.messages.length > 0;

/** One text per non-empty line (the "several texts at once" box). */
export function splitBurst(raw: string): string[] {
  return raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function addTexts(chat: Chat, texts: string[], newId: () => string, now: number): Chat {
  const added = texts.map((text): Message => ({ id: newId(), role: 'user', text, at: now }));
  return { ...chat, messages: [...chat.messages, ...added], updated: now };
}

/** Index where the unanswered patient texts at the end of the chat start (length = none waiting). */
function pendingStart(chat: Chat): number {
  let index = chat.messages.length;
  while (index > 0 && chat.messages[index - 1].role === 'user') index -= 1;
  return index;
}

/** Patient texts nobody answered yet (just sent, or the reply failed): they go as new_texts. */
export function pendingTexts(chat: Chat): string[] {
  return chat.messages.slice(pendingStart(chat)).map((message) => message.text);
}

/** History for the agent: every patient and Elliot text before the waiting ones (notes stay ours). */
export function historyFor(chat: Chat): WireRequest['history'] {
  // at = the answered turn's clock_used (the backend's own Pacific clock: the fixed clock, the real time, or 08:00
  // for a night hold), so "now" and "fixed" chats are both consistent with what Elliot saw.
  return chat.messages.slice(0, pendingStart(chat))
    .filter((message) => message.role !== 'note')
    .map((message) => ({ role: message.role as 'user' | 'assistant', text: message.text, ...(message.clock ? { at: message.clock } : {}) }));
}

export function buildRequest(chat: Chat): WireRequest | null {
  const new_texts = pendingTexts(chat);
  if (!new_texts.length) return null;
  const s = chat.setup;
  const scenario: WireRequest['scenario'] = {
    kind: s.kind, first_name: s.first_name.trim(), clinic: s.clinic, service: s.service.trim(),
  };
  if (s.last_name.trim()) scenario.last_name = s.last_name.trim();
  if (s.referral.trim()) scenario.referral = s.referral.trim();
  if (hasVisit(s)) scenario.upcoming_visit = { days_from_now: s.visit.days_from_now, time: s.visit.time, clinician: s.visit.clinician.trim(), clinic: s.visit.clinic };
  if (s.kind === 'shared_phone') scenario.second_person = { first_name: s.second_first_name.trim() };
  const fixed = s.clock_mode === 'fixed' ? normalizeClock(s.clock_at) : null;
  const request: WireRequest = {
    scenario,
    clock: fixed ? { mode: 'fixed', iso_pacific: fixed } : { mode: 'now' },
    history: historyFor(chat),
    new_texts,
  };
  if (s.model) request.model = s.model;
  if (s.memory_summary.trim()) request.memory_summary = s.memory_summary.trim();
  if (chat.state) request.state = chat.state;
  return request;
}

/** Why these texts cannot be sent, in plain words; '' when they can. Nothing is cut to fit. */
export function sendProblem(chat: Chat, texts: string[]): string {
  if (!texts.length) return 'Type a text first.';
  if (texts.length > MAX_NEW_TEXTS) return `Send at most ${MAX_NEW_TEXTS} texts at once.`;
  const long = texts.find((text) => text.length > MAX_TEXT_CHARS);
  if (long) return `One text is ${long.length} characters; a text can be at most ${MAX_TEXT_CHARS}.`;
  const all = chat.messages.filter((message) => message.role !== 'note');
  if (all.length + texts.length > MAX_TURNS) return `This chat is at the test limit (${MAX_TURNS} texts). Reset it or start a new chat.`;
  const chars = [...all.map((message) => message.text), ...texts].reduce((sum, text) => sum + text.length, chat.setup.memory_summary.trim().length);
  if (chars > MAX_CHAT_CHARS) return 'This chat is too long for Elliot now. Reset it or start a new chat.';
  return '';
}

// --- reply ---------------------------------------------------------------------------------------

const str = (value: unknown) => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '');
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

export function parseReply(raw: unknown): Reply {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const gate = r.gate && typeof r.gate === 'object' ? r.gate as Record<string, unknown> : {};
  const usage = r.usage && typeof r.usage === 'object' ? r.usage as Record<string, unknown> : {};
  const staff = r.needs_staff && typeof r.needs_staff === 'object' ? r.needs_staff as Record<string, unknown> : null;
  return {
    replies: Array.isArray(r.replies) ? r.replies.map(str).map((text) => text.trim()).filter(Boolean) : [],
    gate: { blocked_by: str(gate.blocked_by).trim() || null, note: str(gate.note).trim() },
    would_do: Array.isArray(r.would_do) ? r.would_do.filter((item) => item && typeof item === 'object').map((item) => {
      const action = item as Record<string, unknown>;
      return { tool: str(action.tool).trim() || 'action', summary: str(action.summary).trim(), pretend: action.pretend !== false };
    }) : [],
    needs_staff: staff ? { reason: str(staff.reason).trim() || 'Needs staff' } : null,
    tools: Array.isArray(r.tools) ? r.tools.map(str).filter(Boolean) : [],
    usage: { input_tokens: num(usage.input_tokens), output_tokens: num(usage.output_tokens), cached_tokens: num(usage.cached_tokens), est_usd: num(usage.est_usd) },
    clock_used: str(r.clock_used).trim(),
    model: str(r.model).trim(),
    state: r.state && typeof r.state === 'object' && !Array.isArray(r.state) ? r.state as SandboxState : null,
    tool_notes: str(r.tool_notes).trim() || null,
  };
}

const GATE_LABELS: Record<string, string> = {
  stop: 'STOP handled by code (opt-out, no AI)',
  start: 'START handled by code (opted back in, no AI)',
  help: 'HELP handled by code (no AI)',
  mms: 'Picture/MMS handled by code (no AI)',
  quiet_hours_hold: 'Night hours: Elliot holds the reply until morning',
  emergency_911: 'Emergency words: code sent the 911 line',
  rate_limit: 'Too many texts: rate limit by code',
};

export function gateLabel(gate: Gate): string {
  if (!gate.blocked_by) return '';
  const label = GATE_LABELS[gate.blocked_by] ?? `Handled by code: ${gate.blocked_by}`;
  // Night hold: the backend note already says it all ("Night hours (9 PM-8 AM Pacific): nothing is sent now. ...").
  if (gate.blocked_by === 'quiet_hours_hold' && gate.note) return gate.note;
  return gate.note ? `${label.replace(/[.\s]+$/, '')}. ${gate.note}` : label;
}

/** "8:00 AM" from an ISO clock_used (its own Pacific wall time); '' when unreadable. */
export function clockTime(iso: string): string {
  const match = /T(\d{2}):(\d{2})/.exec(iso);
  if (!match) return '';
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** Night hold: replies hold what Elliot would send at 08:00 and clock_used is that 08:00. */
export function heldNote(reply: Pick<Reply, 'gate' | 'clock_used'>): string {
  if (reply.gate.blocked_by !== 'quiet_hours_hold') return '';
  return `Held until ${clockTime(reply.clock_used) || '8:00 AM'} Pacific`;
}

/** Adds Elliot's texts (or a note when he stays quiet), the turn's details and the new sandbox state. */
export function applyReply(chat: Chat, reply: Reply, newId: () => string, now: number): Chat {
  const start = pendingStart(chat);
  const sent = pendingTexts(chat);
  const clock = reply.clock_used || undefined;
  const answered = chat.messages.map((message, index) => (index >= start && clock ? { ...message, clock } : message));
  const held = heldNote(reply);
  const bubbles: Message[] = [
    ...(held ? [{ id: newId(), role: 'note' as const, text: held, at: now }] : []),
    ...(reply.replies.length
      ? reply.replies.map((text): Message => ({ id: newId(), role: 'assistant', text, at: now, ...(clock ? { clock } : {}) }))
      : [{ id: newId(), role: 'note' as const, text: reply.gate.blocked_by ? `No reply. ${gateLabel(reply.gate)}` : 'Elliot chose not to reply.', at: now }]),
  ];
  const { replies, state, ...rest } = reply;
  const turn: Turn = { ...rest, id: newId(), at: now, sent, reply_count: replies.length };
  // A reply without state (older backend) keeps the last one rather than forgetting pending confirms.
  return { ...chat, messages: [...answered, ...bubbles], turns: [...chat.turns, turn], state: state ?? chat.state, updated: now };
}

export function totals(chat: Chat): Usage {
  return chat.turns.reduce((sum, turn) => ({
    input_tokens: sum.input_tokens + turn.usage.input_tokens,
    output_tokens: sum.output_tokens + turn.usage.output_tokens,
    cached_tokens: sum.cached_tokens + turn.usage.cached_tokens,
    est_usd: sum.est_usd + turn.usage.est_usd,
  }), { ...EMPTY_USAGE });
}

export function usageLine(usage: Usage): string {
  const k = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value));
  return `${k(usage.input_tokens)} in (${k(usage.cached_tokens)} cached) · ${k(usage.output_tokens)} out · ~$${usage.est_usd.toFixed(4)}`;
}

/** The latest needs-staff flag in the chat, or null. */
export function latestNeedsStaff(chat: Chat): { reason: string } | null {
  for (let index = chat.turns.length - 1; index >= 0; index -= 1) if (chat.turns[index].needs_staff) return chat.turns[index].needs_staff;
  return null;
}

/** Plain words for a failed reply call (status from the dashboard route). */
export function replyErrorMessage(status: number, detail?: string): string {
  if (status === 401) return 'Your session ended. Sign in again, then press Retry.';
  if (status === 404) return 'The SMS test chat is turned off on the server (SMS_TEST_KEY is not set).';
  const text = (detail ?? '').trim();
  if (text) return text; // the backend and the dashboard route both send plain-words details
  if (status === 429) return 'Too many test texts in a minute. Wait a moment, then press Retry.';
  if (status === 503) return 'The AI key (OPENAI_API_KEY) is not set on the server.';
  if (status === 504) return 'Elliot took too long to answer. Press Retry.';
  if (status === 502) return 'The SMS agent server could not be reached. Press Retry in a moment.';
  return 'Elliot could not answer. Press Retry.';
}

// --- copy as text --------------------------------------------------------------------------------

export function transcript(chat: Chat): string {
  const lines = [`SMS agent test chat (sandbox, nothing sent or saved): ${chat.title}`, setupSummary(chat.setup, chat.turns.at(-1)?.model), ''];
  let turnIndex = 0;
  for (let index = 0; index < chat.messages.length; index += 1) {
    const message = chat.messages[index];
    lines.push(message.role === 'user' ? `Patient: ${message.text}` : message.role === 'assistant' ? `Elliot: ${message.text}` : `(${message.text})`);
    const next = chat.messages[index + 1];
    // A clock divider sits between Elliot's reply and the next text: the turn's details stay with the reply.
    const endOfReply = message.role !== 'user' && !message.jump && (!next || next.role === 'user' || Boolean(next.jump));
    if (endOfReply && chat.turns[turnIndex]) {
      const turn = chat.turns[turnIndex];
      turnIndex += 1;
      for (const action of turn.would_do) lines.push(`  [would do] ${action.tool}: ${action.summary}`);
      if (turn.needs_staff) lines.push(`  [needs staff] ${turn.needs_staff.reason}`);
      if (turn.gate.blocked_by && turn.reply_count > 0) lines.push(`  [code] ${gateLabel(turn.gate)}`);
      if (turn.tool_notes) lines.push(`  [debug] ${turn.tool_notes}`);
    }
  }
  lines.push('', `Usage: ${usageLine(totals(chat))}`);
  return lines.join('\n');
}

// --- storage -------------------------------------------------------------------------------------

export function serializeChats(chats: Chat[]): string {
  return JSON.stringify(sortChats(chats).slice(0, MAX_CHATS));
}

export function sortChats(chats: Chat[]): Chat[] {
  return [...chats].sort((a, b) => b.updated - a.updated);
}

function parseSetup(raw: unknown): Setup {
  const base = defaultSetup();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const v = r.visit && typeof r.visit === 'object' ? r.visit as Record<string, unknown> : {};
  const kind = SCENARIOS.some((item) => item.value === r.kind) ? r.kind as ScenarioKind : base.kind;
  return {
    kind,
    first_name: str(r.first_name), last_name: str(r.last_name),
    clinic: str(r.clinic) || base.clinic, service: str(r.service) || base.service, referral: str(r.referral),
    visit: {
      days_from_now: typeof v.days_from_now === 'number' ? v.days_from_now : base.visit.days_from_now,
      time: str(v.time) || base.visit.time, clinician: str(v.clinician), clinic: str(v.clinic) || base.visit.clinic,
    },
    shared_visit: r.shared_visit === true,
    second_first_name: str(r.second_first_name),
    clock_mode: r.clock_mode === 'fixed' ? 'fixed' : 'now',
    clock_at: str(r.clock_at),
    model: MODELS.some((item) => item.value === r.model) ? str(r.model) : '',
    memory_summary: str(r.memory_summary),
  };
}

/** Stored chats, skipping anything broken; [] for missing or corrupt storage. */
export function parseStoredChats(raw: string | null): Chat[] {
  if (!raw) return [];
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(data)) return [];
  const chats: Chat[] = [];
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    if (typeof c.id !== 'string' || !c.id) continue;
    const messages = Array.isArray(c.messages) ? c.messages.filter((m): m is Message => Boolean(m) && typeof m === 'object'
      && typeof (m as Message).id === 'string' && ['user', 'assistant', 'note'].includes((m as Message).role) && typeof (m as Message).text === 'string')
      .map((m) => ({ id: m.id, role: m.role, text: m.text, at: typeof m.at === 'number' ? m.at : 0, ...(typeof m.clock === 'string' && m.clock ? { clock: m.clock } : {}), ...(m.jump === true && m.role === 'note' ? { jump: true as const } : {}) })) : [];
    const turns = Array.isArray(c.turns) ? c.turns.filter((t) => t && typeof t === 'object').map((t) => {
      const turn = t as Record<string, unknown>;
      const parsed = parseReply(turn);
      const { replies: _replies, state: _state, ...rest } = parsed; // eslint-disable-line @typescript-eslint/no-unused-vars
      return { ...rest, id: str(turn.id) || 'turn', at: num(turn.at), sent: Array.isArray(turn.sent) ? turn.sent.map(str) : [], reply_count: num(turn.reply_count) } as Turn;
    }) : [];
    const setup = parseSetup(c.setup);
    const state = c.state && typeof c.state === 'object' && !Array.isArray(c.state) ? c.state as SandboxState : null;
    chats.push({ id: c.id, title: str(c.title) || defaultTitle(setup), setup, messages, turns, state, created: num(c.created), updated: num(c.updated) });
  }
  return sortChats(chats).slice(0, MAX_CHATS);
}
