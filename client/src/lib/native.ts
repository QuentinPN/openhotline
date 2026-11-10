/** Fonctions exposées par l'appli Android (mobile/android, WebBridge.java). Absentes dans un navigateur. */
type AndroidBridge = {
  onSession(apiBase: string, deviceToken: string, agentId: number): void;
  onLogout(): void;
  /** linkedid de l'appel à prendre après "Décrocher" dans la notification, ou "" */
  takeClaim(): string;
  changeServer(): void;
  /** Plus d'appel en cours (absente des anciennes versions de l'appli) */
  onCallEnded?(): void;
};

export const android: AndroidBridge | undefined = (window as unknown as { OpenHotlineAndroid?: AndroidBridge }).OpenHotlineAndroid;
