import 'dotenv/config';
import { generatePeaksForLibrary } from './lib/peaks.js';

const result = await generatePeaksForLibrary({ force: process.argv.includes('--force') });
console.log(`Peaks generated: ${result.generated}`);
console.log(`Peaks skipped: ${result.skipped}`);
if (result.failed.length) {
  console.log(`Peaks failed: ${result.failed.length}`);
  for (const item of result.failed) {
    console.log(`- ${item.title}: ${item.error}`);
  }
  process.exitCode = 1;
}
