import {useEffect,useRef,useState} from 'react';
import type {DragEvent as ReactDragEvent,FormEvent,ReactNode} from 'react';
import {Link,useNavigate,useParams} from 'react-router-dom';
import {Plus,ArrowRight,UploadCloud,FileArchive,Pause,Play,Download,CheckCircle2,Settings2,Bell,Gift,Award,Monitor,ExternalLink,RefreshCw,ChevronDown,Sparkles} from 'lucide-react';
import {api,uploadImage,uploadChunk,bytes,date,labels,setCsrf,mediaSrc,type StorePreview} from './api';
import {useApp,useData,Loading,ErrorBox,Status,Modal,AppIcon} from './components';
import type {AppItem,Dashboard,Version,Benefit,User} from './types';

export function AuthPage({register=false}:{register?:boolean}){const {reloadUser,toast}=useApp();const navigate=useNavigate();const [error,setError]=useState('');const [busy,setBusy]=useState(false);const submit=async(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();const f=new FormData(e.currentTarget);setBusy(true);try{const data=await api<{user:User;csrf:string}>(`/auth/${register?'register':'login'}`,'POST',{email:f.get('email'),password:f.get('password'),...(register?{name:f.get('name')}:{})});setCsrf(data.csrf);await reloadUser();toast(register?'欢迎加入 OHPC':'欢迎回来');navigate('/dashboard');}catch(e){setError((e as Error).message);}finally{setBusy(false);}};return <main className="auth-page page"><section className="auth-intro"><span className="eyebrow">BUILD SOMETHING GOOD</span><h1>你的作品，<br/>下一站是大家的桌面。</h1><p>在 OHPC，发布应用、获得反馈，<br/>和同样热爱鸿蒙的创作者一起成长。</p><div className="auth-illustration"><Monitor size={90} strokeWidth={1}/><span><FileArchive size={35}/></span></div></section><section className="panel auth-form"><span className="eyebrow">{register?'JOIN THE COMMUNITY':'WELCOME BACK'}</span><h2>{register?'注册创作者账号':'登录 OHPC'}</h2><p>{register?'从第一个作品开始，记录你的贡献。':'继续维护你的应用，看看新的反馈。'}</p><form className="form" onSubmit={submit}><ErrorBox error={error}/>{register&&<label>显示名称<input name="name" autoComplete="nickname" minLength={2} maxLength={40} required placeholder="大家怎么称呼你"/></label>}<label>邮箱<input name="email" type="email" autoComplete="email" maxLength={200} required placeholder="you@example.com"/></label><label>密码<input name="password" type="password" autoComplete={register?'new-password':'current-password'} minLength={register?10:1} maxLength={128} required placeholder={register?'至少 10 个字符':'输入密码'}/></label><button className="btn primary" disabled={busy}>{busy?'请稍候…':register?'创建账号':'登录'}<ArrowRight size={16}/></button></form><p className="auth-switch">{register?'已有账号？':'还没有账号？'}<Link to={register?'/login':'/register'}>{register?'去登录':'加入社区'}</Link></p>{register&&<small className="form-hint">本地版本不含邮箱验证和邮件找回，账号恢复由站点管理员处理。</small>}</section></main>;}

export function Publish(){const {toast}=useApp();const navigate=useNavigate();return <main className="page"><div className="page-heading"><span className="eyebrow">FROM PROJECT TO PRODUCT</span><h1>发布你的作品<span className="heading-dot">.</span></h1><p>先保存应用资料，再添加版本、上传 HAP 和申请审核。PC 安装与适配说明会跟随版本保留。</p></div><div className="publish-layout"><section className="panel"><AppForm onSave={a=>{toast('应用草稿已保存');navigate(`/dashboard/apps/${a.id}`);}}/></section><aside className="publish-aside"><div className="panel"><h3>作品发布的 4 个步骤</h3>{['介绍应用与分发授权','填写版本与 PC 适配','上传独立 HAP 包','审核通过后公开下载'].map((t,i)=><p key={t}><span className="step-number">{i+1}</span>{t}</p>)}</div><div className="note">仅展示已上架应用时，可提供正式商店链接后直接申请资料审核。站内下载统计从实际 HAP 传输开始。</div><Link to="/guides/publish" className="text-link">阅读发布须知<ExternalLink size={14}/></Link></aside></div></main>;}
const PACKAGE_PATTERN=/^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+$/;
const featureList=(value:string)=>value.split('\n').map(v=>v.trim()).filter(Boolean);
const isImageFile=(file:File)=>/^image\/(png|jpeg|webp)$/i.test(file.type);
const draftKey=(appId?:string)=>`ohpc:publish-draft:${appId||'new'}`;

type AppFields={name:string;bundle_name:string;summary:string;description:string;category_id:string;app_type:string;pricing:string;license:string;source_url:string;store_url:string;icon_color:string;school:string;is_student:boolean;features:string;devices:string[]};

const fieldsFrom=(initial?:AppItem):AppFields=>({
  name:initial?.name||'',bundle_name:initial?.bundle_name||'',summary:initial?.summary||'',description:initial?.description||'',
  category_id:initial?.category_id||'office',app_type:initial?.app_type||'native',pricing:initial?.pricing||'free',
  license:initial?.license||'',source_url:initial?.source_url||'',store_url:initial?.store_url||'',
  icon_color:initial?.icon_color||'#6453e8',school:initial?.school||'',is_student:!!initial?.is_student,
  features:(initial?.features||[]).join('\n'),devices:initial?.devices?.length?initial.devices:['pc'],
});

// 与服务端 appSchema 保持一致的中文校验，避免提交后才看到 Zod 英文报错。
const linkError=(value:string,store=false)=>{
  const raw=value.trim();if(!raw)return '';
  let url:URL;try{url=new URL(raw);}catch{return '请输入完整网址，例如 https://example.com';}
  if(url.protocol!=='https:')return '只接受 HTTPS 地址';
  if(url.username||url.password)return '网址不能包含账号或密码';
  if(store&&url.hostname!=='appgallery.huawei.com')return '链接必须属于 appgallery.huawei.com';
  return '';
};

const validateFields=(f:AppFields,screens:string[])=>{
  const errors:Record<string,string>={};
  const name=f.name.trim();if(name.length<2||name.length>60)errors.name='应用名称需 2–60 字';
  const bundle=f.bundle_name.trim();
  if(!bundle)errors.bundle_name='请填写唯一包名';
  else if(bundle.length>180)errors.bundle_name='包名最多 180 个字符';
  else if(!PACKAGE_PATTERN.test(bundle))errors.bundle_name='包名格式应类似 com.example.myapp';
  const summary=f.summary.trim();if(!summary)errors.summary='请填写一句话介绍';else if(summary.length>160)errors.summary='一句话介绍最多 160 字';
  const description=f.description.trim();if(description.length<20||description.length>12000)errors.description='完整介绍需 20–12000 字';
  if(!f.devices.length)errors.devices='至少选择一种支持设备';
  if(f.license.trim().length>100)errors.license='许可证最多 100 字';
  if(f.school.trim().length>100)errors.school='学校 / 团队最多 100 字';
  const features=featureList(f.features);
  if(features.length>6)errors.features='核心亮点最多 6 项';
  else if(features.some(v=>v.length>150))errors.features='每项亮点最多 150 字';
  const source=linkError(f.source_url);if(source)errors.source_url=source;
  const store=linkError(f.store_url,true);if(store)errors.store_url=store;
  if(screens.length>6)errors.screenshots='截图最多 6 张';
  return errors;
};

const FIELD_ORDER=['store_url','name','bundle_name','summary','description','features','icon_key','screenshots','category_id','app_type','pricing','devices','license','source_url','school'];

function FormSection({title,desc,open,onToggle,children}:{title:string;desc:string;open:boolean;onToggle:()=>void;children:ReactNode}){
  return <section className={`form-section${open?' open':''}`}>
    <button type="button" className="form-section-head" aria-expanded={open} onClick={onToggle}>
      <span><b>{title}</b><small>{desc}</small></span><ChevronDown size={16}/>
    </button>
    <div className="form-section-body" hidden={!open}>{children}</div>
  </section>;
}

export function AppForm({initial,onSave}:{initial?:AppItem;onSave:(a:AppItem)=>void}){
  const {boot}=useApp();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [form,setForm]=useState<AppFields>(()=>fieldsFrom(initial));
  const [icon,setIcon]=useState(initial?.icon_key||'');
  const [screens,setScreens]=useState<string[]>(initial?.screenshots||[]);
  const [errors,setErrors]=useState<Record<string,string>>({});
  const [imageError,setImageError]=useState('');
  const [dragOver,setDragOver]=useState('');
  const [dragIndex,setDragIndex]=useState<number|null>(null);
  const [openSections,setOpen] = useState({basic:true,media:true,dist:true});
  const [parsing,setParsing]=useState(false);
  const [parseError,setParseError]=useState('');
  const [notice,setNotice]=useState('');
  const [warnings,setWarnings]=useState<string[]>([]);
  const [draft,setDraft]=useState<{savedAt:string;fields:AppFields;icon:string;screens:string[]}|null>(null);
  const dirty=useRef(false);
  const attempted=useRef((initial?.store_url||'').trim());
  const bundleLocked=!!initial?.versions.length;

  const patch=(update:Partial<AppFields>)=>{
    dirty.current=true;
    setForm(current=>({...current,...update}));
    setErrors(current=>{
      if(!Object.keys(current).length)return current;
      const next={...current};let changed=false;
      for(const key of Object.keys(update))if(next[key]){delete next[key];changed=true;}
      return changed?next:current;
    });
  };
  const setIconKey=(value:string)=>{dirty.current=true;setIcon(value);};

  // 打开页面时检查本地是否留有未提交的草稿，交给用户决定恢复还是丢弃。
  useEffect(()=>{
    try{
      const raw=localStorage.getItem(draftKey(initial?.id));if(!raw)return;
      const saved=JSON.parse(raw) as {savedAt?:string;fields?:AppFields;icon?:string;screens?:string[]};
      if(!saved?.fields)return;
      const same=saved.fields.name===form.name&&saved.fields.summary===form.summary&&saved.fields.description===form.description&&(saved.icon||'')===icon&&JSON.stringify(saved.screens||[])===JSON.stringify(screens);
      if(same)return;
      setDraft({savedAt:saved.savedAt||'',fields:{...fieldsFrom(initial),...saved.fields},icon:saved.icon||'',screens:Array.isArray(saved.screens)?saved.screens:[]});
    }catch{/* 本地草稿损坏时直接忽略 */}
    // 仅在挂载时检查一次，避免覆盖用户正在编辑的内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);

  useEffect(()=>{
    if(!dirty.current)return;
    const timer=window.setTimeout(()=>{
      try{localStorage.setItem(draftKey(initial?.id),JSON.stringify({savedAt:new Date().toISOString(),fields:form,icon,screens}));}catch{/* 空间不足或隐私模式时静默失败 */}
    },800);
    return ()=>window.clearTimeout(timer);
  },[form,icon,screens]);

  const restoreDraft=()=>{
    if(!draft)return;
    setForm(draft.fields);setIcon(draft.icon);setScreens(draft.screens);setDraft(null);dirty.current=true;
  };
  const discardDraft=()=>{
    try{localStorage.removeItem(draftKey(initial?.id));}catch{/* ignore */}
    setDraft(null);
  };

  // 商店解析只补充空白字段，不改动用户已经填写的内容。
  const parseStore=async(raw:string,force=false)=>{
    const url=raw.trim();
    if(!url)return;
    if(!force&&attempted.current===url)return;
    if(!/^https:\/\/appgallery\.huawei\.com\//i.test(url)){if(force)setParseError('请粘贴 appgallery.huawei.com 上的应用链接');return;}
    attempted.current=url;
    setParsing(true);setParseError('');setNotice('');setWarnings([]);
    try{
      const preview=await api<StorePreview>('/apps/store-preview','POST',{url});
      const next={...form};
      const filled:string[]=[];
      if(!next.name.trim()&&preview.fields.name){next.name=preview.fields.name;filled.push('应用名称');}
      if(!next.bundle_name.trim()&&preview.fields.bundle_name){next.bundle_name=preview.fields.bundle_name;filled.push('唯一包名');}
      if(!next.summary.trim()&&preview.fields.summary){next.summary=preview.fields.summary;filled.push('一句话介绍');}
      if(!next.description.trim()&&preview.fields.description){next.description=preview.fields.description;filled.push('完整介绍');}
      if(preview.fields.store_url&&preview.fields.store_url!==next.store_url.trim()&&(!next.store_url.trim()||/\/app\/detail\?/i.test(next.store_url))){
        const hadUrl=!!next.store_url.trim();
        next.store_url=preview.fields.store_url;
        filled.push(hadUrl?'规范化商店链接':'商店链接');
      }
      let addedShots=0;
      if(preview.screenshots.length&&screens.length<6){
        const take=preview.screenshots.slice(0,6-screens.length);
        setScreens([...screens,...take]);addedShots=take.length;
        if(addedShots)filled.push(`${addedShots} 张截图`);
      }
      if(!icon&&preview.icon_url){setIconKey(preview.icon_url);filled.push('图标');}
      if(filled.length)dirty.current=true;
      setForm(next);
      attempted.current=preview.fields.store_url||url;
      setWarnings(preview.warnings);
      setNotice(filled.length
        ?`已填入：${filled.join('、')}。分类、支持设备、价格模式、应用类型需要你手动确认。`
        :'表单里已有内容，本次没有覆盖任何字段。分类、支持设备、价格模式、应用类型需要你手动确认。');
    }catch(e){
      setParseError((e as Error).message);
    }finally{
      setParsing(false);
    }
  };

  // 粘贴或修改链接后自动解析；离开输入框时立即补一次。
  useEffect(()=>{
    const url=form.store_url.trim();
    if(!/^https:\/\/appgallery\.huawei\.com\//i.test(url)||attempted.current===url)return;
    const timer=window.setTimeout(()=>{void parseStore(url);},600);
    return ()=>window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[form.store_url]);

  const uploadFiles=async(files:File[],kind:'icon'|'screens')=>{
    const images=files.filter(isImageFile);
    if(!images.length){setImageError('只支持 PNG、JPEG 或 WebP 图片');return;}
    setImageError('');
    if(kind==='icon'){dirty.current=true;await uploadImages(images.slice(0,1),'icon');return;}
    const room=6-screens.length;
    if(room<=0){setImageError('截图最多 6 张，请先移除一些再添加');return;}
    if(images.length>room)setImageError(`最多 6 张截图，多出的 ${images.length-room} 张已忽略`);
    dirty.current=true;
    await uploadImages(images.slice(0,room),'screens');
  };

  const uploadImages=async(files:File[],kind:'icon'|'screens')=>{
    setBusy(true);
    try{
      for(const file of files){
        const result=await uploadImage(file);
        if(kind==='icon')setIcon(result.key);
        else setScreens(current=>current.includes(result.key)||current.length>=6?current:[...current,result.key]);
      }
    }catch(e){
      setImageError((e as Error).message);
    }finally{
      setBusy(false);
    }
  };

  const dropHandlers=(kind:'icon'|'screens')=>({
    onDragOver:(e:ReactDragEvent<HTMLElement>)=>{if(!e.dataTransfer.types.includes('Files'))return;e.preventDefault();setDragOver(kind);},
    onDragLeave:()=>setDragOver(''),
    onDrop:(e:ReactDragEvent<HTMLElement>)=>{if(!e.dataTransfer.files.length)return;e.preventDefault();setDragOver('');void uploadFiles([...e.dataTransfer.files],kind);},
  });

  const moveShot=(from:number,to:number)=>{
    if(from===to||to<0||to>=screens.length)return;
    dirty.current=true;
    setScreens(current=>{
      const next=[...current];const [moved]=next.splice(from,1);next.splice(to,0,moved);return next;
    });
  };

  const focusField=(key:string)=>{
    const target=document.getElementById(`field-${key}`);
    target?.scrollIntoView({block:'center',behavior:'smooth'});
    (target as HTMLElement|null)?.focus({preventScroll:true});
  };

  const submit=async(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();
    setError('');
    const found=validateFields(form,screens);
    setErrors(found);
    const first=FIELD_ORDER.find(key=>found[key]);
    if(first){
      setOpen(current=>({...current,basic:true,media:true,dist:true}));
      window.requestAnimationFrame(()=>focusField(first));
      return;
    }
    setBusy(true);
    try{
      const input={...form,features:featureList(form.features),icon_key:icon,screenshots:screens};
      const saved=await api<AppItem>(initial?`/apps/${initial.id}`:'/apps',initial?'PATCH':'POST',input);
      try{localStorage.removeItem(draftKey(initial?.id));}catch{/* ignore */}
      onSave(saved);
    }catch(e){
      setError((e as Error).message);
    }finally{
      setBusy(false);
    }
  };

  const summaryLeft=160-form.summary.length;
  const descriptionLeft=12000-form.description.length;
  const featureCount=featureList(form.features).length;
  const featureTooLong=featureList(form.features).some(v=>v.length>150);

  return <form className="form app-form" noValidate onSubmit={submit}>
    <h2>{initial?'编辑应用资料':'让大家认识你的应用'}</h2>
    <ErrorBox error={error}/>
    {draft&&<div className="draft-banner" role="status"><b>发现未提交的草稿</b><span>保存于 {draft.savedAt?new Date(draft.savedAt).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'上次访问'}，恢复会覆盖当前表单内容。</span><div className="inline-actions"><button type="button" className="btn small" onClick={restoreDraft}>恢复草稿</button><button type="button" className="btn small ghost" onClick={discardDraft}>丢弃</button></div></div>}

    <div className="import-card">
      <div className="import-head"><Sparkles size={16}/><b>从华为应用商店导入</b><small>粘贴应用链接，自动填写名称、包名、介绍、图标和截图</small></div>
      <label>华为应用商店链接
        <input id="field-store_url" type="url" name="store_url" value={form.store_url} placeholder="https://appgallery.huawei.com/app/detail?id=com.example.app"
          onChange={e=>{patch({store_url:e.target.value});setParseError('');}}
          onBlur={e=>{const value=e.target.value.trim();if(/^https:\/\/appgallery\.huawei\.com\//i.test(value))void parseStore(value);}}
          aria-invalid={!!errors.store_url} aria-describedby={errors.store_url?'error-store_url':undefined}/>
        {errors.store_url?<small className="field-error" id="error-store_url">{errors.store_url}</small>:<small className="field-hint">支持 /app/detail?id=包名 与 /app/C… 两种链接，粘贴后会自动解析</small>}
      </label>
      <div className="import-actions">
        <button type="button" className="btn small" disabled={parsing||busy||!form.store_url.trim()} onClick={()=>{if(form.store_url.trim())void parseStore(form.store_url,true);}}>{parsing?'正在读取商店资料…':'重新解析'}</button>
        <small>只补充空白字段，不覆盖你已填写的内容；分类、设备、价格与应用类型仍需手动确认。</small>
      </div>
      <ErrorBox error={parseError}/>
      {notice&&<div className="note" role="status"><b>{notice}</b>{warnings.length>0&&<ul>{warnings.map(w=> <li key={w}>{w}</li>)}</ul>}</div>}
    </div>

    <FormSection title="基本信息" desc="名称、包名与对外文案" open={openSections.basic} onToggle={()=>setOpen(current=>({...current,basic:!current.basic}))}>
      <div className="form-row">
        <label>应用名称
          <input id="field-name" name="name" value={form.name} maxLength={60} placeholder="给作品一个名字" onChange={e=>patch({name:e.target.value})} aria-invalid={!!errors.name} aria-describedby={errors.name?'error-name':undefined}/>
          {errors.name?<small className="field-error" id="error-name">{errors.name}</small>:<small className="field-hint">2–60 字，会和商店展示名一起出现在列表里</small>}
        </label>
        <label>
          <div className="field-label"><span>唯一包名</span><span className="field-count">{form.bundle_name.length}/180</span></div>
          <input id="field-bundle_name" name="bundle_name" value={form.bundle_name} maxLength={180} placeholder="com.example.myapp" readOnly={bundleLocked} onChange={e=>patch({bundle_name:e.target.value})} aria-invalid={!!errors.bundle_name} aria-describedby={errors.bundle_name?'error-bundle_name':undefined}/>
          {errors.bundle_name?<small className="field-error" id="error-bundle_name">{errors.bundle_name}</small>:<small className="field-hint">{bundleLocked?'已创建版本，包名不可修改':'与 HAP 包内 module.json5 的 bundleName 保持一致'}</small>}
        </label>
      </div>
      <label>
        <div className="field-label"><span>一句话介绍</span><span className={`field-count${summaryLeft<0?' over':''}`}>{form.summary.length}/160</span></div>
        <input id="field-summary" name="summary" value={form.summary} maxLength={160} placeholder="它能帮助用户解决什么问题？" onChange={e=>patch({summary:e.target.value})} aria-invalid={!!errors.summary} aria-describedby={errors.summary?'error-summary':undefined}/>
        {errors.summary?<small className="field-error" id="error-summary">{errors.summary}</small>:<small className="field-hint">最多 160 字，显示在应用卡片上</small>}
      </label>
      <label>
        <div className="field-label"><span>完整介绍</span><span className={`field-count${descriptionLeft<0?' over':''}`}>{form.description.length}/12000</span></div>
        <textarea id="field-description" name="description" rows={6} value={form.description} maxLength={12000} placeholder="用途、核心功能、适用人群与使用限制" onChange={e=>patch({description:e.target.value})} aria-invalid={!!errors.description} aria-describedby={errors.description?'error-description':undefined}/>
        {errors.description?<small className="field-error" id="error-description">{errors.description}</small>:<small className="field-hint">20–12000 字，详情页正文；建议分段描述功能与限制</small>}
      </label>
      <label>
        <div className="field-label"><span>核心亮点</span><span className={`field-count${featureCount>6||featureTooLong?' over':''}`}>{featureCount}/6</span></div>
        <textarea id="field-features" name="features" rows={4} value={form.features} maxLength={950} placeholder={'每行一项，例如：\n支持多窗口并排编辑\n一键导入既有工程'} onChange={e=>patch({features:e.target.value})} aria-invalid={!!errors.features} aria-describedby={errors.features?'error-features':undefined}/>
        {errors.features?<small className="field-error" id="error-features">{errors.features}</small>:<small className="field-hint">每行一项，最多 6 项、每项 150 字以内</small>}
      </label>
    </FormSection>

    <FormSection title="图片素材" desc="图标与截图，支持拖拽或多选" open={openSections.media} onToggle={()=>setOpen(current=>({...current,media:!current.media}))}>
      <div className="image-upload-row">
        <div id="field-icon_key" tabIndex={-1} className={`image-drop icon-drop${dragOver==='icon'?' dragging':''}${icon?' has-image':''}`} {...dropHandlers('icon')}>
          {icon?<>
            <img src={mediaSrc(icon)} alt="应用图标预览"/>
            <button type="button" className="icon-remove" aria-label="移除图标" onClick={()=>setIconKey('')}>×</button>
          </>:<label className="upload-small"><UploadCloud size={18}/>拖入或选择图标<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void uploadFiles([file],'icon');}}/></label>}
        </div>
        <small className="field-hint">建议 512×512 的 PNG/WebP；未上传时列表会显示图标颜色。</small>
      </div>
      <div className="field-label"><span>应用截图</span><span className={`field-count${screens.length>6?' over':''}`}>{screens.length}/6</span></div>
      <div className="shot-grid" id="field-screenshots" tabIndex={-1} {...dropHandlers('screens')}>
        {screens.map((key,index)=><div key={key} draggable className={`shot-item${dragIndex===index?' dragging':''}`}
          onDragStart={()=>setDragIndex(index)}
          onDragEnd={()=>setDragIndex(null)}
          onDragOver={e=>{if(dragIndex!==null)e.preventDefault();}}
          onDrop={e=>{if(dragIndex===null)return;e.preventDefault();e.stopPropagation();moveShot(dragIndex,index);setDragIndex(null);}}>
          <img src={mediaSrc(key)} alt={`截图 ${index+1}`}/>
          <span className="shot-index">{index+1}</span>
          <button type="button" className="shot-remove" aria-label={`移除第 ${index+1} 张截图`} onClick={()=>{dirty.current=true;setScreens(current=>current.filter(v=>v!==key));}}>×</button>
        </div>)}
        {screens.length<6&&<div className={`image-drop shot-drop${dragOver==='screens'?' dragging':''}`}>
          <label className="upload-small"><Plus size={16}/>拖入或多选<input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy} onChange={e=>{const files=[...(e.target.files||[])];e.target.value='';if(files.length)void uploadFiles(files,'screens');}}/></label>
        </div>}
      </div>
      {errors.screenshots&&<small className="field-error" id="error-screenshots">{errors.screenshots}</small>}
      {imageError?<ErrorBox error={imageError}/>:<small className="field-hint">拖动缩略图可调整详情页顺序，× 移除单张；商店链接解析会补充空位。</small>}
    </FormSection>

    <FormSection title="分发与授权" desc="分类、设备与授权信息" open={openSections.dist} onToggle={()=>setOpen(current=>({...current,dist:!current.dist}))}>
      <div className="form-row">
        <label>分类<select id="field-category_id" name="category_id" value={form.category_id} onChange={e=>patch({category_id:e.target.value})}>{boot?.categories.map(c=> <option value={c.id} key={c.id}>{c.name}</option>)}</select></label>
        <label>应用类型<select id="field-app_type" name="app_type" value={form.app_type} onChange={e=>patch({app_type:e.target.value})}>{['native','ported','compatibility','web'].map(k=> <option key={k} value={k}>{labels[k]}</option>)}</select></label>
        <label>价格模式<select id="field-pricing" name="pricing" value={form.pricing} onChange={e=>patch({pricing:e.target.value})}>{['free','paid','trial','subscription'].map(k=> <option key={k} value={k}>{labels[k]}</option>)}</select></label>
      </div>
      <fieldset id="field-devices" tabIndex={-1} aria-invalid={!!errors.devices}>
        <legend>支持的设备（实际兼容性按版本记录）</legend>
        <div className="checks">{['pc','phone','tablet','watch','tv','openharmony'].map(d=> <label key={d}><input type="checkbox" checked={form.devices.includes(d)} onChange={e=>patch({devices:e.target.checked?[...form.devices,d]:form.devices.filter(v=>v!==d)})}/>{labels[d]}</label>)}</div>
        {errors.devices&&<small className="field-error" id="error-devices">{errors.devices}</small>}
      </fieldset>
      <div className="form-row">
        <label>许可证 / 分发授权
          <input id="field-license" name="license" value={form.license} maxLength={100} placeholder="例如 MIT，或作者授权分发" onChange={e=>patch({license:e.target.value})} aria-invalid={!!errors.license}/>
          {errors.license&&<small className="field-error" id="error-license">{errors.license}</small>}
        </label>
        <label>默认图标颜色<input id="field-icon_color" name="icon_color" type="color" value={form.icon_color} onChange={e=>patch({icon_color:e.target.value})}/></label>
      </div>
      <label>项目主页（HTTPS）
        <input id="field-source_url" name="source_url" type="url" value={form.source_url} placeholder="https://…" onChange={e=>patch({source_url:e.target.value})} aria-invalid={!!errors.source_url} aria-describedby={errors.source_url?'error-source_url':undefined}/>
        {errors.source_url?<small className="field-error" id="error-source_url">{errors.source_url}</small>:<small className="field-hint">代码仓库或产品官网，可留空</small>}
      </label>
      <div className="checks"><label><input name="is_student" type="checkbox" checked={form.is_student} onChange={e=>patch({is_student:e.target.checked})}/>这是学生作品（自述）</label></div>
      <label>学校 / 团队
        <input id="field-school" name="school" value={form.school} maxLength={100} placeholder="可选" onChange={e=>patch({school:e.target.value})} aria-invalid={!!errors.school}/>
        {errors.school&&<small className="field-error" id="error-school">{errors.school}</small>}
      </label>
    </FormSection>

    <div className="form-actions">
      <button className="btn primary" disabled={busy||parsing}>{busy?'保存中…':'保存应用资料'}<ArrowRight size={16}/></button>
      <small>内容会自动暂存在本机，刷新页面后可恢复；保存成功后进入应用管理页添加版本与上传 HAP。</small>
    </div>
  </form>;
}

export function DashboardPage(){const {user,toast}=useApp();const [rev,setRev]=useState(0);const {data,error,loading}=useData<Dashboard>(`/dashboard?r=${rev}`);const [profile,setProfile]=useState(false);return <main className="page"><div className="workspace-heading"><div><span className="eyebrow">CREATOR WORKSPACE</span><h1>你好，{user?.name}<span className="heading-dot">.</span></h1><p>作品在成长，你的贡献也在积累。</p></div><div className="inline-actions"><button className="btn" onClick={()=>setProfile(true)}><Settings2 size={16}/>个人资料</button><Link className="btn primary" to="/publish"><Plus size={16}/>发布应用</Link></div></div>{loading?<Loading/>:error?<ErrorBox error={error}/>:data&&<><div className="dashboard-stats"><div><span>我的作品</span><b>{data.apps.length}</b><small>{data.apps.filter(a=>a.status==='published').length} 款已发布</small></div><div><span>有效下载</span><b>{data.apps.reduce((n,a)=>n+a.stats.downloads,0)}</b><small>站内传输去重记录</small></div><div><span>可用积分</span><b>{data.rewards.available}</b><Link to="/contributions">查看贡献记录 →</Link></div><div><span>已使用额度</span><b>{bytes(data.quota.used)}</b><small>共 {bytes(data.quota.limit)} · 预留 {bytes(data.quota.reserved)}</small></div></div><div className="dashboard-layout"><section><div className="section-title"><h2>我的应用</h2><a href="/api/dashboard/export" className="text-link"><Download size={15}/>导出统计</a></div>{data.apps.length?<div className="workspace-app-list">{data.apps.map(a=><Link className="workspace-app panel" key={a.id} to={`/dashboard/apps/${a.id}`}><AppIcon app={a}/><div><h3>{a.name}</h3><p>{a.summary}</p><small>{a.stats.downloads} 次有效下载 · {a.stats.favorites} 次收藏</small></div><Status value={a.status}/><ArrowRight size={17}/></Link>)}</div>:<div className="panel empty"><UploadCloud size={32}/><h3>从一份作品开始</h3><p>发布应用后，在这里管理版本、反馈和商店数据。</p><Link className="btn primary" to="/publish">发布我的应用<Plus size={16}/></Link></div>}</section><aside className="panel notifications"><div className="section-title"><h3><Bell size={17}/>最近消息</h3><button className="text-link" onClick={async()=>{await api('/notifications/read','POST',{});setRev(n=>n+1);}}>全部已读</button></div>{data.notifications.length?data.notifications.map(n=><Link to={n.link||'/dashboard'} key={n.id} className={n.is_read?'read':''}><b>{n.title}</b><p>{n.body}</p>{!n.is_read&&<span className="live-dot"/>}</Link>):<p className="muted">发布审核、更新与反馈消息会出现在这里。</p>}{['admin','reviewer','editor'].includes(user?.role||'')&&<Link className="btn" to="/admin">进入管理后台<ArrowRight size={16}/></Link>}</aside></div></>}{profile&&<Modal title="个人资料" onClose={()=>setProfile(false)}><ProfileForm onDone={()=>{setProfile(false);toast('资料已更新');}}/></Modal>}</main>;}
function ProfileForm({onDone}:{onDone:()=>void}){const {user,reloadUser}=useApp();const [error,setError]=useState('');return <form className="form" onSubmit={async e=>{e.preventDefault();const f=new FormData(e.currentTarget);try{await api('/profile','PATCH',{name:f.get('name'),bio:f.get('bio'),school:f.get('school'),is_student:f.get('is_student')==='on'});await reloadUser();onDone();}catch(e){setError((e as Error).message);}}}><ErrorBox error={error}/><label>显示名<input name="name" defaultValue={user?.name} required minLength={2} maxLength={40}/></label><label>简介<textarea name="bio" defaultValue={user?.bio} maxLength={500}/></label><label>学校<input name="school" defaultValue={user?.school} maxLength={100}/></label><label className="check-label"><input type="checkbox" name="is_student" defaultChecked={user?.is_student}/>学生身份自述</label><button className="btn primary">保存资料</button></form>;}
export function ManageApp(){const {id}=useParams();const {toast,user}=useApp();const [rev,setRev]=useState(0);const {data,error,loading}=useData<AppItem>(`/apps/${id}?r=${rev}`);const [modal,setModal]=useState('');const [actionError,setError]=useState('');const [busy,setBusy]=useState(false);const refresh=()=>setRev(n=>n+1);const run=async(fn:()=>Promise<unknown>,message:string)=>{setBusy(true);setError('');try{await fn();toast(message);refresh();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};if(loading&&!data)return <Loading/>;if(error)return <main className="page"><ErrorBox error={error}/></main>
const withdrawReview=async()=>{setBusy(true);setError('');try{await api(`/apps/${id}/withdraw`,'POST',{});toast('已撤回提审，作品回到草稿');refresh();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};
const submitReview=async()=>{setBusy(true);setError('');try{const r=await api<{auto?:{status:string}}>(`/apps/${id}/submit`,'POST',{});const st=r?.auto?.status;toast(st==='published'?'商店校验通过，已自动发布':st==='manual'||st==='skipped'?'已提交，等待人工审核':'已提交审核');refresh();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};;if(!data)return null;if(data.owner_id!==user?.id)return <main className="page"><ErrorBox error="此页面仅供作品拥有者使用"/></main>;return <main className="page"><Link to="/dashboard" className="text-link">← 开发者中心</Link><div className="workspace-heading"><div className="manage-title"><AppIcon app={data}/><div><h1>{data.name}</h1><p>{data.bundle_name}</p></div><Status value={data.status}/></div><Link to={`/apps/${data.slug}`} className="btn">预览详情<ExternalLink size={15}/></Link></div><ErrorBox error={actionError}/>{data.review_note&&<div className="note">审核说明：{data.review_note}</div>}{data.metadata_pending&&<div className="note">应用资料的修改已提交审核，审核期间原公开资料保持可见。</div>}<div className="manage-actions panel"><div><h3>资料与发布</h3><p>已发布文件不可覆盖；新版本保留完整记录。</p></div><div className="inline-actions">{['draft','rejected','published','paused'].includes(data.status)&&<button className="btn" onClick={()=>setModal('edit')}>编辑资料</button>}<button className="btn" onClick={()=>setModal('version')}><Plus size={16}/>添加版本</button>{data.status==='pending'&&<button className="btn ghost" disabled={busy} onClick={withdrawReview}>撤回提审</button>}<button className="btn primary" disabled={busy||data.status==='pending'} onClick={submitReview}>申请发布审核<ArrowRight size={16}/></button></div></div><section className="home-section"><div className="section-title"><h2>版本与 HAP 包</h2><Link to="/guides/publish" className="text-link">上传须知</Link></div>{data.versions.length?data.versions.map(v=><div key={v.id} className="panel manage-version"><div className="section-title"><div><h3>{v.version_name} <span className="tag">{labels[v.device]} · {labels[v.channel]}</span></h3><small>版本号 {v.version_code}</small></div><Status value={v.status}/></div>{v.review_note&&<div className="note">{v.review_note}</div>}<p className="prose-text">{v.changelog}</p>{v.assets?.length?v.assets.map(s=><div className="asset-card" key={s.id}><b>{s.filename} · {bytes(s.size)}</b><div className="tags"><span>结构：{labels[s.check_status]}</span><span>签名：{labels[s.signature_status]}</span><span>扫描：{labels[s.scan_status]}</span><Status value={s.status}/></div><code className="hash-line">SHA-256 {s.sha256}</code><p>包声明设备：{s.metadata.device_types.join(' / ')} · 最低 API：{s.metadata.min_api??'未知'}</p></div>):['draft','rejected'].includes(v.status)?<HapUpload version={v} onDone={refresh}/>:<p>此版本暂无文件</p>}</div>):<div className="panel quiet-empty">添加一个版本，填写安装说明后上传独立 entry HAP；仅商店展示作品可直接申请资料审核。</div>}</section><section className="panel source-manage"><div><h2>商店数据同步</h2><p>每 6 小时尝试获取公开字段。人工触发间隔至少 30 分钟；未获得的数据保持未知。</p><small>成功：{date(data.source?.last_success)} · 尝试：{date(data.source?.last_attempt)}</small>{data.source?.last_error&&<ErrorBox error={data.source.last_error}/>}</div><div className="inline-actions"><button className="btn" disabled={busy||!data.store_url} onClick={()=>run(()=>api(`/apps/${data.id}/source`,'PATCH',{enabled:!data.source?.enabled}),data.source?.enabled?'已关闭定时同步':'已启用定时同步')}>{data.source?.enabled?'关闭定时同步':'启用定时同步'}</button><button className="btn" disabled={busy||!data.store_url} onClick={()=>run(async()=>{const r=await api<{status:string;error:string}>(`/apps/${data.id}/sync`,'POST',{});if(r.status==='failed')throw new Error(r.error);},'商店数据已更新')}><RefreshCw size={15}/>立即同步</button></div></section><section className="home-section"><h2>用户反馈</h2>{data.feedback?.length?data.feedback.map(f=><div className="panel feedback-card" key={f.id}><div><h3>{f.title}</h3><Status value={f.status}/></div><p>{f.author}：{f.body}</p><form className="form" onSubmit={e=>{e.preventDefault();const form=new FormData(e.currentTarget);run(()=>api(`/feedback/${f.id}`,'PATCH',{status:form.get('status'),reply:form.get('reply'),fixed_version_id:form.get('fixed_version_id')||null}),'反馈已回复');}}><textarea name="reply" defaultValue={f.reply} maxLength={4000} placeholder="回复用户，说明进展"/><div className="form-row"><select name="status" defaultValue={f.status}>{['received','planned','working','fixed','closed'].map(k=><option key={k} value={k}>{labels[k]}</option>)}</select><select name="fixed_version_id" defaultValue={f.fixed_version_id||''}><option value="">绑定修复版本（已修复时必填）</option>{data.versions.filter(v=>v.status==='published').map(v=><option value={v.id} key={v.id}>{v.version_name}</option>)}</select><button className="btn primary small" disabled={busy}>保存回复</button></div></form></div>):<div className="panel quiet-empty">收到反馈后，可记录处理进度，并绑定具体修复版本。</div>}</section>{modal&&<Modal title={modal==='edit'?'编辑应用资料':'创建新版本'} onClose={()=>setModal('')}>{modal==='edit'?<AppForm initial={data} onSave={()=>{setModal('');refresh();toast('资料已保存；已发布作品的修改等待审核');}}/>:<VersionForm app={data} onDone={()=>{setModal('');refresh();}}/>}</Modal>}</main>;}
function VersionForm({app,onDone}:{app:AppItem;onDone:()=>void}){const [error,setError]=useState('');const [busy,setBusy]=useState(false);return <form className="form" onSubmit={async e=>{e.preventDefault();const f=new FormData(e.currentTarget);setBusy(true);try{await api(`/apps/${app.id}/versions`,'POST',{version_name:f.get('version_name'),version_code:Number(f.get('version_code')),channel:f.get('channel'),device:f.get('device'),changelog:f.get('changelog'),install_guide:f.get('install_guide'),install_method:f.get('install_method'),pc_notes:f.get('pc_notes')});onDone();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}><ErrorBox error={error}/><div className="form-row"><label>版本名称<input name="version_name" placeholder="1.0.0" required maxLength={40}/></label><label>数字版本号<input name="version_code" type="number" min={1} step={1} required defaultValue={Math.max(0,...app.versions.map(v=>v.version_code))+1}/></label></div><div className="form-row"><label>设备<select name="device">{app.devices.map(d=><option key={d} value={d}>{labels[d]}</option>)}</select></label><label>发布通道<select name="channel"><option value="stable">稳定版</option><option value="test">测试版</option></select></label></div><label>更新说明<textarea name="changelog" minLength={10} maxLength={5000} rows={3} required/></label><label>安装方式<select name="install_method"><option value="developer">开发者模式 / 授权安装</option><option value="store">正式商店安装</option><option value="other">其他受支持方式（须说明）</option></select></label><label>安装与卸载说明<textarea name="install_guide" minLength={20} maxLength={8000} rows={4} required placeholder="说明用户需要的系统、安装渠道、签名条件与完整步骤"/></label><label>PC 适配说明（PC 版本至少 20 字）<textarea name="pc_notes" maxLength={4000} rows={4} placeholder="窗口、键鼠、分辨率、文件交互，以及已知限制"/></label><button className="btn primary" disabled={busy}>创建版本<Plus size={16}/></button></form>;}
type Upload={id:string;filename:string;size:number;chunk_size:number;chunk_count:number;status:string;error:string;chunks?:{chunk_index:number}[]};
function HapUpload({version,onDone}:{version:Version;onDone:()=>void}){const [file,setFile]=useState<File|null>(null);const [progress,setProgress]=useState(0);const [state,setState]=useState('');const [error,setError]=useState('');const [busy,setBusy]=useState(false);const abortRef=useRef<AbortController|null>(null);useEffect(()=>()=>abortRef.current?.abort(),[]);const [stored,setStored]=useState(()=>localStorage.getItem(`upload:${version.id}`)||'');const start=async()=>{if(!file)return;setBusy(true);setError('');const ctrl=new AbortController();abortRef.current=ctrl;try{let upload:Upload;if(stored){upload=await api<Upload>(`/uploads/${stored}`);if(upload.status==='complete'){onDone();return;}if(['failed','cancelled'].includes(upload.status))throw new Error(upload.error||'旧任务已取消，请先清理任务后重新上传');if(upload.size!==file.size||upload.filename!==file.name)throw new Error('恢复上传时请选择同名、同大小的原文件');}else{upload=await api<Upload>('/uploads','POST',{version_id:version.id,filename:file.name,size:file.size});setStored(upload.id);localStorage.setItem(`upload:${version.id}`,upload.id);}const status=await api<Upload>(`/uploads/${upload.id}`);const chunks=new Set(status.chunks?.map(c=>c.chunk_index));let done=Array.from(chunks).reduce((n,i)=>n+Math.min(upload.chunk_size,upload.size-i*upload.chunk_size),0);setProgress(done/upload.size*100);for(let i=0;i<upload.chunk_count;i++){if(ctrl.signal.aborted)throw new Error('已暂停上传');if(chunks.has(i))continue;setState(`上传分片 ${i+1} / ${upload.chunk_count}`);const blob=file.slice(i*upload.chunk_size,Math.min(file.size,(i+1)*upload.chunk_size));await uploadChunk(upload.id,i,blob,n=>setProgress((done+n)/upload.size*100),ctrl.signal);done+=blob.size;}setState('正在合并文件并核对 HAP 包信息…');await api(`/uploads/${upload.id}/complete`,'POST',{});localStorage.removeItem(`upload:${version.id}`);setState('上传与结构校验完成');onDone();}catch(e){setError((e as Error).message);}finally{setBusy(false);}};const cancel=async()=>{if(!stored)return;try{await api(`/uploads/${stored}`,'DELETE');localStorage.removeItem(`upload:${version.id}`);setStored('');setProgress(0);setError('');setState('旧任务已清理，可以重新上传');}catch(e){setError((e as Error).message);}};return <div className="hap-upload"><label className="drop-zone"><UploadCloud size={30}/><b>{file?file.name:'选择独立 entry HAP 包'}</b><span>{file?bytes(file.size):'分片上传 · 可以暂停和恢复 · 单文件默认上限 1 GB'}</span><input type="file" accept=".hap" disabled={busy} onChange={e=>setFile(e.target.files?.[0]||null)}/></label>{stored&&<small>已保存上传任务：{stored.slice(0,12)}…，恢复时请选择原文件。</small>}<progress value={progress} max={100} aria-label="上传进度"/><div className="upload-progress"><span>{state||'等待选择文件'}</span><b>{progress.toFixed(0)}%</b></div><ErrorBox error={error}/><div className="inline-actions">{busy?<button className="btn" onClick={()=>abortRef.current?.abort()} disabled={state.startsWith('正在合并')}><Pause size={15}/>暂停上传</button>:<button className="btn primary small" onClick={start} disabled={!file}><Play size={15}/>{stored?'继续上传':'开始上传'}</button>}{stored&&!busy&&<button className="btn small" onClick={cancel}>清理旧任务</button>}</div><p className="form-hint">包名、版本名称、版本号、设备声明需与资料一致；文件完整哈希和结构校验完成后仍需审核。</p></div>;}

export function Contributions(){const {user,toast}=useApp();const [rev,setRev]=useState(0);const {data,error,loading}=useData<Dashboard>(`/dashboard?r=${rev}`);const {data:benefits}=useData<Benefit[]>('/benefits');const [actionError,setError]=useState('');const [appeal,setAppeal]=useState('');const [busy,setBusy]=useState(false);const claim=async(id:string)=>{setBusy(true);try{const key=localStorage.getItem(`claim:${id}`)||crypto.randomUUID();localStorage.setItem(`claim:${id}`,key);await api(`/benefits/${id}/claim`,'POST',{request_key:key});localStorage.removeItem(`claim:${id}`);setRev(n=>n+1);toast('权益申请已提交，等待履约');}catch(e){setError((e as Error).message);}finally{setBusy(false);}};return <main className="page"><section className="contribution-hero"><div><span className="eyebrow">CREATE. CONTRIBUTE. GET RECOGNIZED.</span><h1>让贡献，有回响。</h1><p>奖励可验证的作品、维护与实测。<br/>经验记录成长，积分换取实用支持。</p></div><Award size={120} strokeWidth={.8}/></section>{!user?<div className="note"><Link to="/login">登录</Link>后查看个人贡献与兑换权益。</div>:loading?<Loading/>:error?<ErrorBox error={error}/>:data&&<div className="dashboard-stats"><div><span>可用积分</span><b>{data.rewards.available}</b><small>可申请社区权益</small></div><div><span>观察期积分</span><b>{data.rewards.pending}</b><small>审核后 7 天，作品持续公开</small></div><div><span>贡献经验</span><b>{data.rewards.experience}</b><small>独立记录成长，不作为下载榜权重</small></div><div><span>本月规则上限</span><b>500</b><small>积分，按上海时区自然月</small></div></div>}<section className="home-section"><h2>让更多好项目来到这里</h2><div className="reward-rules">{[['100','首个 PC 项目','独立 HAP 审核发布、归属与安装说明完整'],['60','后续 PC 项目','审核发布另一份有价值的 PC 作品'],['30','有效版本更新','新版本、新安装包与可审核的更新内容'],['20','独立设备实测','绑定版本和哈希，经独立审核的真实记录']].map(([n,t,d])=><div className="panel" key={t}><span>+{n}<small>积分</small></span><h3>{t}</h3><p>{d}</p></div>)}</div><div className="note"><CheckCircle2 size={19}/><div>下载次数与好评不直接奖励积分。贡献观察 7 天后结算，违规暂停会冻结记录，允许申诉。<small>新作通过“最近更新 / 最新发布”获得展示机会；权益和积分不改变自然榜单。</small></div></div></section><section className="home-section"><h2>积分，换成真正用得上的支持</h2><ErrorBox error={actionError}/><div className="benefit-grid">{benefits?.map(b=><article className="panel benefit" key={b.id}><Gift size={28}/><h3>{b.title}</h3><p>{b.description}</p><div><b>{b.cost} 积分</b><span>每月 {b.monthly_stock} 名额</span></div><button className="btn primary" disabled={!user||busy} onClick={()=>claim(b.id)}>申请权益<ArrowRight size={16}/></button></article>)}</div></section>{data&&<><section className="panel ledger-panel"><h2>我的贡献记录</h2>{data.rewards.ledger.length?<div className="table-wrap"><table><thead><tr><th>贡献</th><th>积分 / 经验</th><th>状态</th><th>可结算时间</th><th>处理</th></tr></thead><tbody>{data.rewards.ledger.map(l=><tr key={l.id}><td>{l.rule}<small>{l.note}</small></td><td>{l.points>0?'+':''}{l.points} / {l.experience}</td><td><Status value={l.status}/></td><td>{date(l.available_at)}</td><td>{l.status==='frozen'&&<button className="text-link" onClick={()=>setAppeal(l.id)}>申诉</button>}</td></tr>)}</tbody></table></div>:<p className="muted">首个 PC 项目审核发布后，贡献记录会出现在这里。</p>}</section><section className="panel ledger-panel"><h2>权益与申诉进度</h2>{data.claims.map(c=><div className="ledger-row" key={c.id}><b>{c.title}</b><Status value={c.status}/><span>{c.note||'等待管理员安排'}</span>{c.expires_at&&<small>到期 {date(c.expires_at)}</small>}</div>)}{data.appeals.map(a=><div className="ledger-row" key={a.id}><b>积分申诉</b><Status value={a.status}/><span>{a.reply||a.body}</span></div>)}{!data.claims.length&&!data.appeals.length&&<p className="muted">申请权益或提交申诉后，可以在这里查看处理进展。</p>}</section></>}{appeal&&<Modal title="提交积分申诉" onClose={()=>setAppeal('')}><form className="form" onSubmit={async e=>{e.preventDefault();try{await api('/appeals','POST',{ledger_id:appeal,body:new FormData(e.currentTarget).get('body')});setAppeal('');setRev(n=>n+1);toast('申诉已提交');}catch(e){setError((e as Error).message);}}}><label>说明与证据<textarea name="body" required minLength={10} maxLength={4000}/></label><button className="btn primary">提交申诉</button></form></Modal>}</main>;}
