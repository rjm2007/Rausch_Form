'use client';

import Link from './nav';
import { usePathname, useRouter, useSearchParams } from './nav';
import { FormEvent, ReactNode, useEffect, useMemo, useState } from 'react';
import { cadenceActionDescription, cadenceStepName, cadenceRunSummary, callIdsByEvent, isCadenceStep, reorderCadenceSteps, splitCadenceRuns, type CadenceEvent } from './cadence';
import { CadenceStep, CadenceVersion, Clinic, emptySnapshot, emptyStageCounts, Lead, LeadCard, LeadCreateInput, LeadDetail, LeadStage, LeadStats, NumberBlock, Snapshot, StaffMember } from './dashboard-data';
import { AssistantDock, AssistantPage, ThemeToggle } from './assistant';
import { clientErrorMessage, clinicDateTime as date, clinicDateTimeValue, clinicTime as time, clinicWallTimeToIso, CLINIC_TZ, CLINIC_TZ_LABEL, defaultAfterUnblock, displayEnum, leadSource, leadTypeLabel, numberBlockMessage, operationalMessage, UNBLOCK_RESULT, type AfterUnblock, timezoneLabel } from './display';
import type { StaffUser } from './demo-config';
import { dashboardFetch } from './dashboard-client';
import { demoLeadTypes, demoLocations, isDemoRecordId } from './demo-config';
import { ModalShell, SelectMenu } from './dashboard-controls';
import { AppointmentsPage } from './appointments-page';
import { calendarHref } from './calendar/calendar-url';
import { useVisiblePolling } from './use-visible-polling';
import { Alert, CalendarIcon, Empty, initials, PageTitle, Panel, PauseIcon, PhoneIcon, StatusBadge, StatusGlyph, StatusText, statusMeta } from './ui';
import { DataTable, ForwardIcon, Skeleton, SkeletonRows, stamp } from './page-parts';
import { PreviewBadge } from './PreviewBadge';
import { LeadAppointmentsTab } from './lead/LeadAppointmentsTab';
import { CallSessionsTab } from './lead/CallSessionsTab';
import { ActivityTab } from './lead/ActivityTab';
import { SmsTab } from './lead/SmsTab';
import { OutreachSummaryTab } from './lead/OutreachSummaryTab';
import { heroVisit } from './lead/lead-format';
import { CallerCallsTab } from './lead/CallerCallsTab';
import { LeadsPage } from './leads/LeadsPage';
import { CallCountChip, SourceChip } from './leads/CallerChips';
import { BlockedTag } from './leads/LeadCard';
import { CallsPage } from './calls/CallsPage';
import { TodaysWork } from './home/TodaysWork';
import { ReviewQueue } from './review/ReviewQueue';
import { SmsTestPage } from './sms-test/SmsTestPage';
/** Call/SMS metrics cover only recent activity (server window: ACTIVITY_WINDOW_DAYS in lib/db.ts). */
const ACTIVITY_WINDOW_LABEL = 'last 90 days';
type DashboardAction = (path: string, method: string, body?: unknown, successMessage?: string) => Promise<Record<string, unknown> | null>;

function actionFailureCopy(path: string) {
  if (/\/sms$/.test(path)) return 'Message was not sent. Review the phone number before trying again.';
  if (/cadence|outreach-events/.test(path)) return 'The outreach schedule could not be updated. Please try again.';
  if (/message-templates/.test(path)) return 'The message template could not be updated. Please try again.';
  if (/stage|contact-rules|review/.test(path)) return 'The lead status could not be updated. Please try again.';
  return 'The update could not be completed. Please try again.';
}

/** Routes that still run on sample data; they carry a Preview badge. */
const PREVIEW_ROUTES: ReadonlySet<string> = new Set(['/administration']);

const nav = [
  ['/', 'home', 'Home'], ['/leads', 'leads', 'Leads'], ['/calls', 'phone', 'Calls'], ['/appointments', 'appointments', 'Appointments'],
  ['/review', 'review', 'Review Queue'], ['/analytics', 'analytics', 'Analytics'],
  ['/administration', 'administration', 'Administration'],
] as const;

// Inline so there is no icon dependency and both themes inherit currentColor.
const NAV_ICONS: Record<string, ReactNode> = {
  home: <path d="M3 10.2 12 3l9 7.2V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
  phone: <path d="M6.6 3.8 9.4 3.4l1.5 4.1-1.8 1.4a13 13 0 0 0 6 6l1.4-1.8 4.1 1.5-.4 2.8a2.6 2.6 0 0 1-2.6 2.2C10 19.6 4.4 14 4.4 6.4a2.6 2.6 0 0 1 2.2-2.6Z" />,
  leads: <><circle cx="9" cy="8" r="3.2" /><path d="M3 20a6 6 0 0 1 12 0" /><path d="M16 11.2a3 3 0 0 0 0-6" /><path d="M17.5 20a5.5 5.5 0 0 0-2.2-4.4" /></>,
  appointments: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /><path d="m9.5 15 1.8 1.8 3.5-3.6" /></>,
  review: <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.2M12 16.3v.2" /></>,
  analytics: <><path d="M4 20V4" /><path d="M4 20h16" /><rect x="7.5" y="12" width="3" height="5" rx="1" /><rect x="13" y="8" width="3" height="9" rx="1" /></>,
  administration: <><circle cx="12" cy="12" r="3" /><path d="M12 2.8v2.6M12 18.6v2.6M21.2 12h-2.6M5.4 12H2.8M18.5 5.5l-1.8 1.8M7.3 16.7l-1.8 1.8M18.5 18.5l-1.8-1.8M7.3 7.3 5.5 5.5" /></>,
};

function PlayIcon() {
  return <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
    <path d="M7.5 4.8v14.4a1 1 0 0 0 1.53.85l11.2-7.2a1 1 0 0 0 0-1.7L9.03 3.95A1 1 0 0 0 7.5 4.8z" />
  </svg>;
}
function EnvelopeIcon() {
  return <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="5" width="18" height="14" rx="2" /><path d="m4 7 8 6 8-6" />
  </svg>;
}
function MobileMenuIcon({ open }: { open: boolean }) {
  return <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">{open ? <path d="m6 6 12 12M18 6 6 18" /> : <path d="M5 7h14M5 12h14M5 17h14" />}</svg>;
}

function MapPinIcon() {
  return <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 10c0 5.2-8 11-8 11S4 15.2 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" />
  </svg>;
}
function ArrowIcon({ direction }: { direction: 'up' | 'down' }) {
  return <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {direction === 'up' ? <path d="m5 11 5-5 5 5M10 6v9" /> : <path d="m5 9 5 5 5-5M10 14V5" />}
  </svg>;
}

function GripIcon() {
  return <svg viewBox="0 0 16 20" width="14" height="18" fill="currentColor" aria-hidden="true">
    <circle cx="5" cy="5" r="1.2" /><circle cx="11" cy="5" r="1.2" />
    <circle cx="5" cy="10" r="1.2" /><circle cx="11" cy="10" r="1.2" />
    <circle cx="5" cy="15" r="1.2" /><circle cx="11" cy="15" r="1.2" />
  </svg>;
}

function SidebarToggleIcon({ collapsed }: { collapsed: boolean }) {
  return <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
    <path d="M9 4v16" />
    <path d={collapsed ? 'm13 9 3 3-3 3' : 'm16 9-3 3 3 3'} />
  </svg>;
}

function toUsE164(raw: string): string | null {
  // Ten bare digits stay a US number, which is what reception types all day.
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) {
    return digits.length >= 11 && digits.length <= 15 ? `+${digits}` : null;
  }
  const local = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return local.length === 10 ? `+1${local}` : null;
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
         strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  );
}

function NavIcon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
         strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {NAV_ICONS[name]}
    </svg>
  );
}

export function DashboardShell({ user, staff }: { user: StaffUser; staff: StaffMember[] }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [compactViewport, setCompactViewport] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot>(emptySnapshot);
  const [detail, setDetail] = useState<LeadDetail | null>(null);
  const [connection, setConnection] = useState<'loading' | 'live' | 'offline'>('loading');
  const [snapshotLoaded, setSnapshotLoaded] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ message: string; tone: 'success' | 'error' } | null>(null);
  const [selectedLocation, setSelectedLocation] = useState('All Locations');
  const [globalQuery, setGlobalQuery] = useState('');
  const [addingLead, setAddingLead] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const leadId = pathname.match(/^\/leads\/([0-9a-f-]+)/i)?.[1];

  useEffect(() => {
    const media = window.matchMedia('(max-width: 980px)');
    const update = () => setCompactViewport(media.matches);
    update(); media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useVisiblePolling((signal) => {
    dashboardFetch('/api/dashboard/snapshot', { signal })
      .then((response) => response.ok ? response.json() as Promise<Snapshot> : Promise.reject())
      .then((data) => { setSnapshot(data); setSnapshotLoaded(true); setConnection('live'); })
      .catch((error) => { if (error?.name !== 'AbortError') setConnection('offline'); });
  }, [reloadKey]);

  useVisiblePolling((signal) => {
    const requestedLeadId = leadId;
    dashboardFetch(`/api/dashboard/leads/${requestedLeadId}`, { signal })
      .then((response) => {
        if (response.status === 404) { router.replace('/leads'); throw new Error('lead not found'); }
        return response.ok ? response.json() as Promise<LeadDetail> : Promise.reject();
      })
      .then((data) => { setDetail(data); setDetailError(null); })
      .catch((error) => { if (error?.name !== 'AbortError' && error?.message !== 'lead not found') setDetailError(requestedLeadId ?? null); });
  }, [leadId, router, reloadKey], Boolean(leadId));

  function showNotice(message: string, tone: 'success' | 'error' = 'success') {
    setNotice({ message, tone });
    window.setTimeout(() => setNotice(null), 3000);
  }

  async function action(path: string, method: string, body?: unknown, successMessage = 'Saved successfully.') {
    const failureCopy = actionFailureCopy(path);
    try {
      const response = await dashboardFetch(`/api/dashboard/${path}`, {
        method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
      });
      const data = await response.json().catch(() => ({})) as { detail?: string };
      if (!response.ok) {
        throw new Error(clientErrorMessage(data.detail, failureCopy));
      }
      if (successMessage) showNotice(successMessage);
      setReloadKey((value) => value + 1);
      return data;
    } catch (error) {
      showNotice(clientErrorMessage(error instanceof Error ? error.message : '', failureCopy), 'error');
      return null;
    }
  }

  async function addLead(payload: LeadCreateInput) {
    try {
      const response = await dashboardFetch('/api/dashboard/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({})) as Lead & { detail?: string; warning?: string };
      if (!response.ok) throw new Error(clientErrorMessage(data.detail, 'The lead could not be created. Please try again.'));
      const lead = data as Lead;
      // Counts, the board and Today's Work all reload from the server.
      setReloadKey((value) => value + 1);
      setDetail({ lead, caller: null, events: [], messages: [], calls: [], appointments: [], next_visit_id: null, timeline: [], history: [] });
      setAddingLead(false);
      showNotice(`${lead.full_name} was added to the call list.`);
      return true;
    } catch (error) {
      showNotice(clientErrorMessage(error instanceof Error ? error.message : '', 'The lead could not be created. Please try again.'), 'error');
      return false;
    }
  }

  function publishTemplate(id: string, body: string, name: string) {
    setSnapshot((current) => ({
      ...current,
      templates: current.templates.map((template) => String(template.id) === id ? { ...template, body, key: name, name } : template),
    }));
  }

  const visibleSnapshot = useMemo(() => filterSnapshot(snapshot, selectedLocation), [snapshot, selectedLocation]);
  const locations = locationOptions(snapshot.clinics);
  const owners = useMemo(() => Array.from(new Set(['Unassigned', ...staff.map((member) => member.display_name)])), [staff]);
  const moveCard = async (card: LeadCard, stage: LeadStage) => {
    // No generic "Saved" toast: the card may land in another stage than the one it was dropped on.
    const moved = await action(`leads/${card.id}/stage`, 'POST', { stage }, '') as LeadCard | null;
    if (moved) {
      if (moved.stage === stage) showNotice(`${card.full_name} moved to ${statusMeta[stage].label}.`);
      else showNotice(`${card.full_name} stays in ${statusMeta[moved.stage].label}: ${moved.next_step ?? 'the visit status decides this stage'}.`, 'error');
    }
    return moved;
  };
  const currentLead = leadId && detail?.lead.id === leadId ? { id: leadId, full_name: detail.lead.full_name } : null;

  function searchDashboard(event: FormEvent) {
    event.preventDefault();
    const query = globalQuery.trim();
    if (query) router.push(`/leads?view=list&q=${encodeURIComponent(query)}`);
  }

  function toggleNavigation() {
    if (window.matchMedia('(max-width: 980px)').matches) setMobileMenuOpen((current) => !current);
    else setMenuOpen((current) => !current);
  }

  async function signOut() {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => undefined);
    window.location.assign('/auth/login');
  }

  const visibleNav = user.role === 'super_admin' ? nav : nav.filter(([href]) => href !== '/administration');
  const activeLabel = pathname === '/assistant' ? 'Outreach Assistant' : visibleNav.find(([href]) => href === '/' ? pathname === '/' : pathname.startsWith(href))?.[2] ?? 'Lead Workspace';
  const navigationOpen = compactViewport ? mobileMenuOpen : menuOpen;
  const recordUnavailable = Boolean(leadId && detailError === leadId);
  const unavailable = connection === 'offline' || recordUnavailable;
  const canShowData = snapshotLoaded && (!leadId || detail?.lead.id === leadId);
  function retryConnection() {
    setConnection('loading');
    setDetailError(null);
    setReloadKey((value) => value + 1);
  }
  return (
    <div className={`app-shell ${menuOpen ? '' : 'is-collapsed'} ${mobileMenuOpen ? 'mobile-menu-open' : ''}`}>
      <a className="skip-link" href="#main-content">Skip to content</a>
      <aside className="sidebar">
        <div className="sidebar-header">
          <Link href="/" className="brand-mark" aria-label="Perform Practice Solutions home"><svg viewBox="0 0 126 87" aria-hidden="true"><path fill="#ff9919" d="M3 79 62 0 78 43 49 45Z"/><path fill="#00aeef" d="m67 7 59 76-67-12 28-25Z"/><path fill="#151885" stroke="#69d2f6" d="m1 84 45-32 18 22 61 11Z"/></svg></Link>
          <button className="menu-button" type="button" onClick={toggleNavigation}
            aria-label={compactViewport ? (navigationOpen ? 'Close navigation' : 'Open navigation') : (navigationOpen ? 'Collapse navigation' : 'Expand navigation')} title={compactViewport ? (navigationOpen ? 'Close navigation' : 'Open navigation') : (navigationOpen ? 'Collapse navigation' : 'Expand navigation')} aria-expanded={navigationOpen}>
            <span className="desktop-toggle-icon"><SidebarToggleIcon collapsed={!menuOpen} /></span><span className="mobile-toggle-icon"><MobileMenuIcon open={mobileMenuOpen} /></span>
          </button>
        </div>
        <p className="nav-caption">Workspace</p>
        <nav aria-label="Primary navigation">{visibleNav.map(([href, icon, label]) => { const active = href === '/' ? pathname === '/' : pathname.startsWith(href); return <Link className={active ? 'active' : ''} aria-label={label} title={label} aria-current={active ? 'page' : undefined} href={href} key={href} onClick={() => setMobileMenuOpen(false)}><b><NavIcon name={icon} /></b><span>{label}</span>{href === '/review' && snapshot.counts.attention > 0 && <em className="nav-count">{snapshot.counts.attention}</em>}{href === '/calls' && snapshot.calls_today > 0 && <em className="nav-count" title={`${snapshot.calls_today} calls today`}>{snapshot.calls_today}</em>}{PREVIEW_ROUTES.has(href) && <PreviewBadge />}</Link>; })}</nav>
        <div className="sidebar-footer">Your Practice...Optimized</div>
      </aside>
      {mobileMenuOpen && <button className="nav-scrim" type="button" aria-label="Close navigation menu" onClick={() => setMobileMenuOpen(false)} />}
      <div className="workspace">
        <header className="topbar">
          <Link href="/" className="client-logo" aria-label="Perform Practice Solutions home"><span className="sr-only">Perform Practice Solutions</span></Link>
          <div className="product-name">{activeLabel}</div>
          <div className="top-actions">
            <SelectMenu className="location-control" ariaLabel="Filter dashboard by location" value={selectedLocation} onChange={setSelectedLocation} icon={<MapPinIcon />} options={['All Locations', ...locations].map((location) => ({ value: location, label: location }))} />
            <form className="global-search" role="search" onSubmit={searchDashboard}><span aria-hidden="true">⌕</span><input aria-label="Search leads" value={globalQuery} onChange={(event) => setGlobalQuery(event.target.value)} placeholder="Search leads" /></form>
            <ThemeToggle /><span className={`connection ${unavailable ? 'offline' : connection}`} role="status"><i aria-hidden="true" />{unavailable ? 'Offline' : connection === 'live' ? 'Live data' : 'Loading…'}</span><details className="account-menu"><summary className="avatar" title={user.displayName} aria-label={`Account menu for ${user.displayName}`}>{initials(user.displayName)}</summary><div><strong>{user.displayName}</strong><small>Rausch PT staff</small><button type="button" onClick={signOut}>Sign out</button></div></details>
          </div>
        </header>
        <div className="demo-banner"><span className="demo-info" aria-hidden="true">i</span><p><strong>Live Rausch data:</strong> leads, inbound calls, appointments and conversations. Cadence, templates, assistant and administration are demo previews.</p></div>
        <main className="content" id="main-content">{unavailable && !canShowData ? <OfflineState onRetry={retryConnection} /> : <>{unavailable && <div className="connection-notice" role="alert"><p><strong>Updates paused.</strong> You’re viewing the last loaded data. Reconnect before making changes.</p><button className="secondary" type="button" onClick={retryConnection}>Retry connection</button></div>}{renderPage({ path: pathname, view: search.get('view'), chatId: search.get('chat'), snapshot: visibleSnapshot, loading: connection === 'loading', detail, action, role: user.role, location: selectedLocation === 'All Locations' ? null : selectedLocation, locations, owners, reloadKey, openAddLead: () => setAddingLead(true), onMove: moveCard, onTemplatePublished: publishTemplate })}</>}<footer className="demo-footer">Perform Practice Solutions · Rausch Physical Therapy & Wellness</footer></main>
      </div>
      {pathname !== '/assistant' && <AssistantDock currentPath={pathname} currentLead={currentLead} />}
      {notice && <div className={`toast ${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.tone === 'error' ? '!' : '✓'} {notice.message}</div>}
      {addingLead && <AddLeadDialog locations={locations} defaultLocation={selectedLocation === 'All Locations' ? locations[0] : selectedLocation} onAdd={addLead} onClose={() => setAddingLead(false)} />}
    </div>
  );
}

type PageContext = {
  path: string;
  view: string | null;
  chatId: string | null;
  snapshot: Snapshot;
  loading: boolean;
  detail: LeadDetail | null;
  action: DashboardAction;
  role: StaffUser['role'];
  /** Header location, or null for All Locations. */
  location: string | null;
  locations: readonly string[];
  owners: string[];
  reloadKey: number;
  openAddLead: () => void;
  onMove: (card: LeadCard, stage: LeadStage) => Promise<LeadCard | null>;
  onTemplatePublished: (id: string, body: string, name: string) => void;
};

function renderPage({ path, view, chatId, snapshot, loading, detail, action, role, location, locations, owners, reloadKey, openAddLead, onMove, onTemplatePublished }: PageContext) {
  const requestedLeadId = path.match(/^\/leads\/([0-9a-f-]+)/i)?.[1];
  // Narrowed to a non-null LeadDetail so the lead routes below typecheck; the
  // runtime behaviour is unchanged.
  const leadDetail = requestedLeadId && detail && String(detail.lead.id) === requestedLeadId ? detail : null;
  if (requestedLeadId && !leadDetail) return <SkeletonLeadDetail path={path} />;
  if (path === '/') return <HomePage snapshot={snapshot} loading={loading} location={location} reloadKey={reloadKey} />;
  if (path === '/leads') return <LeadsPage mode={view === 'list' ? 'list' : 'board'} defaultLocation={location} locations={locations} owners={owners} onAddLead={openAddLead} onMove={onMove} refreshKey={reloadKey} />;
  if (path === '/calls') return <CallsPage defaultLocation={location} locations={locations} />;
  if (path === '/assistant') return <AssistantPage initialChatId={chatId} />;
  if (path === '/appointments') return <AppointmentsPage snapshot={snapshot} loading={loading} />;
  if (path === '/review') return <ReviewQueue location={location} refreshKey={reloadKey} action={action} />;
  if (path === '/analytics') return <AnalyticsPage snapshot={snapshot} loading={loading} location={location} />;
  if (path.startsWith('/administration') && role !== 'super_admin') return <Empty title="Administrator access required" body="Team members can manage every lead, while organization-wide settings stay protected." />;
  if (path === '/administration') return <AdministrationPage snapshot={snapshot} />;
  if (path === '/administration/cadence') return <GlobalCadencePage snapshot={snapshot} action={action} loading={loading} />;
  if (path === '/administration/templates') return <TemplateStudio snapshot={snapshot} action={action} onPublished={onTemplatePublished} />;
  if (path === '/administration/sms-agent-test') return <SmsTestPage />;
  if (/^\/leads\/[0-9a-f-]+\/calls$/i.test(path)) return <LeadFrame detail={leadDetail!} tab="calls" action={action} role={role}><CallerCallsTab detail={leadDetail!} /></LeadFrame>;
  if (/^\/leads\/[0-9a-f-]+\/conversations\/sms$/i.test(path)) return <LeadFrame detail={leadDetail!} tab="conversations" action={action} role={role}><SmsTab detail={leadDetail!} /></LeadFrame>;
  if (/^\/leads\/[0-9a-f-]+\/conversations\/calls$/i.test(path)) return <LeadFrame detail={leadDetail!} tab="conversations" action={action} role={role}><CallSessionsTab detail={leadDetail!} /></LeadFrame>;
  if (/^\/leads\/[0-9a-f-]+\/cadence$/i.test(path)) return <LeadFrame detail={leadDetail!} tab="cadence" action={action} role={role}>{isDemoRecordId(leadDetail!.lead.id) ? <LeadCadencePage detail={leadDetail!} action={action} role={role} /> : <OutreachSummaryTab detail={leadDetail!} />}</LeadFrame>;
  if (/^\/leads\/[0-9a-f-]+\/appointments$/i.test(path)) return <LeadFrame detail={leadDetail!} tab="appointments" action={action} role={role}><LeadAppointmentsTab detail={leadDetail!} appointmentsFrom={snapshot.appointments_from ?? null} /></LeadFrame>;
  if (/^\/leads\/[0-9a-f-]+\/(?:activity|history)$/i.test(path)) return <LeadFrame detail={leadDetail!} tab="activity" action={action} role={role}><ActivityTab detail={leadDetail!} /></LeadFrame>;
  if (/^\/leads\/[0-9a-f-]+$/i.test(path)) return <LeadFrame detail={leadDetail!} tab="overview" action={action} role={role}><LeadOverview detail={leadDetail!} /></LeadFrame>;
  return <Empty title="Page not found" body="Return to the lead pipeline to continue." />;
}

/** The next few scheduled visits from now on, soonest first. */
function upcomingVisits(snapshot: Snapshot, limit: number) {
  const now = Date.now();
  return snapshot.appointments
    .filter((visit) => visit.status === 'scheduled' && Date.parse(visit.start_utc) >= now)
    .sort((a, b) => a.start_utc.localeCompare(b.start_utc))
    .slice(0, limit);
}

/** Percent of part in whole, 0..100; 0 when there is nothing to compare against. */
function percentOf(part: number, whole: number) {
  return whole > 0 ? Math.min(100, Math.round(part / whole * 100)) : 0;
}

/** Home 'Outreach at a glance': each bar is a real ratio, never a fixed width. */
function OutreachGlance({ snapshot }: { snapshot: Snapshot }) {
  const { total, contacted } = snapshot.lead_stats;
  const deliveryRate = snapshot.metrics?.messages_delivery_rate ?? null;
  const bookedVisits = snapshot.metrics?.booked_appointments ?? 0;
  const stats = [
    { value: String(total), label: `Total referrals · ${contacted} contacted`, bar: percentOf(contacted, total), hint: `${contacted} of ${total} contacted` },
    deliveryRate === null
      ? { value: '—', label: 'Texts sent OK', bar: 0, hint: 'No texts sent yet' }
      : { value: `${deliveryRate}%`, label: 'Texts sent OK', bar: percentOf(deliveryRate, 100), hint: `${deliveryRate}% of texts were accepted by the phone carrier network without an error` },
    { value: String(bookedVisits), label: 'Booked visits', bar: percentOf(bookedVisits, total), hint: `${bookedVisits} booked visits for ${total} referrals` },
  ];
  return <div className="glance-stats">{stats.map((stat) => <div key={stat.label} title={stat.hint}>
    <p><strong>{stat.value}</strong><span>{stat.label}</span></p>
    <i role="img" aria-label={stat.hint}><b style={{ width: `${stat.bar}%` }} /></i>
  </div>)}</div>;
}

function HomePage({ snapshot, loading, location, reloadKey }: { snapshot: Snapshot; loading: boolean; location: string | null; reloadKey: number }) {
  const upcoming = upcomingVisits(snapshot, 3);
  return <><PageTitle title="Practice Overview" subtitle="A clearer view of every referral, follow-up, and appointment." tools={<Link className="primary" href="/leads">View pipeline <ForwardIcon /></Link>} />
    <section className="practice-welcome"><div><h2>More time for care. Less work behind the scenes.</h2><p>Keep your team focused while every referral finds its next step.</p><Link className="primary" href="/leads">Open lead pipeline <ForwardIcon /></Link></div><svg className="welcome-geometry" viewBox="0 0 300 180" fill="none" strokeWidth="1.7" aria-hidden="true"><path stroke="#ff9919" d="M5 180 137 5l36 102"/><path stroke="#00aeef" d="m177 23 121 157M177 23l-4 84 53 73M173 107 31 180"/></svg></section>
    {loading ? <SkeletonTiles /> : <StatusTiles counts={snapshot.counts} />}
    <div className="overview-grid"><TodaysWork location={location} refreshKey={reloadKey} />
      <Panel title="Outreach at a glance">{loading ? <SkeletonRows rows={3} /> : <OutreachGlance snapshot={snapshot} />}</Panel>
    </div>
    <Panel title="Next Appointments">{loading && !snapshot.appointments.length ? <SkeletonRows rows={2} /> : upcoming.length ? <div className="appointment-strip">{upcoming.map((visit) => <Link href={calendarHref({ date: visit.date, appt: visit.id })} key={visit.id}><span className="appointment-icon"><CalendarIcon size={25} /></span><div><small>{new Date(visit.start_utc).toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: CLINIC_TZ})}</small><strong>{time(visit.start_utc)}</strong></div><div className="appointment-person"><span>{visit.patient_name}</span><small>{visit.clinic}<br />{visit.clinician_name ?? 'Unassigned'}</small></div></Link>)}</div> : <Empty title="No upcoming appointments" body="Scheduled appointments will appear here." />}</Panel></>;
}

function SkeletonTiles() {
  return <section className="status-tiles" aria-busy="true">{Array.from({length:5}).map((_,index)=>
    <div className="skeleton-tile" key={index}><span className="skeleton skeleton-circle" /><div><Skeleton w="72px" /><Skeleton w="40px" h={26} /></div></div>)}</section>;
}

function SkeletonLeadDetail({ path }: { path: string }) {
  // Mirrors LeadFrame: breadcrumb, header, tabs, then the two-column body, so
  // the page does not reflow when the record arrives.
  const route = path.endsWith('/cadence') ? 'cadence' : /\/(?:activity|history)$/.test(path) ? 'activity' : path.endsWith('/appointments') ? 'appointments' : path.includes('/conversations/calls') ? 'calls' : path.includes('/conversations/sms') ? 'sms' : path.endsWith('/calls') ? 'callerCalls' : 'overview';
  const panels: Record<string, { left: string; right: string; lower?: string }> = {
    overview: { left: 'Lead information', right: 'Next action', lower: 'Notes' },
    cadence: { left: 'Outreach schedule', right: 'Contact rules' },
    activity: { left: 'Activity timeline', right: 'Record details' },
    appointments: { left: 'Next visit', right: 'Appointment preferences', lower: 'Booking history' },
    sms: { left: 'SMS conversation', right: 'Conversation context', lower: 'Safety' },
    calls: { left: 'Call sessions', right: 'Call transcript', lower: 'Call context' },
    callerCalls: { left: 'All calls', right: 'Caller details' },
  };
  const layout = panels[route];
  return <div aria-busy="true" aria-label={`Loading lead ${route}`}>
    <div className="breadcrumbs"><Skeleton w="96px" /><Skeleton w="88px" /><Skeleton w="120px" /></div>
    <section className="lead-header">
      <span className="skeleton skeleton-avatar" />
      <div className="lead-identity"><Skeleton w="180px" h={26} /><Skeleton w="140px" /></div>
      <Skeleton w="104px" h={30} /><Skeleton w="126px" h={30} />
      <div className="record-actions"><Skeleton w="132px" h={40} /><Skeleton w="112px" h={40} /></div>
    </section>
    <nav className="record-tabs">{['Overview','Calls','Conversations','Cadence','Appointments','Activity'].map((tab)=>
      <span key={tab}><Skeleton w={`${tab.length * 8 + 12}px`} /></span>)}</nav>
    <div className={`${route === 'overview' ? 'stack' : 'two-col wide-left'} skeleton-lead-${route}`}>
      <div className="stack">
        <Panel title={layout.left}><SkeletonRows rows={route === 'overview' ? 3 : 5} /></Panel>
      </div>
      <div className="stack"><Panel title={layout.right}><SkeletonRows rows={3} /></Panel>{layout.lower && <Panel title={layout.lower}><SkeletonRows rows={2} /></Panel>}</div>
    </div>
  </div>;
}

/** Leads created per clinic day over the trailing fortnight; days with none stay as zero. */
function leadMovementSeries(stats: LeadStats) {
  const points = stats.created_by_day.map(({ day, count }) => ({
    label: new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: CLINIC_TZ }),
    value: count,
  }));
  return { points, max: Math.max(...points.map((point) => point.value), 0) };
}

/** CSV of every case (all time) for the chosen location, built by the server. */
function exportReportHref(location: string | null) {
  const params = new URLSearchParams({ date: 'all' });
  if (location) params.set('location', location);
  return `/api/crm/cards/export?${params.toString()}`;
}

function AnalyticsPage({ snapshot, loading, location }: { snapshot: Snapshot; loading: boolean; location: string | null }) {
  const total = Object.values(snapshot.counts).reduce((sum, value) => sum + value, 0);
  const m = snapshot.metrics;
  const pct = (value: number | null | undefined) => (value === null || value === undefined ? '—' : `${value}%`);
  const num = (value: number | null | undefined) => (value === null || value === undefined ? '—' : value.toLocaleString());
  const movement = leadMovementSeries(snapshot.lead_stats);
  if (loading) return <div aria-busy="true" aria-label="Loading analytics"><PageTitle title="Analytics" subtitle="Loading pipeline movement and outreach outcomes…" /><SkeletonTiles /><div className="two-col"><Panel title="Leads created · last 14 days"><SkeletonRows rows={4} /></Panel><Panel title="Cadence outcomes"><SkeletonRows rows={4} /></Panel></div><Panel title="Operational indicators"><SkeletonRows rows={3} /></Panel></div>;
  return <><PageTitle title="Analytics" subtitle="A concise view of pipeline movement and outreach outcomes." tools={<a className="primary" href={exportReportHref(location)} download>Export report</a>} /><StatusTiles counts={snapshot.counts} />
    <div className="two-col"><Panel title="Leads created · last 14 days">{movement.max === 0 ? <Empty title="No leads yet" body="Leads created in the last fourteen days will appear here." /> : <><div className="bar-chart" role="img" aria-label={`Leads created by day. Maximum ${movement.max}.`}>{movement.points.map((point)=><span className="bar" key={point.label} style={{height:`${Math.round(point.value / movement.max * 100)}%`}}><span className="sr-only">{point.label}: {point.value}</span></span>)}</div><div className="axis"><span>{movement.points[0]?.label}</span><span>{movement.points[movement.points.length-1]?.label}</span></div></>}</Panel><Panel title="Cadence outcomes"><Metric label={`Calls reaching a person · ${ACTIVITY_WINDOW_LABEL}`} value={pct(m?.calls_reached_rate)} width={`${m?.calls_reached_rate ?? 0}%`} /><Metric label={`SMS sent without error · ${ACTIVITY_WINDOW_LABEL}`} value={pct(m?.messages_delivery_rate)} width={`${m?.messages_delivery_rate ?? 0}%`} /><Metric label="Booked leads" value={pct(m?.booked_rate)} width={`${m?.booked_rate ?? 0}%`} /><Metric label="Needs review" value={`${snapshot.counts.attention}`} width={`${m?.review_rate ?? 0}%`} tone="amber" /></Panel></div>
    <Panel title="Operational indicators"><div className="metric-grid"><Stat label="Total leads" value={String(total)} trend={`${snapshot.counts.closed} closed`} /><Stat label="Booked visits" value={num(m?.booked_appointments)} trend={`${snapshot.counts.booked} booked leads`} /><Stat label={`SMS sent · ${ACTIVITY_WINDOW_LABEL}`} value={num(m?.messages_sent)} trend={`${num(m?.messages_delivered)} sent without error`} /><Stat label="SMS queued" value={num(m?.messages_pending)} trend={m?.messages_failed ? `${m.messages_failed} failed` : "none failed"} /><Stat label={`Calls completed · ${ACTIVITY_WINDOW_LABEL}`} value={num(m?.calls_completed)} trend={pct(m?.calls_completion_rate)} /><Stat label="Review rate" value={pct(m?.review_rate)} trend={`${snapshot.counts.attention} of ${total}`} /></div></Panel></>;
}

function AdministrationPage({ snapshot }: { snapshot: Snapshot }) {
  const cards: Array<{ href: string; icon: string; title: string; body: string; preview: boolean }> = [
    { href: '/administration/cadence', icon: 'CD', title: 'Global Cadence Studio', body: 'Preview of an eight-step outreach sequence.', preview: true },
    { href: '/administration/templates', icon: 'SM', title: 'SMS Template Studio', body: 'Manage reusable SMS templates and global cadence messages.', preview: true },
    { href: '/administration/sms-agent-test', icon: 'TX', title: 'SMS agent test', body: 'Text Elliot as a made-up patient. Sandbox: nothing is texted or saved.', preview: false },
    { href: '/appointments', icon: 'BK', title: 'Appointments', body: 'Live calendar of visits booked by the AI agents.', preview: false },
    { href: '/review', icon: 'RV', title: 'Review & Reconciliation', body: 'Resolve uncertain outreach results before trying again.', preview: false },
    { href: '/analytics', icon: 'AU', title: 'Audit & Reporting', body: 'Monitor activity, delivery, and operational results.', preview: false },
  ];
  return <><PageTitle title="Administration" subtitle="Manage organization-wide outreach settings." preview /><div className="admin-grid">{cards.map(({ href, icon, title, body, preview }) => <Link className="admin-card" href={href} key={href}><b>{icon}</b><div><h2>{title}{preview && <PreviewBadge />}</h2><p>{body}</p></div><span>→</span></Link>)}</div><Alert>Cards marked Preview use sample data and do not change real outreach yet.</Alert><div className="metric-grid"><Stat label="Cadence steps" value={String(snapshot.cadence.length)} /><Stat label="SMS templates" value={String(snapshot.templates.length)} /><Stat label="Review queue" value={String(snapshot.system.review_queue ?? 0)} /><Stat label="Pending updates" value={String(snapshot.system.provider_queue ?? 0)} /></div></>;
}

function GlobalCadencePage({ snapshot, action, loading }: { snapshot: Snapshot; action: DashboardAction; loading: boolean }) {
  return <><PageTitle title="Global Cadence Studio" subtitle="Build, compare, and activate audited outreach versions." preview /><Alert>New leads start on the active version. Leads already in outreach stay on the version they started.</Alert>
    <CadenceStudio action={action} templates={snapshot.templates} loading={loading && !snapshot.cadence.length} />
  </>;
}

function CadenceStudio({ action, templates, loading = false }: { action: DashboardAction; templates: Array<Record<string, unknown>>; loading?: boolean }) {
  const [versions, setVersions] = useState<CadenceVersion[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [fetching, setFetching] = useState(true);
  const [creating, setCreating] = useState(false);
  const [activating, setActivating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [hardDeleting, setHardDeleting] = useState<number | null>(null);
  const [updatingStep, setUpdatingStep] = useState<number | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    dashboardFetch('/api/dashboard/cadence-versions', { signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<{ versions: CadenceVersion[] }> : Promise.reject())
      .then((data) => {
        setVersions(data.versions);
        const scoped = data.versions;
        const preferred = scoped.filter((version) => version.status !== 'deleted');
        setSelectedId((current) => scoped.some((version) => version.id === current)
          ? current
          : (preferred.find((version) => version.status === 'draft') ?? preferred.find((version) => version.status === 'active') ?? preferred[0])?.id ?? null);
        setError('');
      })
      .catch((cause) => { if (cause?.name !== 'AbortError') setError('Cadence versions could not be loaded.'); })
      .finally(() => setFetching(false));
    return () => controller.abort();
  }, [refresh]);

  const scoped = versions.filter((version) => version.status !== 'deleted');
  const deleted = versions.filter((version) => version.status === 'deleted');
  const selectable = [...scoped, ...deleted];
  const selected = selectable.find((version) => version.id === selectedId) ?? scoped[0];
  const source = selected ?? versions.find((version) => version.status === 'active' && version.scope === 'global');

  async function cloneVersion(sourceVersion: CadenceVersion | undefined = source) {
    if (!sourceVersion || creating) return;
    setCreating(true);
    try {
      const created = await action('cadence-versions', 'POST', {
        source_version_id: sourceVersion.id,
      }) as unknown as CadenceVersion | null;
      if (created?.id) {
        setVersions((current) => [...current, created]);
        setSelectedId(created.id);
      }
    } finally {
      setCreating(false);
    }
  }

  async function saveName() {
    if (!selected || !renameValue.trim() || renaming) return;
    setRenaming(true);
    try {
      const renamed = await action(`cadence-versions/${selected.id}/name`, 'PATCH', { name: renameValue.trim() }) as unknown as CadenceVersion | null;
      if (renamed?.id) {
        setVersions((current) => current.map((version) => version.id === renamed.id ? renamed : version));
        setRenameValue('');
      }
    } finally {
      setRenaming(false);
    }
  }

  async function deleteVersion() {
    if (!selected || selected.status === 'active' || deleting) return;
    if (!window.confirm(`Delete ${selected.name}? It will remain available in Deleted versions for audit history.`)) return;
    setDeleting(true);
    try {
      const removed = await action(`cadence-versions/${selected.id}`, 'DELETE') as unknown as CadenceVersion | null;
      if (removed?.status === 'deleted') {
        setSelectedId(scoped.find((version) => version.id !== selected.id)?.id ?? null);
        setRefresh((value) => value + 1);
      }
    } finally {
      setDeleting(false);
    }
  }

  async function activatePreviousVersion() {
    if (!selected || selected.status !== 'archived' || activating) return;
    if (!window.confirm(`Activate ${selected.name}?\n\nNew leads will start on it. Leads already in outreach stay on the version they started with.`)) return;
    setActivating(true);
    try {
      if (await action(`cadence-versions/${selected.id}/activate`, 'POST')) {
        setRefresh((value) => value + 1);
      }
    } finally {
      setActivating(false);
    }
  }

  async function togglePublishedStep(step: CadenceStep, enabled: boolean) {
    if (!step.id || updatingStep !== null) return;
    setUpdatingStep(step.id);
    try {
      const updated = await action(`cadence-steps/${step.id}`, 'PATCH', { is_active: enabled });
      if (updated) {
        setVersions((current) => current.map((version) => version.id === selected.id
          ? { ...version, steps: version.steps.map((item) => item.id === step.id ? { ...item, is_active: enabled } : item) }
          : version));
      }
    } finally {
      setUpdatingStep(null);
    }
  }

  async function permanentlyDeleteVersion(version: CadenceVersion) {
    if (version.status !== 'deleted' || hardDeleting !== null) return;
    if (!window.confirm(`Permanently delete ${version.name}?\n\nThis removes its cadence steps and message copy and cannot be undone.`)) return;
    setHardDeleting(version.id);
    try {
      const removed = await action(`cadence-versions/${version.id}/permanent`, 'DELETE');
      if (removed?.status === 'permanently_deleted') {
        setVersions((current) => current.filter((item) => item.id !== version.id));
        if (selectedId === version.id) setSelectedId(scoped[0]?.id ?? null);
        setRefresh((value) => value + 1);
      }
    } finally {
      setHardDeleting(null);
    }
  }

  if (loading || fetching) return <Panel title="Loading cadence versions"><SkeletonRows rows={5} /></Panel>;
  if (error) return <Panel title="Cadence unavailable"><Alert tone="warning">{error}</Alert><button className="secondary" type="button" onClick={() => { setFetching(true); setRefresh((value) => value + 1); }}>Retry connection</button></Panel>;

  if (!selected) return <Panel><Empty title="No cadence configured" body="Create and seed an active global cadence before adding versions." /></Panel>;

  return <div className="cadence-version-layout"><section className="cadence-studio">
    <div className="version-tabs" role="group" aria-label="Global cadence versions">
      {scoped.map((version) => <button type="button" aria-pressed={version.id === selected.id} className={version.id === selected.id ? 'selected' : ''} onClick={() => setSelectedId(version.id)} key={version.id}><span>{version.name}</span><small>{cadenceStatusLabel(version.status)}</small></button>)}
      <button className="add-version" type="button" disabled={creating} onClick={() => cloneVersion()}>{creating ? 'Creating…' : '+ Add version'}</button>
    </div>
    <div className="version-toolbar"><div>{renameValue ? <label className="version-name-editor"><span className="sr-only">Version name</span><input autoFocus value={renameValue} maxLength={120} onChange={(event) => setRenameValue(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') saveName(); if (event.key === 'Escape') setRenameValue(''); }} /></label> : <strong>{selected.name}</strong>}<small>{selected.status === 'deleted' ? 'This complete version is retained and can be reused as a new draft.' : 'Use the Status column to enable or disable steps. Create a draft for timing, channel, or wording changes.'}</small></div><div className="version-toolbar-actions">{renameValue ? <><button className="secondary" type="button" disabled={renaming || !renameValue.trim()} onClick={saveName}>{renaming ? 'Saving…' : 'Save name'}</button><button className="secondary" type="button" onClick={() => setRenameValue('')}>Cancel</button></> : <button className="secondary" type="button" onClick={() => setRenameValue(selected.name)}>Rename</button>}{selected.status === 'deleted' ? <button className="primary" type="button" disabled={creating} onClick={() => cloneVersion(selected)}>{creating ? 'Creating…' : 'Reuse as new draft'}</button> : <button className="danger-button" type="button" disabled={selected.status === 'active' || deleting} onClick={deleteVersion}>{deleting ? 'Deleting…' : 'Delete version'}</button>}</div></div>
    {selected.status === 'draft'
      ? <CadenceEditor key={`${selected.id}-${selected.name}`} version={selected} templates={templates} action={action} onChanged={() => setRefresh((value) => value + 1)} />
      : <div className="two-col wide-left"><Panel title={selected.name}><CadenceStepsTable steps={selected.steps} onToggle={selected.status === 'deleted' ? undefined : togglePublishedStep} updatingStep={updatingStep} /></Panel><div className="stack"><Panel title="Version details"><dl className="detail-list"><div><dt>Status</dt><dd><StatusText status={cadenceStatusLabel(selected.status)} /></dd></div><div><dt>Version</dt><dd>v{selected.version_number}</dd></div><div><dt>Scope</dt><dd>Global default</dd></div><div><dt>Steps</dt><dd>{selected.steps.length}</dd></div></dl><div className="version-detail-actions">{selected.status === 'archived' && <button className="primary full" type="button" disabled={activating} onClick={activatePreviousVersion}>{activating ? 'Activating…' : 'Activate this version'}</button>}<button className={selected.status === 'archived' ? 'secondary full' : 'primary full'} type="button" disabled={creating || activating} onClick={() => cloneVersion(selected)}>{creating ? 'Creating…' : selected.status === 'deleted' ? 'Reuse as new draft' : 'Create editable draft'}</button></div><p className="control-note">Status changes apply when this version starts or restarts. Current lead schedules stay unchanged. Create a draft for every other edit.</p></Panel><Panel title="Guardrails"><ul className="check-list"><li>✓ DNC enforced</li><li>✓ Call opt-out enforced</li><li>✓ Business-hour windows</li><li>✓ Audited changes</li></ul></Panel></div></div>}
  </section><aside className="deleted-versions"><header><div><h2>Deleted versions</h2><p>Review, reuse, or permanently remove</p></div><span>{deleted.length}</span></header>{deleted.length ? <div className="deleted-version-list">{deleted.map((version) => <article className={version.id === selected.id ? 'selected' : ''} key={version.id}><button type="button" className="deleted-version-select" aria-pressed={version.id === selected.id} onClick={() => { setSelectedId(version.id); setRenameValue(''); }}><strong>{version.name}</strong><small>Deleted {version.deleted_at ? date(version.deleted_at) : 'recently'}</small><span>v{version.version_number} · {version.steps.length} steps</span></button>{<button className="permanent-delete" type="button" disabled={hardDeleting !== null} onClick={() => permanentlyDeleteVersion(version)} aria-label={`Permanently delete ${version.name}`}>{hardDeleting === version.id ? 'Deleting…' : 'Permanently delete'}</button>}</article>)}</div> : <p className="deleted-empty">Deleted cadence versions will appear here.</p>}</aside></div>;
}

function cadenceStatusLabel(status: CadenceVersion['status']) {
  return status === 'draft' ? 'Draft' : status === 'archived' ? 'Previous' : humanize(status);
}

function CadenceStepsTable({ steps, onToggle, updatingStep }: { steps: CadenceStep[]; onToggle?: (step: CadenceStep, enabled: boolean) => Promise<void>; updatingStep?: number | null }) {
  return <DataTable heads={['Step','Day','Action','Channel','Status']}>{steps.map((step,index)=><tr key={step.id ?? index}><td><span className="step-number">{index+1}</span></td><td>Day {step.day_offset}</td><td><strong>{cadenceStepName(step)}</strong>{step.channel === 'sms' && <small className="step-copy">{step.sms_body}</small>}</td><td>{step.channel === 'call' ? 'Phone call' : 'Text message'}</td><td>{onToggle ? <label className="cadence-status-toggle"><input type="checkbox" checked={step.is_active} disabled={updatingStep !== null} onChange={(event) => void onToggle(step, event.target.checked)} /><span>{updatingStep === step.id ? 'Saving…' : step.is_active ? 'Active' : 'Disabled'}</span></label> : <StatusText status={step.is_active ? 'Active' : 'Disabled'} />}</td></tr>)}</DataTable>;
}

function CadenceEditor({ version, templates, action, onChanged }: { version: CadenceVersion; templates: Array<Record<string, unknown>>; action: DashboardAction; onChanged: (activated: boolean) => void }) {
  const [name, setName] = useState(version.name);
  const [steps, setSteps] = useState<CadenceStep[]>(() => version.steps.map((step) => ({ ...step, description: cadenceStepName(step) })));
  const [selectedStep, setSelectedStep] = useState(0);
  const [draggingStep, setDraggingStep] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const step = steps[selectedStep];
  const savedTemplates = templates.filter((template) => Boolean(template.deletable) && Boolean(template.is_active) && String(template.body ?? '').trim());
  const valid = Boolean(name.trim()) && steps.some((step) => step.is_active) && steps.every((step) => cadenceActionDescription(step.description) && step.description.length <= 300 && (step.channel !== 'sms' || step.sms_body?.trim()));
  function update(index: number, change: Partial<CadenceStep>) { setSteps((current) => current.map((step,position) => position === index ? { ...step, ...change, description: cadenceStepName({ ...step, ...change }) } : step)); }
  function reorder(from: number, to: number) {
    if (from === to || to < 0 || to >= steps.length) return;
    setSteps((current) => reorderCadenceSteps(current, from, to));
    setSelectedStep(to);
  }
  function move(index: number, offset: number) { reorder(index, index + offset); }
  function addStep() { setSteps((current) => [...current, { step_order: current.length, day_offset: current.at(-1)?.day_offset ?? 0, channel: 'call', description: cadenceStepName({ day_offset: current.at(-1)?.day_offset ?? 0, description: 'Scheduling call' }), is_active: true, sms_body: null }]); setSelectedStep(steps.length); }
  function deleteStep() { if (steps.length === 1) return; setSteps((current) => current.filter((_, position) => position !== selectedStep)); setSelectedStep((current) => Math.max(0, Math.min(current, steps.length - 2))); }
  async function save(activate: boolean) {
    if (!valid || saving) return;
    if (activate && !window.confirm('Activate this version?\n\nNew leads will start on it. Leads already in outreach stay on the version they started with.')) return;
    setSaving(true);
    try {
      const saved = await action(`cadence-versions/${version.id}`, 'PUT', { name: name.trim(), steps: steps.map((step) => ({ day_offset: step.day_offset, channel: step.channel, description: cadenceStepName(step), is_active: step.is_active, sms_body: step.channel === 'sms' ? step.sms_body : null })) });
      if (saved && (!activate || await action(`cadence-versions/${version.id}/activate`, 'POST'))) onChanged(activate);
    } finally { setSaving(false); }
  }
  return <Panel title="Draft cadence editor"><div className="cadence-editor">
    <label className="field-label">Version name<input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} /></label>
    <div className="plan-builder"><aside className="plan-step-nav"><header><div><strong>Plan steps</strong><small>Drag to reorder or select a step to edit</small></div><span>{steps.length}</span></header><div>{steps.map((item,index)=><button
      type="button"
      draggable
      className={`${index===selectedStep?'selected ':''}${draggingStep===index?'is-dragging ':''}${dropTarget===index&&draggingStep!==index?'drop-target':''}`.trim()}
      aria-pressed={index===selectedStep}
      aria-label={`Step ${index + 1}: ${item.description}. Day ${item.day_offset}. Drag to reorder.`}
      onClick={()=>setSelectedStep(index)}
      onDragStart={(event)=>{event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',String(index));setDraggingStep(index);setDropTarget(index);}}
      onDragEnter={()=>setDropTarget(index)}
      onDragOver={(event)=>{event.preventDefault();event.dataTransfer.dropEffect='move';setDropTarget(index);}}
      onDrop={(event)=>{event.preventDefault();const from=Number(event.dataTransfer.getData('text/plain'));if(Number.isInteger(from))reorder(from,index);setDraggingStep(null);setDropTarget(null);}}
      onDragEnd={()=>{setDraggingStep(null);setDropTarget(null);}}
      key={item.id ?? index}
    ><span className="plan-step-number">{index+1}</span><div><strong>{item.description || `Step ${index+1}`}</strong><small>Day {item.day_offset} · {item.channel==='call'?'Phone call':'Text message'}{item.is_active?'':' · Disabled'}</small></div><span className="plan-drag-handle"><GripIcon /></span></button>)}</div><button className="secondary full" type="button" onClick={addStep}>+ Add step</button></aside>
      {step && <fieldset className="plan-step-detail"><legend className="sr-only">Edit step {selectedStep+1}</legend><header><div><span>Step {selectedStep+1}</span><h3>{step.description || 'Untitled step'}</h3></div><label className="enabled-check"><input type="checkbox" checked={step.is_active} onChange={(event)=>update(selectedStep,{is_active:event.target.checked})} />Enabled</label></header>
        <div className="step-fields"><label>Day<input type="number" min="0" max="365" value={step.day_offset} onChange={(event)=>update(selectedStep,{day_offset:Number(event.target.value)})} /></label><div className="step-select-field"><span>Channel</span><SelectMenu ariaLabel={`Channel for step ${selectedStep + 1}`} value={step.channel} onChange={(value)=>update(selectedStep,{channel:value as 'call'|'sms',sms_body:value==='sms'?(step.sms_body??''):null})} options={[{ value: 'call', label: 'Phone call' }, { value: 'sms', label: 'Text message' }]} /></div><label className="step-action">Action description<input value={cadenceActionDescription(step.description)} maxLength={290} onChange={(event)=>update(selectedStep,{description:event.target.value})} /></label>
          {step.channel==='sms'&&<div className="step-message"><div className="step-message-toolbar"><label htmlFor={`step-message-${version.id}-${selectedStep}`}>Text message</label>{savedTemplates.length ? <SelectMenu className="template-import" ariaLabel={`Import a saved template into step ${selectedStep + 1}`} value="" onChange={(value)=>{const template=savedTemplates.find((item)=>String(item.id)===value);if(template)update(selectedStep,{sms_body:String(template.body)});}} options={[{value:'',label:'Import saved template'},...savedTemplates.map((template)=>({value:String(template.id),label:smsTemplateName(template)}))]} /> : <small>No saved templates available</small>}</div><textarea id={`step-message-${version.id}-${selectedStep}`} value={step.sms_body??''} maxLength={1600} onChange={(event)=>update(selectedStep,{sms_body:event.target.value})} /></div>}
        </div><footer><div className="step-reorder"><button type="button" className="icon-button" disabled={selectedStep===0} onClick={()=>move(selectedStep,-1)}><ArrowIcon direction="up" />Move earlier</button><button type="button" className="icon-button" disabled={selectedStep===steps.length-1} onClick={()=>move(selectedStep,1)}><ArrowIcon direction="down" />Move later</button></div><button type="button" className="icon-button danger" disabled={steps.length===1} onClick={deleteStep}>Delete step</button></footer></fieldset>}
    </div><div className="editor-actions"><button className="secondary" type="button" disabled={!valid||saving} onClick={()=>save(false)}>{saving?'Saving…':'Save draft'}</button><button className="primary" type="button" disabled={!valid||saving} onClick={()=>save(true)}>{saving?'Saving…':'Activate version'}</button></div>
  </div></Panel>;
}

function TemplateStudio({ snapshot, action, onPublished }: { snapshot: Snapshot; action: DashboardAction; onPublished: (id: string, body: string, name: string) => void }) {
  const templates = snapshot.templates;
  const [selectedId, setSelectedId] = useState(String(snapshot.templates[0]?.id ?? ''));
  const [draftBodies, setDraftBodies] = useState<Record<string, string>>({});
  const [draftNames, setDraftNames] = useState<Record<string, string>>({});
  const [publishing, setPublishing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Reusable copy and live cadence messages are different things: the first is
  // freely editable, the second belongs to a published version and changing it
  // here would alter what live leads receive with no new version to show for it.
  const reusable = templates.filter((item) => item.cadence_step_id == null && item.cadence_version_id == null);
  const cadenceMessages = templates.filter((item) => item.cadence_step_id != null);
  const cadenceVersionName = String(cadenceMessages[0]?.version_name ?? 'active cadence');
  const selected = templates.find((item) => String(item.id) === selectedId) ?? reusable[0] ?? templates[0];
  const locked = Boolean(selected && selected.cadence_step_id != null);
  const id = String(selected?.id ?? '');
  const original = String(selected?.body ?? '');
  const originalName = smsTemplateName(selected);
  const body = draftBodies[id] ?? original;
  const name = draftNames[id] ?? originalName;
  const dirty = !locked && (body !== original || name.trim() !== originalName);
  function discard() {
    setDraftBodies((current) => { const next = { ...current }; delete next[id]; return next; });
    setDraftNames((current) => { const next = { ...current }; delete next[id]; return next; });
  }
  async function publish() {
    if (!selected || !dirty || publishing || !name.trim() || !body.trim()) return;
    setPublishing(true);
    try {
      const updated = await action(`message-templates/${selected.id}`,'PATCH',{name:name.trim(),body});
      if (updated) {
        onPublished(id, body, name.trim());
        discard();
      }
    } finally { setPublishing(false); }
  }
  async function createTemplate(templateName: string, templateBody: string) {
    const created = await action('message-templates', 'POST', { name: templateName, body: templateBody });
    if (!created?.id) return false;
    setSelectedId(String(created.id));
    setAdding(false);
    return true;
  }
  async function deleteTemplate() {
    if (!selected || !Boolean(selected.deletable) || deleting) return;
    if (!window.confirm(`Permanently delete ${originalName}?\n\nThis saved template cannot be recovered.`)) return;
    setDeleting(true);
    try {
      const removed = await action(`message-templates/${selected.id}`, 'DELETE');
      if (removed?.status === 'permanently_deleted') setSelectedId(String(templates.find((item) => item.id !== selected.id)?.id ?? ''));
    } finally { setDeleting(false); }
  }
  return <><PageTitle title="SMS Template Studio" subtitle="Manage reusable message copy for patient outreach." preview tools={<><button className="secondary" type="button" disabled={!dirty || publishing} onClick={discard}>Discard changes</button><button className="primary" type="button" disabled={!dirty || publishing || !body.trim() || !name.trim()} onClick={publish}>{publishing ? 'Publishing…' : 'Publish changes'}</button></>} /><Alert>Reusable templates are your own copy, ready to import into a cadence draft. Cadence messages belong to the published cadence and are locked here — change them by creating a draft in Cadence Studio.</Alert>
    <div className="template-layout"><Panel title="Templates"><div className="template-list-actions"><p>{templates.length} saved message{templates.length === 1 ? '' : 's'}</p><button className="secondary" type="button" onClick={() => setAdding(true)}>+ Add template</button></div><p className="template-group-label">Reusable templates</p>{reusable.length ? reusable.map((item) => <button type="button" className={`template-item ${selected?.id === item.id ? 'selected' : ''}`} key={String(item.id)} onClick={() => setSelectedId(String(item.id))}><span><EnvelopeIcon /></span><div><strong>{smsTemplateName(item)}</strong><small>{item.cadence_step_id ? `Day ${String(item.day_offset ?? '')} · locked` : 'Reusable'}</small></div></button>) : <p className="control-note">No reusable templates yet.</p>}<p className="template-group-label">Cadence messages · {cadenceVersionName}</p>{cadenceMessages.map((item) => <button type="button" className={`template-item ${selected?.id === item.id ? 'selected' : ''}`} key={String(item.id)} onClick={() => setSelectedId(String(item.id))}><span><EnvelopeIcon /></span><div><strong>{smsTemplateName(item)}</strong><small>{item.cadence_step_id ? `Day ${String(item.day_offset ?? '')} · locked` : 'Reusable'}</small></div></button>)}</Panel><Panel title={selected ? name || 'Untitled template' : 'SMS template'}>{selected ? <>{locked && <Alert tone="warning">This message is part of {cadenceVersionName} and is locked. Create an editable draft in Cadence Studio to change it.</Alert>}<label className="field-label">Template name<input value={name} maxLength={120} readOnly={locked} onChange={(event)=>setDraftNames((current)=>({...current,[id]:event.target.value}))} /></label><label className="field-label template-body-field">Message body<textarea value={body} readOnly={locked} onChange={(event)=>setDraftBodies((current)=>({...current,[id]:event.target.value}))} maxLength={1600} /></label><div className="editor-footer"><StatusText status={locked ? 'Locked' : body.trim() && name.trim() ? 'Ready to publish' : 'Needs content'} /><span>{body.length} / 1600</span></div></> : <Empty title="Choose a template" body="Select a message from the template list." />}</Panel><div className="stack"><Panel title="Preview"><div className="phone-preview"><small>Template preview</small><p>{body.replace('{{first_name}}','Patient').replace('{{location}}','Preferred location')}</p></div></Panel><Panel title="Template settings"><dl className="detail-list"><div><dt>Channel</dt><dd>Text message</dd></div><div><dt>Type</dt><dd>{locked ? `Cadence message · ${cadenceVersionName}` : 'Reusable template'}</dd></div><div><dt>Editable</dt><dd><StatusText status={locked ? 'Locked' : 'Yes'} /></dd></div></dl>{selected && <><button className="danger-button full" type="button" disabled={!Boolean(selected.deletable) || deleting} onClick={deleteTemplate}>{deleting ? 'Deleting…' : 'Permanently delete'}</button>{!Boolean(selected.deletable) && <p className="control-note">Cadence messages stay protected here. Remove their step from a cadence draft instead.</p>}</>}</Panel></div></div>{adding && <NewTemplateDialog onClose={() => setAdding(false)} onCreate={createTemplate} />}</>;
}

function smsTemplateName(template: Record<string, unknown> | undefined) {
  if (!template) return '';
  const raw = String(template.name ?? template.key ?? 'SMS template');
  const generated = raw.match(/^step_(\d+)_[0-9a-f]{12}$/i);
  if (generated) return `Step ${generated[1]}`;
  return raw.replaceAll('_', ' ').replace(/^day\s*(\d+)\s+sms$/i, 'Day $1 SMS').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function NewTemplateDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (name: string, body: string) => Promise<boolean> }) {
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  async function submit(event: FormEvent) { event.preventDefault(); if (!name.trim() || !body.trim() || saving) return; setSaving(true); if (!await onCreate(name.trim(), body.trim())) setSaving(false); }
  return <ModalShell className="template-dialog" labelId="new-template-title" onClose={onClose}><header><div><h2 id="new-template-title">Add SMS template</h2><p>Create reusable message copy for the outreach team.</p></div><button className="close-button" type="button" onClick={onClose} aria-label="Close template dialog">×</button></header><form onSubmit={submit}><label className="field-label">Template name<input autoFocus value={name} maxLength={120} onChange={(event) => setName(event.target.value)} /></label><label className="field-label">Message body<textarea value={body} maxLength={1600} onChange={(event) => setBody(event.target.value)} /></label><footer><button className="secondary" type="button" onClick={onClose}>Cancel</button><button className="primary" type="submit" disabled={saving || !name.trim() || !body.trim()}>{saving ? 'Adding…' : 'Add template'}</button></footer></form></ModalShell>;
}

/** Lead workspace tabs. 'Calls (N)' lists every call of the caller and only shows once there is one. */
function recordTabs(id: string, callCount: number): Array<[key: string, label: string, href: string]> {
  return [
    ['overview', 'Overview', `/leads/${id}`],
    ...(callCount > 0 ? [['calls', `Calls (${callCount})`, `/leads/${id}/calls`] as [string, string, string]] : []),
    ['conversations', 'Conversations', `/leads/${id}/conversations/sms`],
    ['cadence', 'Cadence', `/leads/${id}/cadence`],
    ['appointments', 'Appointments', `/leads/${id}/appointments`],
    ['activity', 'Activity', `/leads/${id}/activity`],
  ];
}

function LeadFrame({ detail, tab, action, role, children }: { detail: LeadDetail; tab: string; action: DashboardAction; role: StaffUser['role']; children: ReactNode }) {
  const lead = detail.lead;
  const id = String(lead.id);
  const stage = String(lead.stage ?? 'cadence') as LeadStage;
  const phone = String(lead.phone_e164 ?? lead.phone ?? 'No phone recorded');
  const numberBlock = (lead.number_block ?? null) as NumberBlock | null;
  const [unblocking, setUnblocking] = useState(false);
  const nextVisit = heroVisit(detail.appointments, detail.next_visit_id);
  // Count only the current cadence run: a restarted lead keeps its earlier
  // events, and including them read as "12 of 16" on an eight-step cadence.
  const currentRun = splitCadenceRuns(detail.events).at(-1) ?? [];
  const currentSummary = cadenceRunSummary(currentRun);
  const progress = currentSummary.attempted;
  const total = currentSummary.expectedSteps ?? currentRun.filter(isCadenceStep).length;
  const [busy,setBusy] = useState(false);
  const cadencePaused = lead.cadence_state === 'paused';
  const cadenceOver = stage === 'closed' || stage === 'booked';
  // Pause, delete and unblock are only wired to the demo store; for live leads they would always fail.
  const editable = isDemoRecordId(id);
  async function toggleCadence(){ setBusy(true); try { await action(`leads/${id}/cadence`,'POST',{action: cadencePaused ? 'resume':'pause'}); } finally {setBusy(false);} }
  const router = useRouter();
  const [deleting,setDeleting] = useState(false);
  async function removeLead(){
    // Names what actually goes, because it is not recoverable from here: the
    // cadence, calls, texts and history all follow the lead out.
    if (!window.confirm(`Delete ${lead.full_name}?

This removes the lead and everything attached to it - cadence schedule, calls, texts, appointments and history. It cannot be undone.`)) return;
    setDeleting(true);
    if (await action(`leads/${id}`,'DELETE')) router.push('/leads');
    else setDeleting(false);
  }
  return <><div className="breadcrumbs"><Link href="/leads">Lead Pipeline</Link><span>/</span><span>{String(lead.display_id)}</span><span>/</span><strong>{lead.full_name}</strong></div><section className="lead-header"><div className="lead-avatar">{initials(lead.full_name)}</div><div className="lead-identity"><h1>{lead.full_name}</h1><span><PhoneIcon />{phone}</span></div><StatusBadge stage={stage} paused={cadencePaused} />{numberBlock && <BlockedTag />}{detail.caller && <><SourceChip kind={detail.caller.kind} /><CallCountChip count={detail.caller.call_count} /></>}{total > 0 && !cadenceOver && <span className="version">{String(lead.cadence_version_name ?? detail.cadence_version?.name ?? 'Cadence')} · {progress} of {total}</span>}<span className="location" title={nextVisit ? 'Clinic of the booked visit' : 'Preferred location'}><MapPinIcon />{nextVisit ? `Booked at ${nextVisit.clinic}` : String(lead.location ?? 'Not assigned')}</span><div className="record-actions">{editable && !cadenceOver && <button className="secondary icon-label" type="button" disabled={busy} onClick={toggleCadence} title={cadencePaused ? 'Resume cadence' : 'Pause cadence'}>{cadencePaused ? <PlayIcon /> : <PauseIcon />}{cadencePaused ? 'Resume cadence':'Pause cadence'}</button>}<Link className="primary icon-label" href={`/leads/${id}/conversations/sms`}><EnvelopeIcon />View texts</Link>{editable && role === 'super_admin' && <button className="danger-button icon-label" type="button" disabled={busy || deleting} onClick={removeLead} title="Delete lead" aria-label="Delete lead"><TrashIcon />{deleting ? 'Deleting…' : 'Delete lead'}</button>}</div></section><nav className="record-tabs">{recordTabs(id, detail.calls.length).map(([key,label,href])=><Link className={tab===key?'active':''} aria-current={tab === key ? 'page' : undefined} href={href} key={key}>{label}</Link>)}</nav>{numberBlock && <Alert tone="danger"><strong>This number is blocked.</strong> No calls or texts will go out to it. {numberBlockMessage(numberBlock)}{editable && role === 'super_admin' && <> <button className="link-button" type="button" onClick={() => setUnblocking(true)}>Unblock number</button></>}</Alert>}{stage === 'attention' && Boolean(lead.review_reason) && <Alert tone="warning"><strong>Needs attention:</strong> {operationalMessage(lead.review_reason)}</Alert>}{children}{unblocking && <UnblockDialog detail={detail} action={action} onClose={() => setUnblocking(false)} />}</>;
}

function LeadOverview({ detail }: { detail: LeadDetail }) {
  const lead=detail.lead;
  const source = leadSource(lead.source);
  const referredBy = lead.referred_by ? String(lead.referred_by) : source.referredBy;
  const stage = String(lead.stage ?? 'cadence') as LeadStage;
  // A finished lead has an outcome, not a pending action, and no schedule to open.
  const cadenceOver = stage === 'closed' || stage === 'booked';
  const pendingResult = !cadenceOver && detail.events.some((event) => event.status === 'attempted' || event.status === 'in_flight');
  const nextAction = String(lead.next_step ?? (pendingResult ? 'Awaiting outreach result' : detail.events.length ? 'Cadence complete' : 'No cadence scheduled'));
  const nextCopy = cadenceOver ? 'Automated outreach has ended for this lead.' : pendingResult ? 'An outreach step is waiting for confirmation.' : lead.next_event_id ? 'Continue the scheduled outreach cadence.' : 'No planned outreach event remains.';
  return <div className="stack"><Panel title="Lead information"><dl className="info-grid"><div><dt>Lead ID</dt><dd>{String(lead.display_id)}</dd></div><div><dt>Source</dt><dd>{source.label}</dd></div>{source.campaign && <div><dt>Campaign</dt><dd>{source.campaign}</dd></div>}<div><dt>Owner</dt><dd>{String(lead.owner ?? 'Unassigned')}</dd></div><div><dt>Created</dt><dd>{date(String(lead.created_at ?? ''))}</dd></div>{Boolean(lead.date_of_birth) && <div><dt>Date of birth</dt><dd>{String(lead.date_of_birth)}</dd></div>}{referredBy && <div><dt>Referred by</dt><dd>{referredBy}</dd></div>}{Boolean(lead.lead_type) && <div><dt>Lead type</dt><dd>{leadTypeLabel(lead.lead_type)}</dd></div>}<div><dt>Preferred location</dt><dd>{String(lead.location ?? 'Not assigned')}</dd></div><div><dt>Time zone</dt><dd>{timezoneLabel(lead.timezone)}</dd></div></dl></Panel><Panel title={cadenceOver ? "Outcome" : "Next action"}><div className="next-action"><span className="status-icon"><PhoneIcon size={20} /></span><div><strong>{nextAction}</strong><p>{nextCopy}</p></div><Link className="secondary" href={`/leads/${lead.id}/cadence`}>View schedule</Link></div></Panel><Panel title="Notes">{stage === 'attention' && Boolean(lead.review_reason) ? <p><strong>Why this lead needs attention:</strong> {operationalMessage(lead.review_reason)}</p> : <p className="muted">No additional lead notes have been recorded.</p>}</Panel></div>;
}

function CadenceChannelIcon({ channel }: { channel: string }) {
  return <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {channel === 'call'
      ? <path d="M5.3 3.3 7.6 3l1.2 3.4-1.5 1.2a11 11 0 0 0 5.1 5.1l1.2-1.5 3.4 1.2-.3 2.3a2.2 2.2 0 0 1-2.2 1.9C8.4 16.6 3.4 11.6 3.4 5.5a2.2 2.2 0 0 1 1.9-2.2Z" />
      : <path d="M3.2 4.2h13.6v9.4H8l-3.7 2.2v-2.2H3.2V4.2Z" />}
  </svg>;
}

type RunEvent = CadenceEvent;

function runRan(run: RunEvent[]) {
  return run.filter((event) => event.executed_at).map((event) => String(event.executed_at)).sort();
}

function runDuration(from: string, to: string) {
  const seconds = Math.round((new Date(to).valueOf() - new Date(from).valueOf()) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return seconds + 's';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + ' min ' + (seconds % 60) + 's';
  return Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm';
}

function smsBlocked(event: RunEvent) {
  return event.delivery_status === 'undelivered' || event.delivery_status === 'failed'
    || event.status === 'failed';
}

// A collapsed card still has to say what the run achieved.
function runTallies(run: RunEvent[]) {
  const texts = run.filter((event) => event.channel === 'sms' && event.executed_at);
  return {
    calls: run.filter((event) => event.channel === 'call' && event.executed_at).length,
    textsSent: texts.filter((event) => !smsBlocked(event)).length,
    textsBlocked: texts.filter((event) => smsBlocked(event)).length,
    cancelled: run.filter((event) => isCadenceStep(event) && event.status === 'skipped').length,
    planned: run.filter((event) => isCadenceStep(event) && event.status === 'planned').length,
    ran: run.filter((event) => isCadenceStep(event) && event.executed_at).length,
  };
}

function stepResult(event: RunEvent, restarted = true): { tone: string; label: string } {
  const status = String(event.status);
  if (status === 'skipped') return { tone: 'idle', label: restarted ? 'Cancelled by restart' : 'Not needed · outreach ended' };
  if (status === 'planned') return { tone: 'idle', label: 'Upcoming' };
  if (status === 'attempted' || status === 'in_flight') return { tone: 'warn', label: 'Awaiting result' };
  if (event.channel === 'sms') {
    if (!smsBlocked(event)) return { tone: 'ok', label: 'Delivered' };
    return { tone: 'stop', label: 'Not delivered' };
  }
  const outcome = String(event.outcome ?? '');
  if (!outcome) return { tone: 'warn', label: 'No outcome recorded' };
  if (outcome === 'booking_link') return { tone: 'ok', label: 'Booking link requested' };
  if (outcome === 'manual') return { tone: 'warn', label: 'Answered · no outcome recorded' };
  return { tone: outcome === 'booked' ? 'ok' : 'plain', label: humanize(outcome) };
}

function CadenceRunCard({ run, index, total, pauses, leadId, callIdsByEvent, onReschedule }: {
  run: RunEvent[];
  index: number;
  total: number;
  pauses: Array<{ paused: string; resumed: string | null }>;
  leadId: string;
  callIdsByEvent: Map<string, string[]>;
  onReschedule?: (event: RunEvent) => void;
}) {
  const isCurrent = index === total - 1;
  const tally = runTallies(run);
  const summary = cadenceRunSummary(run);
  const ran = runRan(run);
  const span = ran.length ? date(ran[0]) + ' → ' + time(ran[ran.length - 1]) : 'Not started';
  const length = ran.length > 1 ? ' · ' + runDuration(ran[0], ran[ran.length - 1]) : '';

  // Cancelled steps collapse into one row: seven near-identical rows say the
  // same nothing seven times and bury the steps that did run.
  const shown = run.filter((event) => event.status !== 'skipped');
  const cancelled = run.filter((event) => isCadenceStep(event) && event.status === 'skipped');
  const badge = isCurrent && summary.inProgress ? `Current · ${summary.label.toLowerCase()}` : summary.label;

  // A pause belongs to the run it interrupted. Shown before the first step that
  // ran after the resume, otherwise four steps sharing one timestamp read as a
  // fault rather than as the backlog clearing.
  const runStart = String(run[0].created_at ?? '');
  const seen = new Set<string>();
  function pauseBefore(event: RunEvent) {
    const at = String(event.executed_at ?? '');
    if (!at) return null;
    const match = pauses.find((pause) => pause.resumed !== null
      && pause.paused >= runStart && pause.resumed <= at
      && !seen.has(pause.paused));
    if (!match) return null;
    seen.add(match.paused);
    return match;
  }

  return <details className={'cadence-run' + (isCurrent && summary.inProgress ? ' current' : '')} open={isCurrent}>
    <summary>
      <span className="run-chevron" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor"
             strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M9 6l6 6-6 6" /></svg>
      </span>
      <span className="run-id">
        <span className="run-title">Outreach {index + 1}
          <span className={'run-badge ' + summary.tone}>{badge}</span>
        </span>
        <span className="run-when">{span}{length}</span>
      </span>
      <span className="run-tallies">
        {tally.calls > 0 && <span className="run-tally"><i className="dot ok" />{tally.calls} call{tally.calls === 1 ? '' : 's'}</span>}
        {tally.textsSent > 0 && <span className="run-tally"><i className="dot ok" />{tally.textsSent} text{tally.textsSent === 1 ? '' : 's'}</span>}
        {tally.textsBlocked > 0 && <span className="run-tally"><i className="dot stop" />{tally.textsBlocked} blocked</span>}
        {tally.cancelled > 0 && <span className="run-tally"><i className="dot idle" />{tally.cancelled} {isCurrent ? 'not needed' : 'cancelled'}</span>}
        {tally.planned > 0 && <span className="run-tally"><i className="dot idle" />{tally.planned} to go</span>}
      </span>
    </summary>

    <div className="run-steps">
      {shown.map((event, position) => {
        const result = stepResult(event, !isCurrent);
        const pause = pauseBefore(event);
        const callIds = callIdsByEvent.get(String(event.id)) ?? [];
        return <div key={String(event.id)}>
          {pause && <p className="run-interrupt">Paused {time(pause.paused)} → resumed {time(pause.resumed)} · overdue steps then ran together</p>}
          <div className={'run-step ' + result.tone}>
            <span className="run-step-n">{event.day_offset === null || event.day_offset === undefined ? '•' : position + 1}</span>
            <span className="run-step-day">{event.day_offset === null || event.day_offset === undefined ? 'Callback' : `Day ${String(event.day_offset)}`}</span>
            <span className="run-step-what">
              <span className="run-step-chan"><CadenceChannelIcon channel={String(event.channel)} />{event.channel === 'call' ? 'Call' : 'Text'}</span>
              <span className={'run-step-result ' + result.tone}>{result.label}</span>
            </span>
            <span className="run-step-time">{event.executed_at ? stamp(String(event.executed_at)) : 'due ' + stamp(String(event.scheduled_for))}</span>
            <span className="run-step-actions">
              {callIds.map((callId, callIndex) => <Link className="text-action" href={`/leads/${leadId}/conversations/calls?call=${encodeURIComponent(callId)}`} key={callId}>{callIds.length > 1 ? `Transcript ${callIndex + 1}` : 'View transcript'}</Link>)}
              {onReschedule && event.status === 'planned'
                && <button className="text-action" type="button" onClick={() => onReschedule(event)}>Reschedule</button>}
            </span>
          </div>
        </div>;
      })}
      {cancelled.length > 0 && <div className="run-step idle">
        <span className="run-step-n">{shown.length + 1}{cancelled.length > 1 ? '–' + (shown.length + cancelled.length) : ''}</span>
        <span className="run-step-day">{cancelled.length} step{cancelled.length === 1 ? '' : 's'}</span>
        <span className="run-step-what"><span className="run-step-result idle">{isCurrent ? 'Not needed · outreach ended' : 'Cancelled by restart'}</span></span>
        <span className="run-step-time">—</span>
      </div>}
    </div>
  </details>;
}

function LeadCadencePage({ detail, action, role }: { detail: LeadDetail; action: DashboardAction; role: StaffUser['role'] }) {
  const [unblocking, setUnblocking] = useState(false);
  const runs = splitCadenceRuns(detail.events);
  const current = runs[runs.length - 1] ?? [];
  const currentSummary = cadenceRunSummary(current);
  const currentTotal = currentSummary.expectedSteps ?? current.filter(isCadenceStep).length;
  const [rescheduling, setRescheduling] = useState<RunEvent | null>(null);
  const callIdsForEvents = useMemo(() => callIdsByEvent(detail.calls), [detail.calls]);

  // Pause and resume arrive as separate audit rows; pair them so a card can show
  // one interruption rather than two unexplained entries.
  const pauses: Array<{ paused: string; resumed: string | null }> = [];
  for (const entry of (detail.cadence_actions ?? [])) {
    const at = String(entry.created_at ?? '');
    if (entry.action === 'cadence.pause') pauses.push({ paused: at, resumed: null });
    else if (pauses.length && pauses[pauses.length - 1].resumed === null) pauses[pauses.length - 1].resumed = at;
  }

  return <><div className="two-col wide-left cadence-page">
    <Panel title={`${String(detail.lead.full_name)}’s outreach`}>
      <p className="panel-subtitle">
        {runs.length > 1
          ? `${runs.length} outreach runs · ${detail.cadence_version?.name ?? 'active cadence'}`
          : `${detail.cadence_version?.name ?? 'Active cadence'} · ${currentSummary.attempted} of ${currentTotal} steps`}
      </p>
      {runs.length === 0
        ? <Empty title="No outreach scheduled" body="This lead has no cadence steps yet." />
        : <div className="cadence-runs">
            {runs.map((run, index) => <div key={String(run[0].created_at ?? index)}>
              {index > 0 && <p className="run-connector">
                Restarted by staff · moved back to New at {date(String(run[0].created_at ?? ''))}
              </p>}
              <CadenceRunCard
                run={run}
                index={index}
                total={runs.length}
                pauses={pauses}
                leadId={String(detail.lead.id)}
                callIdsByEvent={callIdsForEvents}
                onReschedule={index === runs.length - 1 ? setRescheduling : undefined}
              />
            </div>)}
          </div>}
    </Panel>
    <div className="stack"><ContactRulesPanel detail={detail} action={action} role={role} onUnblock={() => setUnblocking(true)} /></div>
  </div>{rescheduling && <RescheduleDialog event={rescheduling} leadId={String(detail.lead.id)} action={action} onClose={() => setRescheduling(null)} />}{unblocking && <UnblockDialog detail={detail} action={action} onClose={() => setUnblocking(false)} />}</>;
}

// The switch reports the number: ON whenever calls and texts to it are blocked,
// whether a call, a message or this switch did it. Anyone can block; only an
// admin can unblock, and only through the dialog that decides what happens next.
function ContactRulesPanel({ detail, action, role, onUnblock }: { detail: LeadDetail; action: DashboardAction; role: StaffUser['role']; onUnblock: () => void }) {
  const block = (detail.lead.number_block ?? null) as NumberBlock | null;
  const blocked = Boolean(block) || String(detail.lead.status) === 'do_not_contact';
  const canChange = !blocked || role === 'super_admin';
  return <Panel title="Contact rules"><Toggle label="Do not contact" enabled={blocked} onChange={canChange ? async (next) => {
    if (next) return action(`leads/${detail.lead.id}/contact-rules`, 'POST', { do_not_contact: true }, 'Do not contact is on. No calls or texts will go to this number.');
    onUnblock();
  } : undefined} /><p className="muted">{blocked
    ? (role === 'super_admin' ? 'Turning it off unblocks the number and asks what outreach should do next.' : 'Only an admin can unblock this number.')
    : 'Stops all calls and texts to this number.'}</p></Panel>;
}

function UnblockDialog({ detail, action, onClose }: { detail: LeadDetail; action: DashboardAction; onClose: () => void }) {
  const block = (detail.lead.number_block ?? null) as NumberBlock | null;
  const [choice, setChoice] = useState<AfterUnblock>(() => defaultAfterUnblock(block?.blocked_at));
  const [saving, setSaving] = useState(false);
  const options: Array<[AfterUnblock, string, string]> = [
    ['continue', 'Continue the remaining steps', 'Picks up at the next step, keeping the same gaps between steps. Best when the block was a mistake or short.'],
    ['restart', 'Start over from Day 0', 'Builds a fresh schedule. Best when weeks have passed.'],
  ];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    const result = await action(`leads/${detail.lead.id}/contact-rules`, 'POST', { do_not_contact: false, after_unblock: choice }, UNBLOCK_RESULT[choice]);
    setSaving(false);
    if (result) onClose();
  }
  return <ModalShell className="unblock-dialog" labelId="unblock-title" onClose={onClose}><header><div><h2 id="unblock-title">Unblock this number?</h2><p>{block ? numberBlockMessage(block) : 'This lead is marked Do not contact.'} Calls and texts to this number will be allowed again.</p></div><button className="close-button" type="button" onClick={onClose} aria-label="Close unblock dialog">×</button></header><form onSubmit={submit}><fieldset className="choice-list"><legend>What should outreach do next?</legend>{options.map(([value, label, hint]) => <label key={value} className={choice === value ? 'selected' : ''}><input type="radio" name="after-unblock" value={value} checked={choice === value} onChange={() => setChoice(value)} /><span><strong>{label}</strong><small>{hint}</small></span></label>)}</fieldset><footer><button className="secondary" type="button" onClick={onClose} disabled={saving}>Cancel</button><button className="primary" type="submit" disabled={saving}>{saving ? 'Unblocking…' : 'Unblock number'}</button></footer></form></ModalShell>;
}

function RescheduleDialog({ event, leadId, action, onClose }: { event: RunEvent; leadId: string; action: DashboardAction; onClose: () => void }) {
  const [value, setValue] = useState(() => clinicDateTimeValue(event.scheduled_for));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  async function submit(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    try {
      const scheduledFor = clinicWallTimeToIso(value);
      setError(''); setSaving(true);
      const result = await action(`leads/${leadId}/outreach-events/${event.id}`, 'PATCH', { scheduled_for: scheduledFor });
      if (result) onClose();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Choose a valid date and time.'); }
    finally { setSaving(false); }
  }
  return <ModalShell className="reschedule-dialog" labelId="reschedule-title" onClose={onClose}><header><div><h2 id="reschedule-title">Reschedule outreach step</h2><p>Choose when this step should run in Pacific Time.</p></div><button className="close-button" type="button" onClick={onClose} aria-label="Close reschedule dialog">×</button></header><form onSubmit={submit}><label className="field-label">Date and time ({CLINIC_TZ_LABEL})<input type="datetime-local" value={value} onChange={(changeEvent) => setValue(changeEvent.target.value)} required /></label>{error && <p className="field-error" role="alert">{error}</p>}<footer><button className="secondary" type="button" onClick={onClose} disabled={saving}>Cancel</button><button className="primary" type="submit" disabled={saving || !value}>{saving ? 'Saving…' : 'Save time'}</button></footer></form></ModalShell>;
}

// Each tile opens the whole stage (all time), the same cases its number counts.
function StatusTiles({ counts }: { counts: Record<LeadStage,number> }) { return <section className="status-tiles">{(['new','cadence','attention','booked','closed'] as LeadStage[]).map((stage)=><Link className={stage} href={`/leads?status=${stage}&date=all`} key={stage}><StatusGlyph stage={stage} size="large" /><div><small>{stage === 'booked' ? 'Booked leads' : statusMeta[stage].label}</small><strong>{counts[stage]}</strong></div></Link>)}</section>; }
function OfflineState({ onRetry }: { onRetry: () => void }) { return <><PageTitle title="Dashboard unavailable" subtitle="The latest data could not be loaded." /><Panel><div className="offline-state"><h2>Connection lost</h2><p>Check the service connection, then try again. No changes were made.</p><button className="primary" type="button" onClick={onRetry}>Retry connection</button></div></Panel></>; }
function Stat({ label,value,trend }: { label:string; value:string; trend?:string }) { return <div className="stat"><small>{label}</small><strong>{value}</strong>{trend&&<span>{trend}</span>}</div>; }
function Metric({ label,value,width,tone }: { label:string; value:string; width:string; tone?:string }) { return <div className={`metric ${tone??''}`}><div><span>{label}</span><strong>{value}</strong></div><i><b style={{width}} /></i></div>; }
function Toggle({ label, enabled, onChange }: {
  label: string;
  enabled: boolean;
  // A switch with no onChange used to flip local state and nothing else, so the
  // dashboard reported contact as blocked while the worker kept calling. It now
  // renders read-only unless it is given somewhere to save.
  onChange?: (next: boolean) => Promise<unknown>;
}) {
  const [saving, setSaving] = useState(false);

  async function toggle() {
    if (!onChange || saving) return;
    setSaving(true);
    await onChange(!enabled);
    setSaving(false);
  }

  return <div className="toggle-row">
    <span>{label}</span>
    <button className={enabled ? 'on' : ''} type="button" disabled={!onChange || saving}
      aria-label={`Turn ${label} ${enabled ? 'off' : 'on'}`} aria-pressed={enabled} onClick={toggle}><i /></button>
    <b>{saving ? '…' : enabled ? 'ON' : 'OFF'}</b>
  </div>;
}
function humanize(value: string) { return displayEnum(value); }
/** Location filter values: the lead-form names of the active clinics (demo list until the first load). */
function locationOptions(clinics: Clinic[]) {
  return clinics.length ? clinics.map((clinic) => clinic.label) : demoLocations;
}

const EMPTY_LEAD_STATS: LeadStats = { total: 0, contacted: 0, created_by_day: [] };

// The location filter value is a lead-form location (Clinic.label); visits carry Clinic.name.
// Lead numbers come pre-counted per location; the paged pages ask the API with the location.
function filterSnapshot(snapshot: Snapshot, location: string): Snapshot {
  if (location === 'All Locations') return snapshot;
  const counts = snapshot.counts_by_location[location] ?? emptyStageCounts();
  const clinics = snapshot.clinics.filter((clinic) => clinic.label === location || clinic.name === location);
  const clinicNames = new Set(clinics.map((clinic) => clinic.name));
  return {
    ...snapshot,
    counts,
    lead_stats: snapshot.lead_stats_by_location[location] ?? EMPTY_LEAD_STATS,
    clinics,
    appointments: snapshot.appointments.filter((appointment) => clinicNames.has(appointment.clinic)),
    system: { ...snapshot.system, review_queue: counts.attention },
    metrics: snapshot.metrics_by_location?.[location] ?? snapshot.metrics,
  };
}

function AddLeadDialog({ locations, defaultLocation, onAdd, onClose }: { locations: readonly string[]; defaultLocation: string; onAdd: (lead: LeadCreateInput) => Promise<boolean>; onClose: () => void }) {
  const [saving, setSaving] = useState(false);
  const [phoneError, setPhoneError] = useState('');
  // Reception types ten digits and the +1 badge stands in for the country
  // code. The moment someone types their own '+', that badge is wrong, so it
  // gets out of the way rather than reading as +1 in front of +91.
  const [phoneValue, setPhoneValue] = useState('');
  const [leadType, setLeadType] = useState('Physical Therapy');
  const [leadLocation, setLeadLocation] = useState(defaultLocation);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const firstName = String(data.get('first_name') ?? '').trim();
    const lastName = String(data.get('last_name') ?? '').trim();
    const normalisedPhone = toUsE164(String(data.get('phone') ?? ''));
    if (!normalisedPhone) {
      setPhoneError('Enter a 10-digit US number (949 555 0123), or a full international number with its country code (+91 98205 37790).');
      return;
    }
    setPhoneError('');
    if (!firstName || !lastName || saving) return;
    setSaving(true);
    await onAdd({
      idempotency_key: idempotencyKey,
      first_name: firstName,
      last_name: lastName,
      phone: normalisedPhone,
      email: String(data.get('email') ?? '').trim() || null,
      date_of_birth: String(data.get('date_of_birth') ?? ''),
      referred_by: String(data.get('referred_by') ?? '').trim() || null,
      lead_type: String(data.get('lead_type') ?? 'Physical Therapy') as LeadCreateInput['lead_type'],
      location: String(data.get('location') ?? defaultLocation),
      contact_consent: true,
    });
    setSaving(false);
  }
  return <ModalShell labelId="add-lead-title" onClose={onClose}><header><div><h2 id="add-lead-title">Add lead</h2><p>Adds a real lead to the Rausch call list. The AI agent will call this number.</p></div><button className="close-button" type="button" onClick={onClose} aria-label="Close add lead dialog">×</button></header><form onSubmit={submit}><div className="form-grid"><label>First name<input name="first_name" autoComplete="given-name" autoFocus required /></label><label>Last name<input name="last_name" autoComplete="family-name" required /></label><label>Phone<span className="phone-field">{!phoneValue.trimStart().startsWith('+') && <i aria-hidden="true">+1</i>}<input name="phone" type="tel" inputMode="tel" autoComplete="tel" value={phoneValue} onChange={(event) => setPhoneValue(event.target.value)} placeholder="202 555 0100" maxLength={18} aria-invalid={Boolean(phoneError)} required /></span>{phoneError && <small className="field-error">{phoneError}</small>}</label><label>Email<input name="email" type="email" autoComplete="email" placeholder="name@example.test" /></label><label>Date of birth<input name="date_of_birth" type="date" autoComplete="bday" required /></label><label>Who referred this lead?<input name="referred_by" placeholder="Name or organization" /></label><div className="form-select-field form-field-full"><span>Lead type</span><SelectMenu name="lead_type" ariaLabel="Lead type" value={leadType} onChange={setLeadType} options={demoLeadTypes.map((item) => ({ value: item, label: item }))} /></div><div className="form-select-field form-field-full"><span>Location</span><SelectMenu name="location" ariaLabel="Lead location" value={leadLocation} onChange={setLeadLocation} options={locations.map((item) => ({ value: item, label: item }))} /></div></div><footer><button className="secondary" type="button" onClick={onClose} disabled={saving}>Cancel</button><button className="primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Add lead'}</button></footer></form></ModalShell>;
}
