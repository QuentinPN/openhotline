import type { ReactNode } from 'react';

/** En-tête commun à toutes les pages : titre et actions sur une ligne, sous-onglets éventuels dessous. */
export function PageHeader({ title, actions, children, className = '' }: { title: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={`page-header ${className}`}>
      <div className="page-head">
        <h1>{title}</h1>
        {actions && <div className="row wrap">{actions}</div>}
      </div>
      {children}
    </div>
  );
}
