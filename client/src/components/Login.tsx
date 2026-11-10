import { useState } from 'react';
import { api, type AuthSession } from '../lib/api';
import { logger } from '../lib/logger';
import { android } from '../lib/native';
import { DownloadLinks } from './DownloadLinks';

export function Login({ onLogin }: { onLogin: (s: AuthSession) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const s = await api<AuthSession>('/auth/login', { body: { username, password } });
      onLogin(s);
      logger.info('Connexion à l’appli', { agent: s.agent.username });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <img src="/icon.svg" alt="" width={48} height={48} />
        <h1>OpenHotline</h1>
        <p className="muted">Connectez-vous pour recevoir les appels de la hotline.</p>
        <label>
          Identifiant
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoComplete="username" />
        </label>
        <label>
          Mot de passe
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </label>
        {error && <p className="error">{error}</p>}
        <button className="btn primary block" disabled={busy || !username || !password}>
          {busy ? 'Connexion…' : 'Se connecter'}
        </button>
        {android && (
          <button type="button" className="btn block" onClick={() => android?.changeServer()}>
            Changer de serveur
          </button>
        )}
        <DownloadLinks />
      </form>
    </div>
  );
}
