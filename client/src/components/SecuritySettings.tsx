import { Copy, Download, KeyRound, ShieldCheck, Trash2 } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import {
  deletePasskey, getSecurity, passkeyRegisterOptions, passkeyRegisterVerify, totpDisable, totpEnable,
  totpRecoveryCodes, totpSetup, type SecurityState,
} from '../lib/api';
import { APP_NAME } from '../lib/brand';
import { askCurrentPassword, askText, confirmDialog, notify, notifyError } from '../lib/dialogs';
import { createPasskey, passkeysSupported } from '../lib/passkey';

/** Seuil à partir duquel on prévient que les codes de secours s'épuisent */
const LOW_RECOVERY_CODES = 3;

const formatDate = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { dateStyle: 'medium' });

/** Nom proposé par défaut pour une nouvelle passkey, selon la plateforme */
function defaultPasskeyName() {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad/i.test(ua)) return 'iPhone / iPad';
  if (/Windows/i.test(ua)) return 'Windows Hello';
  if (/Mac/i.test(ua)) return 'Mac';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Passkey';
}

/** Codes de secours : affichés une seule fois, à copier ou télécharger. */
function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join('\n');
  const copy = () => navigator.clipboard.writeText(text).then(() => notify('Codes copiés.', 'ok')).catch(notifyError);
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`Codes de secours ${APP_NAME}\n\n${text}\n`], { type: 'text/plain' }));
    a.download = 'openhotline-codes-de-secours.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="card stack">
      <strong>Codes de secours</strong>
      <p className="muted small">
        Conservez-les en lieu sûr : ils ne seront plus affichés. Chaque code ne sert qu'une fois, si vous perdez votre application d'authentification.
      </p>
      <ul className="stack" style={{ listStyle: 'none', margin: 0, padding: 0, fontFamily: 'monospace' }}>
        {codes.map((c) => <li key={c}>{c}</li>)}
      </ul>
      <div className="row wrap">
        <button type="button" className="btn" onClick={copy}><Copy size={16} /> Copier</button>
        <button type="button" className="btn" onClick={download}><Download size={16} /> Télécharger (.txt)</button>
        <button type="button" className="btn primary" onClick={onDone}>J'ai conservé mes codes</button>
      </div>
    </div>
  );
}

/** Activation de la 2FA : QR code, secret en clair, puis code de vérification. */
function TotpSetup({ password, onEnabled, onCancel }: { password: string; onEnabled: (codes: string[]) => void; onCancel: () => void }) {
  const [secret, setSecret] = useState('');
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    totpSetup(password)
      .then(async (s) => {
        setSecret(s.secret);
        setQr(await QRCode.toDataURL(s.otpauthUrl, { margin: 1, width: 192 }));
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onEnabled((await totpEnable(code.trim())).recoveryCodes);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card stack" onSubmit={submit}>
      <p className="small">
        1. Scannez ce QR code avec une application d'authentification (FreeOTP, Google Authenticator, Aegis…).
      </p>
      {qr && <img src={qr} alt="QR code à scanner avec l'application d'authentification" width={192} height={192} />}
      {secret && (
        <p className="muted small">
          Ou saisissez ce secret à la main : <code style={{ userSelect: 'all', wordBreak: 'break-all' }}>{secret}</code>
        </p>
      )}
      <label>
        2. Code à 6 chiffres affiché par l'application
        <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row end">
        <button type="button" className="btn ghost" onClick={onCancel}>Annuler</button>
        <button className="btn primary" disabled={busy || !secret || !code.trim()}>Activer</button>
      </div>
    </form>
  );
}

/** « Sécurité du compte » : double authentification (TOTP) et passkeys. */
export function SecuritySettings() {
  const [state, setState] = useState<SecurityState | null>(null);
  const [loadError, setLoadError] = useState('');
  const [setupPassword, setSetupPassword] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [passkeyError, setPasskeyError] = useState('');
  const webauthn = passkeysSupported();

  const reload = () => getSecurity().then(setState).catch((e) => setLoadError((e as Error).message));
  useEffect(() => void reload(), []);

  const disable = async () => {
    const password = await askCurrentPassword({ title: 'Désactiver la double authentification', confirmLabel: 'Désactiver' });
    if (!password) return;
    totpDisable(password).then(() => { notify('Double authentification désactivée.', 'ok'); return reload(); }).catch(notifyError);
  };

  const regenerate = async () => {
    const code = await askText({
      title: 'Régénérer les codes de secours',
      message: 'Les anciens codes seront invalidés. Saisissez un code à 6 chiffres de votre application.',
      label: 'Code à 6 chiffres',
      inputMode: 'numeric',
      confirmLabel: 'Régénérer',
    });
    if (!code) return;
    totpRecoveryCodes(code.trim()).then((r) => { setCodes(r.recoveryCodes); return reload(); }).catch(notifyError);
  };

  const addPasskey = async () => {
    const name = await askText({
      title: 'Ajouter une passkey',
      message: 'Donnez un nom à cette passkey pour la reconnaître plus tard.',
      label: 'Nom',
      initial: defaultPasskeyName(),
      maxLength: 60,
      confirmLabel: 'Continuer',
    });
    if (!name) return;
    const password = await askCurrentPassword({ title: 'Ajouter une passkey', confirmLabel: 'Continuer' });
    if (!password) return;
    setPasskeyError('');
    try {
      const { challengeId, options } = await passkeyRegisterOptions(password);
      await passkeyRegisterVerify(challengeId, name.trim(), await createPasskey(options));
      notify('Passkey ajoutée.', 'ok');
      await reload();
    } catch (err) {
      // Annulation de la boîte de dialogue du navigateur : pas une erreur
      if ((err as Error).name !== 'NotAllowedError') setPasskeyError((err as Error).message);
    }
  };

  const removePasskey = async (id: string, name: string) => {
    const ok = await confirmDialog({
      title: `Supprimer la passkey « ${name} » ?`,
      message: 'Elle ne pourra plus servir à se connecter.',
      confirmLabel: 'Supprimer',
      danger: true,
    });
    if (!ok) return;
    const password = await askCurrentPassword({ title: `Supprimer la passkey « ${name} »`, confirmLabel: 'Supprimer' });
    if (password) deletePasskey(id, password).then(reload).catch(notifyError);
  };

  const startSetup = async () => {
    const password = await askCurrentPassword({ title: 'Activer la double authentification', confirmLabel: 'Continuer' });
    if (password) setSetupPassword(password);
  };

  if (!state) return loadError ? <p className="error" role="alert">{loadError}</p> : null;

  const left = state.recoveryCodesLeft;
  const low = left <= LOW_RECOVERY_CODES;
  return (
    <section className="stack" aria-labelledby="security-title">
      <h3 id="security-title" style={{ margin: 0 }}>Sécurité du compte</h3>

      <div>
        <div className="row">
          <ShieldCheck size={16} />
          <strong>Double authentification</strong>
          <span className={`tag ${state.totpEnabled ? 'ok' : ''}`}>{state.totpEnabled ? 'Activée' : 'Désactivée'}</span>
        </div>
        {state.totpEnabled && (
          <p className={low ? 'error small' : 'muted small'} role={low ? 'alert' : undefined}>
            {left === 0
              ? 'Plus aucun code de secours : régénérez-en dès maintenant.'
              : `${left} code${left > 1 ? 's' : ''} de secours restant${left > 1 ? 's' : ''}${low ? ' : pensez à en régénérer.' : '.'}`}
          </p>
        )}
      </div>

      {codes ? (
        <RecoveryCodes codes={codes} onDone={() => { setCodes(null); void reload(); }} />
      ) : setupPassword ? (
        <TotpSetup password={setupPassword} onEnabled={(c) => { setSetupPassword(null); setCodes(c); void reload(); }} onCancel={() => setSetupPassword(null)} />
      ) : state.totpEnabled ? (
        <div className="row wrap">
          <button type="button" className="btn" onClick={regenerate}>Régénérer les codes de secours</button>
          <button type="button" className="btn" onClick={disable}>Désactiver</button>
        </div>
      ) : (
        <div className="row">
          <button type="button" className="btn" onClick={startSetup}>Activer la double authentification</button>
        </div>
      )}

      <div>
        <div className="row"><KeyRound size={16} /><strong>Passkeys</strong></div>
        {state.passkeys.length === 0 && <p className="muted small">Aucune passkey enregistrée.</p>}
      </div>
      {state.passkeys.length > 0 && (
        <ul className="list">
          {state.passkeys.map((p) => (
            <li key={p.id} className="list-row">
              <div className="grow">
                <div className="title">{p.name}</div>
                <div className="sub">
                  Ajoutée le {formatDate(p.createdAt)} · {p.lastUsedAt ? `utilisée le ${formatDate(p.lastUsedAt)}` : 'jamais utilisée'}
                </div>
              </div>
              <button className="icon-btn" title="Supprimer" aria-label={`Supprimer la passkey ${p.name}`} onClick={() => removePasskey(p.id, p.name)}>
                <Trash2 size={18} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {passkeyError && <p className="error" role="alert">{passkeyError}</p>}
      {webauthn ? (
        <div className="row">
          <button type="button" className="btn" onClick={addPasskey}><KeyRound size={16} /> Ajouter une passkey</button>
        </div>
      ) : (
        <p className="muted small">Les passkeys ne sont pas disponibles sur ce navigateur ou cette connexion (HTTPS requis).</p>
      )}
    </section>
  );
}
