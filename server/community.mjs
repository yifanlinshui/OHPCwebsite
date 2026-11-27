import { z } from 'zod';
import { id,json,ensure,safeUrl } from './security.mjs';
import { transaction } from './db.mjs';
import { audit,notify,serializeApp,stats,rankings } from './domain.mjs';
import { sceneGuides } from './portal-content.mjs';

const publicWishStates=['open','planned','in_progress','delivered','closed'];
const pcMatch="EXISTS(SELECT 1 FROM json_each(a.devices) WHERE value='pc')";

export function communityRoutes(app,{db,config,auth,privileged}) {
  const wishView=(row,user)=>({
    ...row,voted:!!db.prepare('SELECT 1 FROM wish_votes WHERE wish_id=? AND user_id=?').get(row.id,user?.id||''),
    votes:db.prepare('SELECT COUNT(*) AS n FROM wish_votes WHERE wish_id=?').get(row.id).n,
    app:row.app_id?db.prepare("SELECT id,name,slug FROM apps WHERE id=? AND status='published'").get(row.app_id)||null:null,
  });
  const wishesSql='SELECT w.*,u.name AS author,c.name AS category_name FROM wishes w JOIN users u ON u.id=w.user_id JOIN categories c ON c.id=w.category_id';
  app.get('/api/discover',(req,res)=>{
    const cache=new Map();
    const view=row=>{if(!cache.has(row.id)){const a=serializeApp(db,row,req.user);a.stats.downloads=stats(db,row.id,'pc').downloads;cache.set(row.id,a);}return cache.get(row.id);};
    const query=order=>db.prepare(`SELECT a.* FROM apps a WHERE a.status='published' AND ${pcMatch} ${order}`).all();
    const featured=query('AND a.featured=1 ORDER BY a.updated_at DESC LIMIT 6').map(view);
    const latest=query('ORDER BY a.published_at DESC,a.id LIMIT 6').map(view);
    const updated=query('ORDER BY a.updated_at DESC,a.id LIMIT 6').map(view);
    const categories=db.prepare(`SELECT c.*,COUNT(a.id) AS app_count FROM categories c LEFT JOIN apps a ON a.category_id=c.id AND a.status='published' AND ${pcMatch} GROUP BY c.id ORDER BY c.position`).all();
    const versions=db.prepare(`SELECT v.id,v.version_name,v.channel,v.published_at,a.slug,a.name,a.icon_color,a.icon_key,a.id AS app_id FROM versions v JOIN apps a ON a.id=v.app_id WHERE v.device='pc' AND v.status='published' AND a.status='published' ORDER BY v.published_at DESC,v.id LIMIT 8`).all();
    const tests=db.prepare("SELECT t.id,t.checks,t.device_model,t.system_version,t.reviewed_at,v.version_name,a.slug,a.name FROM tests t JOIN assets s ON s.id=t.asset_id JOIN versions v ON v.id=s.version_id JOIN apps a ON a.id=t.app_id WHERE t.status='approved' AND s.status='published' AND v.status='published' AND v.device='pc' AND a.status='published' ORDER BY t.reviewed_at DESC LIMIT 20").all().filter(t=>{const checks=Object.values(json(t.checks,{}));return checks.length>0&&checks.every(Boolean);}).slice(0,4).map(t=>({...t,checks:json(t.checks,{})}));
    const collectionRows=db.prepare('SELECT * FROM collections ORDER BY updated_at DESC,slug').all().map(c=>({...c,app_ids:json(c.app_ids),app_count:json(c.app_ids).filter(key=>db.prepare(`SELECT 1 FROM apps a WHERE a.id=? AND a.status='published'`).get(key)).length,guide_slugs:sceneGuides[c.slug]||[]}));
    res.json({featured,latest,updated,categories,versions,tests,collections:collectionRows,
      ranking:(()=>{const rank=rankings(db,config,{kind:'downloads',scope:'pc',device:'pc',period:'7d'});return {...rank,entries:rank.entries.filter(e=>db.prepare(`SELECT 1 FROM apps a WHERE a.id=? AND a.status='published' AND ${pcMatch}`).get(e.app_id))};})(),
      resources:db.prepare('SELECT * FROM resources WHERE enabled=1 ORDER BY rowid LIMIT 6').all(),
      wishes:db.prepare(`${wishesSql} WHERE w.status IN ('open','planned','in_progress') ORDER BY (SELECT COUNT(*) FROM wish_votes WHERE wish_id=w.id) DESC,w.created_at DESC LIMIT 3`).all().map(w=>wishView(w,req.user)),
      counts:{packages:db.prepare("SELECT COUNT(DISTINCT a.id) AS n FROM apps a JOIN versions v ON v.app_id=a.id JOIN assets s ON s.version_id=v.id WHERE a.status='published' AND v.status='published' AND v.device='pc' AND s.status='published'").get().n,guides:db.prepare("SELECT COUNT(*) AS n FROM content WHERE status='published'").get().n,resources:db.prepare('SELECT COUNT(*) AS n FROM resources WHERE enabled=1').get().n},
    });
  });
  app.get('/api/developers',(req,res)=>{
    const p=z.object({q:z.string().trim().max(100).default(''),device:z.enum(['pc','all']).default('pc'),page:z.coerce.number().int().min(1).max(10000).default(1)}).parse(req.query);
    const rows=db.prepare(`SELECT u.id,u.name,u.bio,u.school,COUNT(a.id) AS app_count,MAX(a.updated_at) AS updated_at FROM users u JOIN apps a ON a.owner_id=u.id AND a.status='published' ${p.device==='pc'?`AND ${pcMatch}`:''} WHERE instr(lower(u.name||' '||u.bio),lower(?))>0 GROUP BY u.id ORDER BY app_count DESC,u.id`).all(p.q);
    res.json({total:rows.length,page:p.page,items:rows.slice((p.page-1)*18,p.page*18).map(u=>({...u,apps:db.prepare(`SELECT a.* FROM apps a WHERE a.owner_id=? AND a.status='published' ${p.device==='pc'?`AND ${pcMatch}`:''} ORDER BY a.updated_at DESC LIMIT 3`).all(u.id).map(a=>({id:a.id,slug:a.slug,name:a.name,icon_color:a.icon_color,icon_key:a.icon_key}))}))});
  });
  app.get('/api/resources',(req,res)=>{
    const p=z.object({q:z.string().trim().max(100).default(''),kind:z.enum(['all','tool','learning','support','distribution']).default('all'),audience:z.enum(['all','user','developer']).default('all')}).parse(req.query);
    const items=db.prepare('SELECT * FROM resources WHERE enabled=1 ORDER BY rowid').all().filter(r=>(p.kind==='all'||r.kind===p.kind)&&(p.audience==='all'||r.audience===p.audience)&&`${r.title} ${r.summary} ${r.tags} ${r.provider}`.toLowerCase().includes(p.q.toLowerCase()));res.json({items,total:items.length});
  });
  app.get('/api/wishes',(req,res)=>{
    const p=z.object({q:z.string().trim().max(100).default(''),status:z.enum(['all',...publicWishStates]).default('all'),category:z.string().max(40).default(''),mine:z.enum(['1']).optional(),sort:z.enum(['votes','new']).default('votes'),page:z.coerce.number().int().min(1).max(10000).default(1)}).parse(req.query);
    if(p.mine)ensure(req.user,401,'请先登录');
    let rows=db.prepare(wishesSql+' ORDER BY w.created_at DESC,w.id').all().filter(w=>(p.mine?w.user_id===req.user.id:publicWishStates.includes(w.status))&&(p.status==='all'||w.status===p.status)&&(!p.category||w.category_id===p.category)&&`${w.title} ${w.body}`.toLowerCase().includes(p.q.toLowerCase())).map(w=>wishView(w,req.user));
    if(p.sort==='votes')rows.sort((a,b)=>b.votes-a.votes||b.created_at.localeCompare(a.created_at)||a.id.localeCompare(b.id));res.json({total:rows.length,page:p.page,items:rows.slice((p.page-1)*12,p.page*12)});
  });
  app.post('/api/wishes',auth,(req,res)=>{
    const p=z.object({title:z.string().trim().min(4).max(100),body:z.string().trim().min(20).max(3000),category_id:z.string()}).parse(req.body);
    ensure(db.prepare('SELECT 1 FROM categories WHERE id=?').get(p.category_id),422,'分类不存在');
    ensure(db.prepare("SELECT COUNT(*) AS n FROM wishes WHERE user_id=? AND created_at>=?").get(req.user.id,new Date(config.now().getTime()-86400000).toISOString()).n<5,429,'每天最多提交 5 条心愿，请先完善已有需求');
    ensure(!db.prepare("SELECT 1 FROM wishes WHERE user_id=? AND title=? AND status NOT IN ('closed','rejected')").get(req.user.id,p.title),409,'你已提交同名心愿，请查看处理进度');
    const key=id();transaction(db,()=>{db.prepare('INSERT INTO wishes VALUES(?,?,?,?,?,?,?,?,?,?)').run(key,req.user.id,p.category_id,p.title,p.body,'pending','',null,config.timestamp(),config.timestamp());audit(db,config,req.user,'wish.submit',key);});res.status(201).json({id:key,status:'pending'});
  });
  app.post('/api/wishes/:id/vote',auth,(req,res)=>{
    const p=z.object({enabled:z.boolean()}).parse(req.body);const w=db.prepare('SELECT * FROM wishes WHERE id=?').get(req.params.id);
    ensure(w&&['open','planned','in_progress'].includes(w.status),409,'此心愿当前不接受投票');
    transaction(db,()=>{if(p.enabled)db.prepare('INSERT OR IGNORE INTO wish_votes VALUES(?,?,?)').run(w.id,req.user.id,config.timestamp());else db.prepare('DELETE FROM wish_votes WHERE wish_id=? AND user_id=?').run(w.id,req.user.id);});res.json(wishView(db.prepare(`${wishesSql} WHERE w.id=?`).get(w.id),req.user));
  });
  app.get('/api/admin/community',auth,privileged,(req,res)=>res.json({wishes:db.prepare(wishesSql+' ORDER BY w.updated_at DESC LIMIT 200').all().map(w=>wishView(w,req.user)),resources:db.prepare('SELECT * FROM resources ORDER BY rowid').all()}));
  app.post('/api/admin/wishes/:id',auth,privileged,(req,res)=>{
    const p=z.object({status:z.enum([...publicWishStates,'rejected']),reply:z.string().trim().min(10).max(3000),app_id:z.string().nullable().default(null)}).parse(req.body);
    const w=db.prepare('SELECT * FROM wishes WHERE id=?').get(req.params.id);ensure(w,404,'心愿不存在');ensure(w.user_id!==req.user.id,403,'请由另一位管理成员处理自己的心愿');
    if(p.app_id)ensure(db.prepare(`SELECT 1 FROM apps a WHERE a.id=? AND a.status='published' AND ${pcMatch}`).get(p.app_id),422,'只能关联已发布的 PC 作品');
    if(p.status==='delivered')ensure(p.app_id,422,'已实现的心愿需要关联真实已发布作品');
    transaction(db,()=>{db.prepare('UPDATE wishes SET status=?,reply=?,app_id=?,updated_at=? WHERE id=?').run(p.status,p.reply,p.app_id,config.timestamp(),w.id);audit(db,config,req.user,'wish.review',w.id,p);notify(db,config,w.user_id,'你的软件心愿有新进展',p.reply,'/wishes?mine=1');});res.json({ok:true});
  });
  app.post('/api/admin/resources',auth,privileged,(req,res)=>{
    ensure(['admin','editor'].includes(req.user.role),403,'需要编辑权限');
    const p=z.object({id:z.string().optional(),slug:z.string().regex(/^[a-z0-9-]{3,80}$/),title:z.string().trim().min(3).max(100),kind:z.enum(['tool','learning','support','distribution']),audience:z.enum(['user','developer']),provider:z.string().trim().min(2).max(100),summary:z.string().trim().min(10).max(1000),url:safeUrl.refine(v=>!!v,'请提供官方资源链接'),tags:z.string().max(200),checked_at:z.iso.date(),enabled:z.boolean()}).parse(req.body);
    const key=p.id||id();ensure(!p.id||db.prepare('SELECT 1 FROM resources WHERE id=?').get(key),404,'资源不存在');ensure(!db.prepare('SELECT 1 FROM resources WHERE slug=? AND id<>?').get(p.slug,key),409,'资源链接标识已存在');
    transaction(db,()=>{db.prepare('INSERT INTO resources VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET slug=excluded.slug,title=excluded.title,kind=excluded.kind,audience=excluded.audience,provider=excluded.provider,summary=excluded.summary,url=excluded.url,tags=excluded.tags,checked_at=excluded.checked_at,enabled=excluded.enabled,updated_at=excluded.updated_at').run(key,p.slug,p.title,p.kind,p.audience,p.provider,p.summary,p.url,p.tags,p.checked_at,p.enabled?1:0,config.timestamp());audit(db,config,req.user,'resource.save',key,p);});res.json({id:key});
  });
  app.post('/api/admin/apps/:id/featured',auth,privileged,(req,res)=>{
    ensure(['admin','editor'].includes(req.user.role),403,'需要编辑权限');const p=z.object({featured:z.boolean()}).parse(req.body);const a=db.prepare("SELECT * FROM apps WHERE id=? AND status='published'").get(req.params.id);ensure(a,404,'只能推荐已发布作品');
    transaction(db,()=>{db.prepare('UPDATE apps SET featured=? WHERE id=?').run(p.featured?1:0,a.id);audit(db,config,req.user,'app.featured',a.id,p);});res.json({ok:true});
  });
}
