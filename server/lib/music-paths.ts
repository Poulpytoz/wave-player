import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

export const inside = (root: string, candidate: string) => {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
};
const denied = () => Object.assign(new Error('Dossier musical non autorisé ou inaccessible'), { status: 403 });

// Controlled by deployment configuration, never by the folder-management API.
export async function allowedMusicPath(candidate: string) {
  const resolved = path.resolve(candidate);
  for (const configuredRoot of config.allowedMusicRoots) {
    const root = path.resolve(configuredRoot);
    if (!inside(root, resolved)) continue;
    const realRoot = await fs.realpath(root).catch(() => null);
    const realCandidate = await fs.realpath(resolved).catch(() => null);
    if (realRoot && realCandidate && inside(realRoot, realCandidate)) return resolved;
  }
  throw denied();
}

export async function allowedMusicFolder(candidate: string) {
  const resolved = await allowedMusicPath(candidate);
  if (!(await fs.stat(resolved)).isDirectory()) throw denied();
  return resolved;
}

export async function allowedTrackPath(candidate: string, folder: string) {
  const resolved = path.resolve(candidate);
  const folderPath = path.resolve(folder);
  if (!inside(folderPath, resolved)) throw denied();

  const roots = config.allowedMusicRoots.map(root => path.resolve(root));
  const folderRoots = roots.filter(root => inside(root, folderPath));
  const trackRoots = roots.filter(root => inside(root, resolved));
  if (!folderRoots.length || !trackRoots.length) throw denied();

  // Resolve each physical path once, without serial round trips to the mount.
  const paths = [...new Set([folderPath, resolved, ...folderRoots, ...trackRoots])];
  const realPaths = new Map(await Promise.all(paths.map(async item =>
    [item, await fs.realpath(item).catch(() => null)] as const
  )));
  const realFolder = realPaths.get(folderPath);
  const realTrack = realPaths.get(resolved);
  const insideAllowedRoot = (candidatePath: string, candidates: string[]) => candidates.some(root => {
    const realRoot = realPaths.get(root);
    return realRoot != null && inside(realRoot, candidatePath);
  });
  if (!realFolder || !realTrack || !inside(realFolder, realTrack)
      || !insideAllowedRoot(realFolder, folderRoots) || !insideAllowedRoot(realTrack, trackRoots)
      || !(await fs.stat(realFolder).catch(() => null))?.isDirectory()) throw denied();
  return resolved;
}
