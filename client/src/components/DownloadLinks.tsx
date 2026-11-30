import { Download } from 'lucide-react';
import { android } from '../lib/native';
import { DOWNLOADS } from '../lib/brand';

const inDesktopApp = '__TAURI__' in window;

/**
 * Liens vers les applis servies par le serveur (dossier livrables/, cf. nginx).
 * Masqués quand on est déjà dans l'appli correspondante.
 */
export function DownloadLinks() {
  if (inDesktopApp || android) return null;
  const isAndroidPhone = /Android/i.test(navigator.userAgent);
  return (
    <div className="downloads">
      <span className="muted">Installer l'appli :</span>
      {!isAndroidPhone && (
        <a href={DOWNLOADS.windows}><Download size={14} /> Windows</a>
      )}
      <a href={DOWNLOADS.android}><Download size={14} /> Android</a>
    </div>
  );
}
