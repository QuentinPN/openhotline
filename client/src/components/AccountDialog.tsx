import { KeyRound, LogOut } from 'lucide-react';
import type { Me } from '../lib/api';
import { DownloadLinks } from './DownloadLinks';
import { Modal } from './Modal';
import { SecuritySettings } from './SecuritySettings';
import { changePassword } from './Team';

/** « Mon compte » : identité, mot de passe, applis à installer, déconnexion. */
export function AccountDialog({ me, onClose, onLogout }: { me: Me; onClose: () => void; onLogout: () => void }) {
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
      <SecuritySettings />
      <DownloadLinks />
      <div className="row end">
        <button className="btn" onClick={onLogout}><LogOut size={16} /> Se déconnecter</button>
      </div>
    </Modal>
  );
}
