import { KeyRound, RotateCcw, ShieldMinus, ShieldOff, ShieldPlus, UserPlus, UserX } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api, PASSWORD_MIN_LENGTH, resetAgentMfa, type Agent, type Me } from '../lib/api';
import { askCurrentPassword, askPassword, confirmDialog, notify, notifyError } from '../lib/dialogs';
import { PageHeader } from './PageHeader';

/** Supervision affichée sous le titre de la page */
type Props = { me: Me; agents: Agent[]; busyIds: Set<number | null>; onChanged: () => void; children?: ReactNode };

export function presenceLabel(a: Agent, busy: boolean) {
  if (!a.online) return { text: 'Hors ligne', cls: 'off' };
  if (busy) return { text: 'En communication', cls: 'busy' };
  if (a.wrapUntil && new Date(a.wrapUntil).getTime() > Date.now()) return { text: 'Après-appel', cls: 'pause' };
  if (a.status === 'pause') return { text: 'En pause', cls: 'pause' };
  return { text: 'Disponible', cls: 'available' };
}

/** Nouveau mot de passe : le sien (« Mon compte ») ou celui d'un collègue (administrateur). */
export async function changePassword(a: Pick<Agent, 'id' | 'display_name'>, meId: number) {
  const who = a.id === meId ? 'votre compte' : a.display_name;
  // Pour soi-même, l'ancien mot de passe est exigé (une session volée ne suffit pas) ; pas pour un collègue
  const currentPassword = a.id === meId ? await askCurrentPassword({ title: 'Changer votre mot de passe' }) : undefined;
  if (a.id === meId && !currentPassword) return;
  const password = await askPassword({ title: `Nouveau mot de passe pour ${who}` });
  if (!password) return;
  api(`/agents/${a.id}/password`, { method: 'PUT', body: { password, currentPassword }, keepSession: true })
    .then(() => notify('Mot de passe modifié.', 'ok'))
    .catch(notifyError);
}

export function Team({ me, agents, busyIds, onChanged, children }: Props) {
  const [form, setForm] = useState({ username: '', display_name: '', password: '', is_admin: false });
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);

  // Agents désactivés (administrateurs uniquement) ; rechargés quand `agents` change (désactivation, réactivation)
  const [inactive, setInactive] = useState<(Agent & { active: boolean })[]>([]);
  useEffect(() => {
    if (!me.is_admin) return;
    api<(Agent & { active: boolean })[]>('/agents?all=1')
      .then((all) => setInactive(all.filter((a) => !a.active)))
      .catch(() => {});
  }, [me.is_admin, agents]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api('/agents', { body: form });
      setForm({ username: '', display_name: '', password: '', is_admin: false });
      setOpen(false);
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const reactivate = async (a: Agent) => {
    const password = await askPassword({
      title: `Réactiver le compte de ${a.display_name}`,
      message: 'Choisissez-lui un nouveau mot de passe, à lui communiquer.',
      confirmLabel: 'Réactiver',
    });
    if (!password) return;
    api(`/agents/${a.id}/reactivate`, { body: { password } }).then(onChanged).catch(notifyError);
  };

  const remove = async (a: Agent) => {
    const ok = await confirmDialog({
      title: `Désactiver le compte de ${a.display_name} ?`,
      message: "Son historique d'appels est conservé ; le compte pourra être réactivé.",
      confirmLabel: 'Désactiver',
      danger: true,
    });
    if (!ok) return;
    api(`/agents/${a.id}`, { method: 'DELETE' }).then(onChanged).catch(notifyError);
  };

  const toggleAdmin = async (a: Agent) => {
    const grant = !a.is_admin;
    const ok = await confirmDialog({
      title: grant ? `Nommer ${a.display_name} administrateur ?` : `Retirer les droits d'administrateur à ${a.display_name} ?`,
      message: grant
        ? 'Il pourra gérer les agents, les lignes et les réglages.'
        : "Il redeviendra un agent simple ; au moins un administrateur actif doit rester.",
      confirmLabel: grant ? 'Nommer administrateur' : 'Retirer les droits',
      danger: !grant,
    });
    if (!ok) return;
    api(`/agents/${a.id}/admin`, { method: 'PUT', body: { is_admin: grant } }).then(onChanged).catch(notifyError);
  };

  const resetMfa = async (a: Agent) => {
    const ok = await confirmDialog({
      title: `Réinitialiser la 2FA de ${a.display_name} ?`,
      message: "Son application d'authentification, ses codes de secours et ses passkeys seront supprimés ; il sera déconnecté.",
      confirmLabel: 'Réinitialiser',
      danger: true,
    });
    if (!ok) return;
    resetAgentMfa(a.id).then(() => { notify('2FA réinitialisée.', 'ok'); onChanged(); }).catch(notifyError);
  };

  return (
    <div className="stack">
      <PageHeader
        title="Équipe"
        actions={me.is_admin && <button className="btn primary" onClick={() => setOpen((v) => !v)}><UserPlus size={16} /> Ajouter un agent</button>}
      />
      {children}

      {open && (
        <form className="card form-grid" onSubmit={create}>
          <label>Nom affiché<input value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} autoFocus /></label>
          <label>Identifiant<input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value.toLowerCase() })} placeholder="ex : alice" /></label>
          <label>Mot de passe<input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder={`${PASSWORD_MIN_LENGTH} caractères minimum`} /></label>
          <label className="check"><input type="checkbox" checked={form.is_admin} onChange={(e) => setForm({ ...form, is_admin: e.target.checked })} /> Administrateur</label>
          {error && <p className="error">{error}</p>}
          <div className="row end">
            <button type="button" className="btn ghost" onClick={() => setOpen(false)}>Annuler</button>
            <button className="btn primary">Créer le compte</button>
          </div>
          <p className="muted small">Le compte téléphonique est créé automatiquement : l'agent n'a qu'à se connecter.</p>
        </form>
      )}

      <ul className="list">
        {agents.map((a) => {
          const p = presenceLabel(a, busyIds.has(a.id));
          return (
            <li key={a.id} className="list-row">
              <div className="avatar">{a.display_name.slice(0, 1).toUpperCase()}</div>
              <div className="grow">
                <div className="title">{a.display_name} {a.is_admin && <span className="tag">admin</span>}{a.mfaEnabled && <span className="tag ok">2FA</span>}</div>
                <div className="sub">@{a.username}</div>
              </div>
              <span className={`presence ${p.cls}`}><span className="dot" /> {p.text}</span>
              {(me.is_admin || a.id === me.id) && (
                <button className="icon-btn" title="Changer le mot de passe" onClick={() => changePassword(a, me.id)}><KeyRound size={18} /></button>
              )}
              {me.is_admin && a.id !== me.id && a.mfaEnabled && (
                <button className="icon-btn" title="Réinitialiser la 2FA" aria-label={`Réinitialiser la 2FA de ${a.display_name}`} onClick={() => resetMfa(a)}><ShieldOff size={18} /></button>
              )}
              {me.is_admin && a.id !== me.id && (
                <button
                  className="icon-btn"
                  title={a.is_admin ? "Retirer les droits d'administrateur" : 'Nommer administrateur'}
                  aria-label={a.is_admin ? `Retirer les droits d'administrateur à ${a.display_name}` : `Nommer ${a.display_name} administrateur`}
                  onClick={() => toggleAdmin(a)}
                >
                  {a.is_admin ? <ShieldMinus size={18} /> : <ShieldPlus size={18} />}
                </button>
              )}
              {me.is_admin && a.id !== me.id && (
                <button className="icon-btn" title="Désactiver le compte" aria-label={`Désactiver le compte de ${a.display_name}`} onClick={() => remove(a)}><UserX size={18} /></button>
              )}
            </li>
          );
        })}
      </ul>

      {me.is_admin && inactive.length > 0 && (
        <>
          <h2>Désactivés</h2>
          <ul className="list">
            {inactive.map((a) => (
              <li key={a.id} className="list-row">
                <div className="avatar">{a.display_name.slice(0, 1).toUpperCase()}</div>
                <div className="grow">
                  <div className="title">{a.display_name}</div>
                  <div className="sub">@{a.username}</div>
                </div>
                <button className="icon-btn" title="Réactiver" onClick={() => reactivate(a)}><RotateCcw size={18} /></button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
