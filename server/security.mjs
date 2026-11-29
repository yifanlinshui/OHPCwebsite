import crypto from 'node:crypto';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { z } from 'zod';
const scrypt = promisify(crypto.scrypt);
export const id = () => crypto.randomUUID();
export const hash = value => crypto.createHash('sha256').update(value).digest('hex');
export function hashFile(file){const digest=crypto.createHash('sha256');const fd=fs.openSync(file,'r');const buffer=Buffer.alloc(1024**2);try{let read;while((read=fs.readSync(fd,buffer,0,buffer.length,null))>0)digest.update(buffer.subarray(0,read));return digest.digest('hex');}finally{fs.closeSync(fd);}}
export class HttpError extends Error { constructor(status,message) { super(message); this.status = status; } }
export const ensure = (condition,status,message) => { if(!condition) throw new HttpError(status,message); };
export const json = (value, fallback = []) => { try { return JSON.parse(value); } catch { return fallback; } };
export async function passwordHash(password) { const salt = crypto.randomBytes(16).toString('hex'); const key = await scrypt(password, salt, 64); return `${salt}:${key.toString('hex')}`; }
export async function passwordMatches(password, encoded) { const [salt,key] = encoded.split(':'); const actual=await scrypt(password,salt,64);const expected=Buffer.from(key,'hex');return actual.length===expected.length&&crypto.timingSafeEqual(actual,expected); }
export function parseCookies(req) { return Object.fromEntries((req.headers.cookie||'').split(';').filter(v=>v.includes('=')).map(v=>{const i=v.indexOf('=');return [v.slice(0,i).trim(),v.slice(i+1).trim()];})); }
export function cookie(res,name,value,config, maxAge=60*60*24*7) { res.append('Set-Cookie',`${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${config.production?'; Secure':''}`); }
export function visitor(req,res,config) {
  const cookies = parseCookies(req); const existing=cookies.ohpc_visitor||'';
  const [key,sig] = existing.split('.');
  const valid = key&&/^[a-f0-9]{32}$/.test(key)&&sig===crypto.createHmac('sha256',config.secret).update(key).digest('hex');
  const visitorKey=valid?key:crypto.randomBytes(16).toString('hex');
  if(!valid) cookie(res,'ohpc_visitor',`${visitorKey}.${crypto.createHmac('sha256',config.secret).update(visitorKey).digest('hex')}`,config,365*86400);
  req.actor=req.user?`user:${req.user.id}`:`anon:${hash(visitorKey)}`;
}
export const safeUrl = z.string().max(1000).refine(v=>{if(!v)return true;try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password&&!['localhost','127.0.0.1','::1'].includes(u.hostname);}catch{return false;}},'请输入有效 HTTPS 网址');
export const storeUrl = safeUrl.refine(v=>!v||new URL(v).hostname==='appgallery.huawei.com','商店链接必须属于 appgallery.huawei.com');
// 商店图片按原链接展示，不再复制到本站；只允许华为图片 CDN，避免任意外链和 SSRF 风险。
export const STORE_IMAGE=/^https:\/\/appimg-drcn\.dbankcdn\.com\/application\/[A-Za-z0-9._/-]+\.(?:png|jpg|jpeg|webp)$/;
const mediaImage=/^[a-f0-9-]+\.(?:png|jpg|webp)$/;
const imageRef=z.string().max(500).refine(v=>(mediaImage.test(v)||STORE_IMAGE.test(v))&&!/(^|\/)\.\.?(\/|$)/.test(v),'图片必须是本站上传的文件或华为应用商店图片链接');
export const appSchema=z.object({
  name:z.string().trim().min(2).max(60), bundle_name:z.string().trim().regex(/^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+$/).max(180),
  summary:z.string().trim().min(1).max(160), description:z.string().trim().min(20).max(12000), category_id:z.string().max(40),
  devices:z.array(z.enum(['pc','phone','tablet','watch','tv','openharmony'])).min(1).max(6).transform(v=>[...new Set(v)].sort()),
  app_type:z.enum(['native','ported','compatibility','web']).default('native'), pricing:z.enum(['free','paid','trial','subscription']).default('free'),
  license:z.string().max(100).default(''), source_url:safeUrl.default(''), store_url:storeUrl.default(''),
  is_student:z.boolean().default(false),school:z.string().max(100).default(''),icon_color:z.string().regex(/^#[a-fA-F0-9]{6}$/).default('#6453e8'),
  icon_key:z.union([z.literal(''),imageRef]).default(''),
  screenshots:z.array(imageRef).max(6).default([]), features:z.array(z.string().min(1).max(150)).max(6).default([]),
});
export const versionSchema=z.object({version_name:z.string().trim().min(1).max(40),version_code:z.number().int().positive(),channel:z.enum(['stable','test']),device:z.enum(['pc','phone','tablet','watch','tv','openharmony']),changelog:z.string().trim().min(10).max(5000),install_guide:z.string().trim().min(20).max(8000),install_method:z.enum(['developer','store','other']).default('developer'),pc_notes:z.string().max(4000).default('')});
export function publicUser(user) { if(!user)return null;return {id:user.id,name:user.name,email:user.email,role:user.role,bio:user.bio,school:user.school,is_student:!!user.is_student,created_at:user.created_at}; }
