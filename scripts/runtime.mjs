import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
export function localRuntimeEnv(){const temporary=path.resolve('.runtime-tmp');fs.mkdirSync(temporary,{recursive:true});return {...process.env,TEMP:temporary,TMP:temporary,TMPDIR:temporary};}
export function runNode(args, extraEnv = {}){return new Promise((resolve,reject)=>{const child=spawn(process.execPath,args,{stdio:'inherit',env:{...localRuntimeEnv(),...extraEnv},windowsHide:true});child.on('error',reject);child.on('exit',code=>resolve(code??1));});}
