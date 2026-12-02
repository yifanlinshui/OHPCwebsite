import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { makeConfig } from '../server/config.mjs';
import { openDatabase } from '../server/db.mjs';
import { createApp } from '../server/app.mjs';
import { checkStoreEntry, developerMatches, normalizeName } from '../server/autoreview.mjs';
import { fetchStorePreview } from '../server/appgallery.mjs';

const PACKAGE = 'com.ss.hm.ugc.aweme';
const APP_ID = 'C5765880207853570783';
const DEVELOPER = '北京微播视界科技有限公司';
const ICON = 'https://appimg-drcn.dbankcdn.com/application/icon144/phone/icon-1.webp';
const shot = (n) => `https://appimg-drcn.dbankcdn.com/application/screenshut1/phone/shot-${n}.jpg`;

const detail = (overrides = {}) => ({
  rtnCode: 0, traceId: 'auto-trace-1',
  pages: [{ data: { cardlist: { layoutData: [
    { type: 'appdetailheaderunioncard', data: [{ list: [{ developer: overrides.developer ?? DEVELOPER, refs_app: {
      name: '抖音', packageName: PACKAGE, memo: '记录美好生活，看见更大的世界', appId: APP_ID, versionCode: '410306',
      kindName: '影视与直播', appPhase: 9, minAge: 16, icon: ICON, adaptInfo: { btnDisable: overrides.btnDisable ?? 0 }, ...overrides.header,
    } }] }] },
    { type: 'appdetailintrocard', data: [{ list: [{ appIntro: '这是一段用于测试的完整应用介绍，长度足以通过最少二十字的校验要求。', riskMessage: overrides.riskMessage || '' }] }] },
    { type: 'appdetailpreviewcard', data: [{ list: [{ multipleDeviceMaterials: [{ deviceTypes: ['0'], screenShots: [1, 2, 3].map((n) => ({ url: shot(n) })) }] }] }] },
    { type: 'appdetailaboutcard', data: [{ list: [{ appPermission: { permissionList: [{ title: '相机' }] }, appPrivacy: { privacyUrl: overrides.privacyUrl || 'https://www.douyin.com/agreements/?id=1' } }] }] },
  ] } } }],
});

function jwt(expSeconds) {
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds, sub: 'fixture' })).toString('base64url');
  return `eyJhbGciOiJIUzI1NiJ9.${payload}.signature`;
}

function fakeFetcher(payload) {
  return async (url) => {
    if (String(url).endsWith('/getInterfaceCode')) return Response.json(jwt(Math.floor(Date.now() / 1000) + 900));
    return Response.json(payload);
  };
}

async function setup(t, payload = detail()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpc-auto-'));
  const config = makeConfig({ dataDir: path.join(root, 'data'), jobs: false, appgalleryFetcher: fakeFetcher(payload) });
  const db = openDatabase(config);
  const app = createApp(db, config);
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const account = async (email, name) => {
    const agent = request.agent(app);
    const r = await agent.post('/api/auth/register').send({ email, name, password: 'correct-horse-29' }).expect(200);
    return {
      agent, user: r.body.user, csrf: r.body.csrf,
      post: (url, body = {}) => agent.post(url).set('X-CSRF-Token', r.body.csrf).set('Origin', config.clientOrigin).send(body),
      patch: (url, body) => agent.patch(url).set('X-CSRF-Token', r.body.csrf).set('Origin', config.clientOrigin).send(body),
    };
  };
  return { root, config, db, app, account };
}

const storeApp = (extra = {}) => ({
  name: '抖音', bundle_name: PACKAGE, summary: '记录美好生活，看见更大的世界',
  description: '商店搬运的条目，本身不提供安装包，只跳转到华为应用市场下载。',
  category_id: 'media', devices: ['phone'], app_type: 'native', pricing: 'free',
  store_url: `https://appgallery.huawei.com/app/${APP_ID}`, ...extra,
});

test('name matching is normalized but strict about content', () => {
  assert.equal(normalizeName('  北京 微播视界科技 有限公司 '), '北京微播视界科技有限公司');
  assert.equal(normalizeName('ＢＥＩＪＩＮＧ'), 'beijing');
  assert.equal(developerMatches('北京微播视界科技有限公司', '北京微播视界科技有限公司'), true);
  assert.equal(developerMatches(' 北京微播视界科技有限公司 ', '北京微播视界科技有限公司'), true);
  assert.equal(developerMatches('北京微播视界科技有限公司', '北京微播视界'), false);
  assert.equal(developerMatches('北京微播视界科技有限公司', 'lishuo'), false);
  assert.equal(developerMatches('', ''), false);
});

test('check list flags every missing store signal', () => {
  const app = { name: '抖音', bundle_name: PACKAGE };
  const preview = {
    fields: { name: '抖音', summary: '记录美好生活', description: '一段足够长的介绍文字用于通过二十字下限的检查。', store_url: 'https://appgallery.huawei.com/app/C1' },
    icon_url: ICON, screenshots: [shot(1)],
    source: { packageName: PACKAGE, appPhase: 0, btnDisable: 0, riskMessage: '', developer: DEVELOPER, privacyUrl: 'https://a.example/p', minAge: 16 },
  };
  assert.equal(checkStoreEntry(preview, app, DEVELOPER).passed, true);
  const risk = checkStoreEntry({ ...preview, source: { ...preview.source, riskMessage: '该应用存在风险' } }, app, DEVELOPER);
  assert.equal(risk.passed, false);
  assert.equal(risk.checks.find((c) => c.id === 'risk').ok, false);
  const disabled = checkStoreEntry({ ...preview, source: { ...preview.source, btnDisable: 1 } }, app, DEVELOPER);
  assert.equal(disabled.checks.find((c) => c.id === 'available').ok, false);
  const stranger = checkStoreEntry(preview, app, 'lishuo');
  assert.equal(stranger.checks.find((c) => c.id === 'developer').ok, false);
});

test('submit runs store checks and keeps entry pending for manual review even when developer name matches', async (t) => {
  const e = await setup(t);
  const owner = await e.account('owner@auto.test', DEVELOPER);
  const created = (await owner.post('/api/apps', storeApp()).expect(201)).body;
  const submitted = (await owner.post(`/api/apps/${created.id}/submit`).expect(200)).body;
  assert.equal(submitted.auto.status, 'manual');
  assert.equal(submitted.auto.passed, true);
  assert.equal(submitted.auto.checks.every((c) => c.ok), true);
  const row = e.db.prepare('SELECT status,review_note,ownership_verified,published_at FROM apps WHERE id=?').get(created.id);
  assert.equal(row.status, 'pending');
  assert.match(row.review_note, /商店自动校验通过（待人工复核）/);
  assert.equal(row.published_at, null);
  assert.equal(row.ownership_verified, 0, '机器校验不代表归属已验证');
  const record = e.db.prepare("SELECT details FROM audits WHERE action='review.auto' AND object_id=?").get(created.id);
  assert.equal(JSON.parse(record.details).passed, true);
  assert.equal((await request(e.app).get('/api/apps')).body.total, 0, '需人工复核后才公开');
});

test('mismatched developer or unfinished store page falls back to manual review', async (t) => {
  const e = await setup(t);
  const owner = await e.account('owner@auto.test', 'lishuo');
  const created = (await owner.post('/api/apps', storeApp()).expect(201)).body;
  const submitted = (await owner.post(`/api/apps/${created.id}/submit`).expect(200)).body;
  assert.equal(submitted.auto.status, 'manual');
  const row = e.db.prepare('SELECT status,review_note FROM apps WHERE id=?').get(created.id);
  assert.equal(row.status, 'pending');
  assert.match(row.review_note, /开发者主体一致/);
  assert.match(row.review_note, new RegExp(DEVELOPER));
  assert.match(row.review_note, /转人工/);
  assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM audits WHERE action='review.auto.blocked'").get().n, 1);
  assert.equal((await request(e.app).get('/api/apps')).body.total, 0);
});

test('risk message or package mismatch keeps the entry pending', async (t) => {
  const riskEnv = await setup(t, detail({ riskMessage: '该应用存在安全风险，已限制分发' }));
  const riskOwner = await riskEnv.account('risk@auto.test', DEVELOPER);
  const riskApp = (await riskOwner.post('/api/apps', storeApp()).expect(201)).body;
  const riskSubmit = (await riskOwner.post(`/api/apps/${riskApp.id}/submit`).expect(200)).body;
  assert.equal(riskSubmit.auto.status, 'manual');
  assert.match(riskEnv.db.prepare('SELECT review_note FROM apps WHERE id=?').get(riskApp.id).review_note, /风控提示/);

  const pkgEnv = await setup(t);
  const pkgOwner = await pkgEnv.account('pkg@auto.test', DEVELOPER);
  const pkgApp = (await pkgOwner.post('/api/apps', storeApp({ bundle_name: 'com.other.app', name: '抖音' })).expect(201)).body;
  const pkgSubmit = (await pkgOwner.post(`/api/apps/${pkgApp.id}/submit`).expect(200)).body;
  assert.equal(pkgSubmit.auto.status, 'manual');
  assert.match(pkgEnv.db.prepare('SELECT review_note FROM apps WHERE id=?').get(pkgApp.id).review_note, /包名与商店一致/);
});

test('owner can withdraw a pending submission back to draft', async (t) => {
  const e = await setup(t);
  const owner = await e.account('owner@auto.test', 'lishuo');
  const created = (await owner.post('/api/apps', storeApp()).expect(201)).body;
  await owner.post(`/api/apps/${created.id}/submit`).expect(200);
  assert.equal(e.db.prepare('SELECT status FROM apps WHERE id=?').get(created.id).status, 'pending');
  await owner.post(`/api/apps/${created.id}/withdraw`).expect(200);
  const row = e.db.prepare('SELECT status,review_note FROM apps WHERE id=?').get(created.id);
  assert.equal(row.status, 'draft');
  assert.equal(row.review_note, '');
  assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM audits WHERE action='app.withdraw'").get().n, 1);
  await owner.post(`/api/apps/${created.id}/withdraw`).expect(409);
  const other = await e.account('other@auto.test', 'lishuo');
  await other.post(`/api/apps/${created.id}/withdraw`).expect(404);
});

test('apps with an uploaded package never skip human review', async (t) => {
  const e = await setup(t);
  const owner = await e.account('owner@auto.test', DEVELOPER);
  const created = (await owner.post('/api/apps', storeApp()).expect(201)).body;
  const version = (await owner.post(`/api/apps/${created.id}/versions`, {
    version_name: '1.0.0', version_code: 1, channel: 'stable', device: 'phone',
    changelog: '首次提交商店条目，用于验证自动审核的边界。',
    install_guide: '仅占位，不提供安装包文件，用于验证自动审核不会覆盖人工审核。',
    pc_notes: '',
  }).expect(201)).body;
  assert.ok(version.id);
  e.db.prepare("INSERT INTO assets(id,version_id,owner_id,file_rel,filename,size,sha256,metadata,check_status,signature_status,scan_status,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run('asset-1', version.id, owner.user.id, 'files/placeholder.hap', 'placeholder.hap', 1024, 'a'.repeat(64), '{}', 'passed', 'passed', 'passed', 'ready', e.config.timestamp());
  const submitted = (await owner.post(`/api/apps/${created.id}/submit`).expect(200)).body;
  assert.equal(submitted.auto.status, 'skipped');
  assert.match(submitted.auto.reason, /人工审核/);
  assert.equal(e.db.prepare('SELECT status FROM apps WHERE id=?').get(created.id).status, 'pending');
});

test('store fetch failure keeps the entry pending with the reason', async (t) => {
  const e = await setup(t);
  e.config.appgalleryFetcher = async () => { throw new Error('network down'); };
  const owner = await e.account('owner@auto.test', DEVELOPER);
  const created = (await owner.post('/api/apps', storeApp()).expect(201)).body;
  const submitted = (await owner.post(`/api/apps/${created.id}/submit`).expect(200)).body;
  assert.equal(submitted.auto.status, 'manual');
  assert.match(e.db.prepare('SELECT review_note FROM apps WHERE id=?').get(created.id).review_note, /未能读取商店页面/);
  assert.equal(e.db.prepare("SELECT COUNT(*) AS n FROM audits WHERE action='review.auto.error'").get().n, 1);
});

test('app id links use webAgAppDetail, package links use webAgPackage', async () => {
  const calls = [];
  const fetcher = async (url, options = {}) => {
    calls.push(options.body ? JSON.parse(options.body) : null);
    if (String(url).endsWith('/getInterfaceCode')) return Response.json(jwt(Math.floor(Date.now() / 1000) + 900));
    return Response.json(detail());
  };
  await fetchStorePreview(`https://appgallery.huawei.com/app/${APP_ID}`, { fetcher });
  await fetchStorePreview(`https://appgallery.huawei.com/app/detail?id=${PACKAGE}`, { fetcher });
  const pageIds = calls.filter((body) => body?.pageId).map((body) => body.pageId);
  assert.deepEqual(pageIds, [`webAgAppDetail|${APP_ID}`, `webAgPackage|${PACKAGE}`]);
});

test('preview still exposes the raw store signals used by auto review', async () => {
  const preview = await fetchStorePreview(`https://appgallery.huawei.com/app/${APP_ID}`, { fetcher: fakeFetcher(detail()) });
  assert.equal(preview.source.developer, DEVELOPER);
  assert.equal(preview.source.appPhase, 9);
  assert.equal(preview.source.minAge, 16);
  assert.equal(preview.source.btnDisable, 0);
  assert.equal(preview.source.developer, DEVELOPER);
  assert.equal(preview.source.privacyUrl, 'https://www.douyin.com/agreements/?id=1');
  assert.equal(preview.source.permissionCount, 1);
  assert.equal(preview.source.riskMessage, '');
});