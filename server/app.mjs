import { sceneGuides } from './portal-content.mjs';
import { communityRoutes } from './community.mjs';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { z,ZodError } from 'zod';
import { id,hash,ensure,json,HttpError,passwordHash,passwordMatches,parseCookies,cookie,visitor,publicUser,appSchema,versionSchema,safeUrl,STORE_IMAGE } from './security.mjs';
import { transaction } from './db.mjs';
import { serializeApp,updateAppDetails,bundleConflict,stats,rankings,seedContent,audit,notify,grant,settleRewards,balance,quota,claimBenefit } from './domain.mjs';
import { fileRoutes } from './files.mjs';
import { syncStore } from './store.mjs';
import { fetchStorePreview } from './appgallery.mjs';
import { autoReviewApp } from './autoreview.mjs';
import { adminRoutes } from './moderation.mjs';

export function createApp(db,config) {
  const app=express();seedContent(db,config);if(config.trustProxy)app.set('trust proxy',1);
  app.disable('x-powered-by');
  app.use((req,res,next)=>{
    res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://appimg-drcn.dbankcdn.com; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"});
    if(config.production)res.set('Strict-Transport-Security','max-age=31536000');
    const cookies=parseCookies(req);req.user=null;req.session=null;
    if(cookies.ohpc_session){const session=db.prepare('SELECT * FROM sessions WHERE token_hash=? AND expires_at>?').get(hash(cookies.ohpc_session),config.timestamp());if(session){req.session=session;req.user=db.prepare('SELECT * FROM users WHERE id=?').get(session.user_id);}}
    visitor(req,res,config);if(req.path.startsWith('/api/'))res.set('Cache-Control','no-store');
    if(!['GET','HEAD','OPTIONS'].includes(req.method)){
      const origin=req.headers.origin;const allowed=[config.publicOrigin,config.clientOrigin];
      if(!config.production){for(const entry of [...allowed]){const u=new URL(entry);if(['localhost','127.0.0.1'].includes(u.hostname)){u.hostname=u.hostname==='localhost'?'127.0.0.1':'localhost';allowed.push(u.origin);}}if(req.headers.host)for(const proto of ['http:','https:'])allowed.push(`${proto}//${req.headers.host}`);}
      // 发布沙箱的反代会改写 Host，因此按浏览器实际发出的 Origin 识别官方发布域名；仅非生产模式生效。
      const fromWorkBuddy=()=>{try{const u=new URL(origin);return u.protocol==='https:'&&(u.hostname==='workbuddy.host'||u.hostname.endsWith('.workbuddy.host'));}catch{return false;}};
      if(origin&&!allowed.includes(origin)&&!(!config.production&&fromWorkBuddy()))return next(new HttpError(403,'请求来源不允许'));
      if(config.production&&!origin)return next(new HttpError(403,'写入请求必须包含来源'));
      if(req.session&&!['/api/auth/login','/api/auth/register'].includes(req.path)&&req.headers['x-csrf-token']!==req.session.csrf)return next(new HttpError(403,'会话校验失败，请刷新页面重试'));
    }next();
  });
  app.use(express.json({limit:'128kb',type:'application/json'}));
  const auth=(req,res,next)=>{if(!req.user)return next(new HttpError(401,'请先登录'));next();};
  const privileged=(req,res,next)=>{if(!['admin','reviewer','editor'].includes(req.user?.role))return next(new HttpError(403,'需要管理权限'));next();};
  const visibleApp=(key,user,publicOnly=false)=>{
    const a=db.prepare('SELECT * FROM apps WHERE id=? OR slug=?').get(key,key);
    ensure(a&&(a.status==='published'||(!publicOnly&&(a.owner_id===user?.id||['admin','reviewer','editor'].includes(user?.role)))),404,'应用不存在或尚未发布');return a;
  };
  const ownApp=(key,user)=>{const a=db.prepare('SELECT * FROM apps WHERE id=?').get(key);ensure(a&&a.owner_id===user.id,404,'作品不存在');return a;};
  const ownedVersion=(key,user)=>{const v=db.prepare('SELECT * FROM versions WHERE id=?').get(key);ensure(v,404,'版本不存在');ownApp(v.app_id,user);return v;};
  const appInput=(req)=>{
    const input=appSchema.parse(req.body);ensure(db.prepare('SELECT 1 FROM categories WHERE id=?').get(input.category_id),422,'分类不存在');
    for(const key of [input.icon_key,...input.screenshots].filter(v=>v&&!STORE_IMAGE.test(v)))ensure(db.prepare('SELECT 1 FROM media WHERE key=? AND owner_id=?').get(key,req.user.id),422,'请使用自己上传的图片');return input;
  };
  const rateLimit=(max,windowMs,message='请求过于频繁，请稍后再试',keyFn=req=>req.ip)=>{
    const hits=new Map();
    return (req,res,next)=>{
      const key=keyFn(req);const now=config.now().getTime();const old=hits.get(key)||{time:now,count:0};
      if(now-old.time>windowMs){old.time=now;old.count=0;}
      old.count++;hits.set(key,old);
      if(hits.size>10000)for(const [k,v]of hits)if(now-v.time>windowMs)hits.delete(k);
      if(old.count>max)return next(new HttpError(429,message));
      next();
    };
  };
  const context={db,config,auth,privileged,visibleApp,ownApp,ownedVersion,rateLimit};
  const previewRate=new Map();
  const authRate=rateLimit(25,900000,'尝试次数过多，请稍后重试');
  const readRate=rateLimit(180,60000,'请求过于频繁，请稍后再试');
  const signIn=(user,res)=>{const token=crypto.randomBytes(32).toString('hex');const csrf=crypto.randomBytes(24).toString('hex');db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(hash(token),user.id,csrf,new Date(config.now().getTime()+7*86400000).toISOString());cookie(res,'ohpc_session',token,config);res.json({user:publicUser(user),csrf});};
  app.get('/api/health',(req,res)=>res.json({ok:true,version:'0.1.0'}));
  app.get('/api/auth/me',(req,res)=>res.json({user:publicUser(req.user),csrf:req.session?.csrf||null}));
  app.post('/api/auth/register',authRate,async(req,res)=>{
    const input=z.object({email:z.email().max(200),name:z.string().trim().min(2).max(40),password:z.string().min(10).max(128)}).parse(req.body);input.email=input.email.toLowerCase();
    ensure(!db.prepare('SELECT 1 FROM users WHERE email=?').get(input.email),409,'此邮箱已注册');const digest=await passwordHash(input.password);ensure(!db.prepare('SELECT 1 FROM users WHERE email=?').get(input.email),409,'此邮箱已注册');
    const key=id();db.prepare('INSERT INTO users(id,email,name,password_hash,created_at) VALUES(?,?,?,?,?)').run(key,input.email,input.name,digest,config.timestamp());audit(db,config,{id:key},'user.register',key);signIn(db.prepare('SELECT * FROM users WHERE id=?').get(key),res);
  });
  app.post('/api/auth/login',authRate,async(req,res)=>{
    const input=z.object({email:z.email().max(200),password:z.string().max(128)}).parse(req.body);const user=db.prepare('SELECT * FROM users WHERE email=?').get(input.email.toLowerCase());
    // Do the same expensive operation for unknown accounts.
    const encoded=user?.password_hash||`00000000000000000000000000000000:${'0'.repeat(128)}`;
    ensure(await passwordMatches(input.password,encoded)&&user,401,'邮箱或密码不正确');signIn(user,res);
  });
  app.post('/api/auth/logout',auth,(req,res)=>{db.prepare('DELETE FROM sessions WHERE token_hash=?').run(req.session.token_hash);cookie(res,'ohpc_session','',config,0);res.json({ok:true});});
  app.patch('/api/profile',auth,(req,res)=>{const p=z.object({name:z.string().trim().min(2).max(40),bio:z.string().max(500),school:z.string().max(100),is_student:z.boolean()}).parse(req.body);db.prepare('UPDATE users SET name=?,bio=?,school=?,is_student=? WHERE id=?').run(p.name,p.bio,p.school,p.is_student?1:0,req.user.id);res.json(publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id)));});
  app.get('/api/bootstrap',(req,res)=>res.json({categories:db.prepare('SELECT * FROM categories ORDER BY position').all(),collections:db.prepare('SELECT * FROM collections ORDER BY updated_at DESC').all().map(c=>({...c,app_ids:json(c.app_ids)})),guides:db.prepare("SELECT id,slug,title,summary,read_minutes,type FROM content WHERE status='published' ORDER BY created_at DESC").all(),stats:{apps:db.prepare("SELECT COUNT(*) AS n FROM apps WHERE status='published'").get().n,pc_apps:db.prepare("SELECT devices FROM apps WHERE status='published'").all().filter(a=>json(a.devices).includes('pc')).length,downloads:db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind='download'").get().n,developers:db.prepare("SELECT COUNT(DISTINCT owner_id) AS n FROM apps WHERE status='published'").get().n},limits:{max_upload:config.maxUpload,chunk_bytes:config.chunkBytes},mode:config.production?'production':'local'}));
  app.get('/api/apps',readRate,(req,res)=>{
    const q=z.object({q:z.string().max(120).default(''),category:z.string().max(40).default(''),device:z.enum(['pc','phone','tablet','watch','tv','openharmony','all']).default('all'),student:z.enum(['1','0']).optional(),featured:z.enum(['1']).optional(),pricing:z.enum(['free','paid','trial','subscription']).optional(),api_level:z.coerce.number().int().min(1).max(100).optional(),architecture:z.enum(['arm64-v8a','armeabi-v7a','x86_64','x86']).optional(),install:z.enum(['developer','store','other']).optional(),verified:z.enum(['1']).optional(),has_package:z.enum(['1']).optional(),sort:z.enum(['updated','downloads','favorites','new']).default('updated'),page:z.coerce.number().int().min(1).max(10000).default(1)}).parse(req.query);
    const where=["a.status='published'"];const params=[];
    if(q.featured){where.push('a.featured=1');}
    if(q.category){where.push('a.category_id=?');params.push(q.category);}
    if(q.pricing){where.push('a.pricing=?');params.push(q.pricing);}
    if(q.student!==undefined){where.push('a.is_student=?');params.push(q.student==='1'?1:0);}
    if(q.device!=='all'){where.push('EXISTS(SELECT 1 FROM json_each(a.devices) WHERE value=?)');params.push(q.device);}
    if(q.q){where.push("instr(lower(a.name||' '||a.summary||' '||a.bundle_name||' '||COALESCE(u.name,'')),lower(?))>0");params.push(q.q);}
    let rows=db.prepare(`SELECT a.*,u.name AS owner_name FROM apps a LEFT JOIN users u ON u.id=a.owner_id WHERE ${where.join(' AND ')} ORDER BY a.updated_at DESC`).all(...params);
    if(q.has_package||q.api_level||q.architecture||q.install||q.verified){
      rows=rows.filter(a=>{
        if(q.has_package||q.api_level||q.architecture||q.install){
          const assets=db.prepare("SELECT s.id,s.metadata,v.install_method FROM assets s JOIN versions v ON v.id=s.version_id WHERE v.app_id=? AND v.status='published' AND s.status='published'").all(a.id);
          if(q.has_package&&!assets.length)return false;
          if((q.api_level||q.architecture||q.install)&&!assets.some(s=>{const m=json(s.metadata,{});return (!q.api_level||(Number.isInteger(m.min_api)&&m.min_api<=q.api_level))&&(!q.architecture||m.architectures?.includes(q.architecture))&&(!q.install||s.install_method===q.install);}))return false;
        }
        if(q.verified&&!db.prepare(`SELECT t.checks FROM tests t JOIN assets s ON s.id=t.asset_id JOIN versions v ON v.id=s.version_id WHERE t.app_id=? AND t.status='approved' AND s.status='published' AND v.status='published' ${q.device!=='all'?'AND v.device=?':''}`).all(...(q.device==='all'?[a.id]:[a.id,q.device])).some(t=>Object.values(json(t.checks,{})).every(Boolean)))return false;
        return true;
      });
    }
    if(q.sort==='downloads'){
      const dlCount=q.device==='pc'?db.prepare("SELECT e.app_id,COUNT(*) AS n FROM events e JOIN assets s ON s.id=e.asset_id JOIN versions v ON v.id=s.version_id WHERE e.kind='download' AND v.device='pc' GROUP BY e.app_id").all():db.prepare("SELECT app_id,COUNT(*) AS n FROM events WHERE kind='download' GROUP BY app_id").all();
      const dlMap=new Map(dlCount.map(r=>[r.app_id,r.n]));
      rows.sort((a,b)=>(dlMap.get(b.id)||0)-(dlMap.get(a.id)||0));
    }else if(q.sort==='favorites'){
      const favMap=new Map(db.prepare('SELECT app_id,COUNT(*) AS n FROM favorites GROUP BY app_id').all().map(r=>[r.app_id,r.n]));
      rows.sort((a,b)=>(favMap.get(b.id)||0)-(favMap.get(a.id)||0));
    }else if(q.sort==='new'){
      rows.sort((a,b)=>(b.published_at||'').localeCompare(a.published_at||''));
    }
    const items=rows.slice((q.page-1)*18,q.page*18).map(a=>{const item=serializeApp(db,a,req.user);if(q.device==='pc')item.stats.downloads=stats(db,a.id,'pc').downloads;return item;});
    res.json({total:rows.length,page:q.page,items});
  });
  app.get('/api/apps/:key',(req,res)=>{
    const a=visibleApp(req.params.key,req.user);const own=a.owner_id===req.user?.id||['admin','reviewer'].includes(req.user?.role);
    const versions=db.prepare(`SELECT * FROM versions WHERE app_id=? ${own?'':"AND status='published'"} ORDER BY version_code DESC`).all(a.id).map(v=>({...v,assets:db.prepare(`SELECT id,filename,size,sha256,metadata,check_status,signature_status,scan_status,status,review_evidence FROM assets WHERE version_id=? ${own?'':"AND status IN ('published','paused')"}`).all(v.id).map(s=>({...s,metadata:json(s.metadata,{})}))}));
    const feedback=db.prepare('SELECT f.*,u.name AS author FROM feedback f JOIN users u ON u.id=f.user_id WHERE app_id=? ORDER BY created_at DESC LIMIT 100').all(a.id);
    const tests=db.prepare(`SELECT t.*,u.name AS author,s.sha256,v.version_name,v.device AS tested_device,a.owner_id FROM tests t JOIN users u ON u.id=t.tester_id JOIN assets s ON s.id=t.asset_id JOIN versions v ON v.id=s.version_id JOIN apps a ON a.id=t.app_id WHERE t.app_id=? ${own?'':"AND t.status='approved'"} ORDER BY t.created_at DESC`).all(a.id).map(t=>({...t,checks:json(t.checks,{})}));
    res.json({...serializeApp(db,a,req.user),versions,feedback,tests,metadata_pending:own?!!db.prepare("SELECT 1 FROM app_changes WHERE app_id=? AND status='pending'").get(a.id):false});
  });
  app.post('/api/apps/store-preview',auth,async(req,res)=>{
    const url=z.string().trim().min(1).max(1000).parse(req.body?.url);const now=config.now().getTime();
    ensure(now-(previewRate.get(req.user.id)||0)>=30000,429,'商店链接解析过于频繁，请 30 秒后再试');
    previewRate.set(req.user.id,now);if(previewRate.size>5000)for(const [k,t]of previewRate)if(now-t>30000)previewRate.delete(k);
    try{res.json(await fetchStorePreview(url,{fetcher:config.appgalleryFetcher||globalThis.fetch,now:config.now}));}
    catch(error){if(error instanceof HttpError&&error.status===422)previewRate.delete(req.user.id);throw error;}
  });
  app.post('/api/apps',auth,(req,res)=>{
    const p=appInput(req);ensure(!bundleConflict(db,p),409,'同包名及设备项目已存在，请联系管理员认领');
    const key=id();const now=config.timestamp();db.prepare(`INSERT INTO apps(id,slug,owner_id,name,bundle_name,summary,description,category_id,devices,app_type,pricing,license,source_url,store_url,is_student,school,icon_color,icon_key,screenshots,features,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(key,`app-${key.slice(0,8)}`,req.user.id,p.name,p.bundle_name,p.summary,p.description,p.category_id,JSON.stringify(p.devices),p.app_type,p.pricing,p.license,p.source_url,p.store_url,p.is_student?1:0,p.school,p.icon_color,p.icon_key,JSON.stringify(p.screenshots),JSON.stringify(p.features),now,now);audit(db,config,req.user,'app.create',key);res.status(201).json(serializeApp(db,ownApp(key,req.user),req.user));
  });
  app.patch('/api/apps/:id',auth,(req,res)=>{
    const a=ownApp(req.params.id,req.user);ensure(['draft','rejected','published','paused'].includes(a.status),409,'资料审核期间不能修改');const p=appInput(req);
    ensure(!db.prepare('SELECT 1 FROM versions WHERE app_id=?').get(a.id)||p.bundle_name===a.bundle_name,409,'创建版本后不可修改包名');
    ensure(!bundleConflict(db,p,a.id),409,'相同包名及设备的作品已经存在');
    if(['published','paused'].includes(a.status)){ensure(!db.prepare("SELECT 1 FROM app_changes WHERE app_id=? AND status='pending'").get(a.id),409,'已有资料修改等待审核');const key=id();db.prepare('INSERT INTO app_changes VALUES(?,?,?,?,?,?,?,?)').run(key,a.id,req.user.id,JSON.stringify(p),'pending','',config.timestamp(),null);audit(db,config,req.user,'metadata.submit',key);return res.json({...serializeApp(db,a,req.user),metadata_pending:true});}
    updateAppDetails(db,config,a.id,p);audit(db,config,req.user,'app.update',a.id);res.json(serializeApp(db,ownApp(a.id,req.user),req.user));
  });
  app.post('/api/apps/:id/versions',auth,(req,res)=>{
    const a=ownApp(req.params.id,req.user);const p=versionSchema.parse(req.body);ensure(json(a.devices).includes(p.device),422,'设备必须包含在应用支持范围内');
    if(p.device==='pc')ensure(p.pc_notes.trim().length>=20,422,'PC 版本需填写至少 20 字的键鼠、窗口与适配说明');
    const previous=db.prepare('SELECT MAX(version_code) AS n FROM versions WHERE app_id=? AND device=? AND channel=?').get(a.id,p.device,p.channel);ensure(!previous.n||p.version_code>previous.n,409,'版本号必须递增');
    const key=id();db.prepare('INSERT INTO versions(id,app_id,version_name,version_code,channel,device,changelog,install_guide,pc_notes,status,review_note,created_at,published_at,install_method) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(key,a.id,p.version_name,p.version_code,p.channel,p.device,p.changelog,p.install_guide,p.pc_notes,'draft','',config.timestamp(),null,p.install_method);res.status(201).json(db.prepare('SELECT * FROM versions WHERE id=?').get(key));
  });
  app.post('/api/apps/:id/submit',auth,async(req,res)=>{
    const a=ownApp(req.params.id,req.user);ensure(['draft','rejected','published'].includes(a.status),409,'当前状态不能提交');
    const drafts=db.prepare("SELECT * FROM versions WHERE app_id=? AND status IN ('draft','rejected')").all(a.id);
    ensure(drafts.length||a.store_url||a.source_url,422,'请上传版本，或填写正式商店 / 开源项目链接');
    for(const v of drafts)ensure(db.prepare("SELECT 1 FROM assets WHERE version_id=? AND check_status='passed'").get(v.id),422,'每个待发布版本必须完成包校验');
    transaction(db,()=>{if(a.status!=='published')db.prepare("UPDATE apps SET status='pending',updated_at=?,review_note='' WHERE id=?").run(config.timestamp(),a.id);for(const v of drafts)db.prepare("UPDATE versions SET status='pending',review_note='' WHERE id=?").run(v.id);audit(db,config,req.user,'app.submit',a.id);});
    // 纯商店条目先跑机器审核：全部通过直接发布，否则保持 pending 并把原因写进审核备注。
    const auto=await autoReviewApp(db,config,db.prepare('SELECT * FROM apps WHERE id=?').get(a.id),req.user);
    res.json({ok:true,auto});
  });
  app.post('/api/apps/:id/withdraw',auth,(req,res)=>{
    const a=ownApp(req.params.id,req.user);ensure(a.status==='pending',409,'只有待审核的作品可以撤回提审');
    transaction(db,()=>{db.prepare("UPDATE apps SET status='draft',updated_at=?,review_note='' WHERE id=?").run(config.timestamp(),a.id);db.prepare("UPDATE versions SET status='draft',review_note='' WHERE app_id=? AND status='pending'").run(a.id);audit(db,config,req.user,'app.withdraw',a.id);});
    res.json({ok:true,status:'draft'});
  });
  app.post('/api/apps/:id/events',(req,res)=>{
    const a=visibleApp(req.params.id,req.user,true);const kind=z.enum(['view','store_jump']).parse(req.body.kind);if(kind==='store_jump')ensure(a.store_url,422,'应用未提供商店链接');
    const since=new Date(config.now().getTime()-86400000).toISOString();if(!db.prepare('SELECT 1 FROM events WHERE app_id=? AND actor=? AND kind=? AND created_at>=?').get(a.id,req.actor,kind,since))db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?,?)').run(id(),a.id,null,req.actor,kind,null,config.timestamp());res.json({ok:true});
  });
  for(const [action,table]of [['favorite','favorites'],['follow','follows']])app.post(`/api/apps/:id/${action}`,auth,(req,res)=>{const a=visibleApp(req.params.id,req.user,true);const enabled=z.boolean().parse(req.body.enabled);if(enabled)db.prepare(`INSERT OR IGNORE INTO ${table} VALUES(?,?,?)`).run(req.user.id,a.id,config.timestamp());else db.prepare(`DELETE FROM ${table} WHERE user_id=? AND app_id=?`).run(req.user.id,a.id);res.json({enabled});});
  app.post('/api/apps/:id/feedback',auth,(req,res)=>{
    const a=visibleApp(req.params.id,req.user,true);const p=z.object({type:z.enum(['bug','idea','compatibility']),title:z.string().trim().min(4).max(120),body:z.string().trim().min(10).max(4000),version_id:z.string().nullable().optional()}).parse(req.body);
    if(p.version_id)ensure(db.prepare("SELECT 1 FROM versions WHERE id=? AND app_id=? AND status='published'").get(p.version_id,a.id),422,'版本不属于此应用');const key=id();db.prepare('INSERT INTO feedback VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(key,a.id,req.user.id,p.version_id||null,p.type,p.title,p.body,'received','',null,config.timestamp(),config.timestamp());notify(db,config,a.owner_id,'收到新的应用反馈',p.title,`/dashboard/apps/${a.id}`);res.status(201).json({id:key});
  });
  app.patch('/api/feedback/:id',auth,(req,res)=>{
    const f=db.prepare('SELECT * FROM feedback WHERE id=?').get(req.params.id);ensure(f,404,'反馈不存在');const a=ownApp(f.app_id,req.user);const p=z.object({status:z.enum(['received','planned','working','fixed','closed']),reply:z.string().max(4000),fixed_version_id:z.string().nullable().optional()}).parse(req.body);
    if(p.status==='fixed')ensure(p.fixed_version_id&&db.prepare("SELECT 1 FROM versions WHERE id=? AND app_id=? AND status='published'").get(p.fixed_version_id,a.id),422,'请绑定已发布的修复版本');db.prepare('UPDATE feedback SET status=?,reply=?,fixed_version_id=?,updated_at=? WHERE id=?').run(p.status,p.reply,p.status==='fixed'?p.fixed_version_id:null,config.timestamp(),f.id);notify(db,config,f.user_id,'开发者回复了反馈',p.reply||p.status,`/apps/${a.slug}`);res.json({ok:true});
  });
  app.post('/api/apps/:id/tests',auth,(req,res)=>{
    const a=visibleApp(req.params.id,req.user,true);const p=z.object({asset_id:z.string(),device_model:z.string().min(2).max(100),system_version:z.string().min(2).max(100),checks:z.object({install:z.boolean(),launch:z.boolean(),resize:z.boolean(),keyboard:z.boolean(),core:z.boolean()}),evidence:z.string().min(20).max(4000)}).parse(req.body);ensure(db.prepare("SELECT 1 FROM assets s JOIN versions v ON v.id=s.version_id WHERE s.id=? AND v.app_id=? AND s.status='published'").get(p.asset_id,a.id),422,'实测必须绑定此应用已发布的包');const key=id();db.prepare('INSERT INTO tests VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(key,a.id,p.asset_id,req.user.id,p.device_model,p.system_version,JSON.stringify(p.checks),p.evidence,'pending',null,config.timestamp(),null);res.status(201).json({id:key});
  });
  app.get('/api/rankings',(req,res)=>{const p=z.object({kind:z.enum(['downloads','heat','store']).default('downloads'),scope:z.enum(['pc','works','students']).default('pc'),period:z.enum(['7d','30d','all']).default('7d'),device:z.enum(['pc','phone','tablet']).default('pc')}).parse(req.query);res.json(rankings(db,config,p));});
  app.get('/api/guides/:slug',(req,res)=>{const row=db.prepare("SELECT * FROM content WHERE slug=? AND status='published'").get(req.params.slug);ensure(row,404,'文章不存在');res.json(row);});
  app.get('/api/collections/:slug',(req,res)=>{const c=db.prepare('SELECT * FROM collections WHERE slug=?').get(req.params.slug);ensure(c,404,'专题不存在');res.json({...c,guides:(sceneGuides[c.slug]||[]).map(slug=>db.prepare("SELECT id,slug,title,summary,read_minutes,type FROM content WHERE slug=? AND status='published'").get(slug)).filter(Boolean),apps:json(c.app_ids).map(key=>db.prepare("SELECT * FROM apps WHERE id=? AND status='published'").get(key)).filter(Boolean).map(a=>serializeApp(db,a,req.user))});});
  app.get('/api/developers/:id',(req,res)=>{const user=db.prepare('SELECT id,name,bio,school,is_student,created_at FROM users WHERE id=?').get(req.params.id);ensure(user,404,'开发者不存在');res.json({...user,apps:db.prepare("SELECT * FROM apps WHERE owner_id=? AND status='published'").all(user.id).map(a=>serializeApp(db,a,req.user))});});
  app.get('/api/library',auth,(req,res)=>res.json(db.prepare("SELECT a.* FROM favorites f JOIN apps a ON a.id=f.app_id WHERE f.user_id=? AND a.status='published' ORDER BY f.created_at DESC").all(req.user.id).map(a=>serializeApp(db,a,req.user))));
  app.get('/api/dashboard',auth,(req,res)=>{settleRewards(db,config);res.json({apps:db.prepare('SELECT * FROM apps WHERE owner_id=? ORDER BY updated_at DESC').all(req.user.id).map(a=>serializeApp(db,a,req.user)),quota:quota(db,config,req.user.id),rewards:balance(db,req.user.id),notifications:db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100').all(req.user.id),claims:db.prepare('SELECT c.*,b.title FROM claims c JOIN benefits b ON b.id=c.benefit_id WHERE c.user_id=? ORDER BY c.created_at DESC').all(req.user.id),appeals:db.prepare('SELECT * FROM appeals WHERE user_id=? ORDER BY created_at DESC').all(req.user.id)});});
  app.post('/api/notifications/read',auth,(req,res)=>{db.prepare('UPDATE notifications SET is_read=1 WHERE user_id=?').run(req.user.id);res.json({ok:true});});
  app.get('/api/dashboard/export',auth,(req,res)=>{
    const escape=v=>`"${String(v??'').replace(/^[=+@-]/,"'").replaceAll('"','""')}"`;const rows=db.prepare('SELECT * FROM apps WHERE owner_id=?').all(req.user.id).map(a=>[a.name,a.bundle_name,a.status,...Object.values(stats(db,a.id))]);res.type('text/csv').set('Content-Disposition','attachment; filename="app-stats.csv"').send('\ufeff'+[['应用','包名','状态','有效下载','浏览','收藏','关注'],...rows].map(r=>r.map(escape).join(',')).join('\r\n'));
  });
  app.get('/api/benefits',(req,res)=>res.json(db.prepare('SELECT * FROM benefits WHERE enabled=1').all()));
  app.post('/api/benefits/:id/claim',auth,(req,res)=>{const key=z.string().min(8).max(100).parse(req.body.request_key);res.json(claimBenefit(db,config,req.user.id,req.params.id,key));});
  app.post('/api/appeals',auth,(req,res)=>{const p=z.object({ledger_id:z.string(),body:z.string().min(10).max(4000)}).parse(req.body);ensure(db.prepare('SELECT 1 FROM ledger WHERE id=? AND user_id=?').get(p.ledger_id,req.user.id),404,'积分记录不存在');ensure(!db.prepare("SELECT 1 FROM appeals WHERE ledger_id=? AND status='pending'").get(p.ledger_id),409,'此记录已有待处理申诉');const key=id();db.prepare('INSERT INTO appeals VALUES(?,?,?,?,?,?,?,?)').run(key,req.user.id,p.ledger_id,p.body,'pending','',config.timestamp(),config.timestamp());res.status(201).json({id:key});});
  app.post('/api/apps/:id/sync',auth,async(req,res)=>{ownApp(req.params.id,req.user);res.json(await syncStore(db,config,req.params.id));});
  app.patch('/api/apps/:id/source',auth,(req,res)=>{const a=ownApp(req.params.id,req.user);ensure(a.store_url,422,'未填写商店链接');const enabled=z.boolean().parse(req.body.enabled);db.prepare('INSERT INTO sources(app_id,enabled) VALUES(?,?) ON CONFLICT(app_id) DO UPDATE SET enabled=excluded.enabled').run(a.id,enabled?1:0);res.json({ok:true});});
  fileRoutes(app,context);adminRoutes(app,context);communityRoutes(app,context);
  app.use('/api',(req,res)=>res.status(404).json({error:'接口不存在'}));
  const dist=path.resolve('dist');if(fs.existsSync(dist)){app.use(express.static(dist));app.get('/{*splat}',(req,res)=>res.sendFile(path.join(dist,'index.html')));}
  app.use((error,req,res,next)=>{if(res.headersSent)return next(error);if(error instanceof ZodError)return res.status(422).json({error:error.issues.map(i=>`${i.path.join('.')}: ${i.message}`).join('；')});if(error.type==='entity.too.large')return res.status(413).json({error:'请求大小超限'});if(error instanceof HttpError)return res.status(error.status).json({error:error.message});if(error.type==='entity.parse.failed')return res.status(400).json({error:'JSON 格式无效'});console.error(error);res.status(500).json({error:'服务暂时不可用，请稍后重试'});});
  return app;
}

