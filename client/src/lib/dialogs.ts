/**
 * Confirmations, saisie de mot de passe et notifications de l'appli (remplacent confirm/prompt/alert du navigateur).
 * Affichées par <DialogHost />, utilisables hors composant (ex. lib/api.ts).
 */

export type ConfirmOptions = { title: string; message?: string; confirmLabel?: string; danger?: boolean };
export type PasswordOptions = { title: string; message?: string; confirmLabel?: string };
export type TextOptions = {
  title: string;
  message?: string;
  label: string;
  confirmLabel?: string;
  initial?: string;
  type?: 'text' | 'password';
  inputMode?: 'text' | 'numeric';
  maxLength?: number;
};

/** `id` : chaque fenêtre est nouvelle, même si elle en remplace une autre (focus et état remis à zéro) */
export type Dialog =
  | ({ kind: 'confirm'; id: number; resolve: (ok: boolean) => void } & ConfirmOptions)
  | ({ kind: 'password'; id: number; resolve: (password: string | null) => void } & PasswordOptions)
  | ({ kind: 'text'; id: number; resolve: (value: string | null) => void } & TextOptions);

export type Toast = { id: number; message: string; tone: 'ok' | 'error' };

let dialog: Dialog | null = null;
let toasts: Toast[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const getDialog = () => dialog;
export const getToasts = () => toasts;

/** Ferme la fenêtre ouverte ; sans valeur, elle est annulée (false / null). */
export function closeDialog(value?: boolean | string | null) {
  const d = dialog;
  if (!d) return;
  dialog = null;
  emit();
  if (d.kind === 'confirm') d.resolve(value === true);
  else d.resolve(typeof value === 'string' ? value : null);
}

let nextDialogId = 1;

function open(d: Dialog) {
  closeDialog(); // une seule fenêtre à la fois : la précédente est annulée
  dialog = d;
  emit();
}

/** Demande une confirmation ; renvoie false si l'utilisateur annule. */
export const confirmDialog = (options: ConfirmOptions) =>
  new Promise<boolean>((resolve) => open({ kind: 'confirm', id: nextDialogId++, ...options, resolve }));

/** Demande un nouveau mot de passe (saisi deux fois) ; renvoie null si l'utilisateur annule. */
export const askPassword = (options: PasswordOptions) =>
  new Promise<string | null>((resolve) => open({ kind: 'password', id: nextDialogId++, ...options, resolve }));

/** Demande une saisie simple (nom, code, mot de passe actuel) ; renvoie null si l'utilisateur annule. */
export const askText = (options: TextOptions) =>
  new Promise<string | null>((resolve) => open({ kind: 'text', id: nextDialogId++, ...options, resolve }));

/** Demande le mot de passe actuel pour confirmer une action sensible ; renvoie null si l'utilisateur annule. */
export const askCurrentPassword = (options: { title: string; message?: string; confirmLabel?: string }) =>
  askText({ message: 'Saisissez votre mot de passe pour confirmer.', ...options, label: 'Mot de passe', type: 'password' });

let nextId = 1;
const TOAST_MS = 6000;

/** Message bref en bas de l'écran, effacé au bout de quelques secondes. */
export function notify(message: string, tone: Toast['tone'] = 'error') {
  const toast = { id: nextId++, message, tone };
  toasts = [...toasts, toast];
  emit();
  setTimeout(() => {
    toasts = toasts.filter((t) => t !== toast);
    emit();
  }, TOAST_MS);
}

/** À passer à .catch() : affiche le message d'erreur de l'API. */
export const notifyError = (e: unknown) => notify((e as Error).message);
