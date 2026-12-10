import type { Track } from '../src/types/music';

export type FolderEntry = { path: string[]; count: number };

export function trackFolder(track: Track): string[] {
  const parents = track.relPath.split('/').slice(0, -1);
  return parents.length ? parents : [track.libraryFolderName || 'Imports'];
}

export function buildFolderEntries(tracks: Track[], importedNames: string[]): FolderEntry[] {
  const entries = new Map<string, FolderEntry>();
  for (const name of importedNames) {
    entries.set(JSON.stringify([name]), { path: [name], count: 0 });
  }
  for (const track of tracks) {
    const path = trackFolder(track);
    for (let depth = 1; depth <= path.length; depth++) {
      const parts = path.slice(0, depth);
      const key = JSON.stringify(parts);
      const entry = entries.get(key);
      if (entry) entry.count++;
      else entries.set(key, { path: parts, count: 1 });
    }
  }
  return [...entries.values()].sort((a, b) => a.path.join(' / ').localeCompare(b.path.join(' / '), 'fr', { numeric: true }));
}

export function immediateFolders(entries: FolderEntry[], parent: string[]): FolderEntry[] {
  return entries.filter(({ path }) => path.length === parent.length + 1 &&
    parent.every((part, index) => part === path[index]));
}
