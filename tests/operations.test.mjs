import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { makeConfig } from '../server/config.mjs';
import { openDatabase } from '../server/db.mjs';
import { createApp } from '../server/app.mjs';
import { id } from '../server/security.mjs';
import { grant,balance,quota } from '../server/domain.mjs';
async function setup(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'ohpc-ops-'));const config=makeConfig({production:false,dataDir:root,now:()=>new Date('2026-10-10T12:00:00Z')});const db=openDatabase(config);const app=createApp(db,config);t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});const user=async(email,role='user')=>{const agent=request.agent(app);const r=await agent.post('/api/auth/register').send({email,name:'测试成员',password:'test-operations-2026'}).expect(200);db.prepare('UPDATE users SET role=? WHERE id=?').run(role,r.body.user.id);return{agent,id:r.body.user.id,csrf:r.body.csrf,post:(url,body={})=>agent.post(url).set('X-CSRF-Token',r.body.csrf).send(body)};};return{db,config,app,user};}
const info={name:'学生展示应用',bundle_name:'com.student.showcase',summary:'已经发布的学生应用展示资料测试',description:'只提供作品展示与正式来源，不伪造安装包或应用商店下载量。',category_id:'study',devices:['phone'],is_student:true,store_url:'https://appgallery.huawei.com/app/student-test'};
test('showcase, editorial, collections, favorites and role enforcement',async t=>{const e=await setup(t);const owner=await e.user('author@ops.test');const admin=await e.user('admin@ops.test','admin');const a=(await owner.post('/api/apps',info).expect(201)).body;await owner.post(`/api/apps/${a.id}/submit`).expect(200);await admin.post(`/api/admin/apps/${a.id}/review`,{action:'approve',ownership:true,note:'核对作品归属及正式商店链接，只有资料展示。'}).expect(200);assert.equal(balance(e.db,owner.id).pending,0);await owner.post(`/api/apps/${a.id}/favorite`,{enabled:true}).expect(200);await owner.post(`/api/apps/${a.id}/favorite`,{enabled:true}).expect(200);assert.equal((await owner.agent.get('/api/library')).body.length,1);await owner.post(`/api/apps/${a.id}/follow`,{enabled:true}).expect(200);await owner.post(`/api/apps/${a.id}/events`,{kind:'store_jump'}).expect(200);assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind='download'").get().n,0);await owner.post('/api/admin/content',{slug:'denied'}).expect(403);const article={slug:'new-guide',title:'新的鸿蒙使用教程',summary:'描述当前指南适用的版本与设备，避免错误安装。',body:'第一步\n说明使用条件与教程适用范围。\n\n第二步\n说明具体步骤和可能遇到的限制。',type:'guide',status:'published',read_minutes:4};await admin.post('/api/admin/content',article).expect(200);await request(e.app).get('/api/guides/new-guide').expect(200);await admin.post('/api/admin/collections',{slug:'student-set',title:'学生作品专题',description:'这里整理已经通过资料审核的学生作品。',color:'#eeccdd',app_ids:[a.id]}).expect(200);assert.equal((await request(e.app).get('/api/collections/student-set')).body.apps.length,1);assert.equal((await request(e.app).get('/api/apps?student=1&device=phone')).body.total,1);});
test('metric review is independent; lower bounds and stale observations excluded from exact ranks',async t=>{const e=await setup(t);const owner=await e.user('author@ops.test');const r1=await e.user('first@ops.test','reviewer');const r2=await e.user('second@ops.test','reviewer');const a=(await owner.post('/api/apps',info)).body;await owner.post(`/api/apps/${a.id}/submit`);await r1.post(`/api/admin/apps/${a.id}/review`,{action:'approve',ownership:true,note:'检查作品资料、版权授权及正式入口。'}).expect(200);const metric={app_id:a.id,metric:'downloads',raw_value:'10万+',value:100000,value_type:'lower_bound',source:'开发者授权报表',region:'中国大陆',device:'phone',period:'累计',observed_at:e.config.timestamp(),evidence:'授权提供的报表证据，仅用于验证下界数据不参与精确榜单。'};const m=(await r1.post('/api/admin/metrics',metric).expect(201)).body;await r1.post(`/api/admin/metrics/${m.id}/review`,{approved:true,note:'不能审核自己录入的指标数据。'}).expect(403);await r2.post(`/api/admin/metrics/${m.id}/review`,{approved:true,note:'已由独立人员核对授权及原始报表。'}).expect(200);assert.equal((await request(e.app).get('/api/rankings?kind=store&scope=students&device=phone')).body.entries.length,0);assert.equal((await request(e.app).get(`/api/apps/${a.id}`)).body.store_metrics[0].raw_value,'10万+');});
test('monthly caps and expired quota do not delete files',async t=>{const e=await setup(t);const user=await e.user('author@ops.test');for(let i=0;i<8;i++)grant(e.db,e.config,user.id,null,`test:${i}`,'测试奖励',100,'验证月上限');grant(e.db,e.config,user.id,null,'test:0','测试奖励',100);assert.equal(balance(e.db,user.id).pending,500);const claimId=id();e.db.prepare('INSERT INTO claims VALUES(?,?,?,?,?,?,?,?)').run(claimId,user.id,'quota','expired-test-key','fulfilled','额度已到期','2026-01-01T00:00:00Z','2026-02-01T00:00:00Z');assert.equal(quota(e.db,e.config,user.id).limit,e.config.userQuota);assert.equal(e.db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n,8);});
test('session expiry and revoked roles take effect on the server',async t=>{const e=await setup(t);const admin=await e.user('admin@ops.test','admin');const reviewer=await e.user('reviewer@ops.test','reviewer');await reviewer.agent.get('/api/admin').expect(200);await admin.agent.patch(`/api/admin/users/${reviewer.id}`).set('X-CSRF-Token',admin.csrf).send({role:'user'}).expect(200);await reviewer.agent.get('/api/admin').expect(401);e.db.prepare('UPDATE sessions SET expires_at=? WHERE user_id=?').run('2026-01-01T00:00:00Z',admin.id);await admin.agent.get('/api/admin').expect(401);});

test('published metadata changes require review and do not replace live data early',async t=>{const e=await setup(t);const owner=await e.user('author@ops.test');const reviewer=await e.user('reviewer@ops.test','reviewer');const a=(await owner.post('/api/apps',info)).body;await owner.post(`/api/apps/${a.id}/submit`);await reviewer.post(`/api/admin/apps/${a.id}/review`,{action:'approve',ownership:true,note:'检查学生作品的资料与分发归属信息。'}).expect(200);const changed={...info,name:'审核后的新名称',summary:'这是经过独立审核后才能显示的新应用简介'};await owner.agent.patch(`/api/apps/${a.id}`).set('X-CSRF-Token',owner.csrf).send(changed).expect(200);assert.equal((await request(e.app).get(`/api/apps/${a.id}`)).body.name,info.name);const c=e.db.prepare("SELECT * FROM app_changes WHERE app_id=? AND status='pending'").get(a.id);await reviewer.post(`/api/admin/changes/${c.id}`,{approved:true,note:'核对新资料保持真实，与作者的应用身份一致。'}).expect(200);assert.equal((await request(e.app).get(`/api/apps/${a.id}`)).body.name,changed.name);await reviewer.post(`/api/admin/changes/${c.id}`,{approved:true,note:'重复审核必须拒绝，不重复修改资料。'}).expect(404);});

test('reward revocation appends one compensating record and preserves original event',async t=>{const e=await setup(t);const owner=await e.user('author@ops.test');const admin=await e.user('admin@ops.test','admin');grant(e.db,e.config,owner.id,null,'original-verified-event','首个 PC 项目发布',100,'测试撤销账本');e.db.prepare("UPDATE ledger SET status='confirmed' WHERE event_key=?").run('original-verified-event');const l=e.db.prepare('SELECT * FROM ledger WHERE event_key=?').get('original-verified-event');await admin.post(`/api/admin/ledger/${l.id}`,{action:'revoke',note:'证据复核后撤销此项奖励，保留原流水并追加冲正。'}).expect(200);await admin.post(`/api/admin/ledger/${l.id}`,{action:'revoke',note:'重复撤销不能再次扣除同一事件的贡献。'}).expect(409);assert.equal(balance(e.db,owner.id).available,0);assert.equal(balance(e.db,owner.id).experience,0);assert.equal(e.db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n,2);assert.equal(e.db.prepare('SELECT points FROM ledger WHERE event_key=?').get(`reversal:${l.id}`).points,-100);});

test('developer works include non-students while student labels and legacy scopes stay optional',async t=>{
  const e=await setup(t);
  const owner=await e.user('creator@ops.test');
  const reviewer=await e.user('reviewer@ops.test','reviewer');
  const student=(await owner.post('/api/apps',info).expect(201)).body;
  const independent=(await owner.post('/api/apps',{...info,name:'独立开发者作品',bundle_name:'com.independent.showcase',is_student:false}).expect(201)).body;
  const draft=(await owner.post('/api/apps',{...info,name:'未发布的团队作品',bundle_name:'com.team.draft',is_student:false}).expect(201)).body;
  for(const a of [student,independent]){
    await owner.post(`/api/apps/${a.id}/submit`).expect(200);
    await reviewer.post(`/api/admin/apps/${a.id}/review`,{action:'approve',ownership:true,note:'核验作者与作品归属，学生身份不作为发布门槛。'}).expect(200);
  }
  const catalog=(await request(e.app).get('/api/apps?device=all').expect(200)).body;
  assert.deepEqual(new Set(catalog.items.map(a=>a.id)),new Set([student.id,independent.id]));
  const optionalTag=(await request(e.app).get('/api/apps?device=all&student=1').expect(200)).body;
  assert.deepEqual(optionalTag.items.map(a=>a.id),[student.id]);
  for(const kind of ['downloads','heat']){
    const rank=(await request(e.app).get(`/api/rankings?kind=${kind}&scope=works&device=phone`).expect(200)).body;
    assert.equal(rank.scope,'works:phone');
    assert.deepEqual(new Set(rank.entries.map(a=>a.app_id)),new Set([student.id,independent.id]));
    assert.ok(!rank.entries.some(a=>a.app_id===draft.id));
    const legacy=(await request(e.app).get(`/api/rankings?kind=${kind}&scope=students&device=phone`).expect(200)).body;
    assert.equal(legacy.id,rank.id);
    assert.equal(legacy.scope,'works:phone');
  }
  assert.equal((await request(e.app).get('/api/rankings?scope=pc&device=pc').expect(200)).body.entries.length,0);
});
