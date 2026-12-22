/* Integration smoke: real index.html + fake Supabase/OpenRouter, NEVER real accounts or keys. */
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const userA='00000000-0000-4000-8000-000000000001',userB='00000000-0000-4000-8000-000000000002';
const rows=new Map(),key=(u,c,i)=>u+'|'+c+'|'+i,stamp=()=>new Date(Date.now()+Math.random()*100).toISOString();
let failStage=false,deleteCount=0,modelCalls=0;
const sample=(name)=>({me:{name,emoji:'🙂'},chars:[{id:'perso',name:'Personnage',emoji:'🌿',universe:'Original',notes:'',score:1,memories:[]}],posts:[],dms:{perso:[{from:'me',text:'bonjour',ts:Date.now()}]},groups:[],stories:[{id:'histoire',title:'Un soir',chars:['Personnage'],ts:Date.now(),params:{sel:['perso'],others:'',me:false,tones:['Romance'],romance:'Douce',length:'Moyenne',mode:'os'}}],unread:{},savedAt:1,lastSeen:Date.now(),storageVersion:2,sid:'test'});
function seed(u,name){const c='data/users/'+u;for(const [id,data] of [['state',sample(name)],['story-histoire',{chapters:['Un chapitre.','Encore un.'],savedAt:1}]])rows.set(key(u,c,id),{user_id:u,coll:c,id,updated_at:stamp(),data:{s:JSON.stringify(data),at:1}})}
seed(userA,'Alice');seed(userB,'Bob');
const backup={app:'mortelbook',version:2,state:sample('Nouvel univers'),bodies:{histoire:{chapters:['Un chapitre spécial.'],savedAt:2}}};
const mime={'.html':'text/html','.js':'application/javascript','.png':'image/png','.webmanifest':'application/manifest+json'};
async function run(){
 const server=http.createServer(async(req,res)=>{try{const file=new URL(req.url,'http://x').pathname.replace(/^\//,'')||'index.html';const absolute=path.resolve(root,file);if(!absolute.startsWith(root+path.sep))throw Error();res.setHeader('content-type',mime[path.extname(file)]||'text/plain');res.end(await fs.readFile(absolute))}catch(e){res.statusCode=404;res.end('not found')}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+server.address().port+'/';
 const opts={headless:true,args:['--no-sandbox']};if(process.env.CHROMIUM_EXECUTABLE)opts.executablePath=process.env.CHROMIUM_EXECUTABLE;
 else { const portable=require('@sparticuz/chromium');opts.executablePath=await portable.executablePath(); }
 let browser;
 try{
  browser=await chromium.launch(opts);
  const c=await browser.newContext({acceptDownloads:true,serviceWorkers:'block'}),p=await c.newPage(),errors=[];
  p.on('pageerror',e=>errors.push(String(e)));
  p.on('dialog',async d=>{if(d.type()==='prompt')await d.accept('Univers de test');else await d.accept()});
  await c.addInitScript(()=>{localStorage.setItem('mortelbook-v1','{"me":{"name":"Ancien compte"}}')});
  await c.route('**/*',async r=>{
    const req=r.request(),u=new URL(req.url()),method=req.method();
    if(u.origin===new URL(url).origin)return r.continue();
    if(u.hostname.includes('supabase.co')){
      const data=req.postDataJSON?.()||null;
      const send=(status,value)=>r.fulfill({status,contentType:'application/json',headers:{'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,PATCH,DELETE,OPTIONS','access-control-allow-headers':'apikey,authorization,content-type,prefer,range,range-unit'},body:JSON.stringify(value)});
      if(method==='OPTIONS')return send(200,{});
      if(u.pathname.includes('/auth/v1/token')){
        const id=data?.email?.toLowerCase().includes('bob')||data?.refresh_token==='refresh-'+userB?userB:userA;
        return send(200,{access_token:id,refresh_token:'refresh-'+id,expires_in:3600,user:{id,email:data?.email||'test@example.test'}});
      }
      if(u.pathname.includes('/auth/v1/logout'))return send(200,{});
      const who=req.headers().authorization?.replace('Bearer ','');
      if(![userA,userB].includes(who))return send(401,{});
      const query=(k)=>u.searchParams.get(k)?.replace(/^eq\./,'');
      const coll=query('coll'),id=query('id'),prev=query('updated_at');
      const matches=()=>[...rows.entries()].filter(([_,x])=>x.user_id===who&&(!coll||x.coll===coll)&&(!id||x.id===id)&&(!prev||x.updated_at===prev));
      if(method==='GET')return send(200,matches().map(([_,x])=>x));
      if(method==='POST'){
        const items=Array.isArray(data)?data:[data];
        if(failStage&&items.some(x=>x.coll.includes('/v/'))){if(items.length>1){const x=items[0];rows.set(key(who,x.coll,x.id),x)}return send(500,{message:'stage interrupted'});}
        if(!req.headers().prefer?.includes('merge-duplicates')&&items.some(x=>rows.has(key(who,x.coll,x.id))))return send(409,{});
        for(const x of items)rows.set(key(who,x.coll,x.id),x);return send(201,items);
      }
      if(method==='PATCH'){const out=[];for(const [k,x] of matches()){const nx={...x,...data};rows.set(k,nx);out.push(nx)}return send(200,out)}
      if(method==='DELETE'){deleteCount++;const out=[];for(const [k,x] of matches()){rows.delete(k);out.push(x)}return send(200,out)}
      return send(405,{});
    }
    if(u.hostname.includes('openrouter.ai')&&u.pathname.endsWith('/models'))return r.fulfill({status:200,contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:JSON.stringify({data:[{id:'mock-paid',pricing:{prompt:'0.002',completion:'0.004'}}]})});
    if(u.hostname.includes('openrouter.ai')&&u.pathname.endsWith('/completions')){modelCalls++;return r.fulfill({status:200,contentType:'text/event-stream',headers:{'access-control-allow-origin':'*'},body:'data: {"choices":[{"delta":{"content":"Test"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"cost":0.01}}\n\ndata: [DONE]\n\n'})}
    // Avoid all external endpoints (including provider login, font and live Google APIs).
    return r.abort();
  });
  const signIn=async name=>{await p.locator('#mbem').fill(name+'@example.test');await p.locator('#mbpw').fill('fake-password');await p.locator('#mblogin').click();await p.waitForFunction(n=>document.getElementById('who').textContent.includes(n),name,{timeout:8000});await p.waitForTimeout(800)};
  const openSettings=async()=>{if(!await p.locator('#mbsave').isVisible())await p.locator('#aibtn').click();await p.locator('#mbfile').waitFor()};
  const closeSettings=async()=>{if(await p.locator('#mbclose').isVisible())await p.locator('#mbclose').click()};
  await p.goto(url);await signIn('Alice');await openSettings();
  assert.ok((await p.locator('#who').textContent()).includes('Alice'));
  // Fake OpenRouter model, cost cap blocks call before the network.
  await p.locator('#kor').fill('fake-key');
  await p.locator('[data-rp="social"]').selectOption('openrouter');
  await p.locator('[data-rm="social"]').fill('mock-paid');
  await p.locator('#mbcostcap').fill('0.01');
  await p.locator('#mbsave').click();
  await p.locator('[data-test="social"]').click();
  await p.waitForFunction(()=>document.querySelector('#tr-social')?.textContent.includes('budget'));
  assert.equal(modelCalls,0);
  // A failed import must preserve the workspace pointer and the origin state.
  failStage=true;
  const bytes=Buffer.from(JSON.stringify(backup));
  await p.locator('#mbfile').setInputFiles({name:'backup.json',mimeType:'application/json',buffer:bytes});
  await p.waitForFunction(()=>document.querySelector('#mbimp')?.textContent.includes('stage interrupted'));
  assert.equal(rows.has(key(userA,'settings','workspace')),false);assert.equal(deleteCount,0);
  assert.ok(rows.has(key(userA,'data/users/'+userA,'state')));
  failStage=false;
  await p.locator('#mbfile').setInputFiles({name:'backup2.json',mimeType:'application/json',buffer:bytes});
  await p.waitForFunction(()=>document.querySelector('#who')?.textContent.includes('Nouvel univers'),{},{timeout:12000});
  assert.equal(deleteCount,0);assert.ok(rows.has(key(userA,'settings','workspace')));
  await closeSettings();
  // Album control and real export exercise the app entry point.
  await p.locator('[data-tab="chars"]').click();
  await p.getByText('📔 Album chronologique',{exact:true}).click();
  await p.locator('[data-albumadd="perso"]').click();
  await p.locator('.askov input').fill('Moment de test');
  await p.locator('.askov [data-a="1"]').click();
  await p.getByText('📔 Album chronologique',{exact:true}).click();
  await p.getByText('Moment de test',{exact:true}).waitFor();
  await p.locator('[data-tab="stories"]').click();
  await p.locator('[data-sopen="histoire"]').click();
  await p.getByText('Un chapitre spécial.',{exact:true}).waitFor();
  await p.locator('[data-sexp="histoire"]').click();
  const download= p.waitForEvent('download');await p.locator('[data-sexpk="histoire§fantheque"]').click();
  const file=await download;const js=JSON.parse(await fs.readFile(await file.path(),'utf8'));assert.equal(js.story.id,'histoire');assert.deepEqual(js.story.chapters,['Un chapitre spécial.']);
  // EPUB and branch are generated without touching the original.
  await p.locator('[data-sexp="histoire"]').click();const epub=p.waitForEvent('download');await p.locator('[data-sexpk="histoire§epub"]').click();
  const epubfile=await fs.readFile(await (await epub).path());assert.equal(epubfile.readUInt32LE(0),0x04034b50);
  await p.locator('[data-fork="histoire"]').click();await p.locator('.askov input').fill('Variante test');await p.locator('.askov [data-a="1"]').click();
  await p.getByText('Variante test',{exact:true}).waitFor();await p.locator('#sback').click();await p.locator('[data-sopen="histoire"]').waitFor();
  // Clone the complete workspace, then restore original via its saved pointer.
  const sourceId=rows.get(key(userA,'settings','workspace')).data.id;
  await openSettings();
  await Promise.all([p.waitForNavigation({waitUntil:'domcontentloaded',timeout:15000}),p.locator('#mbfork').click()]);
  await p.waitForFunction(()=>document.getElementById('who')?.textContent.includes('Nouvel univers'));
  const clone=rows.get(key(userA,'settings','workspace')).data;
  assert.notEqual(clone.id,sourceId);assert.ok(clone.history.includes(sourceId));assert.ok(clone.history.includes('legacy'));
  // Restore original workspace via its saved pointer.
  await openSettings();await p.locator('#mbrestore').click();await p.getByText('Espace d’origine',{exact:true}).last().click();
  await p.waitForFunction(()=>document.getElementById('who')?.textContent.includes('Alice'),{},{timeout:12000});
  await openSettings();await p.locator('#mbout').click();await signIn('Bob');
  assert.ok((await p.locator('#who').textContent()).includes('Bob'));
  const check=await p.evaluate(()=>{const keys=Object.keys(localStorage);return {keys,active:MB.storage.getItem('mortelbook-v1'),legacy:localStorage.getItem('mortelbook-v1')}});
  assert.ok(check.active.includes('Bob'));assert.ok(!check.active.includes('Nouvel univers'));assert.ok(check.legacy.includes('Ancien compte'));
  // Simulate competing state write: the local album must stay available without overwriting remote state.
  await closeSettings();
  const bobColl='data/users/'+userB,bobKey=key(userB,bobColl,'state'),remoteBob=rows.get(bobKey);
  const remoteState=JSON.parse(remoteBob.data.s);remoteState.me.name='Bob distant';
  rows.set(bobKey,{...remoteBob,updated_at:new Date(Date.now()+5000).toISOString(),data:{s:JSON.stringify(remoteState),at:Date.now()}});
  await p.locator('[data-tab="chars"]').click();
  await p.getByText('📔 Album chronologique',{exact:true}).click();
  await p.locator('[data-albumadd="perso"]').click();await p.locator('.askov input').fill('Copie locale Bob');await p.locator('.askov [data-a="1"]').click();
  await p.waitForFunction(()=>document.querySelector('#banner')?.textContent.includes('Deux versions existent'));
  assert.ok(JSON.parse(rows.get(bobKey).data.s).me.name.includes('Bob distant'));
  const bobLocal=await p.evaluate(()=>MB.storage.getItem('mortelbook-v1'));assert.ok(bobLocal.includes('Copie locale Bob'));
  assert.deepEqual(errors,[]);
  console.log('Integration: isolated accounts, budget block, failed/successful import, album, Fanthèque + EPUB export, forked story and workspace, restore and conflicting device passed.');
 }finally{if(browser)await browser.close();await new Promise(r=>server.close(r))}
}
run().catch(e=>{console.error(e);process.exitCode=1});
