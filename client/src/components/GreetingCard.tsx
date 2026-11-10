import { Mic, Play, Square, Trash2, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, apiObjectUrl, apiUpload, type GreetingKind, type HotlineSettings } from '../lib/api';
import { confirmDialog } from '../lib/dialogs';

type Props = {
  kind: GreetingKind;
  title: string;
  when: string;
  suggestion: string;
  hasCustom: boolean;
  onChange: (s: HotlineSettings) => void;
};

/** Une annonce : écouter, enregistrer au micro, importer un fichier, supprimer. */
export function GreetingCard({ kind, title, when, suggestion, hasCustom, onChange }: Props) {
  const [recording, setRecording] = useState(false);
  const [draft, setDraft] = useState<Blob | null>(null);
  const [draftUrl, setDraftUrl] = useState<string | null>(null);
  const [currentUrl, setCurrentUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const recorder = useRef<MediaRecorder | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => () => {
    if (draftUrl) URL.revokeObjectURL(draftUrl);
  }, [draftUrl]);

  const setDraftBlob = (b: Blob | null) => {
    setDraft(b);
    setDraftUrl(b ? URL.createObjectURL(b) : null);
  };

  const startRecording = async () => {
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setDraftBlob(new Blob(chunks, { type: rec.mimeType }));
        setRecording(false);
      };
      rec.start();
      recorder.current = rec;
      setRecording(true);
    } catch {
      setError("Micro inaccessible : autorisez-le dans le navigateur.");
    }
  };

  const upload = async (blob: Blob) => {
    setBusy(true);
    setError('');
    try {
      onChange(await apiUpload<HotlineSettings>(`/settings/greetings/${kind}`, blob));
      setDraftBlob(null);
      setCurrentUrl(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const listen = async () => {
    try {
      const url = currentUrl ?? (await apiObjectUrl(`/settings/greetings/${kind}`));
      setCurrentUrl(url);
      void new Audio(url).play();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const remove = async () => {
    const ok = await confirmDialog({ title: 'Supprimer cette annonce ?', message: 'Le message standard sera joué à la place.', confirmLabel: 'Supprimer', danger: true });
    if (!ok) return;
    try {
      onChange(await api<HotlineSettings>(`/settings/greetings/${kind}`, { method: 'DELETE' }));
      setCurrentUrl(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="greeting">
      <div className="row wrap">
        <div className="grow">
          <h3>{title}</h3>
          <p className="muted small">{when}</p>
        </div>
        <span className={`tag ${hasCustom ? 'ok' : ''}`}>{hasCustom ? 'Annonce personnalisée' : 'Message standard'}</span>
      </div>

      <details>
        <summary className="small">Texte suggéré à lire</summary>
        <p className="suggestion">{suggestion}</p>
      </details>

      {draftUrl ? (
        <div className="row wrap">
          <audio src={draftUrl} controls />
          <button className="btn primary" disabled={busy} onClick={() => draft && upload(draft)}>
            {busy ? 'Envoi…' : 'Utiliser cet enregistrement'}
          </button>
          <button className="btn ghost" onClick={() => setDraftBlob(null)}>Recommencer</button>
        </div>
      ) : (
        <div className="row wrap">
          {recording ? (
            <button className="btn danger-btn" onClick={() => recorder.current?.stop()}>
              <Square size={16} /> Arrêter l'enregistrement
            </button>
          ) : (
            <button className="btn" onClick={startRecording}><Mic size={16} /> Enregistrer au micro</button>
          )}
          <button className="btn" onClick={() => fileInput.current?.click()} disabled={recording}>
            <Upload size={16} /> Importer un fichier
          </button>
          {hasCustom && (
            <>
              <button className="btn" onClick={listen}><Play size={16} /> Écouter</button>
              <button className="icon-btn" title="Supprimer l'annonce" onClick={remove}><Trash2 size={18} /></button>
            </>
          )}
          <input
            ref={fileInput}
            type="file"
            accept="audio/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void upload(f);
            }}
          />
        </div>
      )}
      {recording && <p className="small rec-dot">Enregistrement en cours… parlez maintenant.</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
