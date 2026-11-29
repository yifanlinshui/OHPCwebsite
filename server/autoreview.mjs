import { STORE_IMAGE } from './security.mjs';
import { transaction } from './db.mjs';
import { audit } from './domain.mjs';
import { fetchStorePreview, parseStoreUrl } from './appgallery.mjs';

// 自动审核只覆盖「纯商店条目」：没有上传 HAP 的应用，用商店页面信号做机器校验。
// 它验证的是「这条商店条目真实、在架、与提交资料一致、提交者名称与开发者一致」，
// 不能验证提交者是否真的拥有该应用，因此审核记录始终保留商店快照，便于人工追溯与撤销。

/** 归一化名称：全半角统一、去掉所有空白、大小写不敏感。 */
export function normalizeName(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, '').trim().toLowerCase();
}

/** 商店开发者主体名必须与用户名归一化后完全相等。 */
export function developerMatches(storeDeveloper, userName) {
  const a = normalizeName(storeDeveloper);
  const b = normalizeName(userName);
  return Boolean(a) && a === b;
}

const httpsUrl = (value) => {
  try {
    return new URL(String(value ?? '').trim()).protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * 逐条机器校验商店条目，返回检查清单。任一条不通过都不会自动发布，而是转人工。
 * check.id 会写进审核备注与审计记录，方便管理员直接看到卡在哪一步。
 */
export function checkStoreEntry(preview, app, ownerName) {
  const source = preview?.source || {};
  const fields = preview?.fields || {};
  const screenshots = Array.isArray(preview?.screenshots) ? preview.screenshots : [];
  const checks = [];
  const add = (id, label, ok, detail = '') => checks.push({ id, label, ok: Boolean(ok), detail });

  add('package', '包名与商店一致', normalizeName(source.packageName) === normalizeName(app.bundle_name), `商店=${source.packageName || '无'}，本站=${app.bundle_name || '无'}`);
  add('available', '商店允许下载安装', source.btnDisable === 0, `btnDisable=${source.btnDisable ?? '无'}，appPhase=${source.appPhase ?? '无'}`);
  add('risk', '商店无风控提示', !String(source.riskMessage || '').trim(), String(source.riskMessage || '').slice(0, 120));
  add('developer', '用户名与开发者主体一致', developerMatches(source.developer, ownerName), `商店=${source.developer || '无'}，用户名=${ownerName || '无'}`);
  add('name', '应用名称与商店一致', normalizeName(fields.name) && normalizeName(fields.name) === normalizeName(app.name), `商店=${fields.name || '无'}，本站=${app.name || '无'}`);
  add('summary', '商店提供一句话介绍', Boolean(String(fields.summary || '').trim()), '');
  add('description', '商店提供完整介绍', String(fields.description || '').trim().length >= 20, `长度=${[...String(fields.description || '').trim()].length}`);
  add('icon', '商店提供可信 CDN 图标', STORE_IMAGE.test(String(preview?.icon_url || '')), String(preview?.icon_url || '无'));
  add('screenshots', '商店提供截图', screenshots.length > 0 && screenshots.every((url) => STORE_IMAGE.test(url)), `数量=${screenshots.length}`);
  add('privacy', '商店提供隐私政策链接', httpsUrl(source.privacyUrl), String(source.privacyUrl || '无'));
  add('age', '商店提供年龄分级', Number.isInteger(source.minAge) && source.minAge >= 0 && source.minAge <= 18, `minAge=${source.minAge ?? '无'}`);

  return { passed: checks.every((c) => c.ok), checks };
}

/** 自动审核结论的审核备注文本。 */
export function autoReviewNote(preview, checks, ownerName) {
  const failed = checks.filter((c) => !c.ok);
  const stamp = new Date().toISOString();
  const head = failed.length
    ? `自动审核未通过（转人工）：${failed.map((c) => `${c.label}（${c.detail}）`).join('；')}`
    : '自动审核通过：商店链接校验全部通过';
  return [
    head,
    `开发者=${preview?.source?.developer || '无'}，用户名=${ownerName || '无'}`,
    `商店版本=${preview?.source?.versionCode || '无'}，分类=${preview?.source?.kindName || '无'}，权限=${preview?.source?.permissionCount ?? 0} 项`,
    `商店链接=${preview?.fields?.store_url || '无'}`,
    `traceId=${preview?.source?.traceId || '无'}，校验时间=${stamp}`,
  ].join(' · ');
}

/**
 * 提交审核时触发的自动审核。只有「纯商店条目」（没有任何版本记录）才走机器审核，
 * 上传过 HAP 的应用一律保持人工审核，因为包内容无法用商店页面证明。
 */
export async function autoReviewApp(db, config, app, user) {
  if (!app.store_url) return { status: 'skipped', reason: '没有商店链接，转人工审核' };
  if (!parseStoreUrl(app.store_url)) return { status: 'skipped', reason: '商店链接不是华为应用市场链接，转人工审核' };
  if (db.prepare('SELECT COUNT(*) AS n FROM versions WHERE app_id=?').get(app.id).n) return { status: 'skipped', reason: '已上传安装包，需人工审核包内容' };

  let preview;
  try {
    preview = await fetchStorePreview(app.store_url, { fetcher: config.appgalleryFetcher || globalThis.fetch, now: config.now });
  } catch (error) {
    const note = `自动审核未能读取商店页面：${error.message}（转人工）`;
    db.prepare('UPDATE apps SET review_note=?,updated_at=? WHERE id=?').run(note, config.timestamp(), app.id);
    audit(db, config, user, 'review.auto.error', app.id, { error: String(error.message || error) });
    return { status: 'manual', reason: note };
  }

  const { passed, checks } = checkStoreEntry(preview, app, user.name);
  const note = autoReviewNote(preview, checks, user.name);
  const details = { self: app.owner_id === user.id, auto: true, passed, checks, source: { ...preview.source, store_url: preview.fields?.store_url || '' } };
  transaction(db, () => {
    if (passed) db.prepare("UPDATE apps SET status='published',review_note=?,updated_at=?,published_at=COALESCE(published_at,?) WHERE id=?").run(note, config.timestamp(), config.timestamp(), app.id);
    else db.prepare('UPDATE apps SET review_note=?,updated_at=? WHERE id=?').run(note, config.timestamp(), app.id);
    audit(db, config, user, passed ? 'review.auto' : 'review.auto.blocked', app.id, details);
  });
  return { status: passed ? 'published' : 'manual', note, checks };
}
