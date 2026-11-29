let csrf='';
export function setCsrf(value:string){csrf=value;}
export async function api<T>(url:string,method='GET',body?:unknown):Promise<T>{
  const response=await fetch(`/api${url}`,{method,credentials:'same-origin',headers:{...(body!==undefined?{'Content-Type':'application/json'}:{}),...(method!=='GET'?{'X-CSRF-Token':csrf}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json().catch(()=>{throw new Error('服务连接暂时中断，请稍后刷新页面重试');});if(!response.ok)throw new Error(data.error||'请求失败');return data as T;
}
export async function uploadImage(file:File){const r=await fetch('/api/media',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-CSRF-Token':csrf},body:file});const data=await r.json();if(!r.ok)throw new Error(data.error);return data as {key:string;url:string};}
// 图片既可能是本站上传的 media key，也可能是华为应用商店 CDN 的绝对地址。
export const mediaSrc=(key:string)=>!key?'':/^https:\/\//i.test(key)?key:`/media/${key}`;
export type StorePreview={fields:{name?:string;bundle_name?:string;summary?:string;description?:string;store_url?:string};icon_url:string;screenshots:string[];source:{appId:string;packageName:string;traceId:string;fetchedAt:string};warnings:string[]};
export function uploadChunk(uploadId:string,index:number,blob:Blob,onProgress:(n:number)=>void,signal:AbortSignal){
  return new Promise<void>((resolve,reject)=>{const xhr=new XMLHttpRequest();xhr.open('PUT',`/api/uploads/${uploadId}/chunks/${index}`);xhr.setRequestHeader('Content-Type','application/octet-stream');xhr.setRequestHeader('X-CSRF-Token',csrf);xhr.upload.onprogress=e=>onProgress(e.loaded);xhr.onload=()=>{if(xhr.status>=200&&xhr.status<300)resolve();else {let message='分片上传失败';try{message=JSON.parse(xhr.responseText).error;}catch{/* non-JSON proxy response */}reject(new Error(message));}};xhr.onerror=()=>reject(new Error('网络连接中断，可继续上传'));xhr.onabort=()=>reject(new Error('已暂停上传'));const abort=()=>xhr.abort();signal.addEventListener('abort',abort,{once:true});xhr.onloadend=()=>signal.removeEventListener('abort',abort);if(signal.aborted){signal.removeEventListener('abort',abort);return reject(new Error('已暂停上传'));}xhr.send(blob);});
}
export const bytes=(n:number)=>n>=1024**3?`${(n/1024**3).toFixed(1)} GB`:n>=1024**2?`${(n/1024**2).toFixed(1)} MB`:`${(n/1024).toFixed(1)} KB`;
export const date=(v:string|null|undefined)=>v?new Date(v).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
export const labels:Record<string,string>={stale:'数据已过期',reversed:'已冲正',reversed_pending:'未结算撤销',superseded:'来源已替换',draft:'草稿',pending:'待审核',published:'已发布',rejected:'已退回',paused:'已暂停',passed:'通过',failed:'未通过',unavailable:'工具未配置',confirmed:'已到账',frozen:'已冻结',fulfilled:'已履约',cancelled:'已取消',approved:'已核验',received:'已收到',planned:'已规划',working:'处理中',fixed:'已修复',closed:'已关闭',resolved:'已处理',stable:'稳定版',test:'测试版',native:'原生应用',ported:'移植应用',compatibility:'兼容层应用',web:'网页应用',free:'免费',paid:'付费',trial:'试用',subscription:'订阅',pc:'鸿蒙 PC',phone:'手机',tablet:'平板',watch:'手表',tv:'智慧屏',openharmony:'OpenHarmony',quarantine:'隔离待审核',success:'同步成功',running:'同步中'};
