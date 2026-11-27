import yauzl from 'yauzl';
import JSON5 from 'json5';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensure } from './security.mjs';

// Read only bounded metadata; never extract a user archive into the filesystem.
export function inspectHap(filename) {
  return new Promise((resolve,reject)=>{
    yauzl.open(filename,{lazyEntries:true,validateEntrySizes:true},(error,zip)=>{
      if(error)return reject(new Error('HAP 不是有效 ZIP 容器'));
      const documents={};const paths=new Set(); let count=0,total=0,settled=false;
      const fail=e=>{if(!settled){settled=true;zip.close();reject(e);}};
      zip.on('error',fail);
      zip.on('entry',entry=>{
        try {
          ensure(++count<=20000,422,'包内文件过多');
          ensure(!paths.has(entry.fileName),422,'包内包含重复文件路径');paths.add(entry.fileName);
          ensure(!entry.fileName.includes('\\')&&!entry.fileName.split('/').includes('..')&&!entry.fileName.startsWith('/')&&!/^[a-z]:/i.test(entry.fileName),422,'包内包含不安全路径');
          ensure(!(entry.generalPurposeBitFlag&1),422,'不支持加密 HAP');
          total+=entry.uncompressedSize;
          ensure(total<=4*1024**3&&entry.uncompressedSize<=1024**3,422,'解压尺寸超限');
          ensure(entry.uncompressedSize<1024**2||entry.uncompressedSize/Math.max(entry.compressedSize,1)<300,422,'异常压缩比');
          ensure(!/\.(hap|hsp)$/i.test(entry.fileName),422,'当前只支持独立 HAP；多包项目需补充安装方案后接入');
          const base=path.posix.basename(entry.fileName);
          if(!['module.json','config.json','app.json'].includes(base))return zip.readEntry();
          ensure(entry.fileName===base&&!Object.hasOwn(documents,base),422,'元数据文件路径异常或重复');
          ensure(entry.uncompressedSize<=1024**2,422,'元数据超限');
          zip.openReadStream(entry,(streamError,stream)=>{
            if(streamError)return fail(streamError);
            const chunks=[];stream.on('data',c=>chunks.push(c));stream.on('error',fail);
            stream.on('end',()=>{try{documents[base]=JSON5.parse(Buffer.concat(chunks).toString('utf8'));zip.readEntry();}catch{fail(new Error('HAP 元数据格式无效'));}});
          });
        }catch(e){fail(e);}
      });
      zip.on('end',()=>{
        if(settled)return;
        try{
          const doc=documents['module.json']||documents['config.json'];
          ensure(doc,422,'未发现 module.json / config.json，无法验证包身份');
          const app=doc.app||documents['app.json']?.app||{};const module=doc.module||{};
          ensure(app.bundleName&&Number.isSafeInteger(Number(app.versionCode))&&app.versionName,422,'包缺少 bundleName 或版本信息');
          ensure(!module.type||module.type==='entry',422,'请上传可独立安装的 entry 模块');
          ensure(!module.dependencies?.length,422,'检测到多模块依赖，当前不能作为独立安装包发布');
          const metadata={bundle_name:app.bundleName,version_code:Number(app.versionCode),version_name:String(app.versionName),module:module.name||'',module_type:module.type||'legacy',device_types:module.deviceTypes||[],min_api:app.minAPIVersion||app.minCompatibleVersion||doc.app?.minApiVersion||null,target_api:app.targetAPIVersion||app.targetApiVersion||null,permissions:(module.requestPermissions||module.reqPermissions||[]).map(p=>typeof p==='string'?p:p.name),files:count,uncompressed_bytes:total};
          metadata.architectures=[...new Set([...paths].map(p=>/^libs\/(arm64-v8a|armeabi-v7a|x86_64|x86)\//.exec(p)?.[1]).filter(Boolean))];
          settled=true;resolve(metadata);
        }catch(e){fail(e);}
      });
      zip.readEntry();
    });
  });
}

function runTool(command,args,timeout=120000) {
  return new Promise(resolve=>{
    const child=spawn(command,args,{shell:false,windowsHide:true});let output='';let done=false;
    const finish=value=>{if(!done){done=true;clearTimeout(timer);resolve(value);}};
    const timer=setTimeout(()=>{child.kill();finish({ok:false,output:'校验工具超时'});},timeout);
    for(const stream of [child.stdout,child.stderr])stream?.on('data',c=>{output=(output+c.toString()).slice(-8000);});
    child.on('error',()=>finish({ok:false,output:'校验工具无法启动'}));
    child.on('exit',code=>finish({ok:code===0,output}));
  });
}
export async function checkTools(file,config) {
  let signature='unavailable',scan='unavailable';const evidence={};
  if(config.signingTool){
    const directory=path.dirname(file); const result=await runTool(config.javaBin,['-jar',config.signingTool,'verify-app','-inFile',file,'-outCertchainFile',path.join(directory,'certificate.pem'),'-outProfileFile',path.join(directory,'profile.p7b')]);
    signature=result.ok&&fs.existsSync(path.join(directory,'certificate.pem'))?'passed':'failed';evidence.signature=result.output;
  }
  if(config.scanner){const result=await runTool(config.scanner,['--no-summary',file]);scan=result.ok?'passed':'failed';evidence.scan=result.output;}
  return {signature,scan,evidence};
}
