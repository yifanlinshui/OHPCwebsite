import crypto from 'node:crypto';
import { ensure, HttpError, STORE_IMAGE } from './security.mjs';

// 华为应用市场网页端详情接口。用户主动触发「解析商店链接」时才会请求；
// 商店数据定时同步仍走 server/store.mjs 的公开页面 adapter，两者互不影响。
const BASE = 'https://web-dra.hispace.dbankcloud.com';
const CLIENT_PACKAGE = 'com.huawei.hmsapp.appgallery';
const PREVIEW_TTL = 6 * 60 * 60 * 1000;
const JWT_LEAD = 60 * 1000;
const TIMEOUT = 20000;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

const PACKAGE_PATTERN = /^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+$/;
const APP_ID_PATTERN = /^C\d{6,}$/;

/** 只接受华为应用市场的标准 HTTPS 链接，返回包名或应用 ID。 */
export function parseStoreUrl(value) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'appgallery.huawei.com' || url.port || url.username || url.password) return null;
  const id = (url.searchParams.get('id') || '').trim();
  if (/^\/app\/detail\/?$/.test(url.pathname)) {
    if (PACKAGE_PATTERN.test(id)) return { packageName: id, appId: '' };
    if (APP_ID_PATTERN.test(id)) return { packageName: '', appId: id };
    return null;
  }
  const byId = url.pathname.match(/^\/app\/(C\d{6,})\/?$/);
  if (byId) return { packageName: '', appId: byId[1] };
  return null;
}

const text = (value) => String(value ?? '').trim();
const clip = (value, limit) => {
  const chars = [...value];
  return chars.length > limit ? chars.slice(0, limit).join('') : value;
};
const cdnImage = (value) => {
  const url = text(value);
  return url && STORE_IMAGE.test(url) ? url : '';
};

/** 把 page-detail 的卡片响应归一化成表单可用的预填值；不推断分类、设备、价格和应用类型。 */
export function normalizeDetail(data, { now = new Date() } = {}) {
  const page = data?.pages?.[0];
  const cards = {};
  for (const card of page?.data?.cardlist?.layoutData || []) cards[String(card?.type || '').split('.').pop()] = card;
  const first = (name) => cards[name]?.data?.[0]?.list?.[0] || null;
  const header = first('appdetailheaderunioncard') || {};
  const refs = header.refs_app || {};
  const intro = first('appdetailintrocard') || {};
  const preview = first('appdetailpreviewcard') || {};
  const about = first('appdetailaboutcard') || {};
  const warnings = [];

  const packageName = text(refs.packageName);
  ensure(PACKAGE_PATTERN.test(packageName), 422, '商店未返回有效的应用包名，无法预填');

  const fields = {};
  const name = clip(text(refs.name), 60);
  if (name.length >= 2) {
    fields.name = name;
    if (name !== text(refs.name)) warnings.push('应用名称超过 60 字，已截断，请核对');
  } else warnings.push('商店未提供有效的应用名称，请手动填写');

  fields.bundle_name = packageName;

  const memo = text(refs.memo);
  if (!memo) warnings.push('商店未提供一句话介绍，请手动填写');
  else {
    fields.summary = clip(memo, 160);
    if (fields.summary !== memo) warnings.push('一句话介绍超过 160 字，已截断，请核对');
  }

  const description = text(intro.appIntro);
  if (description.length < 20) warnings.push('商店介绍过短，未自动填写完整介绍');
  else {
    fields.description = clip(description, 12000);
    if (fields.description !== description) warnings.push('完整介绍超过 12000 字，已截断，请核对');
  }

  const appId = text(refs.appId);
  fields.store_url = APP_ID_PATTERN.test(appId)
    ? `https://appgallery.huawei.com/app/${appId}`
    : `https://appgallery.huawei.com/app/detail?id=${encodeURIComponent(packageName)}`;

  const icon = cdnImage(refs.icon);
  if (!icon && text(refs.icon)) warnings.push('商店图标地址不在受信任的图片 CDN 上，已跳过');

  const shots = [];
  const materials = [...(preview.multipleDeviceMaterials || [])].sort((a, b) => Number((b.deviceTypes || []).includes('0')) - Number((a.deviceTypes || []).includes('0')));
  for (const material of materials) {
    for (const shot of material.screenShots || []) {
      const url = cdnImage(shot.url);
      if (url && !shots.includes(url)) shots.push(url);
    }
  }
  if (!shots.length) warnings.push('商店未提供可用截图，请自行上传');
  else if (shots.length > 6) warnings.push('商店截图超过 6 张，只取前 6 张');

  if (text(refs.kindName)) warnings.push(`商店分类为「${text(refs.kindName)}」，本站分类请手动选择`);

  return {
    fields,
    icon_url: icon,
    screenshots: shots.slice(0, 6),
    source: {
      appId,
      packageName,
      versionCode: text(refs.versionCode),
      // 自动审核用到的商店信号：开发者主体、上架状态、年龄分级、风控提示、隐私政策与权限清单。
      // 开发者主体名在卡片 list 层级（header.developer），refs_app 里没有该字段。
      developer: text(header.developer || refs.developer),
      appPhase: Number.isFinite(Number(refs.appPhase)) ? Number(refs.appPhase) : null,
      // appPhase 语义未公开（抖音=9、律典=0 都是在架应用），改用下载按钮状态判断可下载。
      btnDisable: Number.isFinite(Number(refs.adaptInfo?.btnDisable)) ? Number(refs.adaptInfo.btnDisable) : null,
      minAge: Number.isFinite(Number(refs.minAge)) ? Number(refs.minAge) : null,
      riskMessage: text(intro.riskMessage),
      privacyUrl: text(about.appPrivacy?.privacyUrl),
      permissionCount: Array.isArray(about.appPermission?.permissionList) ? about.appPermission.permissionList.length : 0,
      kindName: text(refs.kindName),
      traceId: text(data?.['AG-TraceId'] || data?.traceId),
      fetchedAt: now.toISOString(),
    },
    warnings,
  };
}

function decodeExpiry(jwt) {
  const payload = String(jwt).split('.')[1] || '';
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return Number(claims.exp) * 1000 || 0;
  } catch {
    return 0;
  }
}

function createClient(fetcher) {
  const identity = crypto.randomUUID().replace(/-/g, '');
  const headers = {
    'User-Agent': USER_AGENT,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/plain, */*',
    Origin: 'https://appgallery.huawei.com',
    Referer: 'https://appgallery.huawei.com/',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Identity-Id': identity,
  };
  let token = null;

  const post = async (path, body, extra) => {
    let response;
    try {
      response = await fetcher(`${BASE}${path}`, {
        method: 'POST',
        headers: { ...headers, ...extra },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch {
      throw new HttpError(502, '暂时无法连接华为应用商店，请稍后重试或手动填写');
    }
    const raw = await response.text();
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      /* 非 JSON 响应按失败处理 */
    }
    return { status: response.status, data, trace: response.headers.get('ag-traceid') || '' };
  };

  const refresh = async () => {
    const r = await post('/edge/webedge/getInterfaceCode', { params: {}, zone: '', locale: 'zh' }, {
      'Interface-Code': `null_${Date.now()}`,
      'Net-Msg-Id': crypto.randomUUID().replace(/-/g, ''),
    });
    ensure(r.status === 200 && typeof r.data === 'string', 502, `华为应用商店鉴权失败（HTTP ${r.status}）`);
    // 接口要求把签发时间戳附加在 JWT 之后，否则会返回 rtnCode 1002。
    token = { value: `${r.data}_${Date.now()}`, exp: decodeExpiry(r.data) };
  };

  const detail = async (target, locale, retried = false) => {
    if (!token || Date.now() > token.exp - JWT_LEAD) await refresh();
    const r = await post('/edge/harmony/page-detail', {
      pageNum: 1,
      pageSize: 100,
      // 包名走 webAgPackage，应用 ID（C 开头）走 webAgAppDetail；混用会返回 102 / 2020160101。
      pageId: target.packageName ? `webAgPackage|${target.packageName}` : `webAgAppDetail|${target.appId}`,
      clientPackage: CLIENT_PACKAGE,
      accountZone: 'CN',
      zone: '',
      locale,
    }, { 'Interface-Code': token.value, 'Net-Msg-Id': crypto.randomUUID().replace(/-/g, '') });
    if (!retried && (r.status === 403 || r.data?.rtnCode === 1002)) {
      token = null;
      return detail(target, locale, true);
    }
    const trace = r.trace || text(r.data?.['AG-TraceId']);
    ensure(r.status === 200 && r.data?.rtnCode === 0, r.status === 403 ? 502 : 422, `商店未返回该应用（${r.data?.rtnCode ?? `HTTP ${r.status}`}${trace ? `，trace ${trace}` : ''}）`);
    return r.data;
  };

  return { detail };
}

const cache = new Map();
let sharedClient = null;

/** 拉取并归一化应用商店资料。注入 fetcher 时（测试）不读写任何缓存。 */
export async function fetchStorePreview(value, { fetcher = globalThis.fetch, now = () => new Date(), locale = 'zh' } = {}) {
  const target = parseStoreUrl(value);
  ensure(target, 422, '请填写 https://appgallery.huawei.com/app/detail?id=包名 或 /app/应用ID 形式的链接');
  const shared = fetcher === globalThis.fetch;
  const cacheKey = `${target.packageName || target.appId}:${locale}`;
  const cached = shared ? cache.get(cacheKey) : null;
  if (cached && now().getTime() - cached.at < PREVIEW_TTL) return cached.preview;

  const client = shared ? (sharedClient ||= createClient(fetcher)) : createClient(fetcher);
  const preview = normalizeDetail(await client.detail(target, locale), { now: now() });
  if (shared) {
    cache.set(cacheKey, { at: now().getTime(), preview });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
  }
  return preview;
}