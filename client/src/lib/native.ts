/** Fonctions exposées par l'appli Android (mobile/android, WebBridge.java). Absentes dans un navigateur. */
type AndroidBridge = {
  onSession(apiBase: string, deviceToken: string, agentId: number): void;
  onLogout(): void;
  /** linkedid de l'appel à prendre après "Décrocher" dans la notification, ou "" */
  takeClaim(): string;
  changeServer(): void;
  /** Plus d'appel en cours (absente des anciennes versions de l'appli) */
  onCallEnded?(): void;
  /** Passkeys par le pont (repli quand le WebView ne gère pas WebAuthn) ; absentes des anciennes versions */
  nativePasskeys?(): boolean;
  passkeyCreate?(requestId: string, optionsJson: string): void;
  passkeyGet?(requestId: string, optionsJson: string): void;
};

/** Nom de l'objet injecté par l'appli Android dans le WebView (cf. mobile/android) */
export const ANDROID_BRIDGE = 'OpenHotlineAndroid';

export const android: AndroidBridge | undefined = (window as unknown as Record<string, AndroidBridge | undefined>)[ANDROID_BRIDGE];
