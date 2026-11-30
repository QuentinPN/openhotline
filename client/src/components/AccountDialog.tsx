import { KeyRound, LogOut } from 'lucide-react';
import type { Me } from '../lib/api';
import { setColorMode, useColorMode } from '../lib/branding';
import type { ColorMode } from '../lib/theme';
import { DownloadLinks } from './DownloadLinks';
import { Modal } from './Modal';
import { SecuritySettings } from './SecuritySettings';
import { Tabs } from './Tabs';
import { changePassword } from './Team';

const COLOR_MODES: { id: ColorMode; label: string }[] = [
  { id: 'system', label: 'Système' },
  { id: 'light', label: 'Clair' },
  { id: 'dark', label: 'Sombre' },
];

/** « Mon compte » : identité, mot de passe, affichage, applis à installer, déconnexion. */
export function AccountDialog({ me, onClose, onLogout }: { me: Me; onClose: () => void; onLogout: () => void }) {
  const colorMode = useColorMode();
  return (
    <Modal title="Mon compte" onClose={onClose}>
      <div>
        <strong>{me.display_name}</strong>
        <div className="muted small">@{me.username}{me.is_admin && ' · administrateur'}</div>
      </div>
      <button
        className="btn"
        onClick={() => {
          onClose();
          void changePassword(me, me.id);
        }}
      >
        <KeyRound size={16} /> Changer mon mot de passe
      </button>
      <div className="stack-sm">
        <strong>Affichage</strong>
        <Tabs kind="radio" options={COLOR_MODES} value={colorMode} onChange={setColorMode} label="Mode d'affichage" />
        <span className="muted small">Sur cet appareil. « Système » suit le réglage clair ou sombre de l'ordinateur ou du téléphone.</span>
      </div>
      <SecuritySettings />
      <DownloadLinks />
      <div className="row end">
        <button className="btn" onClick={onLogout}><LogOut size={16} /> Se déconnecter</button>
      </div>
    </Modal>
  );
}
