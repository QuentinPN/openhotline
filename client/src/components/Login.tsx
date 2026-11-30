import { useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { isMfaRequired, login, loginTotp, passkeyLoginOptions, passkeyLoginVerify, type AuthSession } from '../lib/api';
import { useBranding } from '../lib/branding';
import { logger } from '../lib/logger';
import { android } from '../lib/native';
import { getPasskey, passkeysSupported } from '../lib/passkey';
import { BrandLogo } from './BrandLogo';
import { DownloadLinks } from './DownloadLinks';

export function Login({ onLogin }: { onLogin: (s: AuthSession) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // 2e étape : jeton reçu après le mot de passe, code TOTP ou code de secours
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const { name } = useBranding();
  useEffect(() => {
    document.title = name;
  }, [name]);

  /** Exécute une étape de connexion : erreur affichée, session enregistrée (commun aux trois modes). */
  const run = async (step: () => Promise<AuthSession | null>) => {
    setBusy(true);
    setError('');
    try {
      const s = await step();
      if (!s) return;
      onLogin(s);
      logger.info('Connexion à l’appli', { agent: s.agent.username });
    } catch (err) {
      // Annulation de la boîte de dialogue passkey : pas une erreur
      if ((err as Error).name !== 'NotAllowedError') setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await login(username, password);
      if (!isMfaRequired(r)) return r;
      setMfaToken(r.mfaToken);
      return null;
    });
  };

  const submitCode = (e: React.FormEvent) => {
    e.preventDefault();
    void run(() => loginTotp(mfaToken!, code.trim()));
  };

  const backToPassword = () => {
    setMfaToken(null);
    setCode('');
    setRecovery(false);
    setError('');
  };

  const passkey = () =>
    run(async () => {
      const { challengeId, options } = await passkeyLoginOptions();
      return passkeyLoginVerify(challengeId, await getPasskey(options));
    });

  if (mfaToken) {
    return (
      <div className="login">
        <form className="login-card" onSubmit={submitCode}>
          <BrandLogo size={48} />
          <h1>Code de vérification</h1>
          <p className="muted">
            {recovery
              ? 'Saisissez un de vos codes de secours (format xxxx-xxxx). Chaque code ne sert qu’une fois.'
              : 'Saisissez le code à 6 chiffres affiché par votre application d’authentification.'}
          </p>
          <label>
            {recovery ? 'Code de secours' : 'Code à 6 chiffres'}
            <input
              key={recovery ? 'recovery' : 'totp'}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode={recovery ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={recovery ? 'xxxx-xxxx' : '123456'}
              autoFocus
            />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="btn primary block" disabled={busy || !code.trim()}>
            {busy ? 'Vérification…' : 'Valider'}
          </button>
          <button type="button" className="btn ghost block" onClick={() => { setRecovery(!recovery); setCode(''); setError(''); }}>
            {recovery ? 'Utiliser le code de l’application' : 'Utiliser un code de secours'}
          </button>
          <button type="button" className="btn block" onClick={backToPassword}>Retour</button>
        </form>
      </div>
    );
  }

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <BrandLogo size={48} />
        <h1>{name}</h1>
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
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary block" disabled={busy || !username || !password}>
          {busy ? 'Connexion…' : 'Se connecter'}
        </button>
        {passkeysSupported() && (
          <button type="button" className="btn block" disabled={busy} onClick={passkey}>
            <KeyRound size={16} /> Se connecter avec une passkey
          </button>
        )}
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
