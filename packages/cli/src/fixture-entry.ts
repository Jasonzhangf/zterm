// @policy-table
import { CLI_PACKAGE_NAME } from './release.js';

declare const __ZTERM_CLI_VERSION__: string;

((process.argv.includes('--version')) ? (() => {
  console.log(`zterm ${__ZTERM_CLI_VERSION__}`);
})() : (() => {
  console.log(`${CLI_PACKAGE_NAME} fixture entry`);
})());
