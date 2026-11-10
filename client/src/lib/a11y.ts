import type { KeyboardEvent } from 'react';

/**
 * Rend activable au clavier (Tab puis Entrée ou Espace) un élément cliquable qui n'est pas un bouton, comme une ligne de liste.
 * Les boutons contenus dans la ligne gardent leur propre action.
 */
export const activable = (onActivate: () => void) => ({
  role: 'button',
  tabIndex: 0,
  onClick: onActivate,
  onKeyDown: (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    onActivate();
  },
});
