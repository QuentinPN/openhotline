import { useBranding } from '../lib/branding';
import { Modal } from './Modal';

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
  const { name } = useBranding();
  return (
    <Modal title="Raccourcis clavier" onClose={onClose}>
      <dl className="facts shortcuts">
        {SHORTCUTS.map(([k, label]) => (
          <div key={label} className="contents">
            <dt><kbd>{k}</kbd></dt>
            <dd>{label}</dd>
          </div>
        ))}
      </dl>
      <p className="muted small">
        Dans l'appli Windows, F9 et F8 fonctionnent même quand {name} est en arrière-plan.
      </p>
    </Modal>
  );
}
