import { useEffect, useState } from 'react';
import type { Agent, Call } from '../lib/api';
import { formatClock, formatNumber } from '../lib/format';
import { presenceLabel } from './Team';

type Props = { meId: number; agents: Agent[]; liveCalls: Call[] };

const ORDER: Record<string, number> = { available: 0, busy: 1, pause: 2, off: 3 };

/** État de l'équipe, visible par tous les agents : qui est libre, qui est en ligne (avec qui, depuis quand). */
export function TeamStrip({ meId, agents, liveCalls }: Props) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const callOf = new Map(liveCalls.filter((c) => c.status === 'answered' && c.agent_id).map((c) => [c.agent_id, c]));
  const rows = agents
    .filter((a) => a.id !== meId)
    .map((a) => ({ a, call: callOf.get(a.id), p: presenceLabel(a, callOf.has(a.id)) }))
    .sort((x, y) => ORDER[x.p.cls] - ORDER[y.p.cls] || x.a.display_name.localeCompare(y.a.display_name));
  const free = rows.filter((r) => r.p.cls === 'available').length;

  if (!rows.length) return null;
  return (
    <section className="team-strip">
      <h3>Collègues <span className="muted small">· {free} disponible{free > 1 ? 's' : ''}</span></h3>
      <ul>
        {rows.map(({ a, call, p }) => (
          <li key={a.id} className={p.cls}>
            <span className={`presence ${p.cls}`}><span className="dot" /></span>
            <span className="grow">
              <span className="title">{a.display_name}</span>
              <span className="sub">
                {call
                  ? <>avec {call.contact_name ?? formatNumber(call.number)} · {call.answered_at ? formatClock(now - new Date(call.answered_at).getTime()) : ''}</>
                  : p.text}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
