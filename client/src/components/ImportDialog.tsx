import { Download, FileUp, Upload, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { apiUpload } from '../lib/api';
import { useEscape } from '../lib/useEscape';

type Result = {
  rows: number;
  companiesCreated: number;
  companiesUpdated: number;
  contactsCreated: number;
  contactsUpdated: number;
  standardsAdded: number;
  errors: { line: number; message: string }[];
};

const TEMPLATE =
  'Société mère;Société;Contact;Téléphones;E-mail;Notes\r\n' +
  'Groupe Alpha;Alpha Lyon;Martin Dupont;06 12 34 56 78;m.dupont@alpha-lyon.fr;Responsable informatique\r\n' +
  'Groupe Alpha;Alpha Lyon;;04 72 00 00 00;;Standard\r\n' +
  'Groupe Alpha;Alpha Nantes;Julie Petit;06 98 76 54 32 / 02 40 00 00 01;;\r\n' +
  ';Garage Durand;Paul Durand;06 11 22 33 44;;Client indépendant\r\n';

function Summary({ r, simulated }: { r: Result; simulated: boolean }) {
  const v = simulated ? 'seront' : 'ont été';
  return (
    <div className="import-summary">
      <p><strong>{r.rows} lignes lues.</strong></p>
      <ul>
        <li>{r.companiesCreated} société(s) {v} créée(s){r.companiesUpdated ? `, ${r.companiesUpdated} rattachée(s) à leur société mère` : ''}</li>
        <li>{r.contactsCreated} contact(s) {v} créé(s), {r.contactsUpdated} mis à jour (reconnus par leur numéro)</li>
        {r.standardsAdded > 0 && <li>{r.standardsAdded} standard(s) de société {v} ajouté(s)</li>}
      </ul>
      {r.errors.length > 0 && (
        <>
          <p className="error">{r.errors.length} ligne(s) ignorée(s) :</p>
          <ul className="import-errors">
            {r.errors.slice(0, 50).map((e) => <li key={e.line}>Ligne {e.line} : {e.message}</li>)}
          </ul>
        </>
      )}
    </div>
  );
}

/** Bouton d'ouverture de l'import (listes Contacts et Sociétés). Le fichier attendu est un CSV exporté d'Excel. */
export function ImportButton({ onClick }: { onClick: () => void }) {
  return <button className="btn" onClick={onClick}><FileUp size={16} /> Importer (CSV)</button>;
}

/** Import Excel/CSV des sociétés et contacts : aperçu (simulation), puis import réel. */
export function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Result | null>(null);
  const [done, setDone] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEscape(onClose);

  const run = async (f: File, dryRun: boolean) => {
    setBusy(true);
    setError('');
    try {
      const blob = new Blob([await f.arrayBuffer()], { type: 'text/csv' });
      const r = await apiUpload<Result>(`/import/contacts${dryRun ? '?dryRun=1' : ''}`, blob);
      if (dryRun) setPreview(r);
      else {
        setDone(r);
        onDone();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const template = () => {
    const url = URL.createObjectURL(new Blob(['﻿' + TEMPLATE], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'modele-import-openhotline.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Importer des sociétés et contacts">
        <div className="drawer-head">
          <h2>Importer depuis Excel</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Fermer"><X size={20} /></button>
        </div>

        {done ? (
          <>
            <p className="ok-text"><strong>Import terminé.</strong></p>
            <Summary r={done} simulated={false} />
            <div className="row end"><button className="btn primary" onClick={onClose}>Fermer</button></div>
          </>
        ) : (
          <>
            <ol className="import-steps small">
              <li>
                Préparez un tableau Excel avec les colonnes <strong>Société mère ; Société ; Contact ; Téléphones ; E-mail ; Notes</strong>
                {' '}(seules Société ou Contact sont obligatoires).{' '}
                <button className="link" onClick={template}><Download size={13} /> Télécharger le modèle</button>
              </li>
              <li>Une ligne sans contact mais avec un téléphone = le <strong>standard</strong> de la société. Plusieurs numéros : séparez-les par « / ».</li>
              <li>Dans Excel : <em>Fichier &gt; Enregistrer sous &gt; CSV (séparateur : point-virgule)</em>.</li>
              <li>Un contact déjà connu (même numéro) est mis à jour, pas dupliqué.</li>
            </ol>

            <div className="row wrap">
              <button className="btn" onClick={() => input.current?.click()}><Upload size={16} /> Choisir le fichier CSV</button>
              {file && <span className="small">{file.name}</span>}
              <input
                ref={input}
                type="file"
                accept=".csv,text/csv"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  setFile(f);
                  setPreview(null);
                  void run(f, true);
                }}
              />
            </div>
            {busy && <p className="muted small">Analyse…</p>}
            {error && <p className="error">{error}</p>}
            {preview && (
              <>
                <p className="small muted">Aperçu (rien n'est encore enregistré) :</p>
                <Summary r={preview} simulated />
                <div className="row end">
                  <button className="btn ghost" onClick={onClose}>Annuler</button>
                  <button className="btn primary" disabled={busy || preview.rows === preview.errors.length} onClick={() => file && run(file, false)}>
                    Importer
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
