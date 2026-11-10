import { useEffect, useState } from 'react';
import { api, type DashboardStats } from '../lib/api';
import { formatDuration, plural } from '../lib/format';

const PERIODS = [
  { days: 7, label: '7 jours' },
  { days: 30, label: '30 jours' },
  { days: 90, label: '3 mois' },
  { days: 365, label: '12 mois' },
];

type Point = { label: string; title: string; answered: number; missed: number };

const pct = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);
const shortDay = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const longDay = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

/** Regroupe par semaine au-delà de 3 mois (sinon les colonnes deviennent illisibles). */
function dayPoints(s: DashboardStats): Point[] {
  if (s.days <= 90) {
    return s.byDay.map((d) => ({ label: shortDay(d.day), title: longDay(d.day), answered: d.answered, missed: d.missed }));
  }
  const weeks: Point[] = [];
  s.byDay.forEach((d, i) => {
    if (i % 7 === 0) weeks.push({ label: shortDay(d.day), title: `Semaine du ${longDay(d.day)}`, answered: 0, missed: 0 });
    const w = weeks[weeks.length - 1];
    w.answered += d.answered;
    w.missed += d.missed;
  });
  return weeks;
}

function hourPoints(s: DashboardStats): Point[] {
  const used = s.byHour.map((h) => h.hour);
  const from = Math.min(8, ...used);
  const to = Math.max(18, ...used);
  return Array.from({ length: to - from + 1 }, (_, i) => {
    const h = s.byHour.find((x) => x.hour === from + i);
    return { label: `${from + i} h`, title: `De ${from + i} h à ${from + i + 1} h`, answered: h?.answered ?? 0, missed: h?.missed ?? 0 };
  });
}

/** Colonnes empilées décrochés / manqués, avec infobulle au survol. */
function StackedColumns({ points, labelEvery = 1 }: { points: Point[]; labelEvery?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...points.map((p) => p.answered + p.missed));
  // Graduation « ronde » dont le milieu est un entier (2, 4, 6… puis 10, 20… puis 50, 100…)
  const step = max <= 10 ? 2 : max <= 50 ? 10 : 50;
  const top = Math.ceil(max / step) * step;
  const h = hover !== null ? points[hover] : null;
  return (
    <div className="viz">
      <div className="viz-plot" onMouseLeave={() => setHover(null)}>
        <div className="viz-grid" aria-hidden>
          <span style={{ bottom: '100%' }}>{top}</span>
          <span style={{ bottom: '50%' }}>{top / 2}</span>
          <span style={{ bottom: '0%' }}>0</span>
        </div>
        <div className="viz-cols">
          {points.map((p, i) => (
            <div key={i} className={`viz-col ${hover === i ? 'hover' : ''}`} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0} aria-label={`${p.title} : ${p.answered} décrochés, ${p.missed} manqués`}>
              <div className="viz-stack" style={{ height: `${((p.answered + p.missed) / top) * 100}%` }}>
                {p.missed > 0 && <div className="seg s2" style={{ flexGrow: p.missed }} />}
                {p.answered > 0 && <div className="seg s1" style={{ flexGrow: p.answered }} />}
              </div>
            </div>
          ))}
        </div>
        {h && hover !== null && (
          <div className="viz-tip" style={{ left: `${((hover + 0.5) / points.length) * 100}%` }} role="status">
            <strong>{h.title}</strong>
            <span><i className="key s1" /> Décrochés <b>{h.answered}</b></span>
            <span><i className="key s2" /> Manqués <b>{h.missed}</b></span>
          </div>
        )}
      </div>
      <div className="viz-x" aria-hidden>
        {points.map((p, i) => (
          <span key={i}>{i % labelEvery === 0 ? p.label : ''}</span>
        ))}
      </div>
    </div>
  );
}

const TOP_TABS = [
  { id: 'groups', label: 'Groupes' },
  { id: 'companies', label: 'Sociétés' },
  { id: 'contacts', label: 'Contacts' },
] as const;

/** « Qui appelle le plus » : barres horizontales, une seule série. */
function TopCallers({ top }: { top: DashboardStats['top'] }) {
  const [tab, setTab] = useState<(typeof TOP_TABS)[number]['id']>('groups');
  const rows = top[tab];
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <section className="card stack">
      <div className="row wrap">
        <h2 className="grow">Qui appelle le plus</h2>
        <div className="tabs" role="tablist">
          {TOP_TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>{t.label}</button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="muted small">
          {tab === 'contacts' ? 'Aucun appel reçu sur la période.' : "Aucun appel rattaché à une société : associez vos contacts à leur société (Contacts > Sociétés)."}
        </p>
      ) : (
        <ul className="hbars wide-labels">
          {rows.map((r) => (
            <li key={String(r.id)} title={`${r.name} : ${r.count} appels`}>
              <span className="hbar-label">{r.name}{r.detail && <span className="muted"> · {r.detail}</span>}</span>
              <span className="hbar-track"><i style={{ width: `${(r.count / max) * 100}%` }} /></span>
              <span className="hbar-value">{r.count}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Legend() {
  return (
    <div className="viz-legend">
      <span><i className="key s1" /> Décrochés</span>
      <span><i className="key s2" /> Manqués</span>
    </div>
  );
}

export function Dashboard() {
  const [days, setDays] = useState(30);
  const [s, setS] = useState<DashboardStats | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    api<DashboardStats>(`/stats?days=${days}`).then(setS).catch((e) => setError((e as Error).message));
  }, [days]);

  const k = s?.kpis;
  const daily = s ? dayPoints(s) : [];
  const hours = s ? hourPoints(s) : [];
  const maxCat = Math.max(1, ...(s?.byCategory ?? []).map((c) => c.count));
  const maxAgent = Math.max(1, ...(s?.byAgent ?? []).map((a) => a.inbound));

  return (
    <div className="stack dashboard">
      <div className="page-head">
        <h1>Statistiques</h1>
        <div className="tabs" role="tablist" aria-label="Période">
          {PERIODS.map((p) => (
            <button key={p.days} role="tab" aria-selected={days === p.days} className={days === p.days ? 'active' : ''} onClick={() => setDays(p.days)}>
              {p.label}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {!s || !k ? (
        !error && <p className="muted">Chargement…</p>
      ) : (
        <>
          <div className="kpis">
            <div className="kpi"><span>Appels reçus</span><strong>{k.inbound}</strong><small>{plural(k.outbound, 'appel')} passé{k.outbound > 1 ? 's' : ''}</small></div>
            <div className="kpi"><span>Taux de décroché</span><strong>{pct(k.answered, k.inbound - k.after_hours)} %</strong><small>{k.answered} décrochés pendant les horaires</small></div>
            <div className="kpi"><span>Attente moyenne</span><strong>{formatDuration(k.avg_wait)}</strong><small>avant décroché</small></div>
            <div className="kpi"><span>Durée moyenne</span><strong>{formatDuration(k.avg_duration)}</strong><small>par appel</small></div>
            <div className="kpi"><span>Manqués</span><strong>{k.missed}</strong><small>{k.voicemails} messages vocaux · {k.after_hours} hors horaires</small></div>
            <div className="kpi"><span>Délai de rappel</span><strong>{k.avg_callback_min ? formatDuration(k.avg_callback_min * 60) : '–'}</strong><small>{k.to_callback} encore à rappeler</small></div>
          </div>

          <section className="card stack">
            <div className="row wrap"><h2 className="grow">Appels reçus {days > 90 ? 'par semaine' : 'par jour'}</h2><Legend /></div>
            <StackedColumns points={daily} labelEvery={Math.ceil(daily.length / 10)} />
          </section>

          <section className="card stack">
            <div className="row wrap"><h2 className="grow">Heures d'affluence</h2><Legend /></div>
            <StackedColumns points={hours} />
          </section>

          <TopCallers top={s.top} />

          <div className="dash-grid">
            <section className="card stack">
              <h2>Par agent</h2>
              {s.byAgent.length === 0 ? (
                <p className="muted small">Aucun appel décroché sur la période.</p>
              ) : (
                <div className="table-scroll">
                <table className="data">
                  <thead>
                    <tr><th>Agent</th><th>Pris</th><th>Passés</th><th>Temps total</th><th>Moyenne</th></tr>
                  </thead>
                  <tbody>
                    {s.byAgent.map((a) => (
                      <tr key={a.id}>
                        <td>{a.name}</td>
                        <td>
                          <span className="inline-bar"><i style={{ width: `${(a.inbound / maxAgent) * 100}%` }} /></span>
                          {a.inbound}
                        </td>
                        <td>{a.outbound}</td>
                        <td>{formatDuration(a.talk_sec)}</td>
                        <td>{formatDuration(a.avg_sec)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              )}
            </section>

            <section className="card stack">
              <h2>Par motif</h2>
              {s.byCategory.length === 0 ? (
                <p className="muted small">Aucun appel décroché sur la période.</p>
              ) : (
                <ul className="hbars">
                  {s.byCategory.map((c) => (
                    <li key={c.category} title={`${c.category} : ${c.count} appels`}>
                      <span className="hbar-label">{c.category}</span>
                      <span className="hbar-track"><i style={{ width: `${(c.count / maxCat) * 100}%` }} /></span>
                      <span className="hbar-value">{c.count}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <details className="card">
            <summary>Voir les chiffres jour par jour</summary>
            <table className="data">
              <thead><tr><th>Jour</th><th>Décrochés</th><th>Manqués</th></tr></thead>
              <tbody>
                {[...s.byDay].reverse().map((d) => (
                  <tr key={d.day}><td>{longDay(d.day)}</td><td>{d.answered}</td><td>{d.missed}</td></tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </div>
  );
}
