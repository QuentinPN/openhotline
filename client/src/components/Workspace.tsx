import { AlertTriangle, BarChart3, BookUser, History, LogOut, Phone, Settings as SettingsIcon, UserRound, Users } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, apiBase, setCallActive, takeCallback, type Agent, type AuthSession, type Call, type Contact, type HotlineSettings, type LineState, type Presence, type Stats } from '../lib/api';
import { loadBranding, setBranding, useBranding, type Branding } from '../lib/branding';
import { notify } from '../lib/dialogs';
import { formatDate, formatNumber } from '../lib/format';
import { logger, setClientLogLevel } from '../lib/logger';
import { android } from '../lib/native';
import { connectRealtime } from '../lib/realtime';
import { startRingtone, stopRingtone, unlockAudio } from '../lib/ringtone';
import { Softphone, type PhoneState } from '../lib/softphone';
import { confirmLeave } from '../lib/unsaved';
import { AccountDialog } from './AccountDialog';
import { BrandLogo } from './BrandLogo';
import { CallDetailPanel } from './CallDetailPanel';
import { CallHistory, type CallFilter } from './CallHistory';
import { Companies } from './Companies';
import { ContactForm } from './ContactForm';
import { Dashboard } from './Dashboard';
import { Contacts } from './Contacts';
import { PhonePanel } from './PhonePanel';
import { Reports } from './Reports';
import { Supervision } from './Supervision';
import { LogsViewer } from './LogsViewer';
import { PageHeader } from './PageHeader';
import { Settings } from './Settings';
import { ShortcutsHelp } from './ShortcutsHelp';
import { Team } from './Team';
import { Tabs } from './Tabs';
import { TeamStrip } from './TeamStrip';

type View = 'history' | 'contacts' | 'stats' | 'team' | 'settings' | 'phone';

/** Même seuil que la mise en page mobile de styles.css */
const MOBILE_QUERY = '(max-width: 900px)';

const CONTACTS_TABS = [
  { id: 'contacts', label: 'Contacts' },
  { id: 'companies', label: 'Sociétés' },
] as const;
const STATS_TABS = [
  { id: 'dashboard', label: 'Tableau de bord' },
  { id: 'reports', label: 'Rapports mensuels' },
] as const;
const SETTINGS_TABS = [
  { id: 'settings', label: 'Réglages' },
  { id: 'logs', label: 'Journaux techniques' },
] as const;

export function Workspace({ session, onLogout }: { session: AuthSession; onLogout: () => void }) {
  const me = session.agent;
  const { name: appTitle } = useBranding();
  const phoneRef = useRef<Softphone | null>(null);
  const [phone, setPhone] = useState<PhoneState>({ registered: false, call: null, error: null });
  const [view, setView] = useState<View>('history');
  const [agents, setAgents] = useState<Agent[]>([]);
  const [liveCalls, setLiveCalls] = useState<Record<number, Call>>({});
  const [lastCallEvent, setLastCallEvent] = useState<Call | null>(null);
  const [contactsVersion, setContactsVersion] = useState(0);
  const [stats, setStats] = useState<Stats | null>(null);
  const [online, setOnline] = useState(false);
  const [selectedCallId, setSelectedCallId] = useState<number | null>(null);
  const [contactDraft, setContactDraft] = useState<Partial<Contact> | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<CallFilter>('all');
  const [categories, setCategories] = useState<string[]>([]);
  const [contactsTab, setContactsTab] = useState<'contacts' | 'companies'>('contacts');
  const [companyFilter, setCompanyFilter] = useState<number | null>(null);
  const [statsTab, setStatsTab] = useState<'dashboard' | 'reports'>('dashboard');
  const [line, setLine] = useState<LineState | null>(null);
  const [settingsTab, setSettingsTab] = useState<'settings' | 'logs'>('settings');
  const openShortcuts = useCallback(() => setShowShortcuts(true), []);

  // --- Softphone
  useEffect(() => {
    const sp = new Softphone(session.sip, setPhone);
    phoneRef.current = sp;
    void sp.start();
    // Fermeture / F5 : le cleanup asynchrone ne s'exécute pas au déchargement.
    // Confirmation si un appel est en cours, puis BYE envoyé tout de suite (best-effort)
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!callRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    // persisted : page mise en bfcache (pas déchargée), l'appel doit continuer
    const onPageHide = (e: PageTransitionEvent) => {
      if (!e.persisted) void sp.hangup();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      void sp.stop();
    };
  }, [session.sip]);

  // Un 401 pendant un appel est différé jusqu'à sa fin (voir expireSession)
  const callRef = useRef(phone.call);
  callRef.current = phone.call;
  // Dépend du booléen seul : un changement de l'appel (muet, attente…) ne doit pas lever le report d'expiration
  const inCall = !!phone.call;
  useEffect(() => {
    setCallActive(inCall);
    return () => setCallActive(false);
  }, [inCall]);

  // --- Appli Android : le service natif garde le lien avec le serveur pour sonner écran verrouillé
  useEffect(() => {
    if (!android) return;
    api<{ token: string }>('/auth/device-token', { body: {} })
      .then(({ token }) => android?.onSession(new URL(apiBase, location.href).href.replace(/\/$/, ''), token, me.id))
      .catch(() => {});
  }, [me.id]);

  // "Décrocher" dans la notification : une fois la ligne connectée, on demande l'appel au serveur
  useEffect(() => {
    if (!android || !phone.registered) return;
    const claim = () => {
      const linkedid = android?.takeClaim();
      if (!linkedid) return;
      logger.info('Prise de l’appel depuis la notification Android', { linkedid });
      api('/calls/claim', { body: { linkedid } }).catch((e) => {
        logger.warn('Prise de l’appel impossible', { linkedid, error: (e as Error).message });
        notify((e as Error).message);
      });
    };
    claim();
    window.addEventListener('openhotline-claim', claim);
    return () => window.removeEventListener('openhotline-claim', claim);
  }, [phone.registered]);

  // Fin d'appel (et pas au démarrage, où l'appel décroché depuis la notification n'est pas encore là) :
  // l'appli Android cesse de s'afficher par-dessus l'écran verrouillé
  const wasInCall = useRef(false);
  useEffect(() => {
    if (wasInCall.current && !inCall) android?.onCallEnded?.();
    wasInCall.current = inCall;
  }, [inCall]);

  // Mobile : l'écran téléphone s'affiche quand un appel commence (on peut ensuite consulter les autres pages),
  // et on revient à la page d'avant quand il se termine
  const viewBeforeCall = useRef<View | null>(null);
  useEffect(() => {
    if (!matchMedia(MOBILE_QUERY).matches) return;
    if (inCall) {
      setView((v) => {
        viewBeforeCall.current = v === 'phone' ? null : v;
        return 'phone';
      });
    } else if (viewBeforeCall.current) {
      const previous = viewBeforeCall.current;
      viewBeforeCall.current = null;
      setView((v) => (v === 'phone' ? previous : v));
    }
  }, [inCall]);

  // L'écran téléphone n'existe qu'en mobile : en élargissant la fenêtre (rotation), on revient aux appels
  useEffect(() => {
    const mq = matchMedia(MOBILE_QUERY);
    const onChange = () => !mq.matches && setView((v) => (v === 'phone' ? 'history' : v));
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // --- Données initiales + temps réel
  const loadAgents = useCallback(() => api<Agent[]>('/agents').then(setAgents).catch(() => {}), []);
  const loadStats = useCallback(() => api<Stats>('/calls/stats').then(setStats).catch(() => {}), []);

  // Chargé au démarrage puis à chaque reconnexion temps réel (rattrape les événements manqués)
  const loadAll = useCallback(() => {
    void loadAgents();
    void loadStats();
    api<HotlineSettings>('/settings')
      .then((s) => {
        setCategories(s.categories);
        setClientLogLevel(s.logLevel);
      })
      .catch(() => {});
    api<LineState>('/line').then(setLine).catch(() => {});
    void loadBranding();
    api<Call[]>('/calls/live')
      .then((calls) => setLiveCalls(Object.fromEntries(calls.map((c) => [c.id, c]))))
      .catch(() => {});
    setContactsVersion((v) => v + 1);
  }, [loadAgents, loadStats]);

  useEffect(() => {
    logger.info('Appli démarrée', { agent: me.username, version: '0.5' });
    // Sans attendre le temps réel (qui peut être coupé) : rechargé aussi à chaque (re)connexion
    loadAll();

    return connectRealtime(
      session.token,
      (m) => {
        if (m.type === 'call' && m.data) {
          const call = m.data as Call;
          setLastCallEvent(call);
          setLiveCalls((prev) => {
            const next = { ...prev };
            if (call.ended_at) delete next[call.id];
            else next[call.id] = call;
            return next;
          });
          void loadStats();
        } else if (m.type === 'presence') {
          const snap = new Map((m.data as { agentId: number; status: Presence; wrapUntil: string | null }[]).map((p) => [p.agentId, p]));
          setAgents((prev) =>
            prev.map((a) => ({ ...a, online: snap.has(a.id), status: snap.get(a.id)?.status ?? a.status, wrapUntil: snap.get(a.id)?.wrapUntil ?? null })),
          );
        } else if (m.type === 'contacts') {
          setContactsVersion((v) => v + 1);
        } else if (m.type === 'line') {
          const l = m.data as LineState;
          logger[l.ok ? 'info' : 'warn'](`Ligne SIP : ${l.detail}`);
          setLine(l);
        } else if (m.type === 'branding') {
          setBranding(m.data as Branding);
        } else if (m.type === 'settings') {
          setCategories((m.data as HotlineSettings).categories);
          setClientLogLevel((m.data as HotlineSettings).logLevel);
        }
      },
      setOnline,
      loadAll,
    );
  }, [session.token, loadStats, loadAll]);

  // --- Sonnerie + notification système à l'arrivée d'un appel
  const incoming = phone.call?.state === 'incoming';
  useEffect(() => {
    if (!incoming || !phone.call) return;
    logger.info('Sonnerie affichée à l’écran', { number: phone.call.number, hidden: document.hidden, notification: 'Notification' in window ? Notification.permission : 'absent' });
    startRingtone();
    // Le préfixe 📞 fait passer l'appli Windows au premier plan (cf. desktop/src-tauri/src/lib.rs)
    const previousTitle = document.title;
    document.title = `📞 ${phone.call.displayName || formatNumber(phone.call.number)} – ${appTitle}`;
    let notif: Notification | undefined;
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
      notif = new Notification('Appel entrant', { body: phone.call.displayName || formatNumber(phone.call.number), tag: 'openhotline-incoming', requireInteraction: true });
      notif.onclick = () => window.focus();
    }
    return () => {
      stopRingtone();
      document.title = previousTitle;
      notif?.close();
    };
  }, [incoming]); // eslint-disable-line react-hooks/exhaustive-deps

  // Audio et permission de notification exigent un geste utilisateur : on attend le premier clic / la première touche
  useEffect(() => {
    const onGesture = () => {
      unlockAudio();
      if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };
    window.addEventListener('pointerdown', onGesture, { once: true });
    window.addEventListener('keydown', onGesture, { once: true });
    return () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };
  }, []);

  const myStatus = agents.find((a) => a.id === me.id)?.status ?? 'available';
  const myWrapUntil = agents.find((a) => a.id === me.id)?.wrapUntil ?? null;
  const setPresence = (status: Presence) => {
    logger.info(`Statut choisi : ${status}`);
    // Mise à jour optimiste, annulée avec message visible si le serveur refuse
    const previous = myStatus;
    const apply = (st: Presence) => setAgents((prev) => prev.map((a) => (a.id === me.id ? { ...a, status: st } : a)));
    apply(status);
    api('/presence', { method: 'PUT', body: { status } }).catch((e) => {
      logger.warn('Changement de statut refusé', { status, error: (e as Error).message });
      apply(previous);
      notify(`Statut non modifié : ${(e as Error).message}`);
    });
  };
  const myCall = Object.values(liveCalls).find((c) => c.agent_id === me.id) ?? null;
  const dial = (n: string) => void phoneRef.current?.dial(n);
  /** Rappel d'un appel manqué : prise en charge automatique, puis appel. */
  const callBack = async (c: Call) => {
    if (c.number && (await takeCallback(c, me.id))) dial(c.number);
  };
  const addContact = (number?: string | null) => setContactDraft({ phones: number ? [number] : [] });
  const busyAgentIds = new Set(Object.values(liveCalls).filter((c) => c.status === 'answered').map((c) => c.agent_id));
  // Quitter une page demande confirmation si des modifications n'y sont pas enregistrées (Réglages)
  const guarded = (action: () => void) => void confirmLeave().then((ok) => ok && action());
  // Changer de page referme le détail d'appel, qui sinon masque la nouvelle page.
  // Rester sur la même page ne quitte rien : pas de confirmation (Réglages reste affiché avec ses modifications).
  const go = (v: View, then?: () => void) => {
    const open = () => {
      setView(v);
      setSelectedCallId(null);
      then?.();
    };
    if (v === view) open();
    else guarded(open);
  };
  const logout = () =>
    guarded(() => {
      phoneRef.current?.hangup();
      android?.onLogout();
      onLogout();
    });
  // Le badge « à rappeler » mène directement à la liste correspondante
  const openNav = (v: View, e: React.MouseEvent) => {
    const toCallbacks = v === 'history' && !!(e.target as HTMLElement).closest('.badge');
    go(v, toCallbacks ? () => setHistoryFilter('callback') : undefined);
  };

  // Une seule pastille d'état, la cause la plus probable d'abord ; pas de rouge pendant la connexion (état normal au démarrage)
  const lineStatus = !online
    ? { cls: 'ko', text: 'Serveur hors ligne' }
    : phone.error
      ? { cls: 'ko', text: phone.error }
      : phone.registered
        ? { cls: 'ok', text: 'Ligne connectée' }
        : { cls: '', text: 'Connexion à la ligne…' };

  const nav: { id: View; label: string; icon: typeof History; badge?: number }[] = [
    { id: 'history', label: 'Appels', icon: History, badge: stats?.to_callback },
    { id: 'contacts', label: 'Contacts', icon: BookUser },
    { id: 'stats', label: 'Statistiques', icon: BarChart3 },
    { id: 'team', label: 'Équipe', icon: Users },
    { id: 'settings', label: 'Réglages', icon: SettingsIcon },
  ];
  const phoneTab = { id: 'phone' as View, label: 'Téléphone', icon: Phone, badge: undefined };

  // Titre de l'onglet : page affichée et rappels en attente ; pendant la sonnerie, le titre 📞 a la priorité
  const pageLabel = [...nav, phoneTab].find((n) => n.id === view)?.label;
  const toCallBack = stats?.to_callback ?? 0;
  useEffect(() => {
    if (incoming) return;
    document.title = `${toCallBack ? `(${toCallBack}) ` : ''}${pageLabel} – ${appTitle}`;
  }, [pageLabel, toCallBack, incoming, appTitle]);

  return (
    <div className={`app ${view === 'phone' || incoming ? 'show-phone' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          <BrandLogo size={28} /> <span className="brand-name" title={appTitle}>{appTitle}</span>
        </div>
        <nav>
          {nav.map((n) => (
            <button key={n.id} className={`nav-item ${view === n.id ? 'active' : ''}`} onClick={(e) => openNav(n.id, e)}>
              <n.icon size={18} /> {n.label}
              {!!n.badge && <span className="badge" title="Voir les appels à rappeler">{n.badge}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <button className="me" onClick={() => setShowAccount(true)} title="Mon compte">
            <strong>{me.display_name}</strong>
            <span className="muted small">@{me.username}</span>
          </button>
          <button className="icon-btn" title="Se déconnecter" onClick={logout}>
            <LogOut size={18} />
          </button>
        </div>
      </aside>

      <main className="main">
        {line?.ok === false && (
          <div className="line-alert" role="alert">
            <AlertTriangle size={18} />
            <span>
              <strong>Les appels n'arrivent plus</strong> depuis {formatDate(line.since)} : la ligne téléphonique est déconnectée
              ({line.detail}). Les administrateurs ont été prévenus par e-mail s'ils l'ont configuré.
            </span>
          </div>
        )}
        <header className="topbar">
          <div className="presence-switch" role="group" aria-label="Mon statut">
            <button className={myStatus === 'available' ? 'on available' : ''} onClick={() => setPresence('available')}>
              Disponible
            </button>
            <button className={myStatus === 'pause' ? 'on pause' : ''} onClick={() => setPresence('pause')}>
              En pause
            </button>
          </div>
          <div className="status-chips">
            <span className={`chip ${lineStatus.cls}`} role={lineStatus.cls === 'ko' ? 'alert' : undefined}>
              <span className="dot" /> {lineStatus.text}
            </span>
            {/* Sur mobile, la barre latérale (et « Mon compte ») est masquée */}
            <button className="only-mobile mobile-me link" onClick={() => setShowAccount(true)} aria-label="Mon compte">
              <UserRound size={18} /> {me.display_name}
            </button>
          </div>
        </header>

        {phone.call && view !== 'phone' && (
          <button className="call-bar" onClick={() => go('phone')}>
            <Phone size={16} />
            {phone.call.state === 'active' ? 'En communication' : 'Appel en cours'} · {phone.call.displayName || formatNumber(phone.call.number)}
            <span className="call-bar-back">Revenir à l'appel</span>
          </button>
        )}

        <div className="view">
          {view === 'history' && (
            <CallHistory
              lastCallEvent={lastCallEvent}
              stats={stats}
              filter={historyFilter}
              onFilter={setHistoryFilter}
              selectedId={selectedCallId}
              onSelect={setSelectedCallId}
              onCallBack={callBack}
              onAddContact={addContact}
              me={me}
              categories={categories}
            />
          )}
          {view === 'stats' && (
            <div className="stack">
              <PageHeader title="Statistiques" className="no-print">
                <Tabs variant="subnav" options={STATS_TABS} value={statsTab} onChange={setStatsTab} label="Statistiques" />
              </PageHeader>
              {statsTab === 'dashboard' ? <Dashboard /> : <Reports me={me} />}
            </div>
          )}
          {view === 'contacts' && (
            <div className="stack">
              <PageHeader title="Contacts">
                <Tabs variant="subnav" options={CONTACTS_TABS} value={contactsTab} onChange={setContactsTab} label="Carnet" />
              </PageHeader>
              {contactsTab === 'contacts' ? (
                <Contacts
                  version={contactsVersion}
                  isAdmin={me.is_admin}
                  companyFilter={companyFilter}
                  onClearCompany={() => setCompanyFilter(null)}
                  onDial={dial}
                  onEdit={(c) => setContactDraft(c)}
                  onNew={() => addContact()}
                />
              ) : (
                <Companies
                  version={contactsVersion}
                  isAdmin={me.is_admin}
                  onShowContacts={(id) => {
                    setCompanyFilter(id);
                    setContactsTab('contacts');
                  }}
                />
              )}
            </div>
          )}
          {view === 'settings' && (
            <div className="stack">
              <PageHeader title="Réglages">
                {me.is_admin && (
                  <Tabs variant="subnav" options={SETTINGS_TABS} value={settingsTab} onChange={(t) => t !== settingsTab && guarded(() => setSettingsTab(t))} label="Réglages" />
                )}
              </PageHeader>
              {settingsTab === 'logs' && me.is_admin ? <LogsViewer /> : <Settings isAdmin={me.is_admin} />}
            </div>
          )}
          {view === 'team' && (
            <Team me={me} agents={agents} busyIds={busyAgentIds} onChanged={loadAgents}>
              <Supervision liveCalls={Object.values(liveCalls)} agents={agents} meId={me.id} />
            </Team>
          )}
        </div>

        {selectedCallId && (
          <CallDetailPanel
            id={selectedCallId}
            lastCallEvent={lastCallEvent}
            onClose={() => setSelectedCallId(null)}
            onCallBack={callBack}
            onAddContact={addContact}
            me={me}
            categories={categories}
          />
        )}
      </main>

      <section className="phone">
        <PhonePanel
          phone={phone}
          softphone={phoneRef}
          myCall={myCall}
          agents={agents.filter((a) => a.id !== me.id && a.online)}
          onAddContact={addContact}
          contactsVersion={contactsVersion}
          onShowShortcuts={openShortcuts}
          categories={categories}
          wrapUntil={myWrapUntil}
        />
        <TeamStrip meId={me.id} agents={agents} liveCalls={Object.values(liveCalls)} />
      </section>

      <nav className="tabbar">
        {[...nav, phoneTab].map((n) => (
          <button key={n.id} className={view === n.id ? 'active' : ''} onClick={(e) => openNav(n.id, e)}>
            <n.icon size={20} />
            <span>{n.label}</span>
            {!!n.badge && <span className="badge">{n.badge}</span>}
          </button>
        ))}
      </nav>

      {showShortcuts && <ShortcutsHelp onClose={() => setShowShortcuts(false)} />}
      {showAccount && <AccountDialog me={me} onClose={() => setShowAccount(false)} onLogout={logout} />}
      {contactDraft && (
        <ContactForm initial={contactDraft} onClose={() => setContactDraft(null)} onSaved={() => setContactDraft(null)} />
      )}
    </div>
  );
}
