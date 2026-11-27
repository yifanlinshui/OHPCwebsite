import { makeConfig } from './config.mjs';
import { openDatabase } from './db.mjs';
import { createApp } from './app.mjs';
import { settleRewards,notify } from './domain.mjs';
import { syncStore } from './store.mjs';
const config=makeConfig();const db=openDatabase(config);
// Recover interrupted checks after a process restart, retaining chunks for inspection.
db.prepare("UPDATE uploads SET status='failed',error='服务重启中断校验，请取消此任务后重新上传' WHERE status='checking'").run();
const server=createApp(db,config).listen(config.port,config.host,()=>console.log(`OHPC API: http://${config.host}:${config.port} (${config.production?'production':'local'})`));
let busy=false;
function notifyExpiredQuota(){const rows=db.prepare("SELECT c.id,c.user_id FROM claims c JOIN benefits b ON b.id=c.benefit_id WHERE c.status='fulfilled' AND b.kind='quota' AND c.expires_at<=?").all(config.timestamp());for(const c of rows){const key=`quota-expired:${c.id}`;if(!db.prepare('SELECT 1 FROM settings WHERE key=?').get(key)){notify(db,config,c.user_id,'额外上传额度已到期','已发布安装包继续保留；超过基础额度时暂停新上传。','/dashboard');db.prepare('INSERT INTO settings VALUES(?,?)').run(key,config.timestamp());}}}
const timer=setInterval(async()=>{if(busy)return;busy=true;try{settleRewards(db,config);notifyExpiredQuota();db.prepare('DELETE FROM sessions WHERE expires_at<?').run(config.timestamp());const sources=db.prepare("SELECT s.app_id FROM sources s JOIN apps a ON a.id=s.app_id WHERE s.enabled=1 AND a.status='published' AND (s.next_run IS NULL OR s.next_run<=?) LIMIT 5").all(config.timestamp());for(const s of sources)await syncStore(db,config,s.app_id);}catch(error){console.error('Background job:',error.message);}finally{busy=false;}},60000);timer.unref();
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{clearInterval(timer);server.close(()=>{db.close();process.exit(0);});});
