import 'dotenv/config';
import { scanLibrary } from './lib/library.js';

const library = await scanLibrary();
console.log(`Indexed ${library.tracks.length} tracks from ${library.libraryPath}`);
