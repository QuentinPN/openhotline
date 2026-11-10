import { AlertTriangle, BarChart3, BookUser, History, Keyboard, LogOut, Phone, Settings as SettingsIcon, Users } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, apiBase, setCallActive, takeCallback, type Agent, type AuthSession, type Call, type Contact, type HotlineSettings, type LineState, type Presence, type Stats } from '../lib/api';
import { notify } from '../lib/dialogs';
import { formatDate, formatNumber } from '../lib/format';
import { logger, setClientLogLevel } from '../lib/logger';
import { android } from '../lib/native';
import { connectRealtime } from '../lib/realtime';
import { startRingtone, stopRingtone } from '../lib/ringtone';
import { Softphone, type PhoneState } from '../lib/softphone';
import { CallDetailPanel } from './CallDetailPanel';
import { CallHistory } from './CallHistory';
import { Companies } from './Companies';
import { DownloadLinks } from './DownloadLinks';
import { ContactForm } from './ContactForm';
import { Dashboard } from './Dashboard';
import { Contacts } from './Contacts';
import { PhonePanel } from './PhonePanel';
import { Reports } from './Reports';
import { Supervision } from './Supervision';
import { LogsViewer } from './LogsViewer';
import { Settings } from './Settings';
import { ShortcutsHelp } from './ShortcutsHelp';
import { Team } from './Team';
import { TeamStrip } from './TeamStrip';

type View = 'history' | 'contacts' | 'stats' | 'team' | 'settings' | 'phone';

/** Même seuil que la mise en page mobile de styles.css */
const MOBILE_QUERY = '(max-width: 900px)';

export function Workspace({ session, onLogout }: { session: AuthSession; onLogout: () => void }) {
  const me = session.agent;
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
    return () => void sp.stop();
  }, [session.sip]);

  // Un 401 pendant un appel est différé jusqu'à sa fin (voir expireSession)
  useEffect(() => setCallActive(!!phone.call), [phone.call]);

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
  const inCall = !!phone.call;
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
          logger[l.ok ? 'info' : 'warn'](`Ligne OVH : ${l.detail}`);
          setLine(l);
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
    document.title = `📞 ${phone.call.displayName || formatNumber(phone.call.number)} – OpenHotline`;
    let notif: Notification | undefined;
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
      notif = new Notification('Appel entrant', { body: phone.call.displayName || formatNumber(phone.call.number) });
      notif.onclick = () => window.focus();
    }
    return () => {
      stopRingtone();
      document.title = previousTitle;
      notif?.close();
    };
  }, [incoming]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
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
  // Changer de page referme le détail d'appel, qui sinon masque la nouvelle page
  const go = (v: View) => {
    setView(v);
    setSelectedCallId(null);
  };
  const logout = () => {
    phoneRef.current?.hangup();
    android?.onLogout();
    onLogout();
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

  return (
    <div className={`app ${view === 'phone' || incoming ? 'show-phone' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          <img src="/icon.svg" alt="" width={28} height={28} /> OpenHotline
        </div>
        <nav>
          {nav.map((n) => (
            <button key={n.id} className={`nav-item ${view === n.id ? 'active' : ''}`} onClick={() => go(n.id)}>
              <n.icon size={18} /> {n.label}
              {!!n.badge && <span className="badge">{n.badge}</span>}
            </button>
          ))}
        </nav>
        <DownloadLinks />
        <div className="sidebar-foot">
          <div className="me">
            <strong>{me.display_name}</strong>
            <span className="muted small">@{me.username}</span>
          </div>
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
            <button className="icon-btn kbd-only" title="Raccourcis clavier (?)" onClick={openShortcuts}><Keyboard size={18} /></button>
            {/* Sur mobile, la barre latérale (et son bouton de déconnexion) est masquée */}
            <span className="only-mobile mobile-me">
              <span className="muted small">{me.display_name}</span>
              <button className="icon-btn" title="Se déconnecter" aria-label="Se déconnecter" onClick={logout}>
                <LogOut size={18} />
              </button>
            </span>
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
              <div className="tabs no-print" role="tablist">
                <button role="tab" aria-selected={statsTab === 'dashboard'} className={statsTab === 'dashboard' ? 'active' : ''} onClick={() => setStatsTab('dashboard')}>Tableau de bord</button>
                <button role="tab" aria-selected={statsTab === 'reports'} className={statsTab === 'reports' ? 'active' : ''} onClick={() => setStatsTab('reports')}>Rapports mensuels</button>
              </div>
              {statsTab === 'dashboard' ? <Dashboard /> : <Reports me={me} />}
            </div>
          )}
          {view === 'contacts' && (
            <div className="stack">
              <div className="page-head">
                <h1>{contactsTab === 'contacts' ? 'Contacts' : 'Sociétés'}</h1>
                <div className="tabs" role="tablist">
                  <button role="tab" aria-selected={contactsTab === 'contacts'} className={contactsTab === 'contacts' ? 'active' : ''} onClick={() => setContactsTab('contacts')}>Contacts</button>
                  <button role="tab" aria-selected={contactsTab === 'companies'} className={contactsTab === 'companies' ? 'active' : ''} onClick={() => setContactsTab('companies')}>Sociétés</button>
                </div>
              </div>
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
              {me.is_admin && (
                <div className="tabs" role="tablist">
                  <button role="tab" aria-selected={settingsTab === 'settings'} className={settingsTab === 'settings' ? 'active' : ''} onClick={() => setSettingsTab('settings')}>Réglages</button>
                  <button role="tab" aria-selected={settingsTab === 'logs'} className={settingsTab === 'logs' ? 'active' : ''} onClick={() => setSettingsTab('logs')}>Journaux techniques</button>
                </div>
              )}
              {settingsTab === 'logs' && me.is_admin ? <LogsViewer /> : <Settings isAdmin={me.is_admin} />}
            </div>
          )}
          {view === 'team' && (
            <div className="stack">
              <Supervision liveCalls={Object.values(liveCalls)} agents={agents} />
              <Team me={me} agents={agents} busyIds={busyAgentIds} onChanged={loadAgents} />
            </div>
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
        {[...nav, { id: 'phone' as View, label: 'Téléphone', icon: Phone, badge: undefined }].map((n) => (
          <button key={n.id} className={view === n.id ? 'active' : ''} onClick={() => go(n.id)}>
            <n.icon size={20} />
            <span>{n.label}</span>
            {!!n.badge && <span className="badge">{n.badge}</span>}
          </button>
        ))}
      </nav>

      {showShortcuts && <ShortcutsHelp onClose={() => setShowShortcuts(false)} />}
      {contactDraft && (
        <ContactForm initial={contactDraft} onClose={() => setContactDraft(null)} onSaved={() => setContactDraft(null)} />
      )}
    </div>
  );
}
