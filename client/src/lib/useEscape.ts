import { useEffect, useRef } from 'react';

// Fenêtres ouvertes (tiroir, modales), de la plus ancienne à la plus récente : Échap ferme la dernière
const stack: (() => void)[] = [];

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !stack.length) return;
    e.preventDefault();
    stack[stack.length - 1]();
  });
}

/** Ferme le tiroir ou la modale avec Échap (seule la plus récente se ferme). */
export function useEscape(onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const handler = () => close.current();
    stack.push(handler);
    return () => void stack.splice(stack.indexOf(handler), 1);
  }, []);
}
