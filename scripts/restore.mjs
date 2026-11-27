import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashFile } from '../server/security.mjs';
// Restore to a NEW directory. Never overwrite or remove a running site's data.
export function restoreBackup(source,destination){
  const root=path.resolve(source);const target=path.resolve(destination);if(fs.existsSync(target))throw new Error('恢复目标必须是不存在的新目录；停服后通过 DATA_DIR 切换');
  if(target===root||target.startsWith(root+path.sep))throw new Error('不能恢复到备份目录内');
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));if(manifest.version!==1||!Array.isArray(manifest.files))throw new Error('无效备份清单');
  for(const item of manifest.files){const file=path.resolve(root,item.path);if(!file.startsWith(root+path.sep)||!fs.realpathSync(file).startsWith(fs.realpathSync(root)+path.sep)||fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size!==item.size||hashFile(file)!==item.sha256)throw new Error(`备份损坏：${item.path}`);}
  for(const needed of ['ohpc.sqlite','secret.key'])if(!manifest.files.some(f=>f.path===needed))throw new Error(`备份缺少 ${needed}`);
  fs.mkdirSync(target,{recursive:true});for(const item of manifest.files){const file=path.resolve(target,item.path);if(!file.startsWith(target+path.sep))throw new Error('清单路径不安全');fs.mkdirSync(path.dirname(file),{recursive:true});fs.copyFileSync(path.resolve(root,item.path),file);}for(const folder of ['assets','uploads','images'])fs.mkdirSync(path.join(target,folder),{recursive:true});return target;
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(fileURLToPath(import.meta.url))){try{if(!process.argv[2]||!process.argv[3])throw new Error('用法：npm run restore -- 备份目录 新数据目录');console.log(`恢复完成：${restoreBackup(process.argv[2],process.argv[3])}。停服后将 DATA_DIR 指向新目录再启动。`);}catch(e){console.error(e.message);process.exitCode=1;}}
