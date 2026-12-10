'use client';

// Administration -> SMS agent test (/administration/sms-agent-test): text Elliot (the SMS agent) as a
// made-up patient. Sandbox: the backend runs the same agent, but nothing is texted and nothing is saved;
// bookings, cancels and notes are pretend and listed under "What Elliot would do". Chats stay in this
// browser (localStorage). Logic lives in sms-test-data.ts (unit tested).

import { FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, PageTitle, Panel } from '../ui';
import {
  addTexts, applyReply, buildRequest, Chat, CLINICS, CLOCK_JUMPS, jumpClock, clockLabel, gateLabel, hasVisit, latestNeedsStaff, liveClockLabel, modelLabel, MAX_TEXT_CHARS, MODELS, newChat,
  MAX_VISIT_DAYS, normalizeClock, parseReply, PHOTO_TEXT, parseStoredChats, pendingTexts, QUICK_CLOCKS, quickClock, REPLY_URL, replyErrorMessage, resetChat, SCENARIOS,
  sendProblem, serializeChats, SERVICES, setupProblems, setupSummary, soonVisit, sortChats, splitBurst, started, STORAGE_KEY, totals,
  transcript, updateSetup, usageLine, wallLabel, type ClockJump, type ScenarioKind, type Setup,
} from './sms-test-data';
import './sms-test.css';

function uid(): string {
  try { if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID(); } catch { /* not a secure context */ }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Wall-clock ms for chat timestamps (event handlers only, never during render). */
const nowMs = () => Date.now();

function loadChats(): Chat[] {
  try { return parseStoredChats(localStorage.getItem(STORAGE_KEY)); } catch { return []; }
}

function saveChats(chats: Chat[]) {
  try { localStorage.setItem(STORAGE_KEY, serializeChats(chats)); } catch { /* storage full or blocked: chats stay in memory */ }
}

function shortTime(at: number) {
  return at ? new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
}

export function SmsTestPage() {
  const [chats, setChats] = useState<Chat[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState('');
  const [burstOpen, setBurstOpen] = useState(false);
  const [burst, setBurst] = useState('');
  const [notice, setNotice] = useState('');
  // Real time for the "Now: ... Pacific" labels; set after hydration and refreshed every 20 s.
  const [clockNow, setClockNow] = useState<Date | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // localStorage exists only in the browser: read it after hydration.
    const stored = loadChats();
    const first = stored[0] ?? newChat(uid(), nowMs());
    setChats(stored.length ? stored : [first]); // eslint-disable-line react-hooks/set-state-in-effect
    setActiveId(first.id);
    setLoaded(true);
  }, []);

  useEffect(() => { if (loaded) saveChats(chats); }, [chats, loaded]);

  useEffect(() => {
    const tick = () => setClockNow(new Date());
    tick();
    const timer = window.setInterval(tick, 20_000);
    return () => window.clearInterval(timer);
  }, []);

  const chat = chats.find((item) => item.id === activeId) ?? null;
  const busy = Boolean(busyId);
  const messageCount = chat?.messages.length ?? 0;
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'nearest' }); }, [messageCount, busyId, activeId]);

  function update(id: string, change: (chat: Chat) => Chat) {
    setChats((current) => current.map((item) => (item.id === id ? change(item) : item)));
  }

  function flash(message: string) {
    setNotice(message);
    window.setTimeout(() => setNotice(''), 2500);
  }

  function addChat() {
    // A new chat starts with the same setup as the open one (handy for re-running a case), empty texts.
    const next = newChat(uid(), nowMs(), chat ? { ...chat.setup, visit: { ...chat.setup.visit } } : undefined);
    setChats((current) => [next, ...current]);
    setActiveId(next.id);
    setDraft(''); setBurst('');
  }

  function deleteChat(id: string) {
    if (!window.confirm('Delete this test chat? It is only stored in this browser.')) return;
    const rest = chats.filter((item) => item.id !== id);
    const next = rest.length ? rest : [newChat(uid(), nowMs())];
    setChats(next);
    if (activeId === id) setActiveId(sortChats(next)[0].id);
  }

  async function requestReply(current: Chat) {
    const request = buildRequest(current);
    if (!request) return;
    const id = current.id;
    setBusyId(id);
    setErrors((all) => ({ ...all, [id]: '' }));
    try {
      const response = await fetch(REPLY_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
        credentials: 'same-origin', cache: 'no-store',
      });
      const data: unknown = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = data && typeof data === 'object' && typeof (data as { detail?: unknown }).detail === 'string' ? (data as { detail: string }).detail : undefined;
        setErrors((all) => ({ ...all, [id]: replyErrorMessage(response.status, detail) }));
        return;
      }
      update(id, (item) => applyReply(item, parseReply(data), uid, nowMs()));
    } catch {
      setErrors((all) => ({ ...all, [id]: 'No connection to the dashboard. Check your internet, then press Retry.' }));
    } finally {
      setBusyId(null);
    }
  }

  function send(texts: string[]) {
    if (!chat || busy) return;
    const problem = setupProblems(chat.setup)[0] ?? sendProblem(chat, texts);
    if (problem) { setErrors((all) => ({ ...all, [chat.id]: problem })); return; }
    const next = addTexts(chat, texts, uid, nowMs());
    update(chat.id, () => next);
    void requestReply(next);
  }

  function sendDraft(event?: FormEvent) {
    event?.preventDefault();
    const text = draft.trim();
    if (!text) return;
    send([text]);
    setDraft('');
  }

  function sendBurst() {
    const texts = splitBurst(burst);
    if (!texts.length) return;
    send(texts);
    setBurst('');
  }

  function onDraftKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); sendDraft(); }
  }

  async function copyChat() {
    if (!chat) return;
    try { await navigator.clipboard.writeText(transcript(chat)); flash('Chat copied as text.'); } catch { flash('Copy failed: your browser blocked the clipboard.'); }
  }

  function reset() {
    if (!chat || busy) return;
    if (started(chat) && !window.confirm('Clear the texts in this chat? The setup stays.')) return;
    update(chat.id, (item) => resetChat(item, nowMs()));
    setErrors((all) => ({ ...all, [chat.id]: '' }));
  }

  function moveClock(jump: ClockJump) {
    if (!chat || busy) return;
    const next = jumpClock(chat, jump, new Date(), uid, nowMs());
    if (typeof next === 'string') { setErrors((all) => ({ ...all, [chat.id]: next })); return; }
    update(chat.id, () => next);
    setErrors((all) => ({ ...all, [chat.id]: '' }));
  }

  if (!loaded || !chat) {
    return <><PageTitle title="SMS agent test" subtitle="Text Elliot as a made-up patient. Nothing is texted or saved." /><Panel><p className="muted">Loading test chats…</p></Panel></>;
  }

  const problems = setupProblems(chat.setup);
  const waiting = pendingTexts(chat).length > 0;
  const error = errors[chat.id] ?? '';
  const isBusy = busyId === chat.id;

  return <>
    <PageTitle title="SMS agent test" subtitle="Text Elliot as a made-up patient. Sandbox: nothing is texted, nothing is saved."
      tools={<button className="primary" type="button" onClick={addChat} disabled={busy}>New chat</button>} />
    <Alert>Same Elliot as the real texts (same prompt, rules and tools). Offered times are real. Bookings, cancels, notes and staff hand-offs are pretend and listed under <strong>What Elliot would do</strong>. Chats are kept only in this browser.</Alert>
    <div className="smst-layout">
      <aside className="panel smst-chats" aria-label="Test chats">
        <h2>Chats</h2>
        <ul>{sortChats(chats).map((item) => {
          const last = item.messages.at(-1);
          return <li key={item.id} className={item.id === chat.id ? 'active' : ''}>
            <button type="button" className="smst-chat-pick" onClick={() => setActiveId(item.id)} disabled={busy && item.id !== chat.id} aria-current={item.id === chat.id ? 'true' : undefined}>
              <strong>{item.title}</strong>
              <small>{last ? `${last.role === 'user' ? 'You' : last.role === 'assistant' ? 'Elliot' : 'Note'}: ${last.text}` : 'No texts yet'}</small>
              <small>{shortTime(item.updated)}</small>
            </button>
            <button type="button" className="smst-delete" onClick={() => deleteChat(item.id)} disabled={busy} aria-label={`Delete chat ${item.title}`} title="Delete chat">×</button>
          </li>;
        })}</ul>
      </aside>

      <section className="smst-main">
        {started(chat)
          ? <Panel className="smst-summary"><div><h2>{chat.title}</h2><p className="muted">{setupSummary(chat.setup, chat.turns.at(-1)?.model)}</p></div>
              <div className="smst-summary-tools">
                <button type="button" className="secondary" onClick={copyChat}>Copy chat</button>
                <button type="button" className="secondary" onClick={reset} disabled={isBusy}>Reset chat</button>
              </div></Panel>
          : <SetupForm setup={chat.setup} problems={problems} now={clockNow} onChange={(setup) => update(chat.id, (item) => updateSetup(item, setup, nowMs()))} />}

        <div className="smst-phone" aria-live="polite">
          <div className="smst-phone-head"><span className="smst-avatar" aria-hidden="true">E</span><div><strong>Elliot</strong><small>Rausch PT · test sandbox · {clockNow ? liveClockLabel(chat.setup, clockNow) : clockLabel(chat.setup)}</small></div></div>
          <div className="smst-thread">
            {chat.messages.length === 0 && <p className="smst-empty">Set up who is texting above, then send the first text as the patient.</p>}
            {chat.messages.map((message) => <div key={message.id} className={`smst-bubble ${message.role}${message.jump ? ' smst-jump' : ''}`}>
              {message.role === 'note' ? <em>{message.text}</em> : message.role === 'user' && message.text === PHOTO_TEXT ? <em className="smst-photo">Photo (no text)</em> : <span>{message.text}</span>}
            </div>)}
            {isBusy && <div className="smst-bubble assistant smst-typing" aria-label="Elliot is typing"><i /><i /><i /></div>}
            <div ref={endRef} />
          </div>
          {error && <div className="smst-error" role="alert"><span>{error}</span>{waiting && !isBusy && <button type="button" className="secondary" onClick={() => void requestReply(chat)}>Retry</button>}</div>}
          {started(chat) && <div className="smst-clock-jump" role="group" aria-label="Move the chat clock forward">
            <span>Move clock forward</span>
            {CLOCK_JUMPS.map((item) => <button key={item.value} type="button" className="secondary smst-small" onClick={() => moveClock(item.value)} disabled={busy || waiting}
              title={`Elliot will think ${item.words} passed before your next text`}>{item.label}</button>)}
          </div>}
          <form className="smst-composer" onSubmit={sendDraft}>
            <textarea aria-label="Text as the patient" placeholder={problems.length ? 'Finish the setup first' : 'Text as the patient (Enter sends, Shift+Enter new line)'}
              value={draft} maxLength={MAX_TEXT_CHARS} rows={2} onChange={(event) => setDraft(event.target.value)} onKeyDown={onDraftKey} disabled={problems.length > 0} />
            <button className="secondary smst-photo-button" type="button" onClick={() => send([PHOTO_TEXT])} disabled={busy || problems.length > 0} title="Send a photo with no text (MMS)" aria-label="Send a photo with no text">Photo</button>
            <button className="primary" type="submit" disabled={busy || !draft.trim() || problems.length > 0}>Send</button>
          </form>
          <div className="smst-burst">
            <button type="button" className="text-action" onClick={() => setBurstOpen((open) => !open)} aria-expanded={burstOpen}>{burstOpen ? 'Hide' : 'Send several texts at once'}</button>
            {burstOpen && <div className="smst-burst-box">
              <label htmlFor="smst-burst">One text per line (up to 10). Type [photo] on a line for a photo with no text. They arrive together, like quick texts in a row, and Elliot answers once.</label>
              <textarea id="smst-burst" rows={3} value={burst} onChange={(event) => setBurst(event.target.value)} placeholder={'hi\nis this rausch?\nneed to move my visit'} disabled={problems.length > 0} />
              <button type="button" className="secondary" onClick={sendBurst} disabled={busy || !splitBurst(burst).length || problems.length > 0}>Send {splitBurst(burst).length || ''} texts</button>
            </div>}
          </div>
        </div>
      </section>

      <SidePanel chat={chat} />
    </div>
    {notice && <div className="toast success" role="status">✓ {notice}</div>}
  </>;
}

function SidePanel({ chat }: { chat: Chat }) {
  const staff = latestNeedsStaff(chat);
  const sum = totals(chat);
  const turns = useMemo(() => chat.turns.map((turn, index) => ({ turn, index })).reverse(), [chat.turns]);
  const last = chat.turns.at(-1);
  return <aside className="smst-side" aria-label="What Elliot would do">
    <Panel title="What Elliot would do">
      {staff && <Alert tone="warning"><strong>Needs staff</strong><p>{staff.reason}</p></Alert>}
      {turns.length === 0 ? <p className="muted">Pretend actions (booking, cancel, notes, hand-offs) show here. Nothing real happens.</p>
        : <ol className="smst-turns">{turns.map(({ turn, index }) => <li key={turn.id}>
          <header><strong>Turn {index + 1}</strong><small>{turn.sent.length > 1 ? `${turn.sent.length} texts at once` : ''}</small></header>
          {turn.gate.blocked_by && <p className="smst-gate">{gateLabel(turn.gate)}</p>}
          {turn.would_do.length ? <ul>{turn.would_do.map((action, i) => <li key={i}><code>{action.tool}</code>{action.pretend && <span className="smst-pretend">pretend</span>}<p>{action.summary}</p></li>)}</ul>
            : !turn.gate.blocked_by && <p className="muted">No actions, just a reply.</p>}
          {turn.needs_staff && <p className="smst-staff">Needs staff: {turn.needs_staff.reason}</p>}
          {turn.tools.length > 0 && <p className="smst-meta">Tools: {turn.tools.join(', ')}</p>}
          <p className="smst-meta">{usageLine(turn.usage)}</p>
          {turn.tool_notes && <details className="smst-debug"><summary>Debug</summary><pre>{turn.tool_notes}</pre></details>}
        </li>)}</ol>}
    </Panel>
    <Panel title="Cost and model">
      <dl className="detail-list">
        <div><dt>This chat</dt><dd>{usageLine(sum)}</dd></div>
        <div><dt>Model</dt><dd>{modelLabel(chat.setup, last?.model)}</dd></div>
        <div><dt>Clock used</dt><dd>{last?.clock_used && normalizeClock(last.clock_used) ? `${wallLabel(normalizeClock(last.clock_used)!)} PT` : clockLabel(chat.setup).replace('Clock: ', '')}</dd></div>
      </dl>
    </Panel>
  </aside>;
}

function SetupForm({ setup, problems, now, onChange }: { setup: Setup; problems: string[]; now: Date | null; onChange: (setup: Setup) => void }) {
  const set = <K extends keyof Setup>(key: K, value: Setup[K]) => onChange({ ...setup, [key]: value });
  const setVisit = (change: Partial<Setup['visit']>) => onChange({ ...setup, visit: { ...setup.visit, ...change } });
  const hint = SCENARIOS.find((item) => item.value === setup.kind)?.hint ?? '';
  const fixedAt = setup.clock_mode === 'fixed' ? normalizeClock(setup.clock_at) : null;
  return <Panel title="Chat setup" className="smst-setup">
    <div className="smst-grid">
      <label className="smst-wide">Who is texting
        <select value={setup.kind} onChange={(event) => set('kind', event.target.value as ScenarioKind)}>
          {SCENARIOS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
        <small>{hint}</small>
      </label>
      <label>First name<input value={setup.first_name} maxLength={40} onChange={(event) => set('first_name', event.target.value)} placeholder={setup.kind === 'new_person' ? 'Optional (Elliot will ask)' : 'Made-up name'} /></label>
      <label>Last name<input value={setup.last_name} maxLength={40} onChange={(event) => set('last_name', event.target.value)} placeholder="Optional" /></label>
      <label>Clinic<select value={setup.clinic} onChange={(event) => set('clinic', event.target.value)}>{CLINICS.map((clinic) => <option key={clinic}>{clinic}</option>)}</select></label>
      <label>Service<select value={setup.service} onChange={(event) => set('service', event.target.value)}>{SERVICES.map((service) => <option key={service}>{service}</option>)}</select></label>
      <label className="smst-wide">Referral or reason (optional)<input value={setup.referral} maxLength={120} onChange={(event) => set('referral', event.target.value)} placeholder="e.g. knee pain, Dr. referral" /></label>
      {setup.kind === 'shared_phone' && <>
        <label>Second person&apos;s first name<input value={setup.second_first_name} maxLength={40} onChange={(event) => set('second_first_name', event.target.value)} /></label>
        <label className="smst-check"><input type="checkbox" checked={setup.shared_visit} onChange={(event) => set('shared_visit', event.target.checked)} />First person has an upcoming visit</label>
      </>}
    </div>

    {hasVisit(setup) && <fieldset className="smst-fieldset"><legend>Upcoming visit</legend>
      <div className="smst-grid">
        <label>Days ahead<input type="number" min={0} max={MAX_VISIT_DAYS} value={setup.visit.days_from_now} onChange={(event) => setVisit({ days_from_now: Math.max(0, Math.min(MAX_VISIT_DAYS, Math.trunc(Number(event.target.value) || 0))) })} /></label>
        <label>Time (Pacific)<input type="time" value={setup.visit.time} onChange={(event) => setVisit({ time: event.target.value.slice(0, 5) })} /></label>
        <label>Clinician<input value={setup.visit.clinician} maxLength={60} onChange={(event) => setVisit({ clinician: event.target.value })} placeholder="Made-up name, optional" /></label>
        <label>Visit clinic<select value={setup.visit.clinic} onChange={(event) => setVisit({ clinic: event.target.value })}>{CLINICS.map((clinic) => <option key={clinic}>{clinic}</option>)}</select></label>
      </div>
      <button type="button" className="secondary smst-small" onClick={() => setVisit(soonVisit(setup, new Date()))}>Starts in under 12 hours</button>
      <small className="muted"> Tests the late-change rule (3 hours after the chat clock).</small>
    </fieldset>}

    <fieldset className="smst-fieldset"><legend>Clock</legend>
      <div className="smst-row">
        <label className="smst-check"><input type="radio" name="smst-clock" checked={setup.clock_mode === 'now'} onChange={() => set('clock_mode', 'now')} />Now</label>
        <label className="smst-check"><input type="radio" name="smst-clock" checked={setup.clock_mode === 'fixed'} onChange={() => onChange({ ...setup, clock_mode: 'fixed', clock_at: setup.clock_at || quickClock('plus3', new Date()) })} />Pick a day and time</label>
        {setup.clock_mode === 'fixed' && <input type="datetime-local" aria-label="Clock day and time, Pacific" value={setup.clock_at} onChange={(event) => set('clock_at', event.target.value.slice(0, 16))} />}
      </div>
      <div className="smst-row">{QUICK_CLOCKS.map((item) => <button key={item.value} type="button" className="secondary smst-small" onClick={() => onChange({ ...setup, clock_mode: 'fixed', clock_at: quickClock(item.value, new Date()) })}>{item.label}</button>)}</div>
      <small className="muted">{fixedAt ? `Elliot will think it is ${wallLabel(fixedAt)} Pacific.` : `Elliot uses the real Pacific time. ${now ? `${liveClockLabel(setup, now)}.` : ''}`}</small>
    </fieldset>

    <div className="smst-grid">
      <label>Model<select value={setup.model} onChange={(event) => set('model', event.target.value)}>{MODELS.map((model) => <option key={model.value} value={model.value}>{model.label}</option>)}</select></label>
      <label className="smst-wide">What Elliot remembers from before (optional)<textarea rows={2} maxLength={1000} value={setup.memory_summary} onChange={(event) => set('memory_summary', event.target.value)} placeholder="e.g. Asked about prices last week, said they would think about it." /></label>
    </div>
    {problems.length > 0 && <ul className="smst-problems">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}
    <p className="muted smst-note">The setup locks after the first text. Use Reset chat to change it, or Move clock forward in the chat to test a later reply.</p>
  </Panel>;
}
