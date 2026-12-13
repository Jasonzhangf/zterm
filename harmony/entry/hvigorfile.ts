import { hapTasks } from '@ohos/hvigor-ohos-plugin';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Vite owns the complete asset graph. Refuse to package an empty native shell.
const entryHtml = join(__dirname, 'src/main/resources/rawfile/web/index.html');
if (!existsSync(entryHtml)) {
  throw new Error('ZTerm Web resources missing: build the Harmony Vite assets before assembleHap. Expected ' + entryHtml);
}

export default { system: hapTasks, plugins: [] };
