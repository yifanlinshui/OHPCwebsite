import { id,ensure } from './security.mjs';
import { audit } from './domain.mjs';

// 定时同步只读华为的公开页面：不跟随跳转、不复用登录态。
// 用户主动点「从商店链接自动填写」时的资料预填走 server/appgallery.mjs 的商店接口，两者互不影响。
export async function fetchPublicMetrics(url,fetcher=fetch) {
  const parsed=new URL(url);ensure(parsed.protocol==='https:'&&parsed.hostname==='appgallery.huawei.com'&&!parsed.port&&!parsed.username&&!parsed.password,422,'只支持华为应用商店标准 HTTPS 链接');
  const response=await fetcher(parsed.href,{redirect:'manual',signal:AbortSignal.timeout(15000),headers:{'User-Agent':'OHPC-Metadata/1.0','Accept':'text/html'}});
  ensure(response.ok,502,`商店页面返回 ${response.status}；不跟随跳转`);
  let html='';let bytes=0;for await(const chunk of response.body){bytes+=chunk.length;ensure(bytes<=2*1024**2,502,'商店页面过大');html+=Buffer.from(chunk).toString('utf8');}
  const metrics=[];
  for(const match of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)){
    let data;try{data=JSON.parse(match[1]);}catch{continue;}
    const entries=Array.isArray(data)?data:data['@graph']||[data];
    for(const entry of entries){
      if(!['SoftwareApplication','MobileApplication'].includes(entry['@type']))continue;
      const rating=Number(entry.aggregateRating?.ratingValue);if(rating>0&&rating<=5)metrics.push({metric:'rating',value:rating,raw_value:String(entry.aggregateRating.ratingValue),value_type:'exact'});
      const counters=Array.isArray(entry.interactionStatistic)?entry.interactionStatistic:[entry.interactionStatistic];
      for(const c of counters){if(c&&String(c.interactionType?.['@type']||c.interactionType||'').endsWith('DownloadAction')&&Number.isSafeInteger(Number(c.userInteractionCount))&&Number(c.userInteractionCount)>=0)metrics.push({metric:'downloads',value:Number(c.userInteractionCount),raw_value:String(c.userInteractionCount),value_type:'exact'});}
    }
  }
  ensure(metrics.length,502,'公开页面未提供可验证的下载量/评分字段；等待官方授权数据或人工证据');
  return metrics;
}
export async function syncStore(db,config,appId,fetcher=fetch) {
  const app=db.prepare('SELECT * FROM apps WHERE id=?').get(appId);ensure(app?.store_url,422,'请先填写华为应用商店链接');
  const source=db.prepare('SELECT * FROM sources WHERE app_id=?').get(appId);
  ensure(!source?.last_attempt||config.now()-new Date(source.last_attempt)>=1800000,429,'同步冷却中，30 分钟后可再次尝试');
  const jobId=id();db.prepare('INSERT INTO sync_jobs VALUES(?,?,?,?,?,?)').run(jobId,appId,'running','',config.timestamp(),null);
  db.prepare("INSERT INTO sources(app_id,enabled,last_attempt,next_run) VALUES(?,1,?,?) ON CONFLICT(app_id) DO UPDATE SET last_attempt=excluded.last_attempt,next_run=excluded.next_run").run(appId,config.timestamp(),new Date(config.now().getTime()+6*3600000).toISOString());
  try{
    const metrics=await fetchPublicMetrics(app.store_url,fetcher);
    for(const m of metrics)db.prepare('INSERT OR IGNORE INTO store_metrics VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id(),appId,m.metric,m.raw_value,m.value,m.value_type,'华为商店公开结构化页面','未注明','未注明','累计',config.timestamp(),'approved',app.store_url,config.timestamp());
    db.prepare("UPDATE sources SET last_success=?,last_error='' WHERE app_id=?").run(config.timestamp(),appId);
    db.prepare("UPDATE apps SET store_status='available' WHERE id=?").run(appId);
    db.prepare("UPDATE sync_jobs SET status='success',completed_at=? WHERE id=?").run(config.timestamp(),jobId);
  }catch(error){
    db.prepare('UPDATE sources SET last_error=? WHERE app_id=?').run(error.message,appId);
    db.prepare("UPDATE apps SET store_status='unavailable' WHERE id=?").run(appId);
    db.prepare("UPDATE sync_jobs SET status='failed',error=?,completed_at=? WHERE id=?").run(error.message,config.timestamp(),jobId);
  }
  audit(db,config,null,'store.sync',appId,{jobId});return db.prepare('SELECT * FROM sync_jobs WHERE id=?').get(jobId);
}
