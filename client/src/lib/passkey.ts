import {
  browserSupportsWebAuthn, startAuthentication, startRegistration,
  type AuthenticationResponseJSON, type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/browser';
import { android } from './native';

// Appli Android : si le WebView ne gère pas WebAuthn, les passkeys passent par le pont (WebBridge.java)
const viaBridge = () => android?.nativePasskeys?.() === true;

type Pending = { resolve: (json: string) => void; reject: (err: Error) => void };
const pending = new Map<string, Pending>();
let counter = 0;

// Rappel appelé par l'appli Android avec le résultat (json = réponse WebAuthn, ou { name, message } si ok vaut false)
(window as unknown as { __openhotlinePasskeyResult?: (id: string, ok: boolean, json: string) => void }).__openhotlinePasskeyResult = (id, ok, json) => {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  if (ok) return p.resolve(json);
  const e = JSON.parse(json) as { name: string; message: string };
  p.reject(Object.assign(new Error(e.message), { name: e.name }));
};

function callBridge<T>(method: 'passkeyCreate' | 'passkeyGet', optionsJSON: unknown): Promise<T> {
  const id = `pk${++counter}`;
  return new Promise<string>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    android?.[method]?.(id, JSON.stringify(optionsJSON));
  }).then((json) => JSON.parse(json) as T);
}

/** Les passkeys sont-elles utilisables ici (navigateur, WebView ou pont Android) ? */
export const passkeysSupported = () => viaBridge() || browserSupportsWebAuthn();

export const createPasskey = (optionsJSON: PublicKeyCredentialCreationOptionsJSON): Promise<RegistrationResponseJSON> =>
  viaBridge() ? callBridge('passkeyCreate', optionsJSON) : startRegistration({ optionsJSON });

export const getPasskey = (optionsJSON: PublicKeyCredentialRequestOptionsJSON): Promise<AuthenticationResponseJSON> =>
  viaBridge() ? callBridge('passkeyGet', optionsJSON) : startAuthentication({ optionsJSON });
