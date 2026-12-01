import path from 'node:path';

const musicLibraryPath = path.resolve(process.env.MUSIC_LIBRARY_PATH ?? path.join(process.cwd(), 'mock-music'));
const allowedMusicRoots: unknown = process.env.ALLOWED_MUSIC_ROOTS
  ? JSON.parse(process.env.ALLOWED_MUSIC_ROOTS) : [musicLibraryPath, '/metube', '/iphone'];
if (!Array.isArray(allowedMusicRoots) || !allowedMusicRoots.length ||
    !allowedMusicRoots.every(root => typeof root === 'string' && path.isAbsolute(root))) {
  throw new Error('ALLOWED_MUSIC_ROOTS must be a JSON array of absolute music paths');
}

export const config = {
  port: Number(process.env.PORT ?? 4242),
  musicLibraryPath,
  metubeImportPath: path.resolve(process.env.METUBE_IMPORT_PATH ?? '/metube'),
  metubeAutoImport: process.env.METUBE_AUTO_IMPORT !== 'false',
  allowedMusicRoots: allowedMusicRoots as string[],
  dataDir: path.resolve(process.env.DATA_DIR ?? path.join(process.cwd(), 'data')),
  publicBaseUrl: process.env.PUBLIC_BASE_URL ?? '',
  authToken: process.env.AUTH_TOKEN ?? ''
};
