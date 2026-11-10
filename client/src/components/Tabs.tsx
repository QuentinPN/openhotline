import type { ReactNode } from 'react';

type Option<T> = { id: T; label: ReactNode };

type Props<T> = {
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Nom lu par les lecteurs d'écran */
  label?: string;
  /** « subnav » : sous-onglets de navigation (soulignés) ; par défaut, pastilles de filtre */
  variant?: 'pills' | 'subnav';
  /** « radio » : choix d'une valeur de réglage plutôt que d'un onglet */
  kind?: 'tab' | 'radio';
  className?: string;
};

/** Rangée d'onglets ou de filtres : un seul actif à la fois. */
export function Tabs<T extends string | number>({ options, value, onChange, label, variant = 'pills', kind = 'tab', className = '' }: Props<T>) {
  const radio = kind === 'radio';
  return (
    <div className={`${variant === 'subnav' ? 'subnav' : 'tabs'} ${className}`} role={radio ? 'radiogroup' : 'tablist'} aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role={radio ? 'radio' : 'tab'}
          {...(radio ? { 'aria-checked': value === o.id } : { 'aria-selected': value === o.id })}
          className={value === o.id ? 'active' : ''}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
