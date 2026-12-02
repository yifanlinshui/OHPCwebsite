import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

export function openDatabase(config) {
  const db = new DatabaseSync(path.join(config.dataDir, 'ohpc.sqlite'));
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,password_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user',bio TEXT NOT NULL DEFAULT '',school TEXT NOT NULL DEFAULT '',is_student INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,csrf TEXT NOT NULL,expires_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS categories(id TEXT PRIMARY KEY,name TEXT NOT NULL,icon TEXT NOT NULL,description TEXT NOT NULL,position INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS apps(id TEXT PRIMARY KEY,slug TEXT UNIQUE NOT NULL,owner_id TEXT REFERENCES users(id),name TEXT NOT NULL,bundle_name TEXT NOT NULL,summary TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',category_id TEXT NOT NULL REFERENCES categories(id),devices TEXT NOT NULL,app_type TEXT NOT NULL DEFAULT 'native',pricing TEXT NOT NULL DEFAULT 'free',license TEXT NOT NULL DEFAULT '',source_url TEXT NOT NULL DEFAULT '',store_url TEXT NOT NULL DEFAULT '',store_status TEXT NOT NULL DEFAULT 'unknown',is_student INTEGER NOT NULL DEFAULT 0,school TEXT NOT NULL DEFAULT '',icon_color TEXT NOT NULL DEFAULT '#6453e8',icon_key TEXT NOT NULL DEFAULT '',screenshots TEXT NOT NULL DEFAULT '[]',features TEXT NOT NULL DEFAULT '[]',status TEXT NOT NULL DEFAULT 'draft',review_note TEXT NOT NULL DEFAULT '',ownership_verified INTEGER NOT NULL DEFAULT 0,featured INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,published_at TEXT);
  CREATE TABLE IF NOT EXISTS versions(id TEXT PRIMARY KEY,app_id TEXT NOT NULL REFERENCES apps(id),version_name TEXT NOT NULL,version_code INTEGER NOT NULL,channel TEXT NOT NULL,device TEXT NOT NULL,changelog TEXT NOT NULL,install_guide TEXT NOT NULL,pc_notes TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'draft',review_note TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,published_at TEXT,UNIQUE(app_id,device,channel,version_code));
  CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),version_id TEXT NOT NULL REFERENCES versions(id),filename TEXT NOT NULL,size INTEGER NOT NULL,chunk_size INTEGER NOT NULL,chunk_count INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'receiving',error TEXT NOT NULL DEFAULT '',asset_id TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS upload_chunks(upload_id TEXT NOT NULL REFERENCES uploads(id),chunk_index INTEGER NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,PRIMARY KEY(upload_id,chunk_index));
  CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,version_id TEXT NOT NULL REFERENCES versions(id),owner_id TEXT NOT NULL REFERENCES users(id),file_rel TEXT NOT NULL,filename TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,metadata TEXT NOT NULL,check_status TEXT NOT NULL,signature_status TEXT NOT NULL,scan_status TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'quarantine',review_evidence TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,UNIQUE(version_id,sha256));
  CREATE TABLE IF NOT EXISTS favorites(user_id TEXT NOT NULL REFERENCES users(id),app_id TEXT NOT NULL REFERENCES apps(id),created_at TEXT NOT NULL,PRIMARY KEY(user_id,app_id));
  CREATE TABLE IF NOT EXISTS follows(user_id TEXT NOT NULL REFERENCES users(id),app_id TEXT NOT NULL REFERENCES apps(id),created_at TEXT NOT NULL,PRIMARY KEY(user_id,app_id));
  CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,app_id TEXT NOT NULL REFERENCES apps(id),asset_id TEXT,actor TEXT NOT NULL,kind TEXT NOT NULL,task_id TEXT,created_at TEXT NOT NULL,UNIQUE(kind,task_id));
  CREATE INDEX IF NOT EXISTS events_app_kind_date ON events(app_id,kind,created_at);
  CREATE INDEX IF NOT EXISTS events_dedupe ON events(asset_id,actor,kind,created_at);
  CREATE TABLE IF NOT EXISTS download_tasks(id TEXT PRIMARY KEY,token_hash TEXT UNIQUE NOT NULL,asset_id TEXT NOT NULL REFERENCES assets(id),actor TEXT NOT NULL,expires_at TEXT NOT NULL,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS download_requests(id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES download_tasks(id),method TEXT NOT NULL,http_status INTEGER NOT NULL,bytes INTEGER NOT NULL DEFAULT 0,is_effective INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS feedback(id TEXT PRIMARY KEY,app_id TEXT NOT NULL REFERENCES apps(id),user_id TEXT NOT NULL REFERENCES users(id),version_id TEXT REFERENCES versions(id),type TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'received',reply TEXT NOT NULL DEFAULT '',fixed_version_id TEXT REFERENCES versions(id),created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS tests(id TEXT PRIMARY KEY,app_id TEXT NOT NULL REFERENCES apps(id),asset_id TEXT NOT NULL REFERENCES assets(id),tester_id TEXT NOT NULL REFERENCES users(id),device_model TEXT NOT NULL,system_version TEXT NOT NULL,checks TEXT NOT NULL,evidence TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',reviewer_id TEXT REFERENCES users(id),created_at TEXT NOT NULL,reviewed_at TEXT);
  CREATE TABLE IF NOT EXISTS content(id TEXT PRIMARY KEY,slug TEXT UNIQUE NOT NULL,title TEXT NOT NULL,summary TEXT NOT NULL,body TEXT NOT NULL,type TEXT NOT NULL,app_id TEXT REFERENCES apps(id),version_id TEXT REFERENCES versions(id),system_version TEXT NOT NULL DEFAULT '',status TEXT NOT NULL,author_id TEXT REFERENCES users(id),read_minutes INTEGER NOT NULL DEFAULT 3,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS collections(id TEXT PRIMARY KEY,slug TEXT UNIQUE NOT NULL,title TEXT NOT NULL,description TEXT NOT NULL,color TEXT NOT NULL,app_ids TEXT NOT NULL DEFAULT '[]',updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),title TEXT NOT NULL,body TEXT NOT NULL,link TEXT NOT NULL DEFAULT '',is_read INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ledger(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),app_id TEXT REFERENCES apps(id),event_key TEXT UNIQUE NOT NULL,rule TEXT NOT NULL,rule_version TEXT NOT NULL DEFAULT '1',points INTEGER NOT NULL,experience INTEGER NOT NULL,status TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,available_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS benefits(id TEXT PRIMARY KEY,title TEXT NOT NULL,description TEXT NOT NULL,cost INTEGER NOT NULL,kind TEXT NOT NULL,monthly_stock INTEGER NOT NULL,enabled INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS claims(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),benefit_id TEXT NOT NULL REFERENCES benefits(id),request_key TEXT NOT NULL,status TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,expires_at TEXT,UNIQUE(user_id,request_key));
  CREATE TABLE IF NOT EXISTS appeals(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),ledger_id TEXT NOT NULL REFERENCES ledger(id),body TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',reply TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS audits(id TEXT PRIMARY KEY,actor_id TEXT REFERENCES users(id),action TEXT NOT NULL,object_id TEXT NOT NULL,details TEXT NOT NULL,created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sources(app_id TEXT PRIMARY KEY REFERENCES apps(id),type TEXT NOT NULL DEFAULT 'public_page',enabled INTEGER NOT NULL DEFAULT 0,last_attempt TEXT,last_success TEXT,last_error TEXT NOT NULL DEFAULT '',next_run TEXT);
  CREATE TABLE IF NOT EXISTS sync_jobs(id TEXT PRIMARY KEY,app_id TEXT NOT NULL REFERENCES apps(id),status TEXT NOT NULL,error TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,completed_at TEXT);
  CREATE TABLE IF NOT EXISTS store_metrics(id TEXT PRIMARY KEY,app_id TEXT NOT NULL REFERENCES apps(id),metric TEXT NOT NULL,raw_value TEXT NOT NULL,value REAL,value_type TEXT NOT NULL,source TEXT NOT NULL,region TEXT NOT NULL,device TEXT NOT NULL,period TEXT NOT NULL,observed_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',evidence TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(app_id,metric,source,region,device,period,observed_at));
  CREATE TABLE IF NOT EXISTS rank_snapshots(id TEXT PRIMARY KEY,kind TEXT NOT NULL,scope TEXT NOT NULL,period TEXT NOT NULL,algorithm TEXT NOT NULL,entries TEXT NOT NULL,created_at TEXT NOT NULL,data_cutoff TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS media(key TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,size INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS app_changes(id TEXT PRIMARY KEY,app_id TEXT NOT NULL REFERENCES apps(id),user_id TEXT NOT NULL REFERENCES users(id),payload TEXT NOT NULL,status TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,reviewed_at TEXT);
  CREATE TABLE IF NOT EXISTS resources(id TEXT PRIMARY KEY,slug TEXT UNIQUE NOT NULL,title TEXT NOT NULL,kind TEXT NOT NULL,audience TEXT NOT NULL,provider TEXT NOT NULL,summary TEXT NOT NULL,url TEXT NOT NULL,tags TEXT NOT NULL,checked_at TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS wishes(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),category_id TEXT NOT NULL REFERENCES categories(id),title TEXT NOT NULL,body TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',reply TEXT NOT NULL DEFAULT '',app_id TEXT REFERENCES apps(id),created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS wish_votes(wish_id TEXT NOT NULL REFERENCES wishes(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL,PRIMARY KEY(wish_id,user_id));
  CREATE INDEX IF NOT EXISTS wishes_status ON wishes(status,created_at);
  CREATE INDEX IF NOT EXISTS versions_app ON versions(app_id,status);
  CREATE INDEX IF NOT EXISTS uploads_user ON uploads(user_id,status);
  CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id,status,created_at);
  CREATE INDEX IF NOT EXISTS snapshots_lookup ON rank_snapshots(kind,scope,period,created_at);
  CREATE INDEX IF NOT EXISTS apps_status ON apps(status,category_id);
  `);
  if(!db.prepare('PRAGMA table_info(versions)').all().some(c=>c.name==='install_method'))db.exec("ALTER TABLE versions ADD COLUMN install_method TEXT NOT NULL DEFAULT 'developer'");
  if(!db.prepare('PRAGMA table_info(media)').all().some(c=>c.name==='size'))db.exec('ALTER TABLE media ADD COLUMN size INTEGER NOT NULL DEFAULT 0');
  const categories = [
    ['office','办公效率','Files','让每一件小事，都更有效率。'], ['study','学习教育','GraduationCap','为学习找到合适的工具。'],
    ['dev','开发工具','Code2','为鸿蒙开发者准备的工作台。'], ['design','图像创作','Palette','把灵感变成看得见的作品。'],
    ['media','影音娱乐','Play','沉浸在喜欢的声音与画面。'], ['system','系统工具','Settings2','更好地管理你的电脑。'],
    ['network','网络协作','Globe','让信息和协作顺畅流动。'], ['ai','AI 与自动化','Sparkles','探索智能工具的更多可能。'],
    ['games','游戏娱乐','Gamepad2','在桌面上，留一点快乐。'], ['accessibility','辅助工具','Accessibility','让好用的软件属于每个人。'],
  ];
  const insert = db.prepare('INSERT OR IGNORE INTO categories VALUES(?,?,?,?,?)');
  categories.forEach((c,i)=>insert.run(...c,i));
  db.prepare("INSERT OR IGNORE INTO benefits VALUES('pc-test','PC 实测支持','申请一次人工实测支持，按设备与人力排队；不保证认证通过。',80,'test',10,1)").run();
  db.prepare("INSERT OR IGNORE INTO benefits VALUES('quota','额外 2 GB 上传额度','90 天有效；到期后已发布包保留，超额时仅暂停新上传。',100,'quota',20,1)").run();
  return db;
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const value = fn(); db.exec('COMMIT'); return value; } catch (error) { db.exec('ROLLBACK'); throw error; }
}
