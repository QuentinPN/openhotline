import { Building2, CornerDownRight, Mail, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type Company } from '../lib/api';
import { formatNumber, plural, splitList } from '../lib/format';
import { confirmDialog, notifyError } from '../lib/dialogs';
import { ImportButton, ImportDialog } from './ImportDialog';
import { LoadError } from './LoadError';
import { Modal } from './Modal';
import { PhoneListInput } from './PhoneListInput';

const NEW_COMPANY = 'nouvelle';

/** Liste déroulante des sociétés, filiales rangées sous leur société mère. */
export function CompanySelect({
  companies,
  value,
  onChange,
  onlyParents = false,
  exclude,
  emptyLabel = 'Aucune',
  onCreate,
}: {
  companies: Company[];
  value: number | null;
  onChange: (id: number | null) => void;
  onlyParents?: boolean;
  exclude?: number;
  emptyLabel?: string;
  /** Fourni : dernière option « Nouvelle société… » (création sans quitter le formulaire) */
  onCreate?: () => void;
}) {
  const parents = companies.filter((c) => !c.parent_id && c.id !== exclude);
  return (
    <select
      className="select"
      value={value ?? ''}
      onChange={(e) => (e.target.value === NEW_COMPANY ? onCreate?.() : onChange(e.target.value ? Number(e.target.value) : null))}
    >
      <option value="">{emptyLabel}</option>
      {parents.map((p) => {
        const children = onlyParents ? [] : companies.filter((c) => c.parent_id === p.id);
        return children.length ? (
          <optgroup key={p.id} label={p.name}>
            <option value={p.id}>{p.name} (société mère)</option>
            {children.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </optgroup>
        ) : (
          <option key={p.id} value={p.id}>{p.name}</option>
        );
      })}
      {onCreate && <option value={NEW_COMPANY}>+ Nouvelle société…</option>}
    </select>
  );
}

function CompanyForm({ initial, companies, isAdmin, onClose, onSaved }: { initial: Partial<Company>; companies: Company[]; isAdmin: boolean; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: initial.name ?? '',
    parent_id: initial.parent_id ?? null,
    phones: (initial.phones ?? []).map(formatNumber),
    report_emails: (initial.report_emails ?? []).join('\n'),
    notes: initial.notes ?? '',
    priority: initial.priority ?? false,
  });
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = { ...form, phones: splitList(form.phones.join('\n')), report_emails: splitList(form.report_emails) };
    try {
      if (initial.id) await api(`/companies/${initial.id}`, { method: 'PUT', body });
      else await api('/companies', { body });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <Modal title={initial.id ? 'Modifier la société' : 'Nouvelle société'} onClose={onClose} onSubmit={submit}>
      <label>Nom *<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus /></label>
      <label>
        Société mère
        <CompanySelect
          companies={companies}
          value={form.parent_id}
          onChange={(id) => setForm({ ...form, parent_id: id })}
          onlyParents
          exclude={initial.id}
          emptyLabel="Aucune (c'est une société mère ou indépendante)"
        />
      </label>
      <PhoneListInput
        label={<>Standard / numéros de la société <span className="muted small">(facultatif)</span></>}
        values={form.phones}
        onChange={(phones) => setForm({ ...form, phones })}
      />
      {!form.parent_id && (isAdmin || form.report_emails) && (
        <label>
          Destinataires du rapport mensuel <span className="muted small">({isAdmin ? 'e-mails, un par ligne' : 'modifiable par un administrateur'})</span>
          <textarea rows={2} value={form.report_emails} readOnly={!isAdmin} onChange={(e) => setForm({ ...form, report_emails: e.target.value })} placeholder="direction@societe-mere.fr" />
        </label>
      )}
      <label className="check">
        <input type="checkbox" checked={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.checked })} />
        Client prioritaire {!form.parent_id && <span className="muted small">(s'applique aussi à ses filiales)</span>}
      </label>
      <p className="muted small flush">
        Ses appels passent devant les autres dans la file d'attente, avec une sonnerie et une mention « Client prioritaire ».
      </p>
      <label>Notes<textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
      {error && <p className="error">{error}</p>}
      <div className="row end">
        <button type="button" className="btn ghost" onClick={onClose}>Annuler</button>
        <button className="btn primary">Enregistrer</button>
      </div>
    </Modal>
  );
}

/** Sociétés clientes : sociétés mères et leurs filiales. */
export function Companies({ version, isAdmin, onShowContacts }: { version: number; isAdmin: boolean; onShowContacts: (companyId: number) => void }) {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [importing, setImporting] = useState(false);
  const [draft, setDraft] = useState<Partial<Company> | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');

  const load = () =>
    api<Company[]>('/companies')
      .then((c) => {
        setCompanies(c);
        setError('');
      })
      .catch((e) => setError(`Impossible de charger les sociétés : ${(e as Error).message}`))
      .finally(() => setLoaded(true));
  useEffect(() => void load(), [version]);

  const remove = async (c: Company) => {
    const ok = await confirmDialog({
      title: `Supprimer la société « ${c.name} » ?`,
      message: 'Ses contacts sont conservés, sans société.',
      confirmLabel: 'Supprimer',
      danger: true,
    });
    if (!ok) return;
    api(`/companies/${c.id}`, { method: 'DELETE' }).then(load).catch(notifyError);
  };

  const row = (c: Company, child: boolean) => (
    <li key={c.id} className={`list-row ${child ? 'child' : ''}`}>
      {child ? <CornerDownRight size={16} className="muted" /> : <div className="avatar"><Building2 size={18} /></div>}
      <div className="grow">
        <div className="title">
          {c.name}
          {!child && c.children_count > 0 && <span className="tag">{plural(c.children_count, 'filiale')}</span>}
          {(c.priority || c.parent_priority) && <span className="tag prio"><Star size={11} /> prioritaire</span>}
        </div>
        <div className="sub">
          <button className="link" onClick={() => onShowContacts(c.id)}>{c.contacts_count ? plural(c.contacts_count, 'contact') : 'Aucun contact'}</button>
          {c.phones.map((p) => <span key={p}>{formatNumber(p)}</span>)}
          {c.report_emails.length > 0 && <span title={c.report_emails.join(', ')}><Mail size={12} /> rapport : {plural(c.report_emails.length, 'destinataire')}</span>}
        </div>
      </div>
      <div className="row-actions">
        {!child && (
          <button className="btn ghost small-btn" onClick={() => setDraft({ parent_id: c.id })}><Plus size={14} /> Filiale</button>
        )}
        <button className="icon-btn" title="Modifier" onClick={() => setDraft(c)}><Pencil size={18} /></button>
        {isAdmin && <button className="icon-btn" title="Supprimer" onClick={() => remove(c)}><Trash2 size={18} /></button>}
      </div>
    </li>
  );

  const parents = companies.filter((c) => !c.parent_id);
  return (
    <div className="stack">
      <div className="row wrap">
        <p className="muted small grow">
          Rangez chaque société sous sa société mère : les appels de ses filiales figurent dans son rapport mensuel.
        </p>
        {isAdmin && <ImportButton onClick={() => setImporting(true)} />}
        <button className="btn primary" onClick={() => setDraft({})}><Plus size={16} /> Nouvelle société</button>
      </div>
      {error && <LoadError error={error} onRetry={() => void load()} />}
      {!loaded && <p className="muted">Chargement…</p>}
      {parents.length > 0 && (
        <ul className="list">
          {parents.flatMap((p) => [row(p, false), ...companies.filter((c) => c.parent_id === p.id).map((c) => row(c, true))])}
        </ul>
      )}
      {loaded && !error && companies.length === 0 && (
        <p className="empty">Aucune société. Créez d'abord les sociétés mères, puis leurs filiales (bouton + sur la ligne).</p>
      )}
      {importing && <ImportDialog onClose={() => setImporting(false)} onDone={() => void load()} />}
      {draft && (
        <CompanyForm
          initial={draft}
          companies={companies}
          isAdmin={isAdmin}
          onClose={() => setDraft(null)}
          onSaved={() => {
            setDraft(null);
            void load();
          }}
        />
      )}
    </div>
  );
}
