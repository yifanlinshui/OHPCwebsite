import { resources,articles,extraCollections } from './portal-content.mjs';
import { id,json,ensure } from './security.mjs';
import { transaction } from './db.mjs';

export function audit(db,config,user,action,object,details={}) {db.prepare('INSERT INTO audits VALUES(?,?,?,?,?,?)').run(id(),user?.id||null,action,object,JSON.stringify(details),config.timestamp());}
export function bundleConflict(db,p,exclude=''){return db.prepare("SELECT id,devices FROM apps WHERE bundle_name=? AND id!=? AND status!='rejected'").all(p.bundle_name,exclude).some(a=>json(a.devices).some(d=>p.devices.includes(d)));}
export function updateAppDetails(db,config,appId,p){
  const old=db.prepare('SELECT store_url FROM apps WHERE id=?').get(appId);
  db.prepare('UPDATE apps SET name=?,bundle_name=?,summary=?,description=?,category_id=?,devices=?,app_type=?,pricing=?,license=?,source_url=?,store_url=?,is_student=?,school=?,icon_color=?,icon_key=?,screenshots=?,features=?,updated_at=? WHERE id=?').run(p.name,p.bundle_name,p.summary,p.description,p.category_id,JSON.stringify(p.devices),p.app_type,p.pricing,p.license,p.source_url,p.store_url,p.is_student?1:0,p.school,p.icon_color,p.icon_key,JSON.stringify(p.screenshots),JSON.stringify(p.features),config.timestamp(),appId);
  if(old.store_url!==p.store_url){db.prepare("UPDATE apps SET store_status='unknown' WHERE id=?").run(appId);db.prepare("UPDATE store_metrics SET status='superseded' WHERE app_id=? AND status='approved'").run(appId);db.prepare("UPDATE sources SET enabled=0,last_attempt=NULL,last_success=NULL,last_error='商店入口已修改，请重新同步',next_run=NULL WHERE app_id=?").run(appId);}
}
export function notify(db,config,userId,title,body,link='') {db.prepare('INSERT INTO notifications VALUES(?,?,?,?,?,?,?)').run(id(),userId,title,body,link,0,config.timestamp());}
export function stats(db,appId,device=null,since='') {
  const row=db.prepare(`SELECT COUNT(*) AS downloads FROM events e LEFT JOIN assets s ON s.id=e.asset_id LEFT JOIN versions v ON v.id=s.version_id WHERE e.app_id=? AND e.kind='download' AND e.created_at>=? ${device?'AND v.device=?':''}`).get(...(device?[appId,since,device]:[appId,since]));
  return {...row,views:db.prepare("SELECT COUNT(*) AS n FROM events WHERE app_id=? AND kind='view' AND created_at>=?").get(appId,since).n,favorites:db.prepare('SELECT COUNT(*) AS n FROM favorites WHERE app_id=?').get(appId).n,follows:db.prepare('SELECT COUNT(*) AS n FROM follows WHERE app_id=?').get(appId).n};
}
export function serializeApp(db,app,user=null) {
  if(!app)return null;
  const owner=db.prepare('SELECT id,name,school,bio FROM users WHERE id=?').get(app.owner_id);
  const versions=db.prepare(`SELECT id,version_name,version_code,device,channel,published_at FROM versions WHERE app_id=? AND status='published' ORDER BY version_code DESC`).all(app.id);
  const metrics=db.prepare("SELECT * FROM store_metrics WHERE app_id=? AND status='approved' ORDER BY observed_at DESC").all(app.id);
  return {...app,devices:json(app.devices),screenshots:json(app.screenshots),features:json(app.features),is_student:!!app.is_student,owner,versions,stats:stats(db,app.id),category:db.prepare('SELECT * FROM categories WHERE id=?').get(app.category_id),favorite:!!(user&&db.prepare('SELECT 1 FROM favorites WHERE user_id=? AND app_id=?').get(user.id,app.id)),following:!!(user&&db.prepare('SELECT 1 FROM follows WHERE user_id=? AND app_id=?').get(user.id,app.id)),store_metrics:metrics,source:db.prepare('SELECT * FROM sources WHERE app_id=?').get(app.id)||null};
}
export function grant(db,config,userId,appId,eventKey,rule,points,note='') {
  if(db.prepare('SELECT 1 FROM ledger WHERE event_key=?').get(eventKey))return;
  // Shanghai calendar month; UTC month would allow an unintended extra boundary.
  const month=new Date(config.now().getTime()+8*3600000).toISOString().slice(0,7);
  const rows=db.prepare("SELECT points,created_at FROM ledger WHERE user_id=? AND points>0 AND rule!='权益退款' AND rule!='贡献冲正' AND status IN ('pending','confirmed','frozen','reversed','reversed_pending')").all(userId);
  const used=rows.filter(r=>new Date(new Date(r.created_at).getTime()+8*3600000).toISOString().startsWith(month)).reduce((s,r)=>s+r.points,0);
  const amount=Math.max(0,Math.min(points,500-used));
  db.prepare('INSERT INTO ledger VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id(),userId,appId,eventKey,rule,'1',amount,points,'pending',note,config.timestamp(),new Date(config.now().getTime()+7*86400000).toISOString());
}
export function settleRewards(db,config) {
  const due=db.prepare("SELECT l.* FROM ledger l LEFT JOIN apps a ON a.id=l.app_id WHERE l.status='pending' AND l.available_at<=? AND (l.app_id IS NULL OR a.status='published')").all(config.timestamp());
  for(const row of due){db.prepare("UPDATE ledger SET status='confirmed' WHERE id=? AND status='pending'").run(row.id);notify(db,config,row.user_id,'贡献积分已到账',`${row.rule}：${row.points} 积分`,'/contributions');}
}
export function balance(db,userId) {
  const rows=db.prepare('SELECT * FROM ledger WHERE user_id=? ORDER BY created_at DESC').all(userId);
  return {available:Math.max(0,rows.filter(r=>['confirmed','reversed'].includes(r.status)).reduce((s,r)=>s+r.points,0)),pending:rows.filter(r=>r.status==='pending').reduce((s,r)=>s+r.points,0),experience:rows.filter(r=>['confirmed','pending','frozen','reversed','reversed_pending'].includes(r.status)).reduce((s,r)=>s+r.experience,0),ledger:rows};
}
export function quota(db,config,userId) {
  const extra=db.prepare("SELECT COUNT(*) AS n FROM claims c JOIN benefits b ON b.id=c.benefit_id WHERE c.user_id=? AND c.status='fulfilled' AND b.kind='quota' AND c.expires_at>?").get(userId,config.timestamp()).n*2*1024**3;
  const assetsUsed=db.prepare("SELECT COALESCE(SUM(size),0) AS n FROM assets WHERE owner_id=? AND status!='deleted'").get(userId).n;
  const mediaUsed=db.prepare('SELECT COALESCE(SUM(size),0) AS n FROM media WHERE owner_id=?').get(userId).n;
  const reserved=db.prepare("SELECT COALESCE(SUM(size),0) AS n FROM uploads WHERE user_id=? AND status IN ('receiving','checking')").get(userId).n;
  return {limit:config.userQuota+extra,used:assetsUsed+mediaUsed,reserved,max_upload:config.maxUpload,chunk_bytes:config.chunkBytes};
}
export function claimBenefit(db,config,userId,benefitId,key) {
  return transaction(db,()=>{
    const old=db.prepare('SELECT * FROM claims WHERE user_id=? AND request_key=?').get(userId,key);if(old)return old;
    const benefit=db.prepare('SELECT * FROM benefits WHERE id=? AND enabled=1').get(benefitId);ensure(benefit,404,'权益不存在');
    const month=new Date(config.now().getTime()+8*3600000).toISOString().slice(0,7);
    const claims=db.prepare("SELECT created_at FROM claims WHERE benefit_id=? AND status!='cancelled'").all(benefitId);
    ensure(claims.filter(c=>new Date(new Date(c.created_at).getTime()+8*3600000).toISOString().startsWith(month)).length<benefit.monthly_stock,409,'本月名额已用完');
    ensure(balance(db,userId).available>=benefit.cost,409,'可用积分不足');
    const claimId=id();db.prepare('INSERT INTO claims VALUES(?,?,?,?,?,?,?,?)').run(claimId,userId,benefitId,key,'pending','',config.timestamp(),null);
    db.prepare('INSERT INTO ledger VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id(),userId,null,`claim:${claimId}`,'权益兑换','1',-benefit.cost,0,'confirmed',benefit.title,config.timestamp(),config.timestamp());
    audit(db,config,{id:userId},'benefit.claim',claimId,{benefitId});return db.prepare('SELECT * FROM claims WHERE id=?').get(claimId);
  });
}
export function rankings(db,config,{kind='downloads',scope='pc',period='7d',device='pc'}={}) {
  // Legacy clients share the all-developer scope and its snapshots.
  if(scope==='students')scope='works';
  const old=db.prepare('SELECT * FROM rank_snapshots WHERE kind=? AND scope=? AND period=? ORDER BY created_at DESC LIMIT 1').get(kind,`${scope}:${device}`,period);
  if(old&&config.now()-new Date(old.created_at)<600000)return {...old,entries:json(old.entries)};
  const since=period==='all'?'':new Date(config.now().getTime()-(period==='30d'?30:7)*86400000).toISOString();
  const apps=db.prepare("SELECT * FROM apps WHERE status='published'").all().filter(a=>scope==='works'||json(a.devices).includes(device));
  const entries=apps.map(a=>{
    const s=stats(db,a.id,scope==='pc'?device:null,since);const versions=db.prepare("SELECT COUNT(*) AS n FROM versions WHERE app_id=? AND status='published'").get(a.id).n;
    const latest=db.prepare("SELECT * FROM store_metrics WHERE app_id=? AND metric='downloads' AND device=? AND status='approved' ORDER BY observed_at DESC LIMIT 1").get(a.id,device);
    const storeCurrent=latest&&latest.value_type==='exact'&&latest.value!==null&&config.now()-new Date(latest.observed_at)<7*86400000;
    const score=kind==='store'?(storeCurrent?latest.value:null):kind==='heat'?s.downloads*5+s.views+s.favorites*3+s.follows*2:s.downloads;
    return {app_id:a.id,name:a.name,slug:a.slug,summary:a.summary,icon_color:a.icon_color,icon_key:a.icon_key,category_id:a.category_id,score,inputs:s,store:latest||null,group:kind==='store'&&latest?`${latest.source} / ${latest.region} / ${latest.device} / ${latest.period}`:versions?'hap':'showcase'};
  }).filter(e=>e.score!==null).sort((a,b)=>b.score-a.score||a.app_id.localeCompare(b.app_id));
  const previous=old?json(old.entries):[];
  const prevRanks=new Map();for(const item of previous){let groupMap=prevRanks.get(item.group);if(!groupMap){groupMap=new Map();prevRanks.set(item.group,groupMap);}groupMap.set(item.app_id,groupMap.size+1);}
  const currCounts=new Map();
  for(const entry of entries){const pos=(currCounts.get(entry.group)||0)+1;currCounts.set(entry.group,pos);const oldPosition=prevRanks.get(entry.group)?.get(entry.app_id)??null;entry.previous_rank=oldPosition;entry.change=oldPosition===null?null:oldPosition-pos;}
  const snapshot={id:id(),kind,scope:`${scope}:${device}`,period,algorithm:kind==='heat'?'v1:5×有效下载+浏览+3×收藏+2×关注；HAP与展示应用分别排位':'v1:同分按应用ID排序；来源缺失或超过7天不进入商店榜',entries,created_at:config.timestamp(),data_cutoff:config.timestamp()};
  db.prepare('INSERT INTO rank_snapshots VALUES(?,?,?,?,?,?,?,?)').run(snapshot.id,snapshot.kind,snapshot.scope,snapshot.period,snapshot.algorithm,JSON.stringify(entries),snapshot.created_at,snapshot.data_cutoff);
  return snapshot;
}
export function seedContent(db,config) {
  for(const [slug,title,kind,audience,provider,summary,url,tags] of resources)db.prepare('INSERT OR IGNORE INTO resources VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id(),slug,title,kind,audience,provider,summary,url,tags,'2026-10-10',1,config.timestamp());
  for(const [slug,title,summary,minutes,body] of articles)db.prepare('INSERT OR IGNORE INTO content VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id(),slug,title,summary,body,'guide',null,null,'','published',null,minutes,config.timestamp(),config.timestamp());
  for(const [slug,title,description,color] of extraCollections)db.prepare('INSERT OR IGNORE INTO collections VALUES(?,?,?,?,?,?,?)').run(id(),slug,title,description,color,'[]',config.timestamp());
  const guides=[['install','安装前，先了解你的鸿蒙电脑','下载 HAP 之前，检查系统、签名和安装渠道。','安装准备\n确认应用详情中的设备类型、最低系统 API 与版本说明。PC、手机、OpenHarmony 不是同一种兼容承诺。\n\n关于 HAP 安装\nHAP 可能只能经开发者模式或设备授权安装。普通电脑用户优先选择华为应用商店提供的正式版本。具体步骤由开发者为每个版本提供。\n\n安全检查\n对照详情页 SHA-256；留意签名、病毒扫描与人工审核状态。不要关闭系统安全机制。结构校验通过不代表运行安全。\n\n遇到问题\n在应用详情提交系统版本、设备型号、具体操作和错误信息，避免上传账号、密钥及个人文件。'],['publish','把你的第一个 PC 项目放到这里','从作品资料到审核发布，一次走完。','准备作品\n填写包名、应用定位、许可证、PC 支持范围与特色。学生作品可标注学校，但平台不把自述作为身份认证。\n\n上传包\n当前支持独立 entry HAP。上传分片可以暂停、恢复；完成后核对包名、版本和设备声明。多模块 HAP / HSP 暂不支持。\n\n申请审核\n提供版权归属、安装流程、签名和安全检测证据。没有校验工具时仅可在本地开发模式人工审核，生产环境必须通过配置的校验工具。\n\n持续维护\n已发布文件不能被覆盖。通过新版本提供改动和 PC 适配说明；回复问题、补充实测。贡献积分经过 7 天观察期，下载和好评不直接奖励积分。'],['testing','什么样的实测记录，值得相信','每条记录绑定具体版本、包哈希和系统。','记录设备\n描述设备型号、系统完整版本以及 HAP 版本。实际设备运行结果不能由包内 deviceTypes 推断。\n\n检查项目\n记录安装、启动、窗口调整、键鼠交互和主要功能是否通过。清楚描述未通过的项目。\n\n提交证据\n提供不含个人敏感信息的证据链接、复现说明。开发者自测与第三方审核分开标识。\n\n审核原则\n审核员不得认证自己的作品或自己提交的实测记录；认证仅适用于该版本、哈希和系统，不自动继承到新版本。']];
  for(const [slug,title,summary,body]of guides)db.prepare('INSERT OR IGNORE INTO content VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id(),slug,title,summary,body,'guide',null,null,'','published',null,4,config.timestamp(),config.timestamp());
  for(const [slug,title,description,color]of [['study-desk','学习工作台','从笔记、资料到专注，搭建自己的学习桌面。','#e7ddfa'],['developer','开发者工具箱','为鸿蒙开发准备一套趁手的工具。','#d9eee7'],['everyday','日常电脑必备','让文件、协作与效率工具各就各位。','#f6e4cf']])db.prepare('INSERT OR IGNORE INTO collections VALUES(?,?,?,?,?,?,?)').run(id(),slug,title,description,color,'[]',config.timestamp());
}

