import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { makeConfig } from '../server/config.mjs';
import { openDatabase } from '../server/db.mjs';
import { createApp } from '../server/app.mjs';
import { fetchStorePreview, normalizeDetail, parseStoreUrl } from '../server/appgallery.mjs';

const PACKAGE = 'com.ss.hm.ugc.aweme';
const APP_ID = 'C5765880207853570783';
const ICON = `https://appimg-drcn.dbankcdn.com/application/icon144/phone/2f1f586c15954272aa9df95a9c482326.webp`;
const shot = (n) => `https://appimg-drcn.dbankcdn.com/application/screenshut1/phone/shot-${n}.jpg`;

const detail = {
  rtnCode: 0, traceId: 'fixture-trace-1',
  pages: [{ data: { cardlist: { layoutData: [
    { type: 'appdetailheaderunioncard', data: [{ list: [{ refs_app: { name: '抖音', packageName: PACKAGE, memo: '记录美好生活，看见更大的世界', appId: APP_ID, kindName: '影视与直播', icon: ICON } }] }] },
    { type: 'appdetailintrocard', data: [{ list: [{ appIntro: '这是一段用于测试的完整应用介绍，长度足以通过最少二十字的校验要求。' }] }] },
    { type: 'appdetailpreviewcard', data: [{ list: [{ multipleDeviceMaterials: [
      { deviceTypes: ['4'], screenShots: [{ url: 'https://appimg-drcn.dbankcdn.com/application/screenshut2/tablet/tablet-1.jpg' }] },
      { deviceTypes: ['0'], screenShots: [...Array(7)].map((_, i) => ({ url: shot(i + 1) })) },
    ] }] }] },
  ] } } }],
};

function jwt(expSeconds) {
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds, sub: 'fixture' })).toString('base64url');
  return `eyJhbGciOiJIUzI1NiJ9.${payload}.signature`;
}

function fakeFetcher(handler) {
  const calls = [];
  const fetcher = async (url, options = {}) => {
    calls.push({ url: String(url), headers: options.headers || {}, body: options.body ? JSON.parse(options.body) : null });
    return handler(String(url), calls.length);
  };
  fetcher.calls = calls;
  return fetcher;
}

test('store url parsing stays inside appgallery huawei com', () => {
  assert.deepEqual(parseStoreUrl(`https://appgallery.huawei.com/app/detail?id=${PACKAGE}&channelId=SHARE&source=appshare`), { packageName: PACKAGE, appId: '' });
  assert.deepEqual(parseStoreUrl(`https://appgallery.huawei.com/app/${APP_ID}`), { packageName: '', appId: APP_ID });
  assert.deepEqual(parseStoreUrl(`https://appgallery.huawei.com/app/detail?id=${APP_ID}`), { packageName: '', appId: APP_ID });
  for (const bad of ['http://appgallery.huawei.com/app/detail?id=com.a.b', 'https://appgallery.huawei.com.evil.test/app/detail?id=com.a.b', 'https://user:pass@appgallery.huawei.com/app/detail?id=com.a.b', 'https://appgallery.huawei.com/app/detail?id=not-a-package', 'https://appgallery.huawei.com/', 'not a url']) {
    assert.equal(parseStoreUrl(bad), null, bad);
  }
});

test('detail normalization fills only safe fields and caps screenshots', () => {
  const preview = normalizeDetail(detail, { now: new Date('2026-10-10T04:00:00Z') });
  assert.equal(preview.fields.name, '抖音');
  assert.equal(preview.fields.bundle_name, PACKAGE);
  assert.equal(preview.fields.summary, '记录美好生活，看见更大的世界');
  assert.match(preview.fields.description, /完整应用介绍/);
  assert.equal(preview.fields.store_url, `https://appgallery.huawei.com/app/${APP_ID}`);
  assert.equal(preview.icon_url, ICON);
  assert.equal(preview.screenshots.length, 6);
  assert.equal(preview.screenshots[0], shot(1), '手机截图优先');
  assert.ok(preview.screenshots.every((url) => !url.includes('tablet')));
  assert.equal(preview.source.packageName, PACKAGE);
  assert.equal(preview.source.traceId, 'fixture-trace-1');
  assert.equal(preview.source.fetchedAt, '2026-10-10T04:00:00.000Z');
  assert.ok(preview.warnings.some((w) => w.includes('影视与直播')));
  assert.ok(preview.warnings.some((w) => w.includes('6 张')));
  // 分类、设备、价格、应用类型刻意不做推断。
  for (const key of ['category_id', 'devices', 'pricing', 'app_type']) assert.equal(preview.fields[key], undefined);
});

test('short or foreign content is skipped instead of guessed', () => {
  const preview = normalizeDetail({ rtnCode: 0, pages: [{ data: { cardlist: { layoutData: [
    { type: 'appdetailheaderunioncard', data: [{ list: [{ refs_app: { name: 'A', packageName: 'com.a.b', memo: '短', icon: 'https://evil.test/icon.webp' } }] }] },
  ] } } }] });
  assert.equal(preview.fields.name, undefined);
  assert.equal(preview.fields.summary, '短');
  assert.ok(!preview.warnings.some((w) => w.includes('8 字')), '短介绍不再告警');
  assert.equal(preview.icon_url, '');
  assert.deepEqual(preview.screenshots, []);
  assert.throws(() => normalizeDetail({ rtnCode: 0, pages: [{ data: { cardlist: { layoutData: [] } } }] }), /包名/);
});

test('interface code carries the required timestamp suffix and refreshes once on 403', async () => {
  let detail401 = 0;
  const fetcher = fakeFetcher((url, n) => {
    if (url.endsWith('/getInterfaceCode')) return Response.json(jwt(Math.floor(Date.now() / 1000) + 900));
    if (n === 2) { detail401 += 1; return Response.json({ rtnCode: 1002, rtnDesc: 'InterfaceCode Verification failed.' }, { status: 403 }); }
    return Response.json(detail);
  });
  const preview = await fetchStorePreview(`https://appgallery.huawei.com/app/detail?id=${PACKAGE}`, { fetcher });
  assert.equal(detail401, 1);
  assert.equal(preview.fields.name, '抖音');
  assert.equal(fetcher.calls.filter((c) => c.url.endsWith('/getInterfaceCode')).length, 2, '403 后重新取一次凭证');
  const detailCall = fetcher.calls.at(-1);
  assert.match(detailCall.headers['Interface-Code'], /_\d{13}$/);
  assert.equal(detailCall.headers.Origin, 'https://appgallery.huawei.com');
  assert.equal(detailCall.headers['Identity-Id'].length, 32);
  assert.equal(detailCall.body.pageId, `webAgPackage|${PACKAGE}`);
  assert.equal(detailCall.body.clientPackage, 'com.huawei.hmsapp.appgallery');
});

test('import endpoint requires auth, fills blank fields only and accepts store CDN images', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpc-store-'));
  const config = makeConfig({ dataDir: path.join(root, 'data'), jobs: false, appgalleryFetcher: fakeFetcher((url) => url.endsWith('/getInterfaceCode') ? Response.json(jwt(Math.floor(Date.now() / 1000) + 900)) : Response.json(detail)) });
  const db = openDatabase(config);
  const app = createApp(db, config);
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const agent = request.agent(app);
  const session = (await agent.post('/api/auth/register').send({ email: 'store@test.dev', name: '导入测试', password: 'correct-horse-29' }).expect(200)).body;
  const post = (url, body) => agent.post(url).set('X-CSRF-Token', session.csrf).set('Origin', config.clientOrigin).send(body);

  await request(app).post('/api/apps/store-preview').send({ url: `https://appgallery.huawei.com/app/detail?id=${PACKAGE}` }).expect(401);
  const preview = (await post('/api/apps/store-preview', { url: `https://appgallery.huawei.com/app/detail?id=${PACKAGE}&channelId=SHARE` }).expect(200)).body;
  assert.equal(preview.fields.bundle_name, PACKAGE);
  assert.ok(Array.isArray(preview.warnings));
  await post('/api/apps/store-preview', { url: `https://appgallery.huawei.com/app/detail?id=${PACKAGE}` }).expect(429);
  await post('/api/apps/store-preview', { url: 'https://appgallery.huawei.com/app/detail?id=com.other.app' }).expect(429);
  const otherAgent = request.agent(app);const other = await otherAgent.post('/api/auth/register').send({ email: 'foreign@test.dev', name: '外链测试', password: 'correct-horse-29' }).expect(200);
  await otherAgent.post('/api/apps/store-preview').set('X-CSRF-Token', other.body.csrf).set('Origin', config.clientOrigin).send({ url: 'https://example.com/app/detail?id=com.a.b' }).expect(422);

  const input = { name: preview.fields.name, bundle_name: PACKAGE, summary: preview.fields.summary, description: preview.fields.description, category_id: 'office', devices: ['pc'], store_url: preview.fields.store_url, icon_key: preview.icon_url, screenshots: preview.screenshots.slice(0, 2) };
  const created = (await post('/api/apps', input).expect(201)).body;
  assert.equal(created.icon_key, ICON);
  assert.equal(created.screenshots.length, 2);
  // 一句话介绍去掉 8 字下限：短介绍可以保存，空字符串仍然拒绝。
  const shortSummary = (await post('/api/apps', { ...input, bundle_name: 'com.short.summary', summary: '短' }).expect(201)).body;
  assert.equal(shortSummary.summary, '短');
  await post('/api/apps', { ...input, bundle_name: 'com.empty.summary', summary: '' }).expect(422);
  const csp = (await request(app).get('/api/bootstrap').expect(200)).headers['content-security-policy'];
  assert.match(csp, /img-src 'self' data: blob: https:\/\/appimg-drcn\.dbankcdn\.com/);
  await post('/api/apps', { ...input, bundle_name: 'com.other.app', icon_key: 'https://evil.example/icon.webp' }).expect(422);
  await post('/api/apps', { ...input, bundle_name: 'com.other.app', screenshots: ['https://appimg-drcn.dbankcdn.com/application/../secret.jpg'] }).expect(422);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM media').get().n, 0, '商店图片不写入本地 media');
});