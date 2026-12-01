import { FolderPlus, RefreshCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { LibraryFolder } from '../types/music';

interface Props {
  allowedRoots?: string[];
  folders: LibraryFolder[];
  onAdd: (path: string, name?: string) => Promise<void>;
  onToggle: (folder: LibraryFolder, enabled: boolean) => Promise<void>;
  onDelete: (folder: LibraryFolder) => Promise<void>;
  onScan: () => Promise<void>;
}

export function LibraryFolders({ folders, allowedRoots = [], onAdd, onToggle, onDelete, onScan }: Props) {
  const [path, setPath] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    if (!path.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onAdd(path.trim(), name.trim() || undefined);
      setPath('');
      setName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible d’ajouter ce dossier.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="folder-manager">
      {allowedRoots.length > 0 && <p>Emplacements autorisés : {allowedRoots.join(', ')} et leurs sous-dossiers.</p>}
      <div className="folder-form">
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Nom affiché" />
        <input value={path} onChange={(event) => setPath(event.target.value)} placeholder="Chemin du dossier musique" />
        <button onClick={submit} disabled={busy || !path.trim()}><FolderPlus size={17} /> Ajouter</button>
        <button onClick={onScan} disabled={busy}><RefreshCcw size={17} /> Scanner</button>
      </div>
      {error && <p className="form-error">{error}</p>}
      <div className="folder-list">
        {folders.map((folder) => (
          <article key={folder.id} className="folder-row">
            <label>
              <input type="checkbox" checked={folder.enabled} onChange={(event) => onToggle(folder, event.target.checked)} />
              <span>
                <strong>{folder.name}</strong>
                <small>{folder.path}</small>
              </span>
            </label>
            <span className="folder-count">{folder.trackCount} titres</span>
            <button onClick={() => onDelete(folder)} aria-label="Supprimer le dossier"><Trash2 size={17} /></button>
          </article>
        ))}
      </div>
    </section>
  );
}
