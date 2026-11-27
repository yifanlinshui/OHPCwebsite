import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import {makeConfig} from '../server/config.mjs';
import {openDatabase} from '../server/db.mjs';
import {createApp} from '../server/app.mjs';

async function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ohpc-community-'));
  const config=makeConfig({production:false,dataDir:root,now:()=>new Date('2026-10-10T12:00:00Z')});
  const db=openDatabase(config);const app=createApp(db,config);
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
  const user=async(email,role='user')=>{
    const agent=request.agent(app);const r=await agent.post('/api/auth/register').send({email,name:'公开创作者',password:'test-community-2026'}).expect(200);
    db.prepare('UPDATE users SET role=? WHERE id=?').run(role,r.body.user.id);
    return {id:r.body.user.id,agent,post:(url,body={})=>agent.post(url).set('X-CSRF-Token',r.body.csrf).send(body)};
  };
  const publish=async(owner,reviewer,bundle,device='pc')=>{
    const a=(await owner.post('/api/apps',{name:'真实测试作品',bundle_name:bundle,summary:'这是用于独立自动测试的作品，不在正式数据库发布',description:'只有经过审核的记录才能公开，不提供模拟下载与安装包。',devices:[device],category_id:'office',source_url:`https://example.com/fixtures/${bundle}`}).expect(201)).body;
    await owner.post(`/api/apps/${a.id}/submit`).expect(200);
    await reviewer.post(`/api/admin/apps/${a.id}/review`,{action:'approve',ownership:true,note:'独立测试环境核验作者与作品资料，公开真实记录。'}).expect(200);return a;
  };
  return {db,config,app,user,publish};
}
const wish={title:'批量整理工作文件的软件',body:'每天需要对许多工作文件重命名，希望可以预览修改结果并支持取消操作。',category_id:'office'};

test('editorial seeds are useful, idempotent and do not invent applications',async t=>{
  const e=await setup(t);let b=(await request(e.app).get('/api/bootstrap').expect(200)).body;
  assert.equal(b.guides.length,12);assert.equal(b.collections.length,6);assert.equal(b.stats.apps,0);
  const resources=(await request(e.app).get('/api/resources').expect(200)).body;
  assert.equal(resources.total,6);assert.ok(resources.items.every(r=>new URL(r.url).protocol==='https:'));
  e.db.prepare("UPDATE content SET title='编辑维护的指南',body='编辑修改后不能被默认内容覆盖' WHERE slug='download-verification'").run();
  createApp(e.db,e.config);
  b=(await request(e.app).get('/api/bootstrap')).body;assert.equal(b.guides.length,12);
  assert.equal((await request(e.app).get('/api/guides/download-verification')).body.title,'编辑维护的指南');
  const scene=(await request(e.app).get('/api/collections/safe-download').expect(200)).body;
  assert.equal(scene.guides.length,2);assert.equal(scene.apps.length,0);
  const support=(await request(e.app).get('/api/resources?audience=user&kind=support').expect(200)).body;
  assert.equal(support.total,1);assert.equal(support.items[0].slug,'app-center');
});

test('discovery and featured listings use only published PC works and support author search',async t=>{
  const e=await setup(t);const owner=await e.user('author@community.test');const reviewer=await e.user('review@community.test','reviewer');const editor=await e.user('editor@community.test','editor');
  const pc=await e.publish(owner,reviewer,'com.community.pc');const phone=await e.publish(owner,reviewer,'com.community.phone','phone');
  await owner.post(`/api/admin/apps/${pc.id}/featured`,{featured:true}).expect(403);
  await reviewer.post(`/api/admin/apps/${pc.id}/featured`,{featured:true}).expect(403);
  await editor.post(`/api/admin/apps/${pc.id}/featured`,{featured:true}).expect(200);
  await editor.post(`/api/admin/apps/${phone.id}/featured`,{featured:true}).expect(200);
  const d=(await request(e.app).get('/api/discover').expect(200)).body;
  assert.deepEqual(d.latest.map(a=>a.id),[pc.id]);assert.deepEqual(d.featured.map(a=>a.id),[pc.id]);
  assert.equal(d.categories.find(c=>c.id==='office').app_count,1);assert.equal(d.counts.packages,0);
  assert.equal((await request(e.app).get('/api/apps?device=pc&featured=1').expect(200)).body.total,1);
  assert.equal((await request(e.app).get('/api/apps').query({device:'pc',q:'公开创作者'}).expect(200)).body.total,1);
  await reviewer.post(`/api/admin/apps/${pc.id}/review`,{action:'pause',note:'测试暂停作品以后门户不继续推荐该作品。'}).expect(200);
  const paused=(await request(e.app).get('/api/discover')).body;assert.equal(paused.latest.length,0);assert.equal(paused.featured.length,0);assert.equal(paused.ranking.entries.length,0);
});

test('developer directory excludes unpublished accounts and private email addresses',async t=>{
  const e=await setup(t);const owner=await e.user('private-email@community.test');await e.user('empty@community.test');const reviewer=await e.user('review@community.test','reviewer');
  await e.publish(owner,reviewer,'com.community.phone','phone');
  assert.equal((await request(e.app).get('/api/developers')).body.total,0);
  const d=(await request(e.app).get('/api/developers?device=all').expect(200)).body;
  assert.equal(d.total,1);assert.equal(d.items[0].id,owner.id);assert.equal(d.items[0].apps.length,1);
  assert.ok(!JSON.stringify(d).includes('private-email'));assert.ok(!('email'in d.items[0]));
  assert.equal((await request(e.app).get('/api/developers').query({device:'all',q:'不存在的作者'})).body.total,0);
});

test('resources require editorial permissions, safe URLs and respect hidden status',async t=>{
  const e=await setup(t);const editor=await e.user('editor@community.test','editor');const reviewer=await e.user('review@community.test','reviewer');const member=await e.user('member@community.test');
  const item=(await request(e.app).get('/api/resources')).body.items[0];const p={...item,enabled:false};
  await member.post('/api/admin/resources',p).expect(403);await reviewer.post('/api/admin/resources',p).expect(403);
  await editor.post('/api/admin/resources',{...p,url:'javascript:alert(1)'}).expect(422);
  await editor.post('/api/admin/resources',{...p,checked_at:'2026-99-99'}).expect(422);
  await editor.post('/api/admin/resources',p).expect(200);
  assert.equal((await request(e.app).get('/api/resources')).body.total,5);createApp(e.db,e.config);
  assert.equal((await request(e.app).get('/api/resources')).body.total,5);
  assert.equal((await member.agent.get('/api/admin/community')).status,403);
  assert.equal((await request(e.app).get('/api/resources').query({q:'不存在资源'})).body.total,0);
});

test('wishes are moderated, private while pending, deduplicated and rate limited',async t=>{
  const e=await setup(t);const owner=await e.user('owner@community.test','editor');const other=await e.user('other@community.test');
  await request(e.app).post('/api/wishes').send(wish).expect(401);
  const w=(await owner.post('/api/wishes',wish).expect(201)).body;
  assert.equal((await request(e.app).get('/api/wishes')).body.total,0);
  await request(e.app).get('/api/wishes?mine=1').expect(401);
  assert.equal((await owner.agent.get('/api/wishes?mine=1')).body.items[0].status,'pending');
  assert.equal((await other.agent.get('/api/wishes?mine=1')).body.total,0);
  await owner.post('/api/wishes',wish).expect(409);
  await owner.post(`/api/admin/wishes/${w.id}`,{status:'open',reply:'自己的需求请由另外一位管理成员审核。'}).expect(403);
  for(let i=0;i<4;i++)await owner.post('/api/wishes',{...wish,title:`另一条具体的软件心愿 ${i}`}).expect(201);
  await owner.post('/api/wishes',{...wish,title:'一天内的第六条具体软件心愿'}).expect(429);
});

test('wishlist votes are idempotent and progress links require real published PC works',async t=>{
  const e=await setup(t);const owner=await e.user('owner@community.test');const voter=await e.user('voter@community.test');const reviewer=await e.user('review@community.test','reviewer');
  const w=(await owner.post('/api/wishes',wish)).body;
  await voter.post(`/api/wishes/${w.id}/vote`,{enabled:true}).expect(409);
  await reviewer.post(`/api/admin/wishes/${w.id}`,{status:'open',reply:'需求明确且符合电脑软件使用场景，开放征集。'}).expect(200);
  for(let i=0;i<2;i++)await voter.post(`/api/wishes/${w.id}/vote`,{enabled:true}).expect(200);
  assert.equal((await request(e.app).get('/api/wishes')).body.items[0].votes,1);
  await owner.post(`/api/wishes/${w.id}/vote`,{enabled:true}).expect(200);
  await voter.post(`/api/wishes/${w.id}/vote`,{enabled:false}).expect(200);
  assert.equal((await request(e.app).get('/api/wishes')).body.items[0].votes,1);
  await reviewer.post(`/api/admin/wishes/${w.id}`,{status:'delivered',reply:'暂时没有真实作品，不能将心愿标记为已实现。'}).expect(422);
  const phone=await e.publish(owner,reviewer,'com.community.phone','phone');const pc=await e.publish(owner,reviewer,'com.community.pc');
  await reviewer.post(`/api/admin/wishes/${w.id}`,{status:'delivered',reply:'手机作品不能替代电脑软件需求的实现。',app_id:phone.id}).expect(422);
  await reviewer.post(`/api/admin/wishes/${w.id}`,{status:'delivered',reply:'关联已审核发布的电脑作品，请在详情页核对适用范围。',app_id:pc.id}).expect(200);
  const delivered=(await request(e.app).get('/api/wishes?status=delivered')).body.items[0];assert.equal(delivered.app.id,pc.id);
  await voter.post(`/api/wishes/${w.id}/vote`,{enabled:true}).expect(409);
  assert.equal(e.db.prepare('SELECT COUNT(*) AS n FROM wish_votes WHERE wish_id=?').get(w.id).n,1);
  const reopened=openDatabase(e.config);try{assert.equal(reopened.prepare('SELECT status FROM wishes WHERE id=?').get(w.id).status,'delivered');assert.equal(reopened.prepare('SELECT COUNT(*) AS n FROM wish_votes WHERE wish_id=?').get(w.id).n,1);}finally{reopened.close();}
  assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND title='你的软件心愿有新进展'").get(owner.id).n,2);
  assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE event_key LIKE 'wish:%'").get().n,0);
});
