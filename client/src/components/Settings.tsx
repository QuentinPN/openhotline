import { CalendarPlus, Plus, X } from 'lucide-react';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { api, type HotlineSettings, type Range, type Weekday } from '../lib/api';
import { formatDay } from '../lib/format';
import { frenchHolidays } from '../lib/holidays';
import { setUnsaved } from '../lib/unsaved';
import { AppearanceSettings } from './AppearanceSettings';
import { GreetingCard } from './GreetingCard';
import { LoadError } from './LoadError';
import { Tabs } from './Tabs';

const DAYS: [Weekday, string][] = [
  ['1', 'Lundi'],
  ['2', 'Mardi'],
  ['3', 'Mercredi'],
  ['4', 'Jeudi'],
  ['5', 'Vendredi'],
  ['6', 'Samedi'],
  ['7', 'Dimanche'],
];

const MODES: { id: HotlineSettings['mode']; label: string }[] = [
  { id: 'auto', label: 'Selon les horaires' },
  { id: 'open', label: 'Forcer ouverte' },
  { id: 'closed', label: 'Forcer fermée' },
];

const SECTIONS = {
  opening: 'Ouverture de la hotline',
  hours: "Horaires d'ouverture",
  closures: 'Jours de fermeture',
  missed: 'Appels non décrochés',
  queue: "File d'attente",
  wrapup: 'Après chaque appel',
  alert: 'Alerte si la ligne est coupée',
  logs: 'Journaux techniques',
  retention: 'Conservation des données (RGPD)',
  reports: 'Rapports mensuels',
  categories: "Motifs d'appel",
  greetings: 'Annonces vocales',
  appearance: 'Apparence',
} as const;
type SectionId = keyof typeof SECTIONS;
const sectionAnchor = (id: SectionId) => `reglage-${id}`;

/** Carte de réglage, retrouvable depuis le sommaire. */
function Section({ id, children }: { id: SectionId; children: ReactNode }) {
  return (
    <section id={sectionAnchor(id)} className="card stack">
      <h2>{SECTIONS[id]}</h2>
      {children}
    </section>
  );
}

/** Jours de fermeture à partir d'aujourd'hui. */
const upcomingDates = (dates: string[]) => dates.filter((d) => d >= new Date().toISOString().slice(0, 10));

const fullDay = (d: string) => formatDay(d, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });

/** Résumé lisible des horaires, réutilisé dans le texte d'annonce suggéré. */
function hoursSummary(s: HotlineSettings) {
  const fmt = (r: Range) => `de ${r.from.replace(':', ' h ').replace(' h 00', ' h')} à ${r.to.replace(':', ' h ').replace(' h 00', ' h')}`;
  const weekdays = DAYS.slice(0, 5).map(([d]) => JSON.stringify(s.week[d]));
  if (weekdays.every((w) => w === weekdays[0]) && s.week['1'].length) {
    return `du lundi au vendredi, ${s.week['1'].map(fmt).join(' et ')}`;
  }
  return 'aux horaires indiqués sur notre site';
}

/** Ce qu'un agent non administrateur a besoin de savoir, sans formulaire désactivé. */
function SettingsSummary({ s }: { s: HotlineSettings }) {
  const upcoming = upcomingDates(s.closedDates);
  return (
    <div className="stack settings">
      <p className="muted">Seul un administrateur peut modifier ces réglages.</p>
      <Section id="opening">
        <p className="readonly-line">
          {MODES.find((m) => m.id === s.mode)?.label} · hotline {s.openNow ? 'ouverte' : 'fermée'} en ce moment
        </p>
      </Section>
      <Section id="hours">
        <dl className="facts">
          {DAYS.map(([d, label]) => (
            <Fragment key={d}>
              <dt>{label}</dt>
              <dd>{s.week[d].length ? s.week[d].map((r) => `${r.from} – ${r.to}`).join(', ') : 'Fermé'}</dd>
            </Fragment>
          ))}
        </dl>
      </Section>
      <Section id="closures">
        {upcoming.length === 0 ? <p className="muted small">Aucune fermeture à venir.</p> : (
          <ul className="chips readonly">{upcoming.map((d) => <li key={d}>{fullDay(d)}</li>)}</ul>
        )}
      </Section>
      <Section id="categories">
        {s.categories.length === 0 ? <p className="muted small">Aucun motif.</p> : (
          <ul className="chips readonly">{s.categories.map((c) => <li key={c}>{c}</li>)}</ul>
        )}
      </Section>
    </div>
  );
}

export function Settings({ isAdmin }: { isAdmin: boolean }) {
  const [saved, setSaved] = useState<HotlineSettings | null>(null);
  const [s, setS] = useState<HotlineSettings | null>(null);
  const [newDate, setNewDate] = useState('');
  const [newCategory, setNewCategory] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [loadError, setLoadError] = useState('');

  const load = () =>
    api<HotlineSettings>('/settings')
      .then((x) => {
        setSaved(x);
        setS(x);
        setLoadError('');
      })
      .catch((e) => setLoadError(`Impossible de charger les réglages : ${(e as Error).message}`));
  useEffect(() => void load(), []);

  const dirty = !!s && !!saved && JSON.stringify({ ...s, greetings: 0, openNow: 0 }) !== JSON.stringify({ ...saved, greetings: 0, openNow: 0 });
  // Modifications non enregistrées : confirmation avant de changer de page, et avant de fermer l'onglet
  useEffect(() => {
    setUnsaved(dirty ? 'Les modifications des réglages seront perdues.' : null);
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => {
      setUnsaved(null);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [dirty]);

  if (!s || !saved) return loadError ? <LoadError error={loadError} onRetry={() => void load()} /> : <p className="muted">Chargement…</p>;
  if (!isAdmin) return <SettingsSummary s={saved} />;

  const update = (patch: Partial<HotlineSettings>) => {
    setS({ ...s, ...patch });
    setStatus('');
  };
  const setDay = (d: Weekday, ranges: Range[]) => update({ week: { ...s.week, [d]: ranges } });
  const addDates = (dates: string[]) => update({ closedDates: [...new Set([...s.closedDates, ...dates])].sort() });
  const year = new Date().getFullYear();
  const upcoming = upcomingDates(s.closedDates);

  const save = async () => {
    setError('');
    try {
      const res = await api<HotlineSettings>('/settings', { method: 'PUT', body: s });
      setSaved(res);
      setS(res);
      setStatus('Réglages enregistrés');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // Les annonces sont enregistrées immédiatement : on garde le reste du formulaire tel quel
  const onGreetingChange = (res: HotlineSettings) => {
    setSaved({ ...saved, greetings: res.greetings });
    setS({ ...s, greetings: res.greetings });
  };

  const company = '[nom de la société]';
  const vmText = s.voicemail
    ? 'Laissez-nous votre nom, votre numéro et l’objet de votre appel après le bip : nous vous rappellerons au plus vite.'
    : 'Merci de rappeler un peu plus tard.';

  return (
    <div className="stack settings">
      <span className={`status-pill ${saved.openNow ? 'open' : 'closed'}`}>
        <span className="dot" /> Hotline {saved.openNow ? 'ouverte' : 'fermée'} en ce moment
      </span>
      <nav className="settings-toc" aria-label="Sommaire des réglages">
        {(Object.keys(SECTIONS) as SectionId[]).map((id) => (
          <button key={id} className="link small" onClick={() => document.getElementById(sectionAnchor(id))?.scrollIntoView({ behavior: 'smooth' })}>
            {SECTIONS[id]}
          </button>
        ))}
      </nav>

      <div className="stack">
        <Section id="opening">
          <Tabs kind="radio" options={MODES} value={s.mode} onChange={(mode) => update({ mode })} label="Mode d'ouverture" />
          <p className="muted small">
            {s.mode === 'auto' && 'Les appels sonnent pendant les horaires ci-dessous, sauf les jours de fermeture.'}
            {s.mode === 'open' && 'Les appels sonnent tout le temps, quels que soient les horaires (pratique pour une astreinte).'}
            {s.mode === 'closed' && 'Personne ne sonne : les appelants entendent l’annonce « hors horaires » (pratique pour une fermeture imprévue).'}
          </p>
        </Section>

        <Section id="hours">
          <div className="week">
            {DAYS.map(([d, label]) => {
              const ranges = s.week[d];
              return (
                <div key={d} className="day-row">
                  <label className="check day-name">
                    <input
                      type="checkbox"
                      checked={ranges.length > 0}
                      onChange={(e) => setDay(d, e.target.checked ? [{ from: '09:00', to: '18:00' }] : [])}
                    />
                    {label}
                  </label>
                  <div className="ranges">
                    {ranges.length === 0 && <span className="muted small">Fermé</span>}
                    {ranges.map((r, i) => (
                      <span key={i} className="range">
                        <input type="time" value={r.from} aria-label={`${label} début`} onChange={(e) => setDay(d, ranges.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))} />
                        <span className="muted">à</span>
                        <input type="time" value={r.to} aria-label={`${label} fin`} onChange={(e) => setDay(d, ranges.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))} />
                        <button className="icon-btn" title="Retirer cette plage" onClick={() => setDay(d, ranges.filter((_, j) => j !== i))}><X size={16} /></button>
                      </span>
                    ))}
                    {ranges.length > 0 && ranges.length < 3 && (
                      <button className="btn ghost small-btn" onClick={() => setDay(d, [...ranges, { from: '14:00', to: '18:00' }])}>
                        <Plus size={14} /> Plage
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Section>

        <Section id="closures">
          <p className="muted small">Jours fériés, ponts, congés… La hotline est fermée toute la journée.</p>
          <div className="row wrap">
            <button className="btn" onClick={() => addDates(frenchHolidays(year))}><CalendarPlus size={16} /> Fériés {year}</button>
            <button className="btn" onClick={() => addDates(frenchHolidays(year + 1))}><CalendarPlus size={16} /> Fériés {year + 1}</button>
            <input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} aria-label="Ajouter une date" className="auto-width" />
            <button className="btn" disabled={!newDate} onClick={() => { addDates([newDate]); setNewDate(''); }}>Ajouter</button>
          </div>
          {upcoming.length === 0 ? (
            <p className="muted small">Aucune fermeture à venir.</p>
          ) : (
            <ul className="chips">
              {upcoming.map((d) => (
                <li key={d}>
                  {fullDay(d)}
                  <button className="icon-btn" title="Retirer" onClick={() => update({ closedDates: s.closedDates.filter((x) => x !== d) })}><X size={14} /></button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section id="missed">
          <label className="inline">
            Faire sonner les agents pendant
            <input type="number" min={10} max={120} value={s.ringSeconds} onChange={(e) => update({ ringSeconds: Number(e.target.value) })} />
            secondes, puis jouer l'annonce
          </label>
          <label className="check">
            <input type="checkbox" checked={s.voicemail} onChange={(e) => update({ voicemail: e.target.checked })} />
            Proposer de laisser un message vocal (écoutable dans l'historique des appels)
          </label>
        </Section>

        <Section id="queue">
          <p className="muted small">
            Quand tous les agents disponibles sont déjà en ligne, l'appelant entend l'annonce d'attente puis de la musique, et
            les agents sonnent dès que l'un d'eux se libère. Au-delà de la durée maximale, il passe à la messagerie.
          </p>
          <label className="check">
            <input type="checkbox" checked={s.queueSeconds > 0} onChange={(e) => update({ queueSeconds: e.target.checked ? 120 : 0 })} />
            Faire patienter les appelants
          </label>
          {s.queueSeconds > 0 && (
            <label className="inline">
              Attente maximale
              <input type="number" min={10} max={600} step={10} value={s.queueSeconds} onChange={(e) => update({ queueSeconds: Number(e.target.value) })} />
              secondes
            </label>
          )}
        </Section>

        <Section id="wrapup">
          <label className="inline">
            L'agent ne sonne pas pendant
            <input type="number" min={0} max={120} step={5} value={s.wrapUpSeconds} onChange={(e) => update({ wrapUpSeconds: Number(e.target.value) })} />
            secondes, le temps de finir sa note (0 = sonne tout de suite)
          </label>
        </Section>

        <Section id="alert">
          <label>
            Prévenir par e-mail <span className="muted small">(une adresse par ligne)</span>
            <textarea
              rows={2}
              value={s.alertEmails.join('\n')}
              onChange={(e) => update({ alertEmails: e.target.value.split(/[\n,;]/).map((x) => x.trim()) })}
              placeholder="informatique@votresociete.fr"
            />
          </label>
          <p className="muted small">
            Si la ligne SIP reste déconnectée plus de 3 minutes, ces adresses reçoivent une alerte, puis un message quand elle est rétablie.
            Un bandeau rouge s'affiche aussi pour tous les agents.
          </p>
        </Section>

        <Section id="logs">
          <label className="inline">
            Niveau de détail enregistré (serveur et applis)
            <select className="select" value={s.logLevel} onChange={(e) => update({ logLevel: e.target.value as HotlineSettings['logLevel'] })}>
              <option value="info">Normal</option>
              <option value="debug">Détaillé (pour un diagnostic)</option>
              <option value="trace">Très détaillé (messages SIP complets, volumineux)</option>
            </select>
          </label>
          <p className="muted small">
            Repassez en « Normal » une fois le problème compris. Fichiers sur le serveur : /var/log/openhotline (30 jours),
            consultables dans l'onglet Journaux techniques.
          </p>
        </Section>

        <Section id="retention">
          <label className="check">
            <input type="checkbox" checked={s.retentionEnabled} onChange={(e) => update({ retentionEnabled: e.target.checked })} />
            Effacer automatiquement les anciennes données
          </label>
          {s.retentionEnabled && (<>
          <label className="inline">
            Effacer les messages vocaux après
            <input type="number" min={0} max={120} value={s.retentionVoicemailMonths} onChange={(e) => update({ retentionVoicemailMonths: Number(e.target.value) })} />
            mois
          </label>
          <label className="inline">
            Effacer l'historique des appels et leurs notes après
            <input type="number" min={0} max={120} value={s.retentionCallsMonths} onChange={(e) => update({ retentionCallsMonths: Number(e.target.value) })} />
            mois
          </label>
          </>)}
          <p className="muted small">
            {s.retentionEnabled
              ? "0 = conserver indéfiniment. L'effacement a lieu chaque nuit ; les contacts et sociétés ne sont pas concernés."
              : 'Désactivé : tout est conservé. Pensez à définir une durée de conservation conforme au RGPD.'}
          </p>
        </Section>

        <Section id="reports">
          <label className="check">
            <input type="checkbox" checked={s.reportsAuto} onChange={(e) => update({ reportsAuto: e.target.checked })} />
            Envoyer automatiquement, le 1er de chaque mois, le rapport du mois écoulé à chaque société mère
          </label>
          <p className="muted small">
            Destinataires : dans la fiche de chaque société mère (Contacts &gt; Sociétés). Les notes internes ne sont jamais envoyées.
            {!saved.smtp && <strong> L'envoi d'e-mails n'est pas encore configuré sur le serveur (paramètres SMTP, voir le guide de mise en service).</strong>}
          </p>
        </Section>

        <Section id="categories">
          <p className="muted small">Proposés aux agents pendant l'appel, puis utilisés dans les statistiques.</p>
          <ul className="chips">
            {s.categories.map((c) => (
              <li key={c}>
                {c}
                <button className="icon-btn" title="Retirer" onClick={() => update({ categories: s.categories.filter((x) => x !== c) })}><X size={14} /></button>
              </li>
            ))}
          </ul>
          <form
            className="row wrap"
            onSubmit={(e) => {
              e.preventDefault();
              const c = newCategory.trim();
              if (c && !s.categories.includes(c)) update({ categories: [...s.categories, c] });
              setNewCategory('');
            }}
          >
            <input value={newCategory} onChange={(e) => setNewCategory(e.target.value)} placeholder="Nouveau motif" maxLength={40} className="grow" />
            <button className="btn" disabled={!newCategory.trim()}><Plus size={16} /> Ajouter</button>
          </form>
        </Section>
      </div>

      <div className="save-bar">
        {error && <span className="error">{error}</span>}
        {status && !dirty && <span className="small ok-text">{status}</span>}
        {dirty && <span className="small muted">Modifications non enregistrées</span>}
        <button className="btn ghost" disabled={!dirty} onClick={() => setS(saved)}>Annuler</button>
        <button className="btn primary" disabled={!dirty} onClick={save}>Enregistrer</button>
      </div>

      <Section id="greetings">
        <p className="muted small">
          Enregistrez-les directement au micro (ou importez un MP3/WAV). Tant qu'aucune annonce n'est enregistrée, un message
          standard est joué. <strong>Chaque annonce est enregistrée dès que vous la validez</strong>, sans passer par le bouton
          Enregistrer ci-dessus.
        </p>
        <GreetingCard
          kind="closed"
          title="Hotline fermée"
          when="Jouée en dehors des horaires, les jours de fermeture ou en mode « Forcer fermée »."
          suggestion={`Bonjour, vous êtes bien sur la hotline de ${company}. Nos bureaux sont actuellement fermés. Nous sommes joignables ${hoursSummary(saved)}. ${vmText}`}
          hasCustom={saved.greetings.closed}
          onChange={onGreetingChange}
        />
        <GreetingCard
          kind="unavailable"
          title="Personne de disponible"
          when={`Jouée pendant les horaires, quand personne n'a décroché au bout de ${saved.ringSeconds} secondes.`}
          suggestion={`Bonjour, vous êtes bien sur la hotline de ${company}. Tous nos conseillers sont actuellement occupés. ${vmText}`}
          hasCustom={saved.greetings.unavailable}
          onChange={onGreetingChange}
        />
        <GreetingCard
          kind="queue"
          title="Attente en file"
          when="Jouée une fois quand tous les agents sont en ligne, avant la musique d'attente."
          suggestion={`Bonjour, vous êtes bien sur la hotline de ${company}. Tous nos conseillers sont en ligne : merci de patienter, nous prenons votre appel dans un instant.`}
          hasCustom={saved.greetings.queue}
          onChange={onGreetingChange}
        />
      </Section>

      <Section id="appearance">
        <AppearanceSettings />
      </Section>
    </div>
  );
}
