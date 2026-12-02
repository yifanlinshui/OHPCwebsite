import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import { id,hash,ensure,json,HttpError } from './security.mjs';
import { dataPath } from './config.mjs';
import { transaction } from './db.mjs';
import { quota,audit } from './domain.mjs';
import { inspectHap,checkTools } from './hap.mjs';

export function fileRoutes(app,{db,config,auth,ownedVersion,visibleApp,rateLimit}) {
  const locks=new Set();
  const mediaRate=rateLimit?rateLimit(30,900000,'图片上传过于频繁，请稍后再试',req=>req.user?.id||req.ip):(_req,_res,next)=>next();
  const uploadFor=(req)=>{const u=db.prepare('SELECT * FROM uploads WHERE id=?').get(req.params.id);ensure(u&&u.user_id===req.user.id,404,'上传任务不存在');return u;};
  app.post('/api/media',auth,mediaRate,express.raw({type:()=>true,limit:'8mb'}),async(req,res)=>{
    const buf=req.body;ensure(Buffer.isBuffer(buf)&&buf.length>0,422,'图片为空');
    let ext='';if(buf.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))ext='png';else if(buf[0]===255&&buf[1]===216&&buf[2]===255)ext='jpg';else if(buf.subarray(0,4).toString()==='RIFF'&&buf.subarray(8,12).toString()==='WEBP')ext='webp';
    ensure(ext,422,'只支持 PNG / JPEG / WebP 图片');
    const q=quota(db,config,req.user.id);ensure(q.used+q.reserved+buf.length<=q.limit,413,'图片上传超过个人存储额度');
    const key=`${id()}.${ext}`;
    await fs.promises.writeFile(dataPath(config,`images/${key}`),buf,{flag:'wx'});db.prepare('INSERT INTO media(key,owner_id,created_at,size) VALUES(?,?,?,?)').run(key,req.user.id,config.timestamp(),buf.length);res.status(201).json({key,url:`/media/${key}`});
  });
  app.post('/api/uploads',auth,(req,res)=>{
    const input=z.object({version_id:z.string(),filename:z.string().regex(/^[^/\\\x00-\x1f]{1,180}\.hap$/i),size:z.number().int().positive()}).parse(req.body);
    const v=ownedVersion(input.version_id,req.user);ensure(['draft','rejected'].includes(v.status),409,'此版本不可再上传');
    ensure(!db.prepare('SELECT 1 FROM assets WHERE version_id=?').get(v.id),409,'每个版本的文件不可覆盖，请创建新版本');
    const existing=db.prepare("SELECT * FROM uploads WHERE version_id=? AND status IN ('receiving','checking','complete')").get(v.id);if(existing)return res.json(existing);
    const q=quota(db,config,req.user.id);ensure(input.size<=q.max_upload&&q.used+q.reserved+input.size<=q.limit,413,'上传超过单文件或个人额度');
    const uploadId=id();const chunks=Math.ceil(input.size/config.chunkBytes);const now=config.timestamp();
    db.prepare('INSERT INTO uploads VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(uploadId,req.user.id,v.id,input.filename,input.size,config.chunkBytes,chunks,'receiving','',null,now,now);
    fs.mkdirSync(dataPath(config,`uploads/${uploadId}`));audit(db,config,req.user,'upload.begin',uploadId,{size:input.size});res.status(201).json(db.prepare('SELECT * FROM uploads WHERE id=?').get(uploadId));
  });
  app.get('/api/uploads/:id',auth,(req,res)=>{const u=uploadFor(req);res.json({...u,chunks:db.prepare('SELECT chunk_index,sha256 FROM upload_chunks WHERE upload_id=? ORDER BY chunk_index').all(u.id)});});
  app.put('/api/uploads/:id/chunks/:index',auth,express.raw({type:()=>true,limit:'16mb'}),async(req,res)=>{
    const u=uploadFor(req);const v=ownedVersion(u.version_id,req.user);ensure(['draft','rejected'].includes(v.status)&&u.status==='receiving',409,'上传任务已锁定');
    const index=Number(req.params.index);ensure(Number.isInteger(index)&&index>=0&&index<u.chunk_count,422,'分片编号无效');
    const expected=index===u.chunk_count-1?u.size-index*u.chunk_size:u.chunk_size;
    ensure(Buffer.isBuffer(req.body)&&req.body.length===expected,422,'分片大小不正确');const digest=hash(req.body);
    ensure(!req.headers['x-chunk-sha256']||req.headers['x-chunk-sha256']===digest,422,'分片哈希不一致');
    const old=db.prepare('SELECT * FROM upload_chunks WHERE upload_id=? AND chunk_index=?').get(u.id,index);
    if(old){ensure(old.sha256===digest,409,'已接收分片内容不能替换');return res.json({index,sha256:digest});}
    await fs.promises.writeFile(dataPath(config,`uploads/${u.id}/${index}.part`),req.body,{flag:'wx'});
    db.prepare('INSERT INTO upload_chunks VALUES(?,?,?,?)').run(u.id,index,expected,digest);db.prepare('UPDATE uploads SET updated_at=? WHERE id=?').run(config.timestamp(),u.id);res.json({index,sha256:digest});
  });
  app.post('/api/uploads/:id/complete',auth,async(req,res)=>{
    const u=uploadFor(req);if(u.status==='complete')return res.json(u);
    ensure(!locks.has(u.id),409,'正在校验此包');ensure(u.status==='receiving',409,'上传任务不可完成');
    const v=ownedVersion(u.version_id,req.user);ensure(['draft','rejected'].includes(v.status),409,'版本已经锁定');
    const chunks=db.prepare('SELECT * FROM upload_chunks WHERE upload_id=? ORDER BY chunk_index').all(u.id);ensure(chunks.length===u.chunk_count,409,'还有分片未上传');
    locks.add(u.id);db.prepare("UPDATE uploads SET status='checking' WHERE id=?").run(u.id);
    const assetId=id();const directory=dataPath(config,`assets/${assetId}`);await fs.promises.mkdir(directory);const file=path.join(directory,'package.hap');
    const uploadDir=dataPath(config,`uploads/${u.id}`);
    try{
      const out=await fs.promises.open(file,'wx');const digest=crypto.createHash('sha256');let total=0;
      try{
        for(const c of chunks){
          const partPath=dataPath(config,`uploads/${u.id}/${c.chunk_index}.part`);
          const partDigest=crypto.createHash('sha256');
          for await(const piece of fs.createReadStream(partPath)){
            partDigest.update(piece);digest.update(piece);total+=piece.length;
            await out.write(piece);
          }
          ensure(partDigest.digest('hex')===c.sha256,422,'分片文件损坏，请重新上传');
        }
      }finally{await out.close();}
      ensure(total===u.size,422,'文件总大小不匹配');const sha=digest.digest('hex');const metadata=await inspectHap(file);
      const a=db.prepare('SELECT * FROM apps WHERE id=?').get(v.app_id);
      ensure(metadata.bundle_name===a.bundle_name&&metadata.version_code===v.version_code&&metadata.version_name===v.version_name,422,'包名 / 版本与填写的资料不一致');
      const aliases={pc:['2in1','pc'],watch:['wearable','watch'],openharmony:['default']};
      ensure((aliases[v.device]||[v.device]).some(d=>metadata.device_types.includes(d)),422,`包内未声明 ${v.device} 设备支持（PC 使用 2in1）`);
      const tools=await checkTools(file,config);
      transaction(db,()=>{
        db.prepare('INSERT INTO assets VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(assetId,v.id,req.user.id,`assets/${assetId}/package.hap`,u.filename,u.size,sha,JSON.stringify({...metadata,tools:tools.evidence}),'passed',tools.signature,tools.scan,'quarantine','',config.timestamp());
        db.prepare("UPDATE uploads SET status='complete',asset_id=?,updated_at=? WHERE id=?").run(assetId,config.timestamp(),u.id);
      });
      await fs.promises.rm(uploadDir,{recursive:true,force:true});
      audit(db,config,req.user,'upload.complete',assetId,{sha256:sha});res.json(db.prepare('SELECT * FROM uploads WHERE id=?').get(u.id));
    }catch(error){
      db.prepare("UPDATE uploads SET status='failed',error=?,updated_at=? WHERE id=?").run(error.message,config.timestamp(),u.id);
      await fs.promises.rm(directory,{recursive:true,force:true});
      await fs.promises.rm(uploadDir,{recursive:true,force:true});
      throw new HttpError(422,error.message);
    }finally{locks.delete(u.id);}
  });
  app.delete('/api/uploads/:id',auth,(req,res)=>{
    const u=uploadFor(req);ensure(u.status!=='checking'&&!locks.has(u.id),409,'校验中不能取消');ensure(u.status!=='complete',409,'已完成文件不能覆盖');
    fs.rmSync(dataPath(config,`uploads/${u.id}`),{recursive:true,force:true});
    db.prepare("UPDATE uploads SET status='cancelled' WHERE id=?").run(u.id);res.json({ok:true});
  });
  const downloadTokenRate=rateLimit?rateLimit(60,60000,'下载请求过于频繁，请稍后再试'):(_req,_res,next)=>next();
  const downloadFileRate=rateLimit?rateLimit(120,60000,'下载请求过于频繁，请稍后再试'):(_req,_res,next)=>next();
  app.post('/api/assets/:id/download',downloadTokenRate,(req,res)=>{
    const asset=db.prepare("SELECT s.*,v.app_id,v.status AS version_status FROM assets s JOIN versions v ON v.id=s.version_id WHERE s.id=?").get(req.params.id);
    ensure(asset&&asset.status==='published'&&asset.version_status==='published',404,'文件暂不可下载');visibleApp(asset.app_id,req.user,true);
    const token=crypto.randomBytes(32).toString('hex');const taskId=id();const expires=new Date(config.now().getTime()+600000).toISOString();
    db.prepare('INSERT INTO download_tasks VALUES(?,?,?,?,?,?)').run(taskId,hash(token),asset.id,req.actor,expires,config.timestamp());res.json({task_id:taskId,url:`/api/downloads/${token}`,expires_at:expires,sha256:asset.sha256});
  });
  app.all('/api/downloads/:token',downloadFileRate,async(req,res)=>{
    ensure(['GET','HEAD'].includes(req.method),405,'只支持 GET / HEAD');
    const task=db.prepare('SELECT * FROM download_tasks WHERE token_hash=?').get(hash(req.params.token));ensure(task&&task.expires_at>config.timestamp()&&task.actor===req.actor,403,'下载链接已过期或不属于当前访问者');
    const asset=db.prepare('SELECT s.*,v.app_id,v.device,v.status AS version_status FROM assets s JOIN versions v ON v.id=s.version_id WHERE s.id=?').get(task.asset_id);
    ensure(asset&&asset.status==='published'&&asset.version_status==='published',404,'文件已暂停分发');visibleApp(asset.app_id,req.user,true);
    const file=dataPath(config,asset.file_rel);ensure(fs.existsSync(file),404,'文件暂不可用');let start=0,end=asset.size-1,status=200;
    const log=(code,bytes,effective)=>{const key=id();db.prepare('INSERT INTO download_requests VALUES(?,?,?,?,?,?,?)').run(key,task.id,req.method,code,bytes,effective?1:0,config.timestamp());return key;};
    if(req.headers.range){
      const range=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);const invalid=()=>{res.set('Content-Range',`bytes */${asset.size}`);log(416,0,false);res.status(416).end();};
      if(!range||(!range[1]&&!range[2]))return invalid();
      if(!range[1]){const suffix=Number(range[2]);if(!Number.isSafeInteger(suffix)||suffix<=0)return invalid();start=Math.max(0,asset.size-suffix);}else{start=Number(range[1]);end=range[2]?Math.min(Number(range[2]),end):end;}
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=asset.size||start>end)return invalid();status=206;res.set('Content-Range',`bytes ${start}-${end}/${asset.size}`);
    }
    res.status(status).set({'Content-Type':'application/octet-stream','Content-Length':String(end-start+1),'Accept-Ranges':'bytes','Cache-Control':'private, no-store','Content-Disposition':`attachment; filename="application.hap"; filename*=UTF-8''${encodeURIComponent(asset.filename)}`,'X-Content-SHA256':asset.sha256});
    if(req.method==='HEAD'){log(status,0,false);return res.end();}
    let bytes=0,effective=false;const requestId=id();const logId=log(status,0,false);
    try{
      // Backpressure-aware writes; a callback confirms data was handed to the socket.
      for await(const chunk of fs.createReadStream(file,{start,end})){
        await new Promise((resolve,reject)=>{
          const onClose=()=>reject(new Error('连接中断'));res.once('close',onClose);
          res.write(chunk,error=>{res.off('close',onClose);error?reject(error):resolve();});
        });bytes+=chunk.length;
        if(!effective){
          transaction(db,()=>{
            const since=new Date(config.now().getTime()-86400000).toISOString();
            const old=db.prepare("SELECT 1 FROM events WHERE asset_id=? AND actor=? AND kind='download' AND created_at>=?").get(asset.id,task.actor,since);
            if(!old){const result=db.prepare('INSERT OR IGNORE INTO events VALUES(?,?,?,?,?,?,?)').run(requestId,asset.app_id,asset.id,task.actor,'download',task.id,config.timestamp());effective=Number(result.changes)>0;}
          });
        }
      }res.end();
    }catch{if(!res.destroyed)res.destroy();}
    finally{db.prepare('UPDATE download_requests SET bytes=?,is_effective=? WHERE id=?').run(bytes,effective?1:0,logId);}
  });
  app.get('/media/:key',(req,res)=>{
    ensure(/^[a-f0-9-]+\.(png|jpg|webp)$/.test(req.params.key),404,'图片不存在');
    const owned=db.prepare('SELECT owner_id FROM media WHERE key=?').get(req.params.key);ensure(owned,404,'图片不存在');
    const published=db.prepare("SELECT 1 FROM apps WHERE status='published' AND (icon_key=? OR screenshots LIKE ?)").get(req.params.key,`%${req.params.key}%`);
    ensure(published||req.user?.id===owned.owner_id||['admin','reviewer'].includes(req.user?.role),404,'图片尚未公开');res.sendFile(dataPath(config,`images/${req.params.key}`));
  });
}
