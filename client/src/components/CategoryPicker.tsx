type Props = { categories: string[]; value: string | null; onChange: (c: string | null) => void };

/** Choix de la catégorie d'un appel (un clic ; recliquer enlève). */
export function CategoryPicker({ categories, value, onChange }: Props) {
  return (
    <div className="category-picker">
      <span className="small muted">Motif de l'appel</span>
      <div className="chips-select" role="radiogroup" aria-label="Motif de l'appel">
        {categories.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={value === c}
            className={value === c ? 'active' : ''}
            onClick={() => onChange(value === c ? null : c)}
          >
            {c}
          </button>
        ))}
      </div>
    </div>
  );
}
