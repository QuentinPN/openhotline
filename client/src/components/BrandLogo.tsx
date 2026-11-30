import { logoSrc, useBranding } from '../lib/branding';

/** Logo en vigueur, toujours par <img> (un SVG importé n'est jamais inséré dans la page : pas de script exécuté). */
export function BrandLogo({ size }: { size: number }) {
  const branding = useBranding();
  return <img className="brand-logo" src={logoSrc(branding)} alt="" width={size} height={size} />;
}
