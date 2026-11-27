import { runNode } from './runtime.mjs';
const checked=await runNode(['node_modules/typescript/bin/tsc','-b']);
process.exitCode=checked||await runNode(['node_modules/vite/bin/vite.js','build']);
