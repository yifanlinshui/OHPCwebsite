import fs from 'node:fs';
import { runNode } from './runtime.mjs';
const files=fs.readdirSync('tests').filter(f=>f.endsWith('.test.mjs')).sort().map(f=>`tests/${f}`);
process.exitCode=await runNode(['--test','--test-concurrency=1',...files],{NODE_ENV:'test'});
