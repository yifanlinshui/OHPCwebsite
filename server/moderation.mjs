import { z } from 'zod';
import { id,json,ensure,appSchema } from './security.mjs';
import { transaction } from './db.mjs';
import { audit,notify,grant,serializeApp,updateAppDetails,bundleConflict } from './domain.mjs';
import { syncStore } from './store.mjs';

export function adminRoutes(app,{db,config,auth,privileged}) {
  app.use('/api/admin',auth,privileged);
  const reviewer=req=>ensure(['admin','reviewer'].includes(req.user.role),403,'需要审核权限');
  const admin=req=>ensure(req.user.role==='admin',403,'需要管理员权限');
  app.post('/api/admin/ledger/:id',(req,res)=>{
    admin(req);const l=db.prepare('SELECT * FROM ledger WHERE id=?').get(req.params.id);ensure(l&&l.points>=0&&l.experience>0&&['confirmed','pending','frozen'].includes(l.status),409,'记录不可再次处理');ensure(l.user_id!==req.user.id,403,'不能处理自己的贡献记录');const p=z.object({action:z.enum(['freeze','revoke']),note:z.string().min(10).max(4000)}).parse(req.body);
    transaction(db,()=>{if(p.action==='freeze'){ensure(l.status!=='frozen',409,'已经冻结');db.prepare("UPDATE ledger SET status='frozen',note=? WHERE id=?").run(`冻结原因：${p.note}`,l.id);}else{const credited=l.status==='confirmed';db.prepare('UPDATE ledger SET status=?,note=? WHERE id=?').run(credited?'reversed':'reversed_pending',`撤销原因：${p.note}`,l.id);db.prepare('INSERT INTO ledger VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id(),l.user_id,l.app_id,`reversal:${l.id}`,'贡献冲正','1',credited?-l.points:0,-l.experience,'confirmed',`原记录 ${l.id}；${p.note}`,config.timestamp(),config.timestamp());}audit(db,config,req.user,`ledger.${p.action}`,l.id,{...p,previous_status:l.status,event_key:l.event_key});notify(db,config,l.user_id,'贡献记录状态已变更',p.note,'/contributions');});res.json({ok:true});
  });
  app.post('/api/admin/changes/:id',(req,res)=>{
    reviewer(req);const c=db.prepare("SELECT * FROM app_changes WHERE id=? AND status='pending'").get(req.params.id);ensure(c,404,'待审核资料不存在');ensure(c.user_id!==req.user.id,403,'不能审核自己的资料修改');const p=z.object({approved:z.boolean(),note:z.string().min(10).max(4000)}).parse(req.body);
    transaction(db,()=>{if(p.approved){const payload=appSchema.parse(json(c.payload,{}));ensure(db.prepare('SELECT 1 FROM categories WHERE id=?').get(payload.category_id),422,'分类不存在');ensure(!bundleConflict(db,payload,c.app_id),409,'相同包名与设备的作品已存在');updateAppDetails(db,config,c.app_id,payload);}db.prepare('UPDATE app_changes SET status=?,note=?,reviewed_at=? WHERE id=?').run(p.approved?'approved':'rejected',p.note,config.timestamp(),c.id);audit(db,config,req.user,'metadata.review',c.id,{...p,self:c.user_id===req.user.id});notify(db,config,c.user_id,'应用资料修改已处理',p.note,`/dashboard/apps/${c.app_id}`);});res.json({ok:true});
  });
  app.get('/api/admin',(req,res)=>res.json({ledger:req.user.role==='admin'?db.prepare("SELECT l.*,u.name AS author FROM ledger l JOIN users u ON u.id=l.user_id ORDER BY l.created_at DESC LIMIT 200").all():[],changes:db.prepare("SELECT c.*,a.name AS app_name FROM app_changes c JOIN apps a ON a.id=c.app_id WHERE c.status='pending' ORDER BY c.created_at DESC").all().map(c=>({...c,payload:json(c.payload,{})})),apps:db.prepare("SELECT a.*,u.name AS owner_name FROM apps a JOIN users u ON u.id=a.owner_id WHERE a.status IN ('pending','published','paused','rejected') ORDER BY a.updated_at DESC").all().map(a=>({...serializeApp(db,a,req.user),pending_versions:db.prepare("SELECT * FROM versions WHERE app_id=? AND status='pending'").all(a.id)})),tests:db.prepare("SELECT t.*,a.name AS app_name,a.owner_id,u.name AS author,s.sha256,v.version_name FROM tests t JOIN apps a ON a.id=t.app_id JOIN users u ON u.id=t.tester_id JOIN assets s ON s.id=t.asset_id JOIN versions v ON v.id=s.version_id ORDER BY t.created_at DESC").all().map(t=>({...t,checks:json(t.checks,{})})),metrics:db.prepare('SELECT m.*,a.name AS app_name FROM store_metrics m JOIN apps a ON a.id=m.app_id ORDER BY m.created_at DESC LIMIT 100').all(),jobs:db.prepare('SELECT j.*,a.name AS app_name FROM sync_jobs j JOIN apps a ON a.id=j.app_id ORDER BY j.created_at DESC LIMIT 50').all(),claims:db.prepare('SELECT c.*,u.name AS author,b.title FROM claims c JOIN users u ON u.id=c.user_id JOIN benefits b ON b.id=c.benefit_id ORDER BY c.created_at DESC').all(),appeals:db.prepare('SELECT p.*,u.name AS author,l.rule,l.points,l.status AS ledger_status FROM appeals p JOIN users u ON u.id=p.user_id JOIN ledger l ON l.id=p.ledger_id ORDER BY p.created_at DESC').all(),content:db.prepare('SELECT * FROM content ORDER BY updated_at DESC').all(),collections:db.prepare('SELECT * FROM collections').all().map(c=>({...c,app_ids:json(c.app_ids)})),audits:db.prepare('SELECT a.*,u.name AS actor FROM audits a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.rowid DESC LIMIT 100').all(),users:req.user.role==='admin'?db.prepare('SELECT id,email,name,role,school FROM users ORDER BY created_at DESC').all():[],benefits:db.prepare('SELECT * FROM benefits').all()}));
  app.post('/api/admin/apps/:id/review',(req,res)=>{
    reviewer(req);const a=db.prepare('SELECT * FROM apps WHERE id=?').get(req.params.id);ensure(a,404,'应用不存在');ensure(a.owner_id!==req.user.id,403,'不能审核自己的作品');
    const p=z.object({action:z.enum(['approve','reject','pause','resume']),note:z.string().trim().min(10).max(5000),ownership:z.boolean().default(false),version_id:z.string().optional(),evidence:z.string().max(8000).default(''),freeze:z.boolean().default(false),substantial_update:z.boolean().default(false)}).parse(req.body);
    transaction(db,()=>{
      if(p.action==='pause'){
        ensure(a.status==='published',409,'只有已发布作品可以暂停');db.prepare("UPDATE apps SET status='paused',review_note=? WHERE id=?").run(p.note,a.id);if(p.freeze)db.prepare("UPDATE ledger SET status='frozen',note=? WHERE app_id=? AND status IN ('pending','confirmed') AND points>0").run(`冻结原因：${p.note}`,a.id);
      }else if(p.action==='resume'){
        ensure(a.status==='paused',409,'此作品没有暂停');db.prepare("UPDATE apps SET status='published',review_note=? WHERE id=?").run(p.note,a.id);
        // Frozen contributions require an explicit appeal review, not automatic recovery.
      }else if(p.action==='reject'){
        if(p.version_id){ensure(db.prepare("SELECT 1 FROM versions WHERE id=? AND app_id=? AND status='pending'").get(p.version_id,a.id),409,'版本不在待审核状态');db.prepare("UPDATE versions SET status='rejected',review_note=? WHERE id=?").run(p.note,p.version_id);}else{ensure(a.status==='pending',409,'应用不在待审核状态');db.prepare("UPDATE apps SET status='rejected',review_note=? WHERE id=?").run(p.note,a.id);db.prepare("UPDATE versions SET status='rejected',review_note=? WHERE app_id=? AND status='pending'").run(p.note,a.id);}
      }else{
        ensure(['pending','published'].includes(a.status),409,'此状态不能通过审核');ensure(p.ownership||a.ownership_verified,422,'请验证作品归属与分发授权');
        const versions=p.version_id?db.prepare("SELECT * FROM versions WHERE id=? AND app_id=? AND status='pending'").all(p.version_id,a.id):db.prepare("SELECT * FROM versions WHERE app_id=? AND status='pending'").all(a.id);
        ensure(!p.version_id||versions.length,409,'版本不在待审核状态');ensure(a.status==='pending'||versions.length,409,'没有新的待审核资料');
        for(const v of versions){
          const assets=db.prepare('SELECT * FROM assets WHERE version_id=?').all(v.id);ensure(assets.length,422,'版本缺少文件');
          for(const s of assets){
            ensure(s.check_status==='passed'&&s.signature_status!=='failed'&&s.scan_status!=='failed',422,'包检测失败，不能发布');
            if(config.production)ensure(s.signature_status==='passed'&&s.scan_status==='passed',422,'生产环境必须通过签名校验与病毒扫描工具');
            else if(s.signature_status!=='passed'||s.scan_status!=='passed')ensure(p.evidence.trim().length>=30,422,'缺少自动工具时，需至少 30 字的人工检测证据（本地模式）');
            db.prepare("UPDATE assets SET status='published',review_evidence=? WHERE id=?").run(p.evidence,s.id);
          }
          db.prepare("UPDATE versions SET status='published',published_at=?,review_note=? WHERE id=?").run(config.timestamp(),p.note,v.id);
          const others=db.prepare("SELECT COUNT(*) AS n FROM versions WHERE app_id=? AND status='published' AND id!=?").get(a.id,v.id).n;
          if(others&&p.substantial_update)grant(db,config,a.owner_id,a.id,`version:${v.id}`,'有效版本更新',30,p.note);
          for(const follower of db.prepare('SELECT user_id FROM follows WHERE app_id=?').all(a.id))notify(db,config,follower.user_id,`${a.name} 发布新版本`,v.version_name,`/apps/${a.slug}`);
        }
        db.prepare("UPDATE apps SET status='published',ownership_verified=1,review_note=?,updated_at=?,published_at=COALESCE(published_at,?) WHERE id=?").run(p.note,config.timestamp(),config.timestamp(),a.id);
        if(versions.some(v=>v.device==='pc')&&!db.prepare('SELECT 1 FROM ledger WHERE event_key=?').get(`first:${a.id}`)){
          const previous=db.prepare("SELECT COUNT(DISTINCT a.id) AS n FROM apps a JOIN versions v ON v.app_id=a.id WHERE a.owner_id=? AND a.id!=? AND a.published_at IS NOT NULL AND v.status='published' AND v.device='pc'").get(a.owner_id,a.id).n;
          grant(db,config,a.owner_id,a.id,`first:${a.id}`,previous?'PC 项目发布':'首个 PC 项目发布',previous?60:100,p.note);
        }
      }
      audit(db,config,req.user,`review.${p.action}`,a.id,{...p,self:a.owner_id===req.user.id});notify(db,config,a.owner_id,'作品审核状态已更新',p.note,`/dashboard/apps/${a.id}`);
    });res.json({ok:true});
  });
  app.post('/api/admin/assets/:id/state',(req,res)=>{
    reviewer(req);const s=db.prepare('SELECT s.*,a.owner_id AS app_owner,a.id AS app_id,a.slug,a.status AS app_status,v.status AS version_status FROM assets s JOIN versions v ON v.id=s.version_id JOIN apps a ON a.id=v.app_id WHERE s.id=?').get(req.params.id);ensure(s,404,'包不存在');ensure(s.app_owner!==req.user.id,403,'不能审核自己的包');const p=z.object({action:z.enum(['pause','resume']),note:z.string().min(10).max(4000)}).parse(req.body);ensure(s.version_status==='published'&&['published','paused'].includes(s.status),409,'仅支持已发布包的暂停或恢复');if(p.action==='resume')ensure(s.app_status==='published'&&(!config.production||(s.signature_status==='passed'&&s.scan_status==='passed')),422,'恢复分发条件未满足');db.prepare('UPDATE assets SET status=?,review_evidence=? WHERE id=?').run(p.action==='pause'?'paused':'published',`${s.review_evidence}\n${config.timestamp()} ${p.action}：${p.note}`,s.id);audit(db,config,req.user,`asset.${p.action}`,s.id,p);notify(db,config,s.app_owner,'安装包分发状态已更新',p.note,`/dashboard/apps/${s.app_id}`);res.json({ok:true});
  });
  app.post('/api/admin/tests/:id/review',(req,res)=>{
    reviewer(req);const t=db.prepare('SELECT t.*,a.owner_id FROM tests t JOIN apps a ON a.id=t.app_id WHERE t.id=?').get(req.params.id);ensure(t&&t.status==='pending',404,'待审核记录不存在');ensure(t.tester_id!==req.user.id&&t.owner_id!==req.user.id,403,'不能认证自己提交的记录或自己的作品');const p=z.object({approved:z.boolean(),note:z.string().min(10).max(4000)}).parse(req.body);
    transaction(db,()=>{db.prepare('UPDATE tests SET status=?,reviewer_id=?,reviewed_at=?,evidence=? WHERE id=?').run(p.approved?'approved':'rejected',req.user.id,config.timestamp(),`${t.evidence}\n\n审核说明：${p.note}`,t.id);if(p.approved&&t.tester_id!==t.owner_id)grant(db,config,t.tester_id,t.app_id,`test:${t.asset_id}:${t.tester_id}`,'有效独立实测',20,p.note);audit(db,config,req.user,'test.review',t.id,p);});res.json({ok:true});
  });
  app.post('/api/admin/metrics',(req,res)=>{
    reviewer(req);const p=z.object({app_id:z.string(),metric:z.enum(['downloads','rating','heat']),raw_value:z.string().min(1).max(100),value:z.number().nonnegative().nullable(),value_type:z.enum(['exact','lower_bound','range','text']),source:z.string().min(4).max(100),region:z.string().min(1).max(50),device:z.enum(['pc','phone','tablet','未注明']),period:z.string().min(1).max(100),observed_at:z.iso.datetime(),evidence:z.string().min(20).max(4000)}).parse(req.body);
    ensure(db.prepare('SELECT 1 FROM apps WHERE id=?').get(p.app_id),404,'应用不存在');ensure(p.observed_at<=config.timestamp(),422,'观测时间不能在未来');ensure(p.value_type!=='exact'||p.value!==null,422,'精确值必须填写数值');if(p.metric==='rating')ensure(p.value===null||p.value<=5,422,'评分范围为 0–5');
    const key=id();db.prepare('INSERT INTO store_metrics VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(key,p.app_id,p.metric,p.raw_value,p.value,p.value_type,p.source,p.region,p.device,p.period,p.observed_at,'pending',p.evidence,config.timestamp());audit(db,config,req.user,'metric.submit',key,p);res.status(201).json({id:key});
  });
  app.post('/api/admin/metrics/:id/review',(req,res)=>{
    reviewer(req);const m=db.prepare('SELECT * FROM store_metrics WHERE id=?').get(req.params.id);ensure(m&&m.status==='pending',404,'待核验数据不存在');const submitter=db.prepare("SELECT actor_id FROM audits WHERE action='metric.submit' AND object_id=?").get(m.id);ensure(submitter?.actor_id!==req.user.id,403,'数据提交与核验需由不同审核人员完成');const p=z.object({approved:z.boolean(),note:z.string().min(10).max(4000)}).parse(req.body);db.prepare('UPDATE store_metrics SET status=? WHERE id=?').run(p.approved?'approved':'rejected',m.id);audit(db,config,req.user,'metric.review',m.id,p);res.json({ok:true});
  });
  app.post('/api/admin/apps/:id/sync',async(req,res)=>{reviewer(req);res.json(await syncStore(db,config,req.params.id));});
  app.post('/api/admin/claims/:id',(req,res)=>{
    admin(req);const c=db.prepare('SELECT c.*,b.kind,b.cost FROM claims c JOIN benefits b ON b.id=c.benefit_id WHERE c.id=?').get(req.params.id);ensure(c&&c.status==='pending',409,'兑换申请已处理');const p=z.object({action:z.enum(['fulfilled','cancelled']),note:z.string().min(10).max(2000)}).parse(req.body);
    transaction(db,()=>{const expires=p.action==='fulfilled'&&c.kind==='quota'?new Date(config.now().getTime()+90*86400000).toISOString():null;db.prepare('UPDATE claims SET status=?,note=?,expires_at=? WHERE id=?').run(p.action,p.note,expires,c.id);if(p.action==='cancelled')db.prepare('INSERT INTO ledger VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id(),c.user_id,null,`refund:${c.id}`,'权益退款','1',c.cost,0,'confirmed',p.note,config.timestamp(),config.timestamp());audit(db,config,req.user,'claim.review',c.id,p);notify(db,config,c.user_id,'权益申请已处理',p.note,'/contributions');});res.json({ok:true});
  });
  app.post('/api/admin/appeals/:id',(req,res)=>{
    admin(req);const p=z.object({approved:z.boolean(),reply:z.string().min(10).max(4000)}).parse(req.body);const a=db.prepare("SELECT * FROM appeals WHERE id=? AND status='pending'").get(req.params.id);ensure(a,404,'待处理申诉不存在');ensure(a.user_id!==req.user.id,403,'不能处理自己的申诉');
    transaction(db,()=>{db.prepare("UPDATE appeals SET status='resolved',reply=?,updated_at=? WHERE id=?").run(p.reply,config.timestamp(),a.id);if(p.approved){const l=db.prepare('SELECT * FROM ledger WHERE id=?').get(a.ledger_id);ensure(l.status==='frozen',409,'只支持恢复冻结记录');db.prepare('UPDATE ledger SET status=? WHERE id=?').run(l.available_at<=config.timestamp()?'confirmed':'pending',l.id);}audit(db,config,req.user,'appeal.review',a.id,p);});res.json({ok:true});
  });
  app.patch('/api/admin/users/:id',(req,res)=>{admin(req);ensure(req.params.id!==req.user.id,409,'不能修改自己的管理角色');const role=z.enum(['user','reviewer','editor','admin']).parse(req.body.role);ensure(db.prepare('SELECT 1 FROM users WHERE id=?').get(req.params.id),404,'用户不存在');db.prepare('UPDATE users SET role=? WHERE id=?').run(role,req.params.id);db.prepare('DELETE FROM sessions WHERE user_id=?').run(req.params.id);audit(db,config,req.user,'user.role',req.params.id,{role});res.json({ok:true});});
  app.post('/api/admin/content',(req,res)=>{
    ensure(['admin','editor'].includes(req.user.role),403,'需要编辑权限');const p=z.object({id:z.string().optional(),slug:z.string().regex(/^[a-z0-9-]{3,80}$/),title:z.string().min(4).max(120),summary:z.string().min(10).max(300),body:z.string().min(30).max(30000),type:z.enum(['guide','news']),status:z.enum(['draft','published']),read_minutes:z.number().int().min(1).max(120)}).parse(req.body);
    const key=p.id||id();ensure(!db.prepare('SELECT 1 FROM content WHERE slug=? AND id<>?').get(p.slug,key),409,'文章链接标识已存在');
    const old=db.prepare('SELECT * FROM content WHERE id=?').get(key);if(old)db.prepare('UPDATE content SET slug=?,title=?,summary=?,body=?,type=?,status=?,read_minutes=?,updated_at=? WHERE id=?').run(p.slug,p.title,p.summary,p.body,p.type,p.status,p.read_minutes,config.timestamp(),key);else db.prepare('INSERT INTO content VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(key,p.slug,p.title,p.summary,p.body,p.type,null,null,'',p.status,req.user.id,p.read_minutes,config.timestamp(),config.timestamp());audit(db,config,req.user,'content.save',key);res.json({id:key});
  });
  app.post('/api/admin/collections',(req,res)=>{
    ensure(['admin','editor'].includes(req.user.role),403,'需要编辑权限');const p=z.object({id:z.string().optional(),slug:z.string().regex(/^[a-z0-9-]{3,80}$/),title:z.string().min(3).max(100),description:z.string().min(10).max(1000),color:z.string().regex(/^#[a-f0-9]{6}$/i),app_ids:z.array(z.string()).max(100)}).parse(req.body);for(const key of p.app_ids)ensure(db.prepare("SELECT 1 FROM apps WHERE id=? AND status='published'").get(key),422,'专题只能包含已发布作品');const key=p.id||id();ensure(!db.prepare('SELECT 1 FROM collections WHERE slug=? AND id<>?').get(p.slug,key),409,'专题链接标识已存在');db.prepare('INSERT INTO collections VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET slug=excluded.slug,title=excluded.title,description=excluded.description,color=excluded.color,app_ids=excluded.app_ids,updated_at=excluded.updated_at').run(key,p.slug,p.title,p.description,p.color,JSON.stringify(p.app_ids),config.timestamp());audit(db,config,req.user,'collection.save',key);res.json({id:key});
  });
}
