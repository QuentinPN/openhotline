import { Maximize2, Minimize2, Star } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Agent, Call } from '../lib/api';
import { formatClock, formatNumber, pluralize } from '../lib/format';
import { presenceLabel } from './Team';

/** Écran de supervision en direct : appelants en attente, conversations en cours, état de l'équipe. */
export function Supervision({ liveCalls, agents, meId }: { liveCalls: Call[]; agents: Agent[]; meId: number }) {
  const [now, setNow] = useState(Date.now());
  const [full, setFull] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    const onFs = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      clearInterval(t);
      document.removeEventListener('fullscreenchange', onFs);
    };
  }, []);

  const waiting = liveCalls
    .filter((c) => c.direction === 'inbound' && c.status === 'ringing')
    .sort((a, b) => Number(b.priority) - Number(a.priority) || a.started_at.localeCompare(b.started_at));
  const talking = liveCalls.filter((c) => c.status === 'answered');
  const busyIds = new Set(talking.map((c) => c.agent_id));
  // Même état que dans la liste Équipe et la colonne Collègues (après-appel compté avec les pauses)
  const presence = (a: Agent) => presenceLabel(a, busyIds.has(a.id)).cls;
  const countOf = (cls: string) => agents.filter((a) => presence(a) === cls).length;
  const count = { free: countOf('available'), talking: busyIds.size, pause: countOf('pause'), off: countOf('off') };
  const meFree = agents.some((a) => a.id === meId && presence(a) === 'available');
  const elapsed = (iso: string | null) => (iso ? formatClock(now - new Date(iso).getTime()) : '');
  const who = (c: Call) => c.contact_name ?? formatNumber(c.number);

  return (
    <section ref={root} className={`card stack supervision ${full ? 'full' : ''}`}>
      <div className="row wrap">
        <h2 className="grow">En direct</h2>
        <button
          className="btn ghost"
          onClick={() => (document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen())}
        >
          {full ? <><Minimize2 size={16} /> Quitter le plein écran</> : <><Maximize2 size={16} /> Plein écran</>}
        </button>
      </div>

      <div className="sup-counters">
        <div className={waiting.length ? 'alert' : ''}><strong>{waiting.length}</strong><span>en attente</span></div>
        <div><strong>{count.talking}</strong><span>en ligne</span></div>
        <div className="good"><strong>{count.free}</strong><span>{pluralize(count.free, 'disponible')}{meFree && ' (dont vous)'}</span></div>
        <div><strong>{count.pause}</strong><span>en pause</span></div>
        <div><strong>{count.off}</strong><span>hors ligne</span></div>
      </div>

      <div className="sup-cols">
        <div className="stack">
          <h3>Appelants en attente</h3>
          {waiting.length === 0 ? <p className="muted small">Personne n'attend.</p> : (
            <ul className="sup-list">
              {waiting.map((c) => (
                <li key={c.id} className={c.priority ? 'prio' : ''}>
                  <span className="grow">
                    {c.priority && <Star size={14} aria-label="Client prioritaire" />} {who(c)}
                    {c.contact_company && <span className="muted"> · {c.contact_company}</span>}
                  </span>
                  <span className="sup-time">{elapsed(c.started_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="stack">
          <h3>Conversations en cours</h3>
          {talking.length === 0 ? <p className="muted small">Aucune conversation.</p> : (
            <ul className="sup-list">
              {talking.map((c) => (
                <li key={c.id}>
                  <span className="grow">
                    <strong>{c.agent_name ?? '?'}</strong> ↔ {who(c)}
                    {c.contact_company && <span className="muted"> · {c.contact_company}</span>}
                  </span>
                  <span className="sup-time">{elapsed(c.answered_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
