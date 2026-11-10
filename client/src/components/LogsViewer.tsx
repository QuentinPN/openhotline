import { Download, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, apiObjectUrl } from '../lib/api';
import { activable } from '../lib/a11y';

type LogEntry = { time: string; level: string; msg: string; mod?: string; agent?: string; source?: string; [k: string]: unknown };

const LEVELS = [
  { id: 'trace', label: 'Tout (trace)' },
  { id: 'debug', label: 'Détails (debug)' },
  { id: 'info', label: 'Informations' },
  { id: 'warn', label: 'Avertissements' },
  { id: 'error', label: 'Erreurs' },
];

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Journaux techniques (administrateurs) : serveur ou applis, filtrables, actualisés en direct. */
export function LogsViewer() {
  const [file, setFile] = useState<'server' | 'clients'>('server');
  const [level, setLevel] = useState('info');
  const [q, setQ] = useState('');
  const [agent, setAgent] = useState('');
  const [live, setLive] = useState(true);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [error, setError] = useState('');

  const load = () => {
    const params = new URLSearchParams({ file, level, q, limit: '500', ...(agent ? { agent } : {}) });
    api<LogEntry[]>(`/logs?${params}`)
      .then((e) => {
        setEntries(e);
        setError('');
      })
      .catch((e) => setError((e as Error).message));
  };

  useEffect(() => {
    const t = setTimeout(load, q || agent ? 300 : 0);
    if (!live) return () => clearTimeout(t);
    const i = setInterval(load, 5000);
    return () => {
      clearTimeout(t);
      clearInterval(i);
    };
  }, [file, level, q, agent, live]); // eslint-disable-line react-hooks/exhaustive-deps

  const download = async () => {
    const url = await apiObjectUrl(`/logs/download?file=${file}`);
    const a = document.createElement('a');
    a.href = url;
    a.download = `openhotline-${file}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="stack">
      <p className="muted small">
        Pour comprendre un incident (« ça a sonné mais rien ne s'est affiché »), comparez le journal du <strong>serveur</strong>
        {' '}(appel reçu, agents qu'on a fait sonner et résultat sur chaque appareil) et celui des <strong>applis</strong> (appel
        reçu par l'appli, sonnerie affichée, erreurs). Le niveau de détail enregistré se règle dans Réglages.
      </p>
      <div className="toolbar">
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={file === 'server'} className={file === 'server' ? 'active' : ''} onClick={() => setFile('server')}>Serveur</button>
          <button role="tab" aria-selected={file === 'clients'} className={file === 'clients' ? 'active' : ''} onClick={() => setFile('clients')}>Applis des agents</button>
        </div>
        <div className="row wrap">
          <select className="select" value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Niveau minimum">
            {LEVELS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
          </select>
          {file === 'clients' && (
            <input className="select" value={agent} onChange={(e) => setAgent(e.target.value.trim())} placeholder="Agent (identifiant)" style={{ width: 150 }} />
          )}
          <label className="search">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher (numéro, agent, linkedid…)" />
          </label>
          <label className="check small"><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> En direct</label>
          <button className="icon-btn" title="Actualiser" onClick={load}><RefreshCw size={18} /></button>
          <button className="icon-btn" title="Télécharger le fichier complet" onClick={download}><Download size={18} /></button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="logs card">
        {entries.length === 0 && <p className="muted small">Aucun événement.</p>}
        {entries.map((e, i) => {
          const { time, level: lv, msg, mod, agent: ag, source, ...rest } = e;
          const hasDetails = Object.keys(rest).length > 0;
          return (
            <div key={i} className={`log-line lv-${lv}`} {...(hasDetails ? { ...activable(() => setOpen(open === i ? null : i)), 'aria-expanded': open === i } : {})}>
              <span className="log-time">{fmtTime(time)}</span>
              <span className={`log-level lv-${lv}`}>{lv}</span>
              <span className="log-mod">{file === 'clients' ? `${ag ?? '?'} · ${source ?? ''}` : mod ?? ''}</span>
              <span className="log-msg">{msg}{hasDetails && <span className="muted"> …</span>}</span>
              {open === i && <pre className="log-details">{JSON.stringify(rest, null, 2)}</pre>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
