// node tests/all.mjs [suite …]   — every suite, or only the ones named.
import { run } from './lib.mjs';
import './domain.test.mjs';
import './handlers.test.mjs';
import './api.test.mjs';
import './printer.test.mjs';
import './sql.test.mjs';
import './sync.test.mjs';
import './browser.test.mjs';

process.exitCode = await run(process.argv.slice(2).length ? process.argv.slice(2) : null) ? 1 : 0;
