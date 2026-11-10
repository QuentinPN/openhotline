import { Building2, CornerDownRight, Mail, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type Company } from '../lib/api';
import { formatNumber, plural } from '../lib/format';

/** Liste déroulante des sociétés, filiales rangées sous leur société mère. */
export function CompanySelect({
  companies,
  value,
  onChange,
  onlyParents = false,
  exclude,
  emptyLabel = 'Aucune',
}: {
  companies: Company[];
  value: number | null;
  onChange: (id: number | null) => void;
  onlyParents?: boolean;
  exclude?: number;
  emptyLabel?: string;
}) {
  const parents = companies.filter((c) => !c.parent_id && c.id !== exclude);
  return (
    <select className="select" value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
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
    </select>
  );
}

function CompanyForm({ initial, companies, onClose, onSaved }: { initial: Partial<Company>; companies: Company[]; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: initial.name ?? '',
    parent_id: initial.parent_id ?? null,
    phones: (initial.phones ?? []).map(formatNumber).join('\n'),
    report_emails: (initial.report_emails ?? []).join('\n'),
    notes: initial.notes ?? '',
  });
  const [error, setError] = useState('');
  const split = (s: string) => s.split(/[\n,;]/).map((x) => x.trim()).filter(Boolean);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = { ...form, phones: split(form.phones), report_emails: split(form.report_emails) };
    try {
      if (initial.id) await api(`/companies/${initial.id}`, { method: 'PUT', body });
      else await api('/companies', { body });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal" onSubmit={submit}>
        <div className="drawer-head">
          <h2>{initial.id ? 'Modifier la société' : 'Nouvelle société'}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fermer"><X size={20} /></button>
        </div>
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
        <label>
          Standard / numéros de la société <span className="muted small">(un par ligne, facultatif)</span>
          <textarea rows={2} value={form.phones} onChange={(e) => setForm({ ...form, phones: e.target.value })} />
        </label>
        {!form.parent_id && (
          <label>
            Destinataires du rapport mensuel <span className="muted small">(e-mails, un par ligne)</span>
            <textarea rows={2} value={form.report_emails} onChange={(e) => setForm({ ...form, report_emails: e.target.value })} placeholder="direction@societe-mere.fr" />
          </label>
        )}
        <label>Notes<textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
        {error && <p className="error">{error}</p>}
        <div className="row end">
          <button type="button" className="btn ghost" onClick={onClose}>Annuler</button>
          <button className="btn primary">Enregistrer</button>
        </div>
      </form>
    </div>
  );
}

/** Sociétés clientes : sociétés mères et leurs filiales. */
export function Companies({ version, onShowContacts }: { version: number; onShowContacts: (companyId: number) => void }) {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [draft, setDraft] = useState<Partial<Company> | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = () => api<Company[]>('/companies').then(setCompanies).finally(() => setLoaded(true));
  useEffect(() => void load(), [version]);

  const remove = async (c: Company) => {
    if (!confirm(`Supprimer la société « ${c.name} » ? Ses contacts sont conservés, sans société.`)) return;
    try {
      await api(`/companies/${c.id}`, { method: 'DELETE' });
      void load();
    } catch (e) {
      alert((e as Error).message);
    }
  };

  const row = (c: Company, child: boolean) => (
    <li key={c.id} className={`list-row ${child ? 'child' : ''}`}>
      {child ? <CornerDownRight size={16} className="muted" /> : <div className="avatar"><Building2 size={18} /></div>}
      <div className="grow">
        <div className="title">
          {c.name}
          {!child && c.children_count > 0 && <span className="tag">{c.children_count} filiale{c.children_count > 1 ? 's' : ''}</span>}
        </div>
        <div className="sub">
          <button className="link" onClick={() => onShowContacts(c.id)}>{c.contacts_count ? plural(c.contacts_count, 'contact') : 'Aucun contact'}</button>
          {c.phones.map((p) => <span key={p}>{formatNumber(p)}</span>)}
          {c.report_emails.length > 0 && <span title={c.report_emails.join(', ')}><Mail size={12} /> rapport : {c.report_emails.length} destinataire{c.report_emails.length > 1 ? 's' : ''}</span>}
        </div>
      </div>
      <div className="row-actions">
        {!child && (
          <button className="icon-btn" title="Ajouter une filiale" onClick={() => setDraft({ parent_id: c.id })}><Plus size={18} /></button>
        )}
        <button className="icon-btn" title="Modifier" onClick={() => setDraft(c)}><Pencil size={18} /></button>
        <button className="icon-btn" title="Supprimer" onClick={() => remove(c)}><Trash2 size={18} /></button>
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
        <button className="btn primary" onClick={() => setDraft({})}><Plus size={16} /> Nouvelle société</button>
      </div>
      {parents.length > 0 && (
        <ul className="list">
          {parents.flatMap((p) => [row(p, false), ...companies.filter((c) => c.parent_id === p.id).map((c) => row(c, true))])}
        </ul>
      )}
      {loaded && companies.length === 0 && (
        <p className="empty">Aucune société. Créez d'abord les sociétés mères, puis leurs filiales (bouton + sur la ligne).</p>
      )}
      {draft && (
        <CompanyForm
          initial={draft}
          companies={companies}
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
