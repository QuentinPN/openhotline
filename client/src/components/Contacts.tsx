import { FileUp, Pencil, Phone, Plus, Search, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type Contact } from '../lib/api';
import { formatNumber } from '../lib/format';
import { ImportDialog } from './ImportDialog';

type Props = {
  version: number;
  isAdmin: boolean;
  companyFilter: number | null;
  onClearCompany: () => void;
  onDial: (n: string) => void;
  onEdit: (c: Contact) => void;
  onNew: () => void;
};

export function Contacts({ version, isAdmin, companyFilter, onClearCompany, onDial, onEdit, onNew }: Props) {
  const [importing, setImporting] = useState(false);
  const [q, setQ] = useState('');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      api<Contact[]>(`/contacts?q=${encodeURIComponent(q)}${companyFilter ? `&company=${companyFilter}` : ''}`)
        .then(setContacts)
        .finally(() => setLoaded(true));
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q, version, companyFilter]);

  const remove = async (c: Contact) => {
    if (!confirm(`Supprimer le contact « ${c.name} » ? Cette action est définitive.`)) return;
    await api(`/contacts/${c.id}`, { method: 'DELETE' });
  };

  return (
    <div className="stack">
      <div className="row end">
        {isAdmin && <button className="btn" onClick={() => setImporting(true)}><FileUp size={16} /> Importer (Excel)</button>}
        <button className="btn primary" onClick={onNew}><Plus size={16} /> Nouveau contact</button>
      </div>
      {importing && <ImportDialog onClose={() => setImporting(false)} onDone={() => {}} />}
      {companyFilter && (
        <p className="small">
          Contacts d'une société et de ses filiales · <button className="link" onClick={onClearCompany}>voir tous les contacts</button>
        </p>
      )}
      <div className="toolbar">
        <label className="search wide">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher un nom, une société, un numéro" />
        </label>
      </div>
      <ul className="list">
        {contacts.map((c) => (
          <li key={c.id} className="list-row">
            <div className="avatar">{c.name.slice(0, 1).toUpperCase()}</div>
            <div className="grow">
              <div className="title">
                {c.name}
                {c.company_name && <span className="muted"> · {c.company_name}{c.parent_name && ` (${c.parent_name})`}</span>}
              </div>
              <div className="sub">
                {c.phones.map((p) => (
                  <button key={p} className="link" onClick={() => onDial(p)} title="Appeler">
                    <Phone size={12} /> {formatNumber(p)}
                  </button>
                ))}
                {c.email && <span>{c.email}</span>}
              </div>
              {c.notes && <div className="sub muted">{c.notes}</div>}
            </div>
            <div className="row-actions">
              <button className="icon-btn" title="Modifier" onClick={() => onEdit(c)}><Pencil size={18} /></button>
              <button className="icon-btn" title="Supprimer" onClick={() => remove(c)}><Trash2 size={18} /></button>
            </div>
          </li>
        ))}
      </ul>
      {loaded && contacts.length === 0 && (
        <p className="empty">{q ? 'Aucun contact trouvé.' : 'Le carnet est vide. Ajoutez vos premiers contacts, ou depuis l\'historique des appels.'}</p>
      )}
    </div>
  );
}
