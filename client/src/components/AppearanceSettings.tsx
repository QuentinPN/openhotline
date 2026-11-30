import { Check, ImageUp, RotateCcw } from 'lucide-react';
import { useRef, useState, type CSSProperties } from 'react';
import { api, apiUpload } from '../lib/api';
import { logoSrc, setBranding, useBranding, type Branding } from '../lib/branding';
import { APP_NAME } from '../lib/brand';
import { HEX_COLOR } from '../lib/color';
import { presetById, themeVars, type Preset, type Scheme } from '../lib/theme';

/** Types proposés dans le sélecteur de fichier ; le serveur vérifie le contenu et la taille. */
const LOGO_TYPES = 'image/png,image/jpeg,image/webp,image/svg+xml';

type Draft = Pick<Branding, 'name' | 'preset' | 'accent'>;
const draftOf = ({ name, preset, accent }: Branding): Draft => ({ name, preset, accent });
const sameDraft = (a: Draft, b: Draft) => a.name.trim() === b.name.trim() && a.preset === b.preset && a.accent === b.accent;

/** Aperçu du thème dans un mode : vrais composants de l'appli, variables du thème posées localement. */
function ThemePreview({ draft, preset, logo, scheme }: { draft: Draft; preset: Preset; logo: string; scheme: Scheme }) {
  const style = { ...themeVars(preset, draft.accent, scheme), colorScheme: scheme } as CSSProperties;
  return (
    <div className="theme-preview" style={style} aria-hidden="true">
      <div className="theme-preview-bar">
        <img src={logo} alt="" width={22} height={22} className="brand-logo" />
        <strong>{draft.name.trim() || APP_NAME}</strong>
        <span className="muted small">{scheme === 'light' ? 'Clair' : 'Sombre'}</span>
      </div>
      <div className="theme-preview-body">
        <span className="nav-item active">Appels</span>
        <p className="small">
          3 appels à rappeler · <span className="link">voir l'historique</span>
        </p>
        <div className="row wrap">
          <span className="btn primary">Enregistrer</span>
          <span className="btn ghost">Annuler</span>
          <span className="tag ok">Rappelé</span>
        </div>
      </div>
    </div>
  );
}

/** Réglages > Apparence (administrateurs) : nom affiché, thème, accent libre et logo, pour tous les agents. */
export function AppearanceSettings() {
  const branding = useBranding();
  // Préréglages reçus du serveur avec la marque : absents seulement si elle n'a encore jamais pu être lue
  if (!branding.presets.length) return <p className="muted small">Apparence indisponible : serveur injoignable, réessayez plus tard.</p>;
  return <AppearanceForm branding={branding} />;
}

function AppearanceForm({ branding }: { branding: Branding }) {
  const presetOf = (id: string) => presetById(branding.presets, id)!;
  const defaults: Draft = { name: APP_NAME, preset: branding.presets[0].id, accent: null };
  const [draft, setDraft] = useState<Draft>(() => draftOf(branding));
  const [hex, setHex] = useState(branding.accent ?? presetOf(branding.preset).light.accent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  const saved = draftOf(branding);
  const dirty = !sameDraft(draft, saved);
  const update = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setStatus('');
    setError('');
  };
  const setAccent = (value: string) => {
    setHex(value);
    if (HEX_COLOR.test(value)) update({ accent: value.toLowerCase() });
  };

  /** Requête qui renvoie la marque à jour : appliquée tout de suite ici (les autres clients la reçoivent en temps réel). */
  const run = async (request: () => Promise<Branding>, done: string) => {
    setBusy(true);
    setError('');
    try {
      const b = await request();
      setBranding(b);
      setDraft((d) => ({ ...d, name: d.name.trim() }));
      setStatus(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const save = () => run(() => api<Branding>('/branding', { method: 'PUT', body: draft }), 'Apparence enregistrée');

  const uploadLogo = (file: File | undefined) => file && void run(() => apiUpload<Branding>('/branding/logo', file), 'Logo enregistré');

  // Accent réellement appliqué : l'accent choisi, ajusté si besoin pour rester lisible dans chaque mode
  const applied = (scheme: Scheme) => themeVars(presetOf(draft.preset), draft.accent, scheme)['--accent'];
  const adjusted = draft.accent !== null && (applied('light') !== draft.accent || applied('dark') !== draft.accent);
  const nameError = draft.name.trim() ? '' : 'Le nom affiché ne peut pas être vide';

  return (
    <div className="stack appearance">
      <p className="muted small">
        Pour tous les agents, dès l'enregistrement : écran de connexion, en-tête, onglet du navigateur, appli installée et
        e-mails envoyés. Le mode clair ou sombre reste le choix de chacun (Mon compte).
      </p>
      <label className="name-field">
        Nom affiché
        <input value={draft.name} onChange={(e) => update({ name: e.target.value })} aria-invalid={!!nameError} />
        {nameError && <span className="error">{nameError}</span>}
      </label>

      <fieldset className="stack-sm">
        <legend>Thème</legend>
        <div className="preset-grid" role="radiogroup" aria-label="Thème">
          {branding.presets.map((p) => (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={draft.preset === p.id}
              className={`preset ${draft.preset === p.id ? 'active' : ''}`}
              onClick={() => update({ preset: p.id })}
            >
              {/* Pastille : accent clair et accent sombre du préréglage */}
              <span className="swatch" aria-hidden="true" style={{ background: `linear-gradient(135deg, ${p.light.accent} 50%, ${p.dark.accent} 50%)` }} />
              {p.label}
              {draft.preset === p.id && <Check size={16} className="preset-check" aria-hidden="true" />}
            </button>
          ))}
        </div>
      </fieldset>

      <div className="stack-sm">
        <label className="check">
          <input
            type="checkbox"
            checked={draft.accent !== null}
            onChange={(e) => update({ accent: e.target.checked && HEX_COLOR.test(hex) ? hex.toLowerCase() : e.target.checked ? presetOf(draft.preset).light.accent : null })}
          />
          Couleur d'accent personnalisée
        </label>
        {draft.accent !== null && (
          <div className="row wrap">
            <input type="color" className="color-input" value={draft.accent} onChange={(e) => setAccent(e.target.value)} aria-label="Couleur d'accent" />
            <input className="hex-input" value={hex} onChange={(e) => setAccent(e.target.value.trim())} maxLength={7} spellCheck={false} aria-label="Code couleur (#rrggbb)" />
          </div>
        )}
        <span className="muted small">
          {draft.accent === null
            ? 'Boutons, liens et éléments actifs prennent la couleur du thème.'
            : adjusted
              ? `Ajustée pour rester lisible : ${applied('light')} en clair, ${applied('dark')} en sombre.`
              : 'Remplace la couleur des boutons, liens et éléments actifs du thème.'}
        </span>
      </div>

      <div className="stack-sm">
        <strong className="small">Logo</strong>
        <div className="logo-row">
          <span className="logo-box"><img src={logoSrc(branding)} alt="Logo actuel" width={48} height={48} className="brand-logo" /></span>
          <div className="stack-sm">
            <div className="row wrap">
              <button type="button" className="btn" disabled={busy} onClick={() => fileInput.current?.click()}>
                <ImageUp size={16} /> Importer un logo…
              </button>
              {branding.logoUrl && (
                <button type="button" className="btn ghost" disabled={busy} onClick={() => void run(() => api<Branding>('/branding/logo', { method: 'DELETE' }), 'Logo par défaut rétabli')}>
                  Revenir au logo par défaut
                </button>
              )}
            </div>
            <span className="muted small">PNG, JPEG, WebP ou SVG, carré de préférence, 512 Ko maximum. Enregistré dès l'import.</span>
          </div>
          <input ref={fileInput} type="file" accept={LOGO_TYPES} hidden onChange={(e) => { uploadLogo(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
      </div>

      <div className="stack-sm">
        <strong className="small">Aperçu</strong>
        <div className="preview-pair">
          <ThemePreview draft={draft} preset={presetOf(draft.preset)} logo={logoSrc(branding)} scheme="light" />
          <ThemePreview draft={draft} preset={presetOf(draft.preset)} logo={logoSrc(branding)} scheme="dark" />
        </div>
      </div>

      <div className="row wrap end">
        {error && <span className="error" role="alert">{error}</span>}
        {status && !dirty && <span className="small ok-text">{status}</span>}
        {dirty && <span className="small muted">Modifications non enregistrées</span>}
        <button
          type="button"
          className="btn ghost"
          disabled={busy || sameDraft(draft, defaults)}
          onClick={() => update(defaults)}
        >
          <RotateCcw size={16} /> Valeurs par défaut
        </button>
        <button type="button" className="btn" disabled={busy || !dirty} onClick={() => setDraft(saved)}>Annuler</button>
        <button type="button" className="btn primary" disabled={busy || !dirty || !!nameError} onClick={save}>
          Enregistrer l'apparence
        </button>
      </div>
    </div>
  );
}
