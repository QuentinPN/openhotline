import { Hand, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Search, StickyNote, UserPlus, Voicemail } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, claimCallback, type Call, type Me, type Stats } from '../lib/api';
import { activable } from '../lib/a11y';
import { callContactLabel } from '../lib/callerLabel';
import { notifyError } from '../lib/dialogs';
import { canFollowUp } from '../lib/followUp';
import { formatDate, formatDuration, formatNumber } from '../lib/format';
import { LoadError } from './LoadError';
import { PageHeader } from './PageHeader';
import { Tabs } from './Tabs';

export type CallFilter = 'all' | 'callback' | 'mine' | 'voicemail' | 'missed' | 'inbound' | 'outbound';
type Filter = CallFilter;
// Deux groupes : ce qui reste à traiter, puis la consultation de l'historique
const TODO_FILTERS = [
  { id: 'callback', label: 'À rappeler' },
  { id: 'mine', label: 'Mes rappels' },
  { id: 'voicemail', label: 'Messages vocaux' },
] as const;
const HISTORY_FILTERS = [
  { id: 'all', label: 'Tous' },
  { id: 'missed', label: 'Manqués' },
  { id: 'inbound', label: 'Entrants' },
  { id: 'outbound', label: 'Sortants' },
] as const;

const EMPTY: Record<Filter, string> = {
  all: 'Aucun appel.',
  callback: 'Aucun appel à rappeler.',
  mine: "Vous n'avez aucun rappel en cours.",
  voicemail: 'Aucun message vocal.',
  missed: 'Aucun appel manqué.',
  inbound: 'Aucun appel entrant.',
  outbound: 'Aucun appel sortant.',
};

type Props = {
  lastCallEvent: Call | null;
  stats: Stats | null;
  filter: Filter;
  onFilter: (f: Filter) => void;
  selectedId: number | null;
  onSelect: (id: number) => void;
  onCallBack: (c: Call) => void;
  onAddContact: (n: string) => void;
  me: Me;
  categories: string[];
};

export function CallIcon({ call }: { call: Call }) {
  if (call.voicemail_sec) return <Voicemail className="ic-missed" size={18} />;
  if (call.status === 'missed') return <PhoneMissed className="ic-missed" size={18} />;
  if (call.direction === 'outbound') return <PhoneOutgoing className="ic-out" size={18} />;
  return <PhoneIncoming className="ic-in" size={18} />;
}

/** « · Transféré à X » quand l'appel a fini chez un autre agent que celui qui a décroché */
export const transferNote = (c: Call) =>
  c.last_agent_id && c.last_agent_id !== c.agent_id ? ` · Transféré à ${c.last_agent_name ?? '?'}` : '';

export function callSummary(c: Call): string {
  if (!c.ended_at) {
    if (c.status === 'answered') return `En cours avec ${c.last_agent_name ?? c.agent_name ?? '?'}`;
    if (c.status !== 'missed') return 'Sonne…';
    return c.assigned_name ? `Sur la messagerie… · ${c.assigned_name} s'en occupe` : 'Sur la messagerie…';
  }
  if (c.status === 'missed') {
    const what = c.voicemail_sec
      ? `Message vocal (${formatDuration(c.voicemail_sec)})`
      : c.after_hours ? 'Hors horaires' : `Manqué · attente ${formatDuration(c.wait_sec)}`;
    if (c.callback_at) return `${what} · rappelé par ${c.callback_name}`;
    return c.assigned_name ? `${what} · ${c.assigned_name} s'en occupe` : what;
  }
  if (c.status === 'failed') return `Sans réponse · ${c.agent_name ?? ''}`;
  return `${c.direction === 'inbound' ? 'Pris par' : 'Appelé par'} ${c.agent_name ?? '?'}${transferNote(c)} · ${formatDuration(c.duration_sec)}`;
}

function matches(c: Call, f: Filter, me: Me, category: string) {
  if (category && c.category !== category) return false;
  if (f === 'mine') return c.assigned_to === me.id && !c.callback_at;
  if (f === 'missed') return c.status === 'missed';
  if (f === 'voicemail') return !!c.voicemail_sec;
  if (f === 'callback') return c.status === 'missed' && !c.callback_at;
  if (f === 'inbound' || f === 'outbound') return c.direction === f;
  return true;
}

export function CallHistory({ lastCallEvent, stats, filter, onFilter, selectedId, onSelect, onCallBack, onAddContact, me, categories }: Props) {
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [calls, setCalls] = useState<Call[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState('');

  const load = async (before?: string) => {
    setLoading(true);
    const params = new URLSearchParams({ filter, q, limit: '50', ...(category ? { category } : {}), ...(before ? { before } : {}) });
    try {
      const rows = await api<Call[]>(`/calls?${params}`);
      setCalls((prev) => (before ? [...prev, ...rows] : rows));
      setHasMore(rows.length === 50);
      setError('');
    } catch (e) {
      setError(`Impossible de charger les appels : ${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [filter, q, category]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mise à jour en direct
  useEffect(() => {
    const c = lastCallEvent;
    if (!c) return;
    setCalls((prev) => {
      const i = prev.findIndex((p) => p.id === c.id);
      if (!matches(c, filter, me, category)) return i >= 0 ? prev.filter((p) => p.id !== c.id) : prev;
      if (i >= 0) return prev.map((p) => (p.id === c.id ? c : p));
      return q ? prev : [c, ...prev];
    });
  }, [lastCallEvent]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="stack">
      <PageHeader
        title="Appels"
        actions={stats && (
          <div className="stats">
            <div><strong>{stats.inbound}</strong><span>reçus aujourd'hui</span></div>
            <div><strong>{stats.answered}</strong><span>décrochés</span></div>
            {/* Les compteurs « à traiter » ouvrent la liste correspondante */}
            <button className={filter === 'voicemail' ? 'active' : ''} onClick={() => onFilter('voicemail')}>
              <strong>{stats.voicemails}</strong><span>messages vocaux</span>
            </button>
            <button className={`${stats.to_callback ? 'warn' : ''} ${filter === 'callback' ? 'active' : ''}`} onClick={() => onFilter('callback')}>
              <strong>{stats.to_callback}</strong><span>à rappeler</span>
            </button>
            <div><strong>{formatDuration(stats.avg_wait)}</strong><span>attente moy.</span></div>
          </div>
        )}
      />

      <div className="toolbar">
        <div className="row wrap">
          <Tabs options={TODO_FILTERS} value={filter} onChange={onFilter} label="À traiter" />
          <span className="toolbar-sep" aria-hidden />
          <Tabs options={HISTORY_FILTERS} value={filter} onChange={onFilter} label="Historique" />
        </div>
        <div className="row wrap">
          {categories.length > 0 && (
            <select className="select" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Catégorie">
              <option value="">Toutes catégories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          )}
          <label className="search">
            <Search size={16} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nom, numéro, société ou note" />
          </label>
        </div>
      </div>

      {error && <LoadError error={error} onRetry={() => void load()} />}
      {loading && calls.length === 0 && !error && <p className="muted">Chargement…</p>}
      <ul className="list">
        {calls.map((c) => (
          <li key={c.id} className={`list-row clickable ${selectedId === c.id ? 'selected' : ''} ${c.status === 'missed' && !c.callback_at ? 'attention' : ''}`} {...activable(() => onSelect(c.id))}>
            <CallIcon call={c} />
            <div className="grow">
              <div className="title">
                {callContactLabel(c) ?? formatNumber(c.number)}
                {c.contact_matches <= 1 && c.contact_company && <span className="muted"> · {c.contact_company}{c.parent_name && ` (${c.parent_name})`}</span>}
              </div>
              <div className="sub">
                {callContactLabel(c) && <>{formatNumber(c.number)} · </>}
                {callSummary(c)}
                {c.category && <span className="tag">{c.category}</span>}
                {/* Sur mobile, la colonne de date est masquée faute de place : l'heure passe ici */}
                <span className="only-mobile">{formatDate(c.started_at)}</span>
              </div>
            </div>
            {c.notes_count > 0 && (
              <span className="muted small note-count" title={`${c.notes_count} note(s)`}>
                <StickyNote size={14} /> {c.notes_count}
              </span>
            )}
            <span className="muted small nowrap">{formatDate(c.started_at)}</span>
            <div className="row-actions" onClick={(e) => e.stopPropagation()}>
              {canFollowUp(c) && c.number && !c.callback_at && !c.assigned_to && (
                <button className="icon-btn" title="Je m'en occupe" onClick={() => void claimCallback(c.id, 'Reprendre ce rappel ?', 'Reprendre').catch(notifyError)}>
                  <Hand size={18} />
                </button>
              )}
              {!c.contact_id && c.number && (
                <button className="icon-btn" title="Ajouter au carnet" onClick={() => onAddContact(c.number!)}>
                  <UserPlus size={18} />
                </button>
              )}
              {c.number && (
                <button className="icon-btn" title="Rappeler" onClick={() => onCallBack(c)}>
                  <Phone size={18} />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {!loading && !error && calls.length === 0 && (
        <p className="empty">{q ? `Aucun appel ne correspond à « ${q} ».` : `${EMPTY[filter]}${category ? ` (motif « ${category} »)` : ''}`}</p>
      )}
      {hasMore && (
        <button className="btn ghost center" disabled={loading} onClick={() => load(calls[calls.length - 1]?.started_at)}>
          Afficher plus
        </button>
      )}
    </div>
  );
}
