import { useState, useSyncExternalStore } from 'react';
import { PASSWORD_MIN_LENGTH } from '../lib/api';
import { closeDialog, getDialog, getToasts, subscribe, type PasswordOptions, type TextOptions } from '../lib/dialogs';
import { Modal } from './Modal';

function PasswordForm({ title, message, confirmLabel = 'Enregistrer' }: PasswordOptions) {
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < PASSWORD_MIN_LENGTH) return setError(`Au moins ${PASSWORD_MIN_LENGTH} caractères.`);
    if (password !== again) return setError('Les deux saisies sont différentes.');
    closeDialog(password);
  };
  return (
    <Modal title={title} onClose={() => closeDialog()} onSubmit={submit}>
      {message && <p className="muted small">{message}</p>}
      <label>
        Nouveau mot de passe <span className="muted small">({PASSWORD_MIN_LENGTH} caractères minimum)</span>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus />
      </label>
      <label>
        Confirmer le mot de passe
        <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row end">
        <button type="button" className="btn ghost" onClick={() => closeDialog()}>Annuler</button>
        <button className="btn primary">{confirmLabel}</button>
      </div>
    </Modal>
  );
}

function TextForm({ title, message, label, confirmLabel = 'Valider', initial = '', type = 'text', inputMode, maxLength }: TextOptions) {
  const [value, setValue] = useState(initial);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (value.trim()) closeDialog(value);
  };
  return (
    <Modal title={title} onClose={() => closeDialog()} onSubmit={submit}>
      {message && <p className="muted small">{message}</p>}
      <label>
        {label}
        <input
          type={type}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          inputMode={inputMode}
          maxLength={maxLength}
          autoComplete={type === 'password' ? 'current-password' : 'off'}
          autoFocus
        />
      </label>
      <div className="row end">
        <button type="button" className="btn ghost" onClick={() => closeDialog()}>Annuler</button>
        <button className="btn primary" disabled={!value.trim()}>{confirmLabel}</button>
      </div>
    </Modal>
  );
}

/** Affiche les confirmations, demandes de mot de passe et notifications de lib/dialogs. */
export function DialogHost() {
  const dialog = useSyncExternalStore(subscribe, getDialog);
  const toasts = useSyncExternalStore(subscribe, getToasts);
  return (
    <>
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => <p key={t.id} className={`toast ${t.tone}`}>{t.message}</p>)}
      </div>
      {dialog?.kind === 'confirm' && (
        <Modal key={dialog.id} title={dialog.title} onClose={() => closeDialog()}>
          {dialog.message && <p className="confirm-message">{dialog.message}</p>}
          <div className="row end">
            <button className="btn ghost" onClick={() => closeDialog()}>Annuler</button>
            <button className={`btn ${dialog.danger ? 'danger-btn' : 'primary'}`} onClick={() => closeDialog(true)}>
              {dialog.confirmLabel ?? 'Confirmer'}
            </button>
          </div>
        </Modal>
      )}
      {dialog?.kind === 'text' && <TextForm key={dialog.id} {...dialog} />}
      {dialog?.kind === 'password' && <PasswordForm key={dialog.id} {...dialog} />}
    </>
  );
}
