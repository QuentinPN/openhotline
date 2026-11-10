import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type Company, type Contact } from '../lib/api';
import { formatNumber, splitList } from '../lib/format';
import { useEscape } from '../lib/useEscape';
import { CompanySelect } from './Companies';

type Props = { initial: Partial<Contact>; onClose: () => void; onSaved: (c: Contact) => void };

export function ContactForm({ initial, onClose, onSaved }: Props) {
  const [form, setForm] = useState({
    name: initial.name ?? '',
    company_id: initial.company_id ?? null,
    phones: (initial.phones ?? []).map(formatNumber).join('\n'),
    email: initial.email ?? '',
    notes: initial.notes ?? '',
  });
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<Contact | null>(null); // enregistré, avec avertissement de numéro partagé
  const [companies, setCompanies] = useState<Company[]>([]);
  useEscape(onClose);
  useEffect(() => void api<Company[]>('/companies').then(setCompanies).catch(() => {}), []);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = { ...form, phones: splitList(form.phones) };
    try {
      const saved = initial.id
        ? await api<Contact>(`/contacts/${initial.id}`, { method: 'PUT', body })
        : await api<Contact>('/contacts', { body });
      if (saved.conflicts?.length) setSaved(saved); // non bloquant : l'agent ferme après lecture
      else onSaved(saved);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal" onSubmit={submit}>
        <div className="drawer-head">
          <h2>{initial.id ? 'Modifier le contact' : 'Nouveau contact'}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fermer"><X size={20} /></button>
        </div>
        <label>Nom *<input value={form.name} onChange={set('name')} autoFocus /></label>
        <label>
          Société
          <CompanySelect companies={companies} value={form.company_id} onChange={(id) => setForm({ ...form, company_id: id })} />
          {companies.length === 0 && <span className="muted small">Les sociétés se créent dans Contacts &gt; Sociétés.</span>}
        </label>
        <label>
          Numéros * <span className="muted small">(un par ligne)</span>
          <textarea rows={2} value={form.phones} onChange={set('phones')} />
        </label>
        <label>E-mail<input type="email" value={form.email} onChange={set('email')} /></label>
        <label>Notes<textarea rows={3} value={form.notes} onChange={set('notes')} placeholder="Infos utiles pour les collègues (contrat, interlocuteur habituel…)" /></label>
        {error && <p className="error">{error}</p>}
        {saved?.conflicts?.length ? (
          <p className="small">
            Enregistré. Ce numéro est aussi celui de {saved.conflicts.map((c) => (c.company_name ? `${c.name} (${c.company_name})` : c.name)).join(', ')}.
          </p>
        ) : null}
        <div className="row end">
          {/* Déjà enregistré : « Annuler » laisserait croire qu'on peut revenir en arrière */}
          {!saved && <button type="button" className="btn ghost" onClick={onClose}>Annuler</button>}
          {saved ? (
            <button type="button" className="btn primary" onClick={() => onSaved(saved)}>Fermer</button>
          ) : (
            <button className="btn primary">Enregistrer</button>
          )}
        </div>
      </form>
    </div>
  );
}
