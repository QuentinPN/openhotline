import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useEscape } from '../lib/useEscape';

const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled):not([hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

const focusables = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(FOCUSABLE)];

type Props = {
  title: string;
  onClose: () => void;
  /** Fourni : le contenu est un formulaire (Entrée valide) */
  onSubmit?: (e: React.FormEvent) => void;
  children: ReactNode;
};

/** Fenêtre modale : Échap et clic à l'extérieur ferment, le focus reste dedans puis revient où il était. */
export function Modal({ title, onClose, onSubmit, children }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLElement | null>(null);
  const titleId = useId();
  // Noté au premier rendu : un champ autoFocus prend le focus avant les effets
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEscape(onClose);

  useEffect(() => {
    const el = box.current;
    // Un champ autoFocus a déjà le focus : on le laisse ; sinon premier élément du contenu, puis bouton Fermer
    if (el && !el.contains(document.activeElement)) (focusables(body.current ?? el)[0] ?? focusables(el)[0])?.focus();
    return () => opener?.focus?.();
  }, []);

  // Tab et Maj+Tab bouclent à l'intérieur de la fenêtre
  const trapFocus = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !box.current) return;
    const items = focusables(box.current);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={trapFocus}>
        <div className="drawer-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fermer"><X size={20} /></button>
        </div>
        {onSubmit ? (
          <form ref={(el) => void (body.current = el)} className="modal-body" onSubmit={onSubmit}>{children}</form>
        ) : (
          <div ref={(el) => void (body.current = el)} className="modal-body">{children}</div>
        )}
      </div>
    </div>
  );
}
