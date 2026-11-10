import { Plus, X } from 'lucide-react';
import type { ReactNode } from 'react';

type Props = { label: ReactNode; values: string[]; onChange: (values: string[]) => void };

/** Liste de numéros : un champ par numéro, ajout et retrait (fiches contact et société). */
export function PhoneListInput({ label, values, onChange }: Props) {
  const rows = values.length ? values : [''];
  const set = (i: number, v: string) => onChange(rows.map((x, j) => (j === i ? v : x)));
  return (
    <fieldset className="phone-list">
      <legend>{label}</legend>
      {rows.map((p, i) => (
        <div key={i} className="row">
          <input type="tel" inputMode="tel" value={p} onChange={(e) => set(i, e.target.value)} aria-label={`Numéro ${i + 1}`} />
          {rows.length > 1 && (
            <button type="button" className="icon-btn" title="Retirer ce numéro" aria-label={`Retirer le numéro ${i + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>
              <X size={16} />
            </button>
          )}
        </div>
      ))}
      <button type="button" className="link small" onClick={() => onChange([...rows, ''])}><Plus size={14} /> Ajouter un numéro</button>
    </fieldset>
  );
}
