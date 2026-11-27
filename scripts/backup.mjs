import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backup } from 'node:sqlite';
import { makeConfig } from '../server/config.mjs';
import { openDatabase } from '../server/db.mjs';
import { hashFile } from '../server/security.mjs';
export async function createBackup(config,destination){
  const target=path.resolve(destination);if(target===config.dataDir||target.startsWith(config.dataDir+path.sep))throw new Error('备份目录必须位于数据目录之外');
  if(fs.existsSync(target))throw new Error('目标备份目录已存在，请选择新的目录');
  fs.mkdirSync(target,{recursive:true});const db=openDatabase(config);
  try{await backup(db,path.join(target,'ohpc.sqlite'));}finally{db.close();}
  for(const folder of ['assets','images','uploads'])fs.cpSync(path.join(config.dataDir,folder),path.join(target,folder),{recursive:true});
  fs.copyFileSync(path.join(config.dataDir,'secret.key'),path.join(target,'secret.key'));
  const files=[];function walk(dir){for(const item of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,item.name);if(item.isDirectory())walk(file);else files.push({path:path.relative(target,file).replaceAll('\\','/'),size:fs.statSync(file).size,sha256:hashFile(file)});}}walk(target);
  fs.writeFileSync(path.join(target,'manifest.json'),JSON.stringify({version:1,created_at:config.timestamp(),files},null,2));return target;
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(fileURLToPath(import.meta.url))){
  const destination=process.argv[2]||path.join('backups',new Date().toISOString().replaceAll(':','-'));
  createBackup(makeConfig(),destination).then(p=>console.log(`备份已保存：${p}`)).catch(e=>{console.error(e.message);process.exitCode=1;});
}
