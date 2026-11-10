/** Échec de chargement d'une liste ou d'une fiche, avec nouvel essai. */
export function LoadError({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <p className="error" role="alert">
      {error} <button className="link" onClick={onRetry}>Réessayer</button>
    </p>
  );
}
