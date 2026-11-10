import { Check, Hand, Phone, Undo2, UserPlus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, apiObjectUrl, claimCallback, type Call, type CallDetail, type Me } from '../lib/api';
import { callContactLabel } from '../lib/callerLabel';
import { notifyError } from '../lib/dialogs';
import { canFollowUp } from '../lib/followUp';
import { formatDate, formatDuration, formatNumber } from '../lib/format';
import { useEscape } from '../lib/useEscape';
import { CallIcon, callSummary, transferNote } from './CallHistory';
import { CategoryPicker } from './CategoryPicker';
import { LoadError } from './LoadError';

type Props = {
  id: number;
  lastCallEvent: Call | null;
  onClose: () => void;
  onCallBack: (c: Call) => void;
  onAddContact: (n: string) => void;
  me: Me;
  categories: string[];
};

export function CallDetailPanel({ id, lastCallEvent, onClose, onCallBack, onAddContact, me, categories }: Props) {
  const [call, setCall] = useState<CallDetail | null>(null);
  const [note, setNote] = useState('');
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioError, setAudioError] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [noteError, setNoteError] = useState('');
  const [sending, setSending] = useState(false);
  useEscape(onClose);

  // Message vocal : chargé avec le jeton (une balise <audio> ne peut pas l'envoyer)
  useEffect(() => {
    setAudioUrl(null);
    setAudioError(false);
    if (!call?.voicemail_sec || call.id !== id) return;
    let url: string | null = null;
    apiObjectUrl(`/calls/${id}/voicemail`).then((u) => setAudioUrl((url = u))).catch(() => setAudioError(true));
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [call?.id, call?.voicemail_sec]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = () =>
    api<CallDetail>(`/calls/${id}`)
      .then((c) => {
        setCall(c);
        setLoadError('');
      })
      .catch((e) => setLoadError(`Impossible de charger l'appel : ${(e as Error).message}`));
  useEffect(() => void load(), [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (lastCallEvent?.id === id) void load();
  }, [lastCallEvent]); // eslint-disable-line react-hooks/exhaustive-deps

  const addNote = async () => {
    if (!note.trim()) return;
    setSending(true);
    try {
      await api(`/calls/${id}/notes`, { body: { body: note } });
      setNote('');
      setNoteError('');
      void load();
    } catch (e) {
      setNoteError(`Note non enregistrée : ${(e as Error).message}`); // texte conservé pour un nouvel essai
    } finally {
      setSending(false);
    }
  };

  return (
    <aside className="drawer" aria-label="Détail de l'appel">
      <div className="drawer-head">
        <h2>Détail de l'appel</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Fermer"><X size={20} /></button>
      </div>
      {!call ? (
        loadError ? <LoadError error={loadError} onRetry={() => void load()} /> : <p className="muted">Chargement…</p>
      ) : (
        <div className="stack">
          <div className="detail-caller">
            <CallIcon call={call} />
            <div>
              <div className="title">{callContactLabel(call) ?? formatNumber(call.number)}</div>
              {callContactLabel(call) && <div className="sub">{formatNumber(call.number)}{call.contact_matches <= 1 && call.contact_company && ` · ${call.contact_company}`}{call.contact_matches <= 1 && call.parent_name && ` (groupe ${call.parent_name})`}</div>}
            </div>
          </div>

          <dl className="facts">
            <dt>Date</dt><dd>{formatDate(call.started_at)}</dd>
            <dt>Type</dt><dd>{call.direction === 'inbound' ? 'Entrant' : 'Sortant'}{call.after_hours && ' · hors horaires'}</dd>
            <dt>Résultat</dt><dd>{callSummary(call)}</dd>
            <dt>{call.direction === 'inbound' ? 'Décroché par' : 'Appelé par'}</dt><dd>{call.agent_name ?? '–'}{transferNote(call)}</dd>
            <dt>Attente</dt><dd>{formatDuration(call.wait_sec)}</dd>
            <dt>Durée</dt><dd>{formatDuration(call.duration_sec)}</dd>
            {call.status === 'missed' && (
              <>
                <dt>Rappel</dt>
                <dd>{call.callback_at ? `Fait par ${call.callback_name}` : call.assigned_name ? `${call.assigned_name} s'en occupe` : 'À rappeler'}</dd>
              </>
            )}
          </dl>

          {categories.length > 0 && call.status === 'answered' && (
            <CategoryPicker categories={categories} value={call.category} onChange={(c) => api(`/calls/${id}/category`, { method: 'PUT', body: { category: c } }).then(load).catch(notifyError)} />
          )}

          {call.voicemail_sec && (
            <div className="voicemail">
              <strong>Message vocal · {formatDuration(call.voicemail_sec)}</strong>
              {audioUrl ? (
                <audio src={audioUrl} controls />
              ) : audioError ? (
                <span className="error small">Message vocal indisponible : fichier introuvable sur le serveur.</span>
              ) : (
                <span className="muted small">Chargement…</span>
              )}
            </div>
          )}

          <div className="row wrap">
            {call.number && (
              <button className="btn primary" onClick={() => onCallBack(call)}><Phone size={16} /> Rappeler</button>
            )}
            {canFollowUp(call) && call.number && !call.callback_at && call.assigned_to !== me.id && (
              <button
                className="btn"
                onClick={() => claimCallback(id, 'Reprendre ce rappel ?', 'Reprendre').then(load).catch(notifyError)}
              >
                <Hand size={16} /> Je m'en occupe
              </button>
            )}
            {canFollowUp(call) && !call.callback_at && call.assigned_to === me.id && (
              <button className="btn ghost" onClick={() => api(`/calls/${id}/assign`, { body: { assign: false } }).then(load).catch(notifyError)}>
                Je ne m'en occupe plus
              </button>
            )}
            {canFollowUp(call) && (
              <button className="btn" onClick={() => api<CallDetail>(`/calls/${id}/callback`, { body: { done: !call.callback_at } }).then(load).catch(notifyError)}>
                {call.callback_at ? <><Undo2 size={16} /> Remettre à rappeler</> : <><Check size={16} /> Marquer comme rappelé</>}
              </button>
            )}
            {!call.contact_id && call.number && (
              <button className="btn ghost" onClick={() => onAddContact(call.number!)}><UserPlus size={16} /> Ajouter au carnet</button>
            )}
          </div>

          <h3>Notes</h3>
          {call.notes.length === 0 && <p className="muted small">Aucune note pour cet appel.</p>}
          <ul className="notes">
            {call.notes.map((n) => (
              <li key={n.id}>
                <p>{n.body}</p>
                <span className="muted small">{n.agent_name ?? '?'} · {formatDate(n.created_at)}</span>
              </li>
            ))}
          </ul>
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ajouter une note…" aria-label="Nouvelle note" />
          {noteError && <p className="error small" role="alert">{noteError}</p>}
          <button className="btn" disabled={!note.trim() || sending} onClick={addNote}>{sending ? 'Enregistrement…' : 'Ajouter la note'}</button>
        </div>
      )}
    </aside>
  );
}
