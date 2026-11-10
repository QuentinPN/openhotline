import {
  ArrowRightLeft,
  Delete,
  Grid3x3,
  Mic,
  MicOff,
  Pause,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Play,
  Star,
  UserPlus,
} from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { api, type Agent, type Call, type Lookup } from '../lib/api';
import { lookupLabel } from '../lib/callerLabel';
import { formatClock, formatDate, formatNumber } from '../lib/format';
import { startRingtone } from '../lib/ringtone';
import type { PhoneState, Softphone } from '../lib/softphone';
import { notifyError } from '../lib/dialogs';
import { CategoryPicker } from './CategoryPicker';

type Props = {
  phone: PhoneState;
  softphone: RefObject<Softphone | null>;
  myCall: Call | null;
  agents: Agent[];
  onAddContact: (number: string) => void;
  contactsVersion: number;
  onShowShortcuts: () => void;
  categories: string[];
  wrapUntil: string | null;
};

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function PhonePanel({ phone, softphone, myCall, agents, onAddContact, contactsVersion, onShowShortcuts, categories, wrapUntil }: Props) {
  const call = phone.call;
  const sp = () => softphone.current;
  const [number, setNumber] = useState('');
  const [lookup, setLookup] = useState<Lookup>(null);
  const [pickedId, setPickedId] = useState<number | null>(null); // contact choisi parmi plusieurs possibles
  const [showKeypad, setShowKeypad] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);
  const [transferTo, setTransferTo] = useState<Agent | null>(null); // choisi, en attente de confirmation
  const [note, setNote] = useState('');
  const [noteSaved, setNoteSaved] = useState(false);
  const wrapLeft = wrapUntil ? Math.ceil((new Date(wrapUntil).getTime() - Date.now()) / 1000) : 0;
  const now = useNow(call?.state === 'active' || wrapLeft > 0);
  const dialInput = useRef<HTMLInputElement>(null);

  // Raccourcis clavier (voir ShortcutsHelp). L'appli Windows envoie aussi F9/F8 quand elle n'a pas le focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));
      // Entrée sur un bouton, une ligne ou dans une fenêtre garde son action : elle ne décroche pas
      const onControl = !!t?.closest('button, a, [role="button"], [role="dialog"]');
      const s = softphone.current;
      const state = call?.state;
      const handled = () => e.preventDefault();

      if (e.key === 'F9' || (e.key === 'Enter' && !typing && !onControl && state === 'incoming')) {
        if (state === 'incoming') void s?.answer();
        else if (!call && number.trim()) void s?.dial(number.trim());
        return handled();
      }
      if (e.key === 'F8') {
        s?.hangup();
        return handled();
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'm' && state === 'active') {
        s?.toggleMute();
        return handled();
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'k') {
        dialInput.current?.focus();
        return handled();
      }
      if (typing || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === '?') {
        onShowShortcuts();
        return handled();
      }
      // Chiffres : touches DTMF en communication, sinon saisie du numéro
      if (/^[0-9*#]$/.test(e.key)) {
        if (state === 'active') s?.dtmf(e.key);
        else if (!call) {
          setNumber((n) => n + e.key);
          dialInput.current?.focus();
        }
        return handled();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [call, number, softphone, onShowShortcuts]);

  // Qui appelle ? (contact + dernier échange)
  useEffect(() => {
    setLookup(null);
    setPickedId(null);
    if (!call?.number) return;
    let stale = false; // réponse d'un appel précédent ignorée
    api<Lookup>(`/contacts/lookup?number=${encodeURIComponent(call.number)}`).then((l) => !stale && setLookup(l)).catch(() => {});
    return () => {
      stale = true;
    };
  }, [call?.number, contactsVersion]);

  // Fin d'appel : on enregistre automatiquement la note non sauvegardée
  const callIdRef = useRef<number | null>(null);
  const noteRef = useRef('');
  noteRef.current = note;
  if (myCall) callIdRef.current = myCall.id;
  // Note non enregistrée (échec d'envoi ou appel pas encore identifié) : conservée avec l'erreur, nouvel essai possible
  const [unsent, setUnsent] = useState<{ id: number | null; text: string } | null>(null);
  const [noteError, setNoteError] = useState('');
  const sendNote = async (id: number | null, text: string) => {
    try {
      if (!id) throw new Error('Appel pas encore identifié');
      await api(`/calls/${id}/notes`, { body: { body: text } });
      setNoteError('');
      return true;
    } catch (e) {
      setNoteError(`Note non enregistrée : ${(e as Error).message}`);
      return false;
    }
  };
  useEffect(() => {
    if (call) return;
    const id = callIdRef.current;
    const text = noteRef.current;
    if (text.trim()) {
      setUnsent({ id, text });
      void sendNote(id, text).then((ok) => ok && setUnsent(null));
    }
    callIdRef.current = null;
    setNote('');
    setNoteSaved(false);
    setShowKeypad(false);
    setShowTransfer(false);
    setTransferTo(null);
  }, [call]);

  const saveNote = async () => {
    if (!myCall || !note.trim()) return;
    if (!(await sendNote(myCall.id, note))) return; // texte conservé en cas d'échec
    setNote('');
    setNoteSaved(true);
  };
  const retryUnsent = async () => {
    if (!unsent) return;
    const id = unsent.id ?? callIdRef.current;
    if (await sendNote(id, unsent.text)) setUnsent(null);
    else setUnsent({ ...unsent, id });
  };

  // Plusieurs contacts peuvent partager un numéro : libellé commun tant que l'agent n'a pas choisi (B38)
  const contacts = lookup?.contacts ?? [];
  const picked = contacts.length === 1 ? contacts[0] : contacts.find((c) => c.id === pickedId) ?? null;
  const who = picked?.name ?? lookupLabel(contacts) ?? (call?.displayName && call.displayName !== call.number ? call.displayName : null);
  // Société du contact, ou société dont c'est le standard
  const companyName = picked ? picked.company_name : contacts.length ? null : lookup?.company?.name ?? null;
  const parentName = picked ? picked.parent_name : contacts.length ? null : lookup?.company?.parent_name ?? null;
  const priority = !!(picked ? picked.priority : contacts.length ? contacts.some((c) => c.priority) : lookup?.company?.priority);

  // Client prioritaire : sonnerie distincte (la sonnerie normale est lancée par Workspace)
  useEffect(() => {
    if (call?.state === 'incoming' && priority) startRingtone(true);
  }, [call?.state, priority]);
  const numberLabel = formatNumber(lookup?.number ?? call?.number);

  // ------------------------------------------------------------ Appel entrant
  if (call?.state === 'incoming') {
    return (
      <div className="phone-card incoming">
        <div className="ring-icon"><PhoneIncoming size={28} /></div>
        <p className="muted">Appel entrant</p>
        {priority && <p className="prio-badge"><Star size={14} /> Client prioritaire</p>}
        <h2 className="caller">{who ?? numberLabel}</h2>
        {who && <p className="caller-sub">{numberLabel}</p>}
        {companyName && (
          <p className="caller-company">
            {companyName}
            {parentName && <span> · groupe {parentName}</span>}
          </p>
        )}
        {contacts.length > 1 && !picked && (
          <div className="transfer">
            {contacts.map((c) => (
              <button key={c.id} className="btn block" onClick={() => setPickedId(c.id)}>
                {c.name}{c.company_name && <span className="muted small"> · {c.company_name}</span>}
              </button>
            ))}
          </div>
        )}
        {lookup?.lastCall && (
          <div className="last-call">
            <strong>Dernier appel</strong> {formatDate(lookup.lastCall.started_at)}
            {lookup.lastCall.agent_name && ` · ${lookup.lastCall.agent_name}`}
            {lookup.lastCall.last_note && <p>« {lookup.lastCall.last_note} »</p>}
          </div>
        )}
        {contacts.length === 0 && !lookup?.company && <p className="muted small">Numéro inconnu du carnet</p>}
        <div className="answer-row">
          <div className="key-hint">
            <button className="round-btn danger" onClick={() => sp()?.hangup()} aria-label="Refuser (F8)">
              <PhoneOff size={26} />
            </button>
            <kbd>F8</kbd>
          </div>
          <div className="key-hint">
            <button className="round-btn success big" onClick={() => void sp()?.answer()} aria-label="Décrocher (F9 ou Entrée)">
              <Phone size={30} />
            </button>
            <kbd>F9</kbd>
          </div>
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------ En ligne / appel sortant
  if (call) {
    const active = call.state === 'active';
    return (
      <div className="phone-card">
        <p className="muted">{active ? (call.held ? 'En attente' : 'En communication') : call.ringing ? 'Sonne…' : 'Appel en cours…'}</p>
        <h2 className="caller">{who ?? numberLabel}</h2>
        {who && <p className="caller-sub">{numberLabel}</p>}
        <p className="timer">{active && call.answeredAt ? formatClock(now - call.answeredAt) : '··'}</p>

        {active && (
          <div className="controls">
            <button className={`ctrl ${call.muted ? 'on' : ''}`} onClick={() => sp()?.toggleMute()}>
              {call.muted ? <MicOff /> : <Mic />} {call.muted ? 'Réactiver' : 'Muet'} <kbd>Ctrl M</kbd>
            </button>
            <button className={`ctrl ${call.held ? 'on' : ''}`} onClick={() => void sp()?.toggleHold()}>
              {call.held ? <Play /> : <Pause />} {call.held ? 'Reprendre' : 'Attente'}
            </button>
            <button className={`ctrl ${showKeypad ? 'on' : ''}`} onClick={() => setShowKeypad((v) => !v)}>
              <Grid3x3 /> Clavier
            </button>
            <button className={`ctrl ${showTransfer ? 'on' : ''}`} onClick={() => { setShowTransfer((v) => !v); setTransferTo(null); }}>
              <ArrowRightLeft /> Transférer
            </button>
          </div>
        )}

        {showKeypad && (
          <div className="keypad small-keys">
            {KEYS.map((k) => (
              <button key={k} onClick={() => sp()?.dtmf(k)}>{k}</button>
            ))}
          </div>
        )}

        {showTransfer && (
          <div className="transfer">
            {transferTo ? (
              // Confirmation : un clic de travers ne doit pas faire perdre l'appel
              <>
                <p className="small">Transférer l'appel à <strong>{transferTo.display_name}</strong> ?</p>
                <div className="row end">
                  <button className="btn ghost" onClick={() => setTransferTo(null)}>Annuler</button>
                  <button className="btn primary" onClick={() => sp()?.transfer(transferTo.username)}>
                    <ArrowRightLeft size={16} /> Transférer
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="small muted">Transférer à un collègue connecté :</p>
                {agents.length === 0 && <p className="small">Personne d'autre n'est connecté.</p>}
                {/* Collègues disponibles d'abord */}
                {[...agents].sort((a, b) => Number(a.status === 'pause') - Number(b.status === 'pause')).map((a) => (
                  <button key={a.id} className="btn block" onClick={() => setTransferTo(a)}>
                    {a.display_name} {a.status === 'pause' && <span className="muted small">(pause)</span>}
                  </button>
                ))}
              </>
            )}
          </div>
        )}

        {active && myCall && categories.length > 0 && (
          <CategoryPicker
            categories={categories}
            value={myCall.category}
            onChange={(c) => void api(`/calls/${myCall.id}/category`, { method: 'PUT', body: { category: c } }).catch(notifyError)}
          />
        )}

        {active && (
          <div className="call-notes">
            <label className="small muted" htmlFor="call-note">Note sur l'appel</label>
            <textarea
              id="call-note"
              rows={4}
              value={note}
              placeholder="Motif de l'appel, suite à donner… (enregistrée automatiquement en fin d'appel)"
              onChange={(e) => {
                setNote(e.target.value);
                setNoteSaved(false);
              }}
            />
            <div className="row">
              <button className="btn" onClick={saveNote} disabled={!myCall || !note.trim()}>Enregistrer la note</button>
              {noteSaved && <span className="small ok-text">Note enregistrée</span>}
            </div>
            {noteError && <p className="error small">{noteError}</p>}
            {contacts.length === 0 && call.number && (
              <button className="btn ghost" onClick={() => onAddContact(lookup?.number ?? call.number)}>
                <UserPlus size={16} /> Ajouter au carnet
              </button>
            )}
          </div>
        )}

        {/* Raccrocher en dernier : on remplit motif et note sans passer par le bouton le plus risqué */}
        <div className="key-hint">
          <button className="round-btn danger big hangup" onClick={() => sp()?.hangup()} aria-label="Raccrocher (F8)">
            <PhoneOff size={30} />
          </button>
          <kbd>F8</kbd>
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------ Repos : clavier
  return (
    <div className="phone-card idle">
      {unsent && (
        <div className="call-notes">
          <p className="error small">{noteError || 'Note non enregistrée'}</p>
          <p className="small">« {unsent.text} »</p>
          <button className="btn" onClick={() => void retryUnsent()}>Réessayer d'enregistrer la note</button>
        </div>
      )}
      {wrapLeft > 0 && now > 0 && (
        <div className="wrap-up">
          <span>Après-appel : vous ne sonnez pas pendant encore <strong>{wrapLeft} s</strong></span>
          <button className="btn small-btn" onClick={() => void api('/presence/ready', { body: {} })}>Je suis prêt</button>
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (number.trim()) void sp()?.dial(number.trim());
        }}
      >
        <div className="dial-input">
          <input
            ref={dialInput}
            value={number}
            onChange={(e) => setNumber(e.target.value)}
            placeholder="Numéro à appeler"
            inputMode="tel"
            aria-label="Numéro à appeler"
          />
          {number && (
            <button type="button" className="icon-btn" onClick={() => setNumber((n) => n.slice(0, -1))} aria-label="Effacer">
              <Delete size={20} />
            </button>
          )}
        </div>
        <div className="keypad">
          {KEYS.map((k) => (
            <button type="button" key={k} onClick={() => setNumber((n) => n + k)}>{k}</button>
          ))}
        </div>
        <div className="key-hint">
          <button className="round-btn success big" disabled={!number.trim() || !phone.registered} aria-label="Appeler (F9)">
            <Phone size={28} />
          </button>
          <kbd>F9</kbd>
        </div>
      </form>
      <button className="link small center kbd-only" onClick={onShowShortcuts}>Raccourcis clavier (?)</button>
      {!phone.registered && <p className="small muted center">La ligne n'est pas encore connectée.</p>}
    </div>
  );
}
