import { ArrowLeft, ChevronRight, Download, Mail, Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, apiObjectUrl, type Me, type Report, type ReportsOverview } from '../lib/api';
import { activable } from '../lib/a11y';
import { confirmDialog } from '../lib/dialogs';
import { formatDate, formatDuration, formatNumber, plural, pluralize } from '../lib/format';

/** Rapports mensuels par société mère : vue d'ensemble du mois, puis rapport détaillé imprimable. */
export function Reports({ me }: { me: Me }) {
  const [month, setMonth] = useState<string | null>(null);
  const [overview, setOverview] = useState<ReportsOverview | null>(null);
  const [groupId, setGroupId] = useState<number | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [withNotes, setWithNotes] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const loadOverview = () =>
    api<ReportsOverview>(`/reports${month ? `?month=${month}` : ''}`)
      .then((o) => {
        setOverview(o);
        setMonth(o.month);
      })
      .catch((e) => setError((e as Error).message));

  useEffect(() => void loadOverview(), [month]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setReport(null);
    if (!groupId || !month) return;
    api<Report>(`/reports/${groupId}?month=${month}${withNotes ? '&notes=1' : ''}`)
      .then(setReport)
      .catch((e) => setError((e as Error).message));
  }, [groupId, month, withNotes]);

  const downloadCsv = async () => {
    if (!report) return;
    const url = await apiObjectUrl(`/reports/${report.group.id}/csv?month=${report.month}${withNotes ? '&notes=1' : ''}`);
    const a = document.createElement('a');
    a.href = url;
    a.download = `appels-${report.group.name}-${report.month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const send = async () => {
    if (!report) return;
    const ok = await confirmDialog({
      title: `Envoyer le rapport de ${report.label} ?`,
      message: `Destinataires : ${report.group.report_emails.join(', ')}`,
      confirmLabel: 'Envoyer',
    });
    if (!ok) return;
    setStatus('Envoi…');
    try {
      await api(`/reports/${report.group.id}/send?month=${report.month}`, { method: 'POST', body: {} });
      setStatus(`Rapport envoyé à ${report.group.report_emails.join(', ')}`);
      void loadOverview();
    } catch (e) {
      setStatus('');
      setError((e as Error).message);
    }
  };

  const monthPicker = (
    <label className="inline no-print">
      Mois
      <input type="month" value={month ?? ''} onChange={(e) => e.target.value && setMonth(e.target.value)} className="auto-width" />
    </label>
  );

  // ------------------------------------------------------------------ rapport d'une société mère
  if (groupId) {
    const t = report?.totals;
    const sendBlocked = !report
      ? ''
      : !overview?.smtp
        ? "l'envoi d'e-mails n'est pas configuré sur le serveur"
        : report.group.report_emails.length === 0
          ? 'aucun destinataire dans la fiche de la société mère (Contacts > Sociétés)'
          : '';
    return (
      <div className="stack report">
        <div className="row wrap no-print">
          <button className="btn ghost" onClick={() => setGroupId(null)}><ArrowLeft size={16} /> Toutes les sociétés</button>
          <span className="grow" />
          {monthPicker}
        </div>
        {error && <p className="error">{error}</p>}
        {!report || !t ? (
          <p className="muted">Chargement…</p>
        ) : (
          <>
            <div className="report-head">
              <img src="/icon.svg" alt="" width={36} height={36} />
              <div>
                <h1>Rapport des appels – {report.label}</h1>
                <p className="muted">{report.group.name} et ses filiales</p>
              </div>
            </div>

            <div className="row wrap no-print">
              <button className="btn" onClick={() => window.print()}><Printer size={16} /> Imprimer / PDF</button>
              <button className="btn" onClick={downloadCsv}><Download size={16} /> Excel (CSV)</button>
              {me.is_admin && (
                <button className="btn" onClick={send} disabled={!!sendBlocked} title={sendBlocked}>
                  <Mail size={16} /> Envoyer par e-mail
                </button>
              )}
              <label className="check small">
                <input type="checkbox" checked={withNotes} onChange={(e) => setWithNotes(e.target.checked)} />
                Inclure les notes internes (impression et Excel)
              </label>
              {status && <span className="small ok-text">{status}</span>}
            </div>
            {/* La raison est écrite, pas seulement en infobulle */}
            {me.is_admin && sendBlocked && <p className="muted small flush no-print">Envoi par e-mail impossible : {sendBlocked}.</p>}

            <div className="kpis">
              <div className="kpi"><span>Appels reçus</span><strong>{t.inbound}</strong><small>{plural(t.outbound, 'appel')} {pluralize(t.outbound, 'passé')}</small></div>
              <div className="kpi"><span>Décrochés</span><strong>{t.answered}</strong><small>attente moyenne {formatDuration(t.avg_wait)}</small></div>
              <div className="kpi"><span>Manqués</span><strong>{t.missed}</strong><small>dont {plural(t.voicemails, 'message')} {t.voicemails > 1 ? 'vocaux' : 'vocal'}</small></div>
              <div className="kpi"><span>Temps passé</span><strong>{formatDuration(t.talk_sec)}</strong><small>au téléphone</small></div>
            </div>

            <section className="card stack">
              <h2>Par société</h2>
              <table className="data">
                <thead><tr><th>Société</th><th>Reçus</th><th>Décrochés</th><th>Manqués</th><th>Passés</th><th>Temps passé</th></tr></thead>
                <tbody>
                  {report.byCompany.map((c, i) => (
                    <tr key={c.id}>
                      <td>{i === 0 ? <strong>{c.name}</strong> : c.name}</td>
                      <td>{c.inbound}</td><td>{c.answered}</td><td>{c.missed}</td><td>{c.outbound}</td><td>{formatDuration(c.talk_sec)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <div className="dash-grid">
              <section className="card stack">
                <h2>Motifs des appels</h2>
                {report.byCategory.length === 0 ? <p className="muted small">Aucun appel décroché.</p> : (
                  <table className="data"><tbody>{report.byCategory.map((c) => <tr key={c.category}><td>{c.category}</td><td>{c.count}</td></tr>)}</tbody></table>
                )}
              </section>
              <section className="card stack">
                <h2>Interlocuteurs les plus fréquents</h2>
                {report.topContacts.length === 0 ? <p className="muted small">Aucun contact identifié.</p> : (
                  <table className="data"><tbody>{report.topContacts.map((c) => <tr key={c.name + c.company}><td>{c.name}<span className="muted small"> · {c.company}</span></td><td>{c.count}</td></tr>)}</tbody></table>
                )}
              </section>
            </div>

            <section className="card stack">
              <h2>Détail des appels ({report.calls.length})</h2>
              {report.calls.length === 0 ? <p className="muted small">Aucun appel ce mois-ci.</p> : (
                <div className="table-scroll">
                  <table className="data">
                    <thead><tr><th>Date</th><th>Sens</th><th>Résultat</th><th>Société</th><th>Contact</th><th>Agent</th><th>Durée</th><th>Motif</th>{withNotes && <th>Notes</th>}</tr></thead>
                    <tbody>
                      {report.calls.map((c, i) => (
                        <tr key={i}>
                          <td className="nowrap">{c.date} {c.time}</td><td>{c.direction}</td><td>{c.result}</td><td>{c.company}</td>
                          <td>{c.contact || formatNumber(c.number)}</td><td>{c.agent}</td><td>{c.duration_sec ? formatDuration(c.duration_sec) : '–'}</td><td>{c.category}</td>
                          {withNotes && <td className="notes-cell">{c.notes}</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    );
  }

  // ------------------------------------------------------------------ vue d'ensemble du mois
  return (
    <div className="stack">
      <div className="row wrap">
        <p className="muted small grow">
          Un rapport par société mère, avec les appels de toutes ses filiales.{' '}
          {overview && (overview.reportsAuto && overview.smtp
            ? 'Envoi automatique activé : le 1er de chaque mois, aux destinataires indiqués dans chaque fiche société.'
            : !overview.smtp
              ? "Envoi par e-mail non configuré sur le serveur (voir le guide de mise en service)."
              : "Envoi automatique désactivé (Réglages).")}
        </p>
        {monthPicker}
      </div>
      {error && <p className="error">{error}</p>}
      {overview && (overview.groups.length === 0 ? (
        <p className="empty">Aucune société mère. Créez-les dans Contacts &gt; Sociétés.</p>
      ) : (
        <ul className="list">
          {overview.groups.map((g) => (
            <li key={g.id} className="list-row clickable" {...activable(() => setGroupId(g.id))}>
              <div className="grow">
                <div className="title">{g.name}</div>
                <div className="sub">
                  <span>{plural(g.children_count, 'filiale')}</span>
                  <span>{plural(g.inbound, 'appel')} {pluralize(g.inbound, 'reçu')} · {plural(g.answered, 'décroché')} · {plural(g.missed, 'manqué')}</span>
                </div>
              </div>
              <span className="small muted nowrap">
                {g.sent_at ? `Envoyé ${formatDate(g.sent_at)}` : g.report_emails.length ? 'Pas encore envoyé' : 'Aucun destinataire'}
              </span>
              <ChevronRight size={18} className="muted" aria-hidden />
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}
