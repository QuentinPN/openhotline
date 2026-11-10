import { X } from 'lucide-react';
import { useEscape } from '../lib/useEscape';

const SHORTCUTS: [string, string][] = [
  ['F9  ou  Entrée', 'Décrocher un appel entrant'],
  ['F8', 'Refuser un appel / raccrocher'],
  ['F9', 'Appeler le numéro saisi'],
  ['Ctrl + M', 'Couper / réactiver le micro'],
  ['Ctrl + K', 'Aller au champ « Numéro à appeler »'],
  ['0 – 9  *  #', 'Taper un numéro (ou les touches du clavier en communication)'],
  ['?', 'Afficher cette aide'],
];

export function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  useEscape(onClose);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Raccourcis clavier">
        <div className="drawer-head">
          <h2>Raccourcis clavier</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Fermer"><X size={20} /></button>
        </div>
        <dl className="facts shortcuts">
          {SHORTCUTS.map(([k, label]) => (
            <div key={label} className="contents">
              <dt><kbd>{k}</kbd></dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
        <p className="muted small">
          Dans l'appli Windows, F9 et F8 fonctionnent même quand OpenHotline est en arrière-plan.
        </p>
      </div>
    </div>
  );
}
