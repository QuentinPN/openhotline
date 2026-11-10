import { useEffect, useState } from 'react';
import { api, type Company, type Contact } from '../lib/api';
import { formatNumber, splitList } from '../lib/format';
import { CompanySelect } from './Companies';
import { Modal } from './Modal';
import { PhoneListInput } from './PhoneListInput';

type Props = { initial: Partial<Contact>; onClose: () => void; onSaved: (c: Contact) => void };

export function ContactForm({ initial, onClose, onSaved }: Props) {
  const [form, setForm] = useState({
    name: initial.name ?? '',
    company_id: initial.company_id ?? null,
    phones: (initial.phones ?? []).map(formatNumber),
    email: initial.email ?? '',
    notes: initial.notes ?? '',
  });
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<Contact | null>(null); // enregistré, avec avertissement de numéro partagé
  const [companies, setCompanies] = useState<Company[]>([]);
  useEffect(() => void api<Company[]>('/companies').then(setCompanies).catch(() => {}), []);
  const set = (k: 'name' | 'email' | 'notes') => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [k]: e.target.value });

  // Société créée sans quitter la fiche
  const [newCompany, setNewCompany] = useState<string | null>(null);
  const createCompany = async () => {
    const name = newCompany?.trim();
    if (!name) return;
    try {
      const c = await api<Company>('/companies', { body: { name } });
      setCompanies((list) => [...list, c]);
      setForm((f) => ({ ...f, company_id: c.id }));
      setNewCompany(null);
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = { ...form, phones: splitList(form.phones.join('\n')) };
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
    <Modal title={initial.id ? 'Modifier le contact' : 'Nouveau contact'} onClose={onClose} onSubmit={submit}>
      <label>Nom *<input value={form.name} onChange={set('name')} autoFocus /></label>
      <label>
        Société
        <CompanySelect companies={companies} value={form.company_id} onChange={(id) => setForm({ ...form, company_id: id })} onCreate={() => setNewCompany('')} />
      </label>
      {newCompany !== null && (
        <div className="row">
          <input
            value={newCompany}
            onChange={(e) => setNewCompany(e.target.value)}
            // Entrée crée la société au lieu d'enregistrer le contact
            onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void createCompany())}
            placeholder="Nom de la nouvelle société"
            aria-label="Nom de la nouvelle société"
            autoFocus
          />
          <button type="button" className="btn" disabled={!newCompany.trim()} onClick={() => void createCompany()}>Créer</button>
          <button type="button" className="btn ghost" onClick={() => setNewCompany(null)}>Annuler</button>
        </div>
      )}
      <PhoneListInput label="Numéros *" values={form.phones} onChange={(phones) => setForm({ ...form, phones })} />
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
    </Modal>
  );
}
