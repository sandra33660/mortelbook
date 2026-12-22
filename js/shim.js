/* Mortelbook web — remplace le « window.claude » de la version Claude :
   - sample : appelle Gemini (gratuit) ou OpenRouter selon l'usage (réseau social, histoires, épicé)
   - db / user : Supabase (connexion + sauvegarde en ligne)
   - downloads : téléchargement d'un fichier
   Aucune dépendance externe : tout passe par fetch. */
(function(){
'use strict';
const CFG=window.MB_CONFIG||{};
const SB_URL=String(CFG.supabaseUrl||'').replace(/\/+$/,'');
const SB_KEY=CFG.supabaseAnonKey||'';
const LS_SESSION='mb-session',LS_AI='mb-ai';
const SAFE=window.MBSafe;
let workspace='legacy',accountReady=false,boundAccount=null;
const noStorage={getItem:()=>null,setItem:()=>{},removeItem:()=>{},keys:()=>[]};
const storage=(kind)=>accountReady&&boundAccount?SAFE.scopeStorage(localStorage,boundAccount,kind||workspace):noStorage;
const appStore=Object.freeze({getItem:k=>storage().getItem(k),setItem:(k,v)=>storage().setItem(k,v),removeItem:k=>storage().removeItem(k),keys:()=>storage().keys()});
const userStore=()=>storage('settings');
let workspaceInfo=null,workspaceRevision=null;
const revisionMap=new Map(),revKey=(coll,id)=>coll+'|'+id;
const activeColl=()=>{const c='data/users/'+session.user.id;return workspace==='legacy'?c:c+'/v/'+workspace};
const mappedColl=c=>session&&c==='data/users/'+session.user.id?activeColl():c;
const newRev=()=>crypto.randomUUID().replace(/-/g,'');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* ---------------- réglages IA ---------------- */
const ROUTES=[
  {k:'social',label:'💬 Réseau social',hint:'Fil, commentaires, messages privés, groupes, événements'},
  {k:'story',label:'📖 Histoires',hint:'Histoires sans l’option Plume soignée'},
  {k:'storyFine',label:'✨ Histoires « Plume soignée »',hint:'Quand la case Plume soignée est cochée'},
  {k:'spicy',label:'🌶️ Épicé',hint:'Messages privés 🌶️, rendez-vous et histoires épicées'},
  {k:'fallback',label:'🛟 Secours',hint:'Utilisé si Gemini refuse ou atteint sa limite (pas pour l’épicé)'}
];
const DEFAULT_AI={
  keys:{gemini:'',openrouter:''},
  routes:{
    social:{p:'gemini',m:'gemini-flash-lite-latest'},
    story:{p:'gemini',m:'gemini-flash-latest'},
    storyFine:{p:'gemini',m:'gemini-flash-latest'},
    spicy:{p:'gemini',m:'gemini-flash-latest'},
    fallback:{p:'openrouter',m:'thedrummer/cydonia-24b-v4.1'}
  }
};
function loadAI(){
  let a=null;try{a=JSON.parse(userStore().getItem(LS_AI)||'null')}catch(e){}
  a=a||{};
  return {keys:Object.assign({},DEFAULT_AI.keys,a.keys||{}),routes:Object.assign({},JSON.parse(JSON.stringify(DEFAULT_AI.routes)),a.routes||{}),at:a.at||0,allowPaidFallback:a.allowPaidFallback===true,limitUSD:Math.max(0,Number(a.limitUSD)||0)};
}
let AI={keys:{...DEFAULT_AI.keys},routes:JSON.parse(JSON.stringify(DEFAULT_AI.routes)),allowPaidFallback:false,limitUSD:0};
function storeAI(remote){
  AI.at=Date.now();
  try{userStore().setItem(LS_AI,JSON.stringify(AI))}catch(e){}
  if(remote!==false&&session)kvSet('settings','ai',{routes:AI.routes,at:AI.at,allowPaidFallback:AI.allowPaidFallback,limitUSD:AI.limitUSD}).catch(()=>{});
}

/* ---------------- Supabase : connexion ---------------- */
let session=null;try{session=JSON.parse(localStorage.getItem(LS_SESSION)||'null')}catch(e){}
let authResolve;const authReady=new Promise(r=>authResolve=r);
function saveSession(s){session=s;try{if(s)localStorage.setItem(LS_SESSION,JSON.stringify(s));else localStorage.removeItem(LS_SESSION)}catch(e){}}
async function authCall(path,body){
  const res=await fetch(`${SB_URL}/auth/v1/${path}`,{method:'POST',headers:{apikey:SB_KEY,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const j=await res.json().catch(()=>({}));
  if(!res.ok)throw {code:'auth',message:j.error_description||j.msg||j.message||('Erreur '+res.status)};
  return j;
}
function fromToken(j){return{access_token:j.access_token,refresh_token:j.refresh_token,expires_at:Date.now()+(j.expires_in||3600)*1000,user:{id:j.user&&j.user.id,email:j.user&&j.user.email}}}
let refreshing=null;
async function token(){
  if(!session)throw {code:'unavailable',message:'Non connectée'};
  if(Date.now()>session.expires_at-60e3){
    refreshing=refreshing||authCall('token?grant_type=refresh_token',{refresh_token:session.refresh_token}).then(j=>{saveSession(fromToken(j))}).catch(e=>{if(e&&e.code==='auth'){saveSession(null);showLogin('Ta session a expiré, reconnecte-toi.')}throw {code:'unavailable'}}).finally(()=>{refreshing=null});
    await refreshing;
  }
  return session.access_token;
}

/* ---------------- Supabase : table kv ---------------- */
async function rest(method,query,body,extra){
  if(boundAccount&&(!session||session.user.id!==boundAccount))throw{code:'unavailable',message:'Compte changé, recharge nécessaire'};
  let res;
  try{
    res=await fetch(`${SB_URL}/rest/v1/kv${query}`,{method,headers:Object.assign({apikey:SB_KEY,Authorization:'Bearer '+await token(),'Content-Type':'application/json'},extra||{}),body:body?JSON.stringify(body):undefined});
  }catch(e){if(e&&e.code)throw e;throw {code:'unavailable',message:String(e&&e.message||e)}}
  if(res.status===401){saveSession(null);showLogin('Ta session a expiré, reconnecte-toi.');throw {code:'unavailable'}}
  if(!res.ok){const t=await res.text().catch(()=>'');throw {code:res.status>=500?'unavailable':'erreur_'+res.status,message:t.slice(0,200)}}
  if(res.status===204)return null;
  const t=await res.text();return t?JSON.parse(t):null;
}
const q=v=>encodeURIComponent(v);
async function kvGet(coll,id){const r=await rest('GET',`?select=data,updated_at&coll=eq.${q(coll)}&id=eq.${q(id)}`);revisionMap.set(revKey(coll,id),r&&r.length?r[0].updated_at:null);return r&&r.length?r[0].data:undefined}
async function kvSet(coll,id,data){await rest('POST','?on_conflict=user_id,coll,id',[{user_id:session.user.id,coll,id,data,updated_at:new Date().toISOString()}],{Prefer:'resolution=merge-duplicates,return=minimal'})}
async function kvSetChecked(coll,id,data){
  const k=revKey(coll,id);
  if(!revisionMap.has(k)){const old=await kvGet(coll,id);if(old!==undefined)throw {code:'conflict',message:'Une version existe déjà sur un autre appareil.'}}
  const previous=revisionMap.get(k);
  let at=new Date().toISOString();
  if(at===previous)at=new Date(Date.parse(at)+1).toISOString();
  let r;
  if(previous===null){
    try{r=await rest('POST','',[{user_id:session.user.id,coll,id,data,updated_at:at}],{Prefer:'return=representation'})}
    catch(e){if(e.code==='erreur_409')throw {code:'conflict',message:'Enregistrement déjà créé par un autre appareil.'};throw e}
  }else{
    r=await rest('PATCH',`?coll=eq.${q(coll)}&id=eq.${q(id)}&updated_at=eq.${q(previous)}`,{data,updated_at:at},{Prefer:'return=representation'});
    if(!Array.isArray(r)||!r.length)throw {code:'conflict',message:'Une autre version existe en ligne.'};
  }
  revisionMap.set(k,r&&r[0]&&r[0].updated_at||at);
}
async function kvSetMany(rows){for(let i=0;i<rows.length;i+=25){await rest('POST','?on_conflict=user_id,coll,id',rows.slice(i,i+25).map(r=>Object.assign({user_id:session.user.id,updated_at:new Date().toISOString()},r)),{Prefer:'resolution=merge-duplicates,return=minimal'})}}
async function kvDel(coll,id){await rest('DELETE',`?coll=eq.${q(coll)}&id=eq.${q(id)}`,null,{Prefer:'return=minimal'})}
async function kvIds(coll){let out=[],from=0;for(;;){const r=await rest('GET',`?select=id&coll=eq.${q(coll)}&order=id`,null,{Range:`${from}-${from+999}`,'Range-Unit':'items'});out=out.concat(r||[]);if(!r||r.length<1000)break;from+=1000}return out.map(x=>x.id)}

const dbApi=Object.freeze({
  collection:(path)=>{
    const coll=mappedColl(path);
    return {
      doc:(id)=>({
        get:async()=>{const d=await kvGet(coll,id);return{exists:d!==undefined,data:()=>d}},
        set:async(o)=>/^(state$|story-[^~]+$)/.test(id)?kvSetChecked(coll,id,o):kvSet(coll,id,o),
        delete:async()=>{
          if(/^(state$|story-[^~]+$)/.test(id)){
            const k=revKey(coll,id);if(!revisionMap.has(k))await kvGet(coll,id);
            const prev=revisionMap.get(k);if(prev===null)return;
            const r=await rest('DELETE',`?coll=eq.${q(coll)}&id=eq.${q(id)}&updated_at=eq.${q(prev)}`,null,{Prefer:'return=representation'});
            if(!Array.isArray(r)||!r.length)throw{code:'conflict'};revisionMap.set(k,null);
          }else await kvDel(coll,id);
        }
      }),
      get:async()=>{const ids=await kvIds(coll);return{docs:ids.map(id=>({id,exists:true,data:()=>undefined}))}}
    }
  }
});
function revision(id){return accountReady?revisionMap.get(revKey(activeColl(),id))||null:null}
async function verifyWorkspace(){
  const p=await kvGet('settings','workspace');
  if((p&&p.id||'legacy')!==workspace)throw{code:'conflict',message:'Un autre espace a été activé ailleurs.'};
  return true;
}
const userApi=Object.freeze({id:async()=>session&&session.user.id,isOwner:()=>true,canEdit:()=>true,me:async()=>({id:session&&session.user.id})});

/* ---------------- IA : appels ---------------- */
const usageDay=()=>new Date().toISOString().slice(0,10);
let pricingCache=null,pricingAt=0,reservedUSD=0;
function usageLedger(){
  try{return JSON.parse(userStore().getItem('mb-usage-v2')||'{}')}catch(e){return{}}
}
function recordUsage(provider,model,usage,ok,reservation=0){
  const store=userStore(),ledger=usageLedger(),day=usageDay(),entries=ledger[day]||(ledger[day]={});
  const k=provider+':'+model,m=entries[k]||(entries[k]={provider,model,attempts:0,successes:0,inTokens:0,outTokens:0,unknown:0,unknownCost:0,usd:0,estimatedUpperUSD:0});
  m.attempts++;if(ok)m.successes++;
  if(usage&&Number.isFinite(usage.input)&&Number.isFinite(usage.output)){m.inTokens+=usage.input;m.outTokens+=usage.output}else m.unknown++;
  if(usage&&Number.isFinite(usage.usd))m.usd+=Math.max(0,usage.usd);else {m.unknownCost++;m.estimatedUpperUSD=(m.estimatedUpperUSD||0)+reservation;}
  const days=Object.keys(ledger).sort();while(days.length>60)delete ledger[days.shift()];
  try{store.setItem('mb-usage-v2',JSON.stringify(ledger))}catch(e){console.warn('Suivi de consommation non enregistré')}
}
function usageView(){const d=usageLedger()[usageDay()]||{},entries=Object.values(d);return {entries,usd:entries.reduce((a,x)=>a+x.usd,0),unknown:entries.reduce((a,x)=>a+x.unknown,0),unknownCost:entries.reduce((a,x)=>a+x.unknownCost,0),limitUSD:AI.limitUSD||0,estimatedUpperUSD:entries.reduce((a,x)=>a+(x.estimatedUpperUSD||0),0)};}
async function providerPrices(){
  if(pricingCache&&Date.now()-pricingAt<3600000)return pricingCache;
  const r=await fetch('https://openrouter.ai/api/v1/models');if(!r.ok)throw{code:'price_unknown',message:'Tarifs OpenRouter indisponibles'};
  const j=await r.json();pricingCache={};
  for(const x of j.data||[]){const a=Number(x.pricing&&x.pricing.prompt),b=Number(x.pricing&&x.pricing.completion);
    const request=Number(x.pricing&&x.pricing.request||0);if(Number.isFinite(a)&&Number.isFinite(b)&&a>=0&&b>=0&&Number.isFinite(request)&&request>=0)pricingCache[x.id]={input:a,output:b,request}}
  pricingAt=Date.now();return pricingCache;
}
async function budgetReservation(route,prompt,o){
  const cap=AI.limitUSD||0;
  if(route.p!=='openrouter')return {reserved:0,price:null};
  let price=null;
  try{price=(await providerPrices())[route.m]}catch(e){if(cap||o.fallback&&!AI.allowPaidFallback)throw e}
  if(o.fallback&&(!price||price.input||price.output||price.request)&&!AI.allowPaidFallback)throw{code:'paid_fallback',message:'Active le secours payant dans les réglages IA si tu souhaites l’utiliser.'};
  if(!cap)return {reserved:0,price};
  if(!price)throw {code:'price_unknown',message:'Tarif inconnu : appel bloqué pour protéger ton plafond.'};
  // Prévision conservatrice en octets, plus la longueur maximale de la réponse.
  const projected=new TextEncoder().encode(prompt).length*price.input+(o.maxTokens||8000)*price.output+price.request;
  if(usageView().usd+usageView().estimatedUpperUSD+reservedUSD+projected>cap+1e-8)throw {code:'budget',message:'Plafond OpenRouter de l’appareil atteint ou coût maximal trop élevé.'};
  reservedUSD+=projected;return{reserved:projected,price};
}
function costFromUsage(u,p){if(!u)return null;if(Number.isFinite(u.usd))return u;if(p&&Number.isFinite(u.input)&&Number.isFinite(u.output))return{...u,usd:u.input*p.input+u.output*p.output+p.request};return u;}

async function* sse(res){
  const rd=res.body.getReader();const dec=new TextDecoder();let buf='';
  for(;;){const {done,value}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});
    let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i).replace(/\r$/,'');buf=buf.slice(i+1);if(line.startsWith('data:'))yield line.slice(5).trim()}}
  buf+=dec.decode();if(buf.startsWith('data:'))yield buf.slice(5).trim();
}
function httpErr(status,txt){
  const t=String(txt||'').slice(0,300);
  if(status===401||status===403)return{code:'bad_key',message:t};
  if(status===402)return{code:'credits',message:t};
  if(status===429)return{code:'rate_limited',message:t};
  if(status>=500)return{code:'server',message:t};
  if(/SAFETY|PROHIBITED|blocked/i.test(t))return{code:'blocked',message:t};
  return{code:'erreur_'+status,message:t};
}
async function callGemini(model,prompt,o){
  const key=AI.keys.gemini;if(!key)throw{code:'no_key',message:'Clé Gemini manquante'};
  model=String(model||'').replace(/^models\//,'');
  const cats=['HARM_CATEGORY_HARASSMENT','HARM_CATEGORY_HATE_SPEECH','HARM_CATEGORY_SEXUALLY_EXPLICIT','HARM_CATEGORY_DANGEROUS_CONTENT'];
  let res;
  try{res=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,{method:'POST',signal:o.signal,headers:{'Content-Type':'application/json','x-goog-api-key':key},
    body:JSON.stringify({contents:[{role:'user',parts:[{text:prompt}]}],generationConfig:Object.assign({temperature:1,maxOutputTokens:o.maxTokens||32768},(o.fast&&!o.noThink)?{thinkingConfig:/2\.5/.test(model)?{thinkingBudget:0}:{thinkingLevel:'low'}}:{}),safetySettings:cats.map(category=>({category,threshold:'BLOCK_NONE'}))})})}
  catch(e){if(e&&e.name==='AbortError')throw{code:'cancelled'};throw{code:'unavailable',message:String(e)}}
  if(!res.ok){const tx=await res.text().catch(()=>'');if(res.status===400&&o.fast&&!o.noThink)return callGemini(model,prompt,Object.assign({},o,{noThink:true}));throw httpErr(res.status,tx)}
  let text='',reason='',usage=null;
  try{
    for await(const d of sse(res)){
      let j;try{j=JSON.parse(d)}catch(e){continue}
      if(j.error)throw httpErr(j.error.code||500,j.error.message);
      if(j.usageMetadata){const u=j.usageMetadata;usage={input:u.promptTokenCount,output:Number(u.candidatesTokenCount||0)+Number(u.thoughtsTokenCount||0)}}
      if(j.promptFeedback&&j.promptFeedback.blockReason)reason=j.promptFeedback.blockReason;
      const c=(j.candidates||[])[0];if(!c)continue;
      if(c.finishReason)reason=c.finishReason;
      const add=((c.content&&c.content.parts)||[]).filter(p=>!p.thought&&p.text).map(p=>p.text).join('');
      if(add){text+=add;o.onText&&o.onText({text,delta:add})}
    }
  }catch(e){if(e&&e.name==='AbortError')throw{code:'cancelled',text};throw e.code?e:{code:'unavailable',message:String(e)}}
  if(!text.trim()&&/SAFETY|PROHIBITED|BLOCK|RECITATION|OTHER/i.test(reason))throw{code:'blocked',message:reason};
  if(!text.trim())throw{code:'empty',message:reason||'réponse vide'};
  return{text,truncated:reason==='MAX_TOKENS',usage};
}
async function callOpenRouter(model,prompt,o){
  const key=AI.keys.openrouter;if(!key)throw{code:'no_key',message:'Clé OpenRouter manquante'};
  let res;
  try{res=await fetch('https://openrouter.ai/api/v1/chat/completions',{method:'POST',signal:o.signal,headers:{Authorization:'Bearer '+key,'Content-Type':'application/json','HTTP-Referer':location.origin,'X-Title':'Mortelbook'},
    body:JSON.stringify({model,messages:[{role:'user',content:prompt}],stream:true,usage:{include:true},max_tokens:o.maxTokens||8000,temperature:0.9})})}
  catch(e){if(e&&e.name==='AbortError')throw{code:'cancelled'};throw{code:'unavailable',message:String(e)}}
  if(!res.ok)throw httpErr(res.status,await res.text().catch(()=>''));
  let text='',reason='',usage=null;
  try{
    for await(const d of sse(res)){
      if(d==='[DONE]')break;
      let j;try{j=JSON.parse(d)}catch(e){continue}
      if(j.error)throw httpErr(j.error.code||500,j.error.message);
      if(j.usage){const u=j.usage;usage={input:u.prompt_tokens,output:u.completion_tokens,usd:typeof u.cost==='number'?u.cost:undefined}}
      const c=(j.choices||[])[0];if(!c)continue;
      if(c.finish_reason)reason=c.finish_reason;
      const add=(c.delta&&c.delta.content)||'';
      if(add){text+=add;o.onText&&o.onText({text,delta:add})}
    }
  }catch(e){if(e&&e.name==='AbortError')throw{code:'cancelled',text};throw e.code?e:{code:'unavailable',message:String(e)}}
  if(!text.trim())throw{code:'empty',message:reason||'réponse vide'};
  return{text,truncated:reason==='length',usage};
}
async function callOnce(r,prompt,o){
  if(!r||!r.m||r.p==='none')throw{code:'no_model'};
  if(!accountReady||!session||session.user.id!==boundAccount)throw{code:'unavailable'};
  const reservation=await budgetReservation(r,prompt,o);
  /* Délai maximum : si le modèle ne finit pas à temps, on passe au suivant au lieu d'attendre indéfiniment. */
  const ms=o.timeout||((o.route==='story'||o.route==='storyFine'||o.route==='spicy')?300000:150000);
  const ctl=new AbortController();let timedOut=false;
  const t=setTimeout(()=>{timedOut=true;ctl.abort()},ms);
  const onAbort=()=>ctl.abort();if(o.signal){if(o.signal.aborted)ctl.abort();else o.signal.addEventListener('abort',onAbort)}
  const oo=Object.assign({},o,{signal:ctl.signal,fast:false});
  try{const result=await (r.p==='openrouter'?callOpenRouter(r.m,prompt,oo):callGemini(r.m,prompt,oo));result.usage=costFromUsage(result.usage,reservation.price);recordUsage(r.p,r.m,result.usage,true,reservation.reserved);return result}
  catch(e){recordUsage(r.p,r.m,null,false,reservation.reserved);if(timedOut&&e&&e.code==='cancelled')throw{code:'timeout',message:`pas de réponse après ${Math.round(ms/1000)} s`};throw e}
  finally{reservedUSD=Math.max(0,reservedUSD-reservation.reserved);clearTimeout(t);if(o.signal)o.signal.removeEventListener('abort',onAbort)}
}
/* Surcharge (503) ou limite passagère (429) : on réessaie 2 fois avant d'abandonner ce modèle. */
async function callOneModel(r,prompt,o){
  const waits=[1500,4000];
  for(let i=0;;i++){
    try{return await callOnce(r,prompt,o)}
    catch(e){
      if(i>=waits.length||!['server','rate_limited'].includes(e&&e.code)||/per day|PerDay|quota/i.test(e&&e.message||''))throw e;
      if(o.onText)o.onText({text:'',delta:''});
      await new Promise(res=>setTimeout(res,waits[i]));
      if(o.signal&&o.signal.aborted)throw{code:'cancelled'};
    }
  }
}
/* Plusieurs modèles possibles, séparés par des virgules : on essaie le suivant si le premier est saturé. */
async function callRoute(r,prompt,o){
  const ms=String(r&&r.m||'').split(',').map(x=>x.trim()).filter(Boolean);
  if(!ms.length)return callOnce(r,prompt,o);
  let last;
  for(let i=0;i<ms.length;i++){
    try{return await callOneModel(Object.assign({},r,{m:ms[i]}),prompt,o)}
    catch(e){last=e;if(['cancelled','no_key','bad_key','credits','budget','paid_fallback','price_unknown'].includes(e.code))throw e;if(o.onText)o.onText({text:'',delta:''})}
  }
  throw last;
}
const lastModel={};
async function sample(input,opts){
  const o=Object.assign({},opts||{});
  const prompt=Array.isArray(input)?input.map(t=>t.content).join('\n\n'):String(input);
  const route=AI.routes[o.route]?o.route:'social';
  const chain=[AI.routes[route]];
  if(route!=='spicy'&&AI.routes.fallback&&AI.routes.fallback.p!=='none'&&AI.routes.fallback.m)chain.push(AI.routes.fallback);
  let last=null;const diag=[];
  for(let i=0;i<chain.length;i++){
    try{const r=await callRoute(chain[i],prompt,{...o,route,fallback:i>0});lastModel[route]=chain[i].m;return r}
    catch(e){last=e;if(e.code==='cancelled')throw e;
      diag.push(`${chain[i].p==='openrouter'?'OpenRouter':'Gemini'} (${chain[i].m}) : ${e.code}${e.message?' – '+String(e.message).replace(/\s+/g,' ').slice(0,120):''}`);
      try{console.warn('[Mortelbook IA]',diag[diag.length-1])}catch(x){}
      const retry=['rate_limited','blocked','server','unavailable','empty','no_key','timeout'].includes(e.code);
      if(!retry||i===chain.length-1)break;
      if(o.onText)o.onText({text:'',delta:''});
    }
  }
  const m={no_key:'clé API manquante : ouvre ⚙️ pour la renseigner',bad_key:'clé API refusée : vérifie-la dans ⚙️',credits:'crédit OpenRouter épuisé',rate_limited:'modèle saturé ou limite atteinte, réessaie dans une minute',timeout:'le modèle a mis trop de temps à répondre',blocked:'le modèle a refusé de répondre',paid_fallback:'secours potentiellement payant désactivé',budget:'plafond de consommation OpenRouter atteint',price_unknown:'tarif OpenRouter inconnu',no_model:'aucun modèle choisi pour cet usage dans ⚙️'};
  throw Object.assign({},last,{message:m[last&&last.code]||(last&&last.message)||'erreur',diag:diag.join(' | ')});
}

/* ---------------- téléchargement ---------------- */
const downloadsApi=Object.freeze({save:async({filename,data})=>{
  const blob=data instanceof Blob?data:new Blob([data],{type:'application/json'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=filename||'mortelbook.json';document.body.appendChild(a);a.click();
  setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},2000);return{status:'saved'};
}});

/* ---------------- window.claude ---------------- */
window.claude=Object.freeze({use:async(name)=>{
  if(name==='sample')return sample;
  if(name==='downloads')return downloadsApi;
  if(name==='db'||name==='user'){await authReady;return name==='db'?dbApi:userApi}
  return null;
}});

/* ---------------- interface : connexion ---------------- */
const CSS=`.mbov{position:fixed;inset:0;z-index:80;background:var(--bg,#e9eee6);overflow:auto;padding:max(24px,env(safe-area-inset-top)) 16px 40px;color:var(--ink,#17322a)}
.mbov .box{max-width:460px;margin:0 auto}
.mbov h2{font-family:"IM Fell English",serif;font-weight:400;font-size:30px;margin:6px 0 4px}
.mbov label{display:block;font-size:13px;font-weight:600;margin:12px 0 4px}
.mbov input,.mbov select{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:12px;border:1px solid var(--line,#cbd6c7);background:var(--surface,#fff);color:inherit;font:inherit}
.mbov .row{display:flex;gap:8px;align-items:center}.mbov .row>*{flex:1}
.mbov .sec{border:1px solid var(--line,#cbd6c7);background:var(--surface,#fff);border-radius:16px;padding:14px;margin:14px 0}
.mbov .small{font-size:13px;color:var(--muted,#5b6e63)}
.mbov .err{color:#b3261e;font-size:14px;margin-top:8px}
.mbov .ok{color:#2e7d32;font-size:14px}
.mbov .bt{border:0;border-radius:999px;padding:10px 16px;font-weight:600;background:var(--ink,#17322a);color:var(--bg,#fff);font:inherit;font-weight:600}
.mbov .bt.ghost{background:none;color:inherit;border:1px solid var(--line,#cbd6c7)}
.mbov .bt.gold{background:var(--gold,#9a7414);color:#fff}
.mbov a{color:inherit}`;
function addCss(){if(document.getElementById('mbcss'))return;const st=document.createElement('style');st.id='mbcss';st.textContent=CSS;document.head.appendChild(st)}
let loginEl=null;
function showLogin(msg){
  if(loginEl)return;addCss();
  const cfgOk=SB_URL&&SB_KEY&&!/VOTRE|YOUR/i.test(SB_URL+SB_KEY);
  loginEl=document.createElement('div');loginEl.className='mbov';
  loginEl.innerHTML=`<div class="box"><h2>Mortel<i>book</i></h2><p class="small">Connecte-toi pour retrouver tes persos et ta sauvegarde.</p>
  ${cfgOk?'':'<p class="err">Le fichier config.js n’est pas encore rempli (adresse et clé Supabase). Suis l’étape 3 du guide.</p>'}
  <div class="sec"><label for="mbem">E-mail</label><input id="mbem" type="email" autocomplete="username">
  <label for="mbpw">Mot de passe</label><input id="mbpw" type="password" autocomplete="current-password">
  <div class="err" id="mberr">${esc(msg||'')}</div>
  <div class="row" style="margin-top:14px"><button class="bt ghost" id="mbsignup">Créer mon compte</button><button class="bt gold" id="mblogin">Se connecter</button></div></div></div>`;
  document.body.appendChild(loginEl);
  const go=async(kind)=>{
    const email=loginEl.querySelector('#mbem').value.trim(),password=loginEl.querySelector('#mbpw').value;
    const er=loginEl.querySelector('#mberr');er.textContent='';
    if(!email||!password){er.textContent='Renseigne ton e-mail et ton mot de passe.';return}
    try{
      if(kind==='signup'){const j=await authCall('signup',{email,password});if(!j.access_token){er.innerHTML='<span class="ok">Compte créé. Confirme ton e-mail (lien reçu), puis connecte-toi.</span>';return}saveSession(fromToken(j))}
      else saveSession(fromToken(await authCall('token?grant_type=password',{email,password})));
      if(boundAccount){location.reload();return}
      await afterLogin();loginEl.remove();loginEl=null;
    }catch(e){er.textContent=e.message||'Connexion impossible.'}
  };
  loginEl.querySelector('#mblogin').onclick=()=>go('login');
  loginEl.querySelector('#mbsignup').onclick=()=>go('signup');
  loginEl.querySelector('#mbpw').addEventListener('keydown',e=>{if(e.key==='Enter')go('login')});
}
async function afterLogin(){
  boundAccount=session.user.id;accountReady=true;
  const cached=userStore().getItem('workspace');
  workspace=SAFE && /^[a-z0-9_-]+$/i.test(cached||'')?cached:'legacy';
  try{workspaceInfo=await kvGet('settings','workspace');workspace=workspaceInfo&&workspaceInfo.id||'legacy';workspaceRevision=revisionMap.get(revKey('settings','workspace'));userStore().setItem('workspace',workspace)}catch(e){}
  AI=loadAI();
  try{
    const r=await kvGet('settings','ai');
    if(r){
      if((r.at||0)>(AI.at||0)) {AI.routes={...DEFAULT_AI.routes,...r.routes};AI.at=r.at;AI.allowPaidFallback=r.allowPaidFallback===true;AI.limitUSD=Math.max(0,Number(r.limitUSD)||0)}
      // Existing per-account cloud settings may contain old keys. Migrate once locally;
      // replace the remote settings with non-secret preferences only.
      if(r.keys){for(const k of ['gemini','openrouter'])if(!AI.keys[k]&&typeof r.keys[k]==='string')AI.keys[k]=r.keys[k];}
      userStore().setItem(LS_AI,JSON.stringify(AI));
      if(r.keys)storeAI();
    }
  }catch(e){}
  authResolve(true);
  if(!AI.keys.gemini&&!AI.keys.openrouter)setTimeout(()=>openSettings('Pour que les persos répondent, colle tes clés Gemini et OpenRouter.'),600);
}

/* ---------------- interface : réglages ⚙️ ---------------- */
let modelLists={gemini:null,openrouter:null};
async function loadModelLists(){
  const out={};
  if(AI.keys.gemini){try{const r=await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',{headers:{'x-goog-api-key':AI.keys.gemini}});const j=await r.json();out.gemini=(j.models||[]).filter(m=>(m.supportedGenerationMethods||[]).includes('generateContent')).map(m=>({id:m.name.replace(/^models\//,''),label:m.displayName||''}))}catch(e){out.gemini=null}}
  try{const r=await fetch('https://openrouter.ai/api/v1/models');const j=await r.json();out.openrouter=(j.data||[]).map(m=>{const pi=+m.pricing.prompt*1e6,po=+m.pricing.completion*1e6;return{id:m.id,label:(pi===0&&po===0)?'gratuit':`${pi.toFixed(2)} $ / ${po.toFixed(2)} $ par M`}})}catch(e){out.openrouter=null}
  modelLists=Object.assign(modelLists,out);
}
let setEl=null;
function openSettings(msg){
  if(setEl)return;addCss();
  setEl=document.createElement('div');setEl.className='mbov';
  const opt=(list,p)=>list?`<datalist id="dl-${p}">${list.map(m=>`<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('')}</datalist>`:'';
  const draw=()=>{
    setEl.innerHTML=`<div class="box"><div class="row" style="justify-content:space-between"><h2 style="flex:0 1 auto">⚙️ Réglages IA</h2><button class="bt ghost" id="mbclose" style="flex:0 0 auto">Fermer</button></div>
    ${msg?`<p class="ok">${esc(msg)}</p>`:''}
    <div class="sec"><b>Clés API</b><p class="small">Elles sont conservées sur cet appareil, séparées par compte. Elles ne sont plus synchronisées. Utilise des clés à budget limité.</p>
      <label for="kgem">Clé Gemini (gratuite) · <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">en obtenir une</a></label><input id="kgem" type="password" value="${esc(AI.keys.gemini)}" placeholder="AIza…">
      <label for="kor">Clé OpenRouter · <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noopener">en obtenir une</a></label><input id="kor" type="password" value="${esc(AI.keys.openrouter)}" placeholder="sk-or-…"></div>
    <div class="sec"><b>Budget OpenRouter</b><label>Plafond journalier en dollars (0 = désactivé, sur cet appareil)</label><input id="mbcostcap" type="number" step="0.01" min="0" value="${AI.limitUSD||0}"><label class="row"><input style="flex:0 0 auto;width:auto" type="checkbox" id="mbpaid" ${AI.allowPaidFallback?'checked':''}> Autoriser le secours potentiellement payant</label><p class="small">Les appels sont contrôlés avant envoi en fonction du tarif et de la longueur maximale. Pour une limite globale et stricte, fixe aussi un plafond sur la clé OpenRouter. Gemini peut être facturé selon ton compte Google.</p><p class="small">Consommation du jour : ${usageView().usd.toFixed(4)} $ · ${usageView().unknownCost} appel(s) au coût non communiqué.</p></div>
    <div class="sec"><b>Modèle par usage</b><p class="small">Gemini = gratuit (avec limites). OpenRouter = le modèle choisi, gratuit s'il finit par « :free ». Tu peux mettre plusieurs modèles séparés par des virgules : si le premier est saturé, l'appli essaie le suivant.</p>
      ${ROUTES.map(r=>{const v=AI.routes[r.k]||{};return `<label>${r.label}</label><div class="small">${r.hint}</div><div class="row" style="margin-top:6px"><select data-rp="${r.k}" style="flex:0 0 38%"><option value="gemini"${v.p==='gemini'?' selected':''}>Gemini</option><option value="openrouter"${v.p==='openrouter'?' selected':''}>OpenRouter</option>${r.k==='fallback'?`<option value="none"${v.p==='none'?' selected':''}>Aucun</option>`:''}</select><input data-rm="${r.k}" value="${esc(v.m||'')}" title="Plusieurs modèles possibles, séparés par des virgules" list="dl-${v.p==='openrouter'?'openrouter':'gemini'}" placeholder="nom du modèle"></div><div class="row" style="margin-top:6px"><span class="small" id="tr-${r.k}"></span><button class="bt ghost" data-test="${r.k}" style="flex:0 0 auto;padding:6px 12px">Tester</button></div>`}).join('')}
      ${opt(modelLists.gemini,'gemini')}${opt(modelLists.openrouter,'openrouter')}
      <div class="row" style="margin-top:12px"><span class="small" id="mllist">${modelLists.openrouter?'Listes de modèles chargées : commence à taper un nom pour voir les suggestions.':''}</span><button class="bt ghost" id="mbload" style="flex:0 0 auto">🔄 Charger les modèles</button></div></div>
    <div class="row"><span></span><button class="bt gold" id="mbsave" style="flex:0 0 auto">Enregistrer</button></div>
    <div class="sec"><b>📦 Importer mes données</b><p class="small">Le fichier est vérifié puis installé dans un nouvel espace. L'espace actuel reste disponible pour restauration.</p><input type="file" id="mbfile" accept=".json,application/json"><div class="small" id="mbimp"></div><p class="small">Univers actif : ${esc(workspaceInfo?.titles?.[workspace]||"Espace d’origine")}</p><button class="bt ghost" id="mbfork" style="margin-top:8px">Créer un univers parallèle</button><button class="bt ghost" id="mbrestore" style="margin-top:8px">Restaurer un espace précédent</button><button class="bt ghost" id="mblegacy" style="margin-top:8px">Télécharger les anciennes données de cet appareil</button></div>
    <div class="sec"><b>Compte</b><p class="small">${esc(session&&session.user.email||'')}</p><button class="bt ghost" id="mbout">Se déconnecter</button></div></div>`;
  };
  const collect=()=>{
    AI.keys.gemini=setEl.querySelector('#kgem').value.trim();AI.keys.openrouter=setEl.querySelector('#kor').value.trim();AI.limitUSD=Math.max(0,Number(setEl.querySelector('#mbcostcap').value)||0);AI.allowPaidFallback=setEl.querySelector('#mbpaid').checked;
    setEl.querySelectorAll('[data-rp]').forEach(s=>{const k=s.dataset.rp;AI.routes[k]=AI.routes[k]||{};AI.routes[k].p=s.value});
    setEl.querySelectorAll('[data-rm]').forEach(i=>{AI.routes[i.dataset.rm].m=i.value.trim()});
  };
  draw();document.body.appendChild(setEl);
  setEl.addEventListener('change',e=>{if(e.target.id==='mbfile')return;collect();storeAI();if(e.target.dataset.rp)draw()});
  setEl.addEventListener('click',async e=>{
    const t=e.target.closest('button');if(!t)return;
    if(t.id==='mbclose'){collect();storeAI();setEl.remove();setEl=null}
    else if(t.id==='mbsave'){collect();storeAI();msg='Réglages enregistrés.';draw()}
    else if(t.id==='mbload'){collect();t.disabled=true;t.textContent='Chargement…';await loadModelLists();draw()}
    else if(t.dataset.test){collect();storeAI();const k=t.dataset.test;const out=setEl.querySelector('#tr-'+k);out.textContent='Test en cours…';const t0=Date.now();
      try{const r=await callRoute(AI.routes[k],'Réponds uniquement par : « Bonjour Sandra ! »',{maxTokens:200});out.innerHTML=`<span class="ok">✓ ${esc(r.text.trim().slice(0,60))} (${((Date.now()-t0)/1000).toFixed(1)} s)</span>`}
      catch(err){out.innerHTML=`<span class="err">✗ ${esc(err.code)} ${esc((err.message||'').slice(0,140))}</span>`}}
    else if(t.id==='mbfork'){try{await forkWorkspace()}catch(e){setEl.querySelector('#mbimp').textContent=e.message||e.code||'Création impossible'}}
    else if(t.id==='mbrestore'){try{await showRestore()}catch(e){setEl.querySelector('#mbimp').textContent=e.message||e.code||'Restauration impossible'}}
    else if(t.id==='mblegacy'){try{await downloadLegacy()}catch(e){setEl.querySelector('#mbimp').textContent=e.message||'Anciennes données indisponibles'}}
    else if(t.id==='mbout'){if(window.MBApp&&!await window.MBApp.prepare())return;try{await fetch(SB_URL+'/auth/v1/logout?scope=local',{method:'POST',headers:{apikey:SB_KEY,Authorization:'Bearer '+await token()}})}catch(e){}accountReady=false;saveSession(null);location.reload()}
  });
  setEl.querySelector('#mbfile')&&setEl.addEventListener('input',async e=>{if(e.target.id!=='mbfile'||!e.target.files[0])return;const out=setEl.querySelector('#mbimp');collect();storeAI();try{await importFile(e.target.files[0],m=>out.textContent=m)}catch(err){out.innerHTML=`<span class="err">${esc(err.message||err)}</span>`}});
}

/* ---------------- import ---------------- */
async function activateWorkspace(id,previous,at,title){
  const current=await kvGet('settings','workspace');
  if((current&&current.id||'legacy')!==previous||(revisionMap.get(revKey('settings','workspace'))||null)!==workspaceRevision)throw {code:'conflict',message:'Un autre appareil a modifié les espaces. Rien n’a été remplacé.'};
  const history=[...new Set([previous,...(current&&current.history||[])])].filter(x=>x!==id);
  const titles={...(current&&current.titles||{})};if(title)titles[id]=String(title).slice(0,120);
  await kvSetChecked('settings','workspace',{id,previous,history,at,titles});
  userStore().setItem('workspace',id);
}
async function importFile(file,progress){
  if(file.size>100*1024*1024)throw new Error('Fichier trop volumineux (100 Mo maximum).');
  const b=SAFE.validateBackup(JSON.parse(await file.text())),summary=SAFE.backupSummary(b);
  if(!confirm(`Importer ${summary.characters} personnages, ${summary.messages} messages et ${summary.stories} histoires ? Ton espace actuel restera disponible dans Restaurer.`))return;
  if(window.MBApp&&!await window.MBApp.prepare())return;
  await verifyWorkspace();
  const previous=workspace,revision=newRev();
  if(window.MBApp)window.MBApp.pause(true);
  try{
    progress('Vérification terminée. Création d’une nouvelle sauvegarde…');
    const result=await SAFE.installWorkspace({backup:b,account:session.user.id,revision,previous,
      writeRows:async rows=>{progress(`Envoi de ${rows.length} éléments dans un nouvel espace…`);await kvSetMany(rows)},
      activate:async info=>activateWorkspace(info.id,info.previous,info.at,'Import du '+new Date(info.at).toLocaleDateString('fr-FR'))
    });
    progress(`✓ Import terminé : ${summary.characters} persos, ${summary.stories} histoires. Ancien espace conservé.`);
    setTimeout(()=>location.reload(),800);
  }catch(e){if(window.MBApp)window.MBApp.pause(false);throw e}
}
async function forkWorkspace(){
  if(!window.MBApp)throw new Error('Données non chargées.');
  const title=prompt('Nom de l’univers parallèle','Univers alternatif');if(!title||!title.trim())return;
  if(!confirm('Cloner les personnages, relations, messages et histoires dans un univers indépendant ? L’univers actif sera conservé.'))return;
  if(!await window.MBApp.prepare())return;
  const previous=workspace,revision=newRev(),backup=await window.MBApp.backup();
  await verifyWorkspace();window.MBApp.pause(true);
  try{
    await SAFE.installWorkspace({backup,account:session.user.id,revision,previous,
      writeRows:async rows=>{setEl.querySelector('#mbimp').textContent='Copie dans le nouvel univers…';await kvSetMany(rows)},
      activate:async info=>activateWorkspace(info.id,info.previous,info.at,title.trim())
    });location.reload();
  }catch(e){window.MBApp.pause(false);throw e}
}
async function showRestore(){
  const current=await kvGet('settings','workspace');if((current&&current.id||'legacy')!==workspace)throw new Error('Un autre appareil a changé d’espace. Recharge avant de continuer.');
  const ids=(current&&current.history||[]).filter(x=>x!==workspace);
  if(!ids.length)throw new Error('Il n’y a pas encore d’espace précédent.');
  const out=setEl.querySelector('#mbimp');out.textContent='Choisis un espace :';
  ids.forEach((id,i)=>{const b=document.createElement('button');b.className='bt ghost';b.style.marginTop='6px';b.textContent=current?.titles?.[id]||(id==='legacy'?'Espace d’origine':'Sauvegarde '+(i+1)+' · '+id.slice(0,8));
    b.onclick=async()=>{if(!confirm('Revenir à cet espace ? L’espace actif sera lui aussi conservé.'))return;if(window.MBApp&&!await window.MBApp.prepare())return;if(window.MBApp)window.MBApp.pause(true);try{await activateWorkspace(id,workspace,Date.now());location.reload()}catch(err){if(window.MBApp)window.MBApp.pause(false);out.textContent=err.message||'Restauration impossible'}};out.append(b)});
}
async function downloadLegacy(){
  const s=localStorage.getItem('mortelbook-v1');
  if(!s)throw new Error('Aucune ancienne donnée non liée à un compte.');
  if(!confirm('Ces données ont été enregistrées avant l’isolation des comptes. Confirme qu’elles sont les tiennes avant de télécharger la copie.'))return;
  const state=JSON.parse(s),bodies={};
  for(const story of state.stories||[]){const body=localStorage.getItem('mb-story-'+story.id);if(body)bodies[story.id]=JSON.parse(body)}
  await downloadsApi.save({filename:'mortelbook-ancien-appareil.json',data:JSON.stringify({app:'mortelbook',version:1,state,bodies})});
}

/* ---------------- démarrage ---------------- */
window.MB=Object.freeze({openSettings:()=>openSettings(),lastModel,storage:appStore,revision,verifyWorkspace,usage:usageView});
function boot(){
  if(session&&session.refresh_token){token().then(()=>afterLogin()).catch(()=>{if(!session)return;afterLogin()})}
  else showLogin();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();
