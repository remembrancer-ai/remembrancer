import { Component, Suspense, useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { forgetAnswers, useAction, useTool } from './lib/data.js';
import { money } from './lib/format.js';
import { onSignedOut, readSession, signIn, signOut, type Session } from './lib/http.js';
import { usePhone } from './lib/phone.js';
import { href, usePlace } from './lib/router.js';
import { curator, engine, errorText } from './lib/server.js';
import { keepSlim, readSlim, useSlimSidebar } from './lib/sidebar.js';
import { applyTheme, readTheme, type Theme } from './lib/theme.js';
import { dismiss, sayTrouble, useToasts } from './lib/toasts.js';
import type { CuratorStatus, VaultStats } from './lib/types.js';
import { VaultProvider } from './lib/vault.js';
import { PAGES, type Page } from './pages/index.js';
import { Icon, Mark } from './ui/icon.js';
import { tabHref, useTabs } from './note/tabs.js';
import { Frame } from './ui/head.js';
import { Link } from './ui/link.js';
import { Button, ButtonLink, Loading, Menu, Quiet, Trouble } from './ui/parts.js';
import { ChipMenu } from './ui/chip-menu.js';
import { ColumnFields } from './ui/column-fields.js';
import { Commands } from './ui/commands.js';
import { QuickOpen, QuickOpenButton } from './ui/quick-open.js';
import { UndoDialog } from './ui/undo-dialog.js';

function SignIn({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void run(async () => { await signIn(password); onDone(); });
  };
  return (
    <main className="wa-sign-in">
      <form onSubmit={submit}>
        <h1><Mark size={22} />Remembrancer</h1>
        <p className="wa-dim">Sign in with the owner password set when Remembrancer was installed.</p>
        <label htmlFor="password">Password</label>
        {/* Password managers pair a password with a name; there is one owner. */}
        <input type="text" name="username" value="owner" autoComplete="username" readOnly hidden />
        <input id="password" className="wa-input" type="password" autoComplete="current-password" autoFocus required value={password} onChange={(event) => setPassword(event.target.value)} />
        {error && <Trouble>{error}</Trouble>}
        <Button submit look="primary" disabled={busy || password === ''}>{busy ? 'Signing in…' : 'Sign in'}</Button>
      </form>
    </main>
  );
}

function Toasts() {
  const toasts = useToasts();
  return (
    <div className="wa-toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`wa-toast is-${toast.tone}`}>
          <span>{toast.text}</span>
          {toast.undo && <Button icon="undo" onClick={() => { dismiss(toast.id); toast.undo!().catch(sayTrouble); }}>Undo</Button>}
          <Button icon="close" label="Dismiss" onClick={() => dismiss(toast.id)} />
        </div>
      ))}
    </div>
  );
}

/** One page failing leaves the rest of the app usable. */
class PageBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  override state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  override render() {
    if (this.state.error === null) return this.props.children;
    return <div className="wa-page"><Trouble retry={() => this.setState({ error: null })}>This page stopped working: {errorText(this.state.error)}</Trouble></div>;
  }
}

/** Both services at a glance, at the foot of the sidebar. */
function Services({ session }: { session: Session }) {
  const stats = useTool<VaultStats>(engine, 'vault-stats', {}, { pollMs: 60_000 });
  const status = useTool<CuratorStatus>(curator, 'curator-status', session.curator ? {} : null, { pollMs: 60_000 });
  const budget = status.data?.daily_budget;
  const queue = status.data?.queue;
  const working = queue?.running ? `working${queue.depth ? `, ${queue.depth} waiting` : ''}` : 'idle';
  return (
    <div className="wa-services">
      <div><span className={`wa-dot is-${stats.error ? 'blocked' : 'done'}`} /><span>Engine</span><span className="wa-dim">{stats.error ? 'not answering' : stats.data ? 'live' : '…'}</span></div>
      {session.curator && (
        <div title={status.error ?? undefined}><span className={`wa-dot is-${status.error ? 'blocked' : queue?.running ? 'progress' : 'done'}`} /><span>Curator</span>
          <span className="wa-dim">{status.error ? 'not answering' : status.data ? `${working}${budget?.cap_usd != null ? ` · ${money(budget.spent_usd)} of ${money(budget.cap_usd)}` : ''}` : '…'}</span></div>
      )}
    </div>
  );
}

const THEME_ICONS = { system: 'sliders', light: 'sun', dark: 'moon' } as const;

const THEMES = (['system', 'light', 'dark'] as const).map((id) => ({ id, label: `${id[0]!.toUpperCase()}${id.slice(1)} theme`, icon: THEME_ICONS[id] }));

/** What the button in the sidebar and the command do, by whether it is collapsed now. */
const slimLabel = (slim: boolean): string => (slim ? 'Keep the sidebar open' : 'Collapse the sidebar to icons');

function Sidebar({ session, shown, current, theme, open, slim, onSlim, onTheme, onOpen, onFind, onAsk, onSignOut }: {
  session: Session; shown: readonly Page[]; current: string; theme: Theme; open: boolean;
  /** Collapsed to its icons while not in use. Null on a phone, where it is out of sight instead. */
  slim: boolean | null; onSlim: (slim: boolean) => void;
  onTheme: (theme: Theme) => void; onOpen: (open: boolean) => void; onFind: () => void; onAsk: (list: 'commands' | 'shortcuts') => void; onSignOut: () => void;
}) {
  const { tabs, active } = useTabs();
  const { ref, show, events } = useSlimSidebar(slim === true, open, onOpen);
  const groups = [...new Set(shown.map((page) => page.group))];
  return (
    <nav ref={ref} className={`wa-side${open ? ' is-open' : ''}`} aria-label="Main" {...events} onClick={(event) => { if ((event.target as Element).closest('a')) show(false); }}>
      <div className="wa-side-top">{slim ? <button type="button" className="wa-side-mark" aria-label="Open the sidebar" aria-expanded={open} onClick={() => show(true)}><Mark /></button> : <Mark />}<strong>Remembrancer</strong>
        {slim !== null && <Button icon="sidebar" label={slimLabel(slim)} onClick={() => onSlim(!slim)} />}
        <Menu label="Commands, appearance and sign-out" icon="more" align="right" items={[
          { label: 'All commands', icon: 'list', run: () => onAsk('commands') },
          { label: 'Keyboard shortcuts', icon: 'properties', run: () => onAsk('shortcuts') },
          ...THEMES.map(({ id, label, icon }) => ({ label, icon, checked: theme === id, run: () => onTheme(id) })),
          { label: 'Sign out', icon: 'out' as const, run: onSignOut },
        ]} /></div>
      <QuickOpenButton onClick={() => { if (slim) show(false); onFind(); }} />
      <div className="wa-side-pages">
        {groups.map((group) => (
          <div key={group} className="wa-side-group" role="group" aria-label={group}><span>{group}</span>
            {shown.filter((page) => page.group === group).map((page) => (
              <Link key={page.path} to={page.path === 'note' ? tabHref(tabs.find((tab) => tab.key === active)) : href(page.path)} className={`wa-nav${page.path === current ? ' is-on' : ''}`} aria-current={page.path === current ? 'page' : undefined}><Icon name={page.icon} />{page.label}</Link>
            ))}</div>
        ))}
      </div>
      <Services session={session} />
    </nav>
  );
}

function Shell({ session, onSignOut }: { session: Session; onSignOut: () => void }) {
  const place = usePlace();
  const [menuOpen, setMenuOpen] = useState(false);
  const [finding, setFinding] = useState(false);
  const [asked, setAsked] = useState<'commands' | 'shortcuts' | null>(null);
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [collapsed, setCollapsed] = useState(readSlim);
  const slim = usePhone() ? null : collapsed;
  const collapse = (next: boolean): void => { keepSlim(next); setCollapsed(next); setMenuOpen(false); };
  const choose = (next: Theme): void => { applyTheme(next); setTheme(next); };
  const pages = useMemo(() => PAGES.filter((page) => !page.needsCurator || session.curator), [session.curator]);
  const find = useCallback(() => setFinding(true), []);
  const toggleMenu = useCallback(() => setMenuOpen((shown) => !shown), []);
  const frame = useMemo(() => ({ menuOpen, toggleMenu, find }), [menuOpen, toggleMenu, find]);
  const page = PAGES.find((candidate) => candidate.path === (place.parts[0] ?? ''));
  useEffect(() => { document.title = page && page.path !== '' ? `${page.label} · Remembrancer` : 'Remembrancer'; }, [page]);
  const View = page?.view;
  return (
    <VaultProvider session={session}>
      <div className={`wa-shell${slim ? ' is-slim' : ''}`}>
        <a className="wa-skip" href="#main">Skip to the page</a>
        {/* A phone's way to the menu while the page has no bar of its own: it is being read, or can't be shown. */}
        <div className="wa-topbar"><Button icon="menu" label="Menu" aria-expanded={menuOpen} onClick={toggleMenu} /><strong>{page?.label ?? 'Remembrancer'}</strong></div>
        <Sidebar session={session} shown={pages} current={page?.path ?? '-'} theme={theme} open={menuOpen} slim={slim} onSlim={collapse} onTheme={choose} onOpen={setMenuOpen} onFind={find} onAsk={(list) => { setMenuOpen(false); setAsked(list); }} onSignOut={onSignOut} />
        {menuOpen && <div className="wa-scrim" onClick={() => setMenuOpen(false)} />}
        <main className="wa-main" id="main" tabIndex={-1}><Frame.Provider value={frame}>
          <PageBoundary key={page?.path ?? '-'}>
            <Suspense fallback={<div className="wa-page"><Loading>Opening…</Loading></div>}>
              {View ? <ColumnFields><View /></ColumnFields> : <div className="wa-page"><Quiet>There is no page at this address.</Quiet><ButtonLink to={href('')} icon="home">Home</ButtonLink></div>}
            </Suspense>
          </PageBoundary>
        </Frame.Provider></main>
        <Commands pages={pages} onFind={find} asked={asked} onAsked={setAsked}
          more={[...(slim === null ? [] : [{ label: slimLabel(slim), icon: 'sidebar' as const, run: () => collapse(!slim) }]), ...THEMES.map(({ id, label, icon }) => ({ label, icon, run: () => choose(id) })), { label: 'Sign out', icon: 'out', run: onSignOut }]} />
        <QuickOpen open={finding} onClose={() => setFinding(false)} onGo={() => { setFinding(false); setMenuOpen(false); }} />
        <ChipMenu />
        <Toasts />
        <UndoDialog />
      </div>
    </VaultProvider>
  );
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const read = useCallback(() => {
    setError(null);
    readSession().then(setSession, (failure: unknown) => setError(failure instanceof TypeError ? "Couldn't reach Remembrancer. Check that its service is running." : errorText(failure)));
  }, []);
  useEffect(read, [read]);
  useEffect(() => onSignedOut(() => { forgetAnswers(); setSession({ signedIn: false, curator: false, providers: [] }); }), []);
  if (error) return <main className="wa-sign-in"><Trouble retry={read}>{error}</Trouble></main>;
  if (!session) return <main className="wa-sign-in"><Loading>Opening Remembrancer…</Loading></main>;
  if (!session.signedIn) return <SignIn onDone={read} />;
  // A full load drops everything read so far from memory with the page.
  return <Shell session={session} onSignOut={() => { void signOut().finally(() => location.reload()); }} />;
}
