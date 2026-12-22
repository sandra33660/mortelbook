const test=require('node:test');
const assert=require('node:assert/strict');
const S=require('../js/safe.js');
const vm=require('node:vm');
const fs=require('node:fs');
const fixture=()=>({app:'mortelbook',version:1,state:{me:{name:'Lectrice',emoji:'🙂'},chars:[{id:'perso',name:'Personnage',emoji:'🌿',universe:'Original',score:0,memories:[]}],posts:[],dms:{perso:[{from:'me',text:'bonjour'}]},groups:[],stories:[{id:'histoire',title:'Un soir',chars:['Personnage']}]},bodies:{histoire:{chapters:['Un chapitre.','Encore un.']}}});
function memoryStorage(){const m=new Map();return {get length(){return m.size},key:i=>[...m.keys()][i],setItem:(k,v)=>m.set(k,v),getItem:k=>m.get(k)||null,removeItem:k=>m.delete(k)}}
test('isolates two accounts and alternate universes on one origin',()=>{
  const base=memoryStorage();base.setItem('mortelbook-v1','ancien');
  const a=S.scopeStorage(base,'accountA'),b=S.scopeStorage(base,'accountB'),fork=S.scopeStorage(base,'accountA','univers2');
  a.setItem('mortelbook-v1','alice');fork.setItem('mortelbook-v1','variante');b.setItem('mortelbook-v1','bob');
  assert.equal(a.getItem('mortelbook-v1'),'alice');assert.equal(b.getItem('mortelbook-v1'),'bob');assert.equal(fork.getItem('mortelbook-v1'),'variante');
  assert.deepEqual(a.keys(),['mortelbook-v1']);a.removeItem('mortelbook-v1');assert.equal(b.getItem('mortelbook-v1'),'bob');assert.equal(base.getItem('mortelbook-v1'),'ancien');
});
test('legacy backup upgrades without changing original and rejects invalid imports',()=>{
  const f=fixture(),x=S.validateBackup(f);assert.equal(x.version,2);assert.equal(f.version,1);assert.deepEqual(S.backupSummary(x),{characters:1,stories:1,messages:1});
  assert.throws(()=>S.validateBackup({...f,version:99}),/version/);
  const a=fixture();a.state.chars[0].id='"><img src=x>';assert.throws(()=>S.validateBackup(a),/identifiant/i);
  const b=fixture();b.state.stories.push({...b.state.stories[0]});assert.throws(()=>S.validateBackup(b),/dupliqué/);
  const c=fixture();c.bodies={};assert.throws(()=>S.validateBackup(c),/incomplète/);
  const d=fixture();d.state.dms.perso[0].from='me" onclick="x';assert.throws(()=>S.validateBackup(d),/identifiant/i);
});
test('interrupted version staging never activates or touches old workspace',async()=>{
  const old={data:'conservées'},staged=[];
  let active='legacy';
  await assert.rejects(S.installWorkspace({backup:fixture(),account:'a',revision:'r1',previous:'legacy',writeRows:async rows=>{staged.push(rows[0]);throw Error('network')},activate:async v=>{active=v.id}}),/network/);
  assert.equal(active,'legacy');assert.deepEqual(old,{data:'conservées'});assert.equal(staged[0].coll,'data/users/a/v/r1');
});
test('successful import stages coherent state and long text chunks before switching pointer',async()=>{
  const f=fixture();f.bodies.histoire.chapters[0]='é🌺'.repeat(50000);
  const stages=[];let rows;
  const r=await S.installWorkspace({backup:f,account:'a',revision:'r2',previous:'legacy',at:10,writeRows:async x=>{rows=x;stages.push('write')},activate:async p=>{stages.push('activate');assert.deepEqual(p,{id:'r2',previous:'legacy',at:10})}});
  assert.deepEqual(stages,['write','activate']);assert.ok(rows.every(x=>x.coll==='data/users/a/v/r2'));const state=JSON.parse(rows.find(r=>r.id==='state').data.s);assert.equal(state.storageVersion,2);
  const manifest=rows.find(x=>x.id==='story-histoire').data;let j='';for(let i=0;i<manifest.n;i++)j+=rows.find(x=>x.id==='story-histoire~r2~'+i).data.s;
  assert.equal(JSON.parse(j).chapters[0],f.bodies.histoire.chapters[0]);assert.equal(r.count,rows.length);
});
test('optimistic sync chooses cloud, keeps offline changes or blocks competing edits',()=>{
  const base={hasLocal:true,hasRemote:true,localRevision:'a',remoteRevision:'b'};
  assert.equal(S.shouldUseLocal({...base,dirty:false}),'remote');
  assert.equal(S.shouldUseLocal({...base,dirty:true}),'conflict');
  assert.equal(S.shouldUseLocal({...base,dirty:true,remoteRevision:'a'}),'local');
  assert.equal(S.shouldUseLocal({...base,dirty:true,hasRemote:false}),'local');
});
test('forked story has a fresh identity and original chapters are unchanged',()=>{
  const f=fixture(),e=f.state.stories[0],b=f.bodies.histoire;
  const fork=S.forkStory(e,b,1,'variant',100,'Variante');fork.body.chapters.push('Nouvelle suite');
  assert.deepEqual(b.chapters,['Un chapitre.','Encore un.']);assert.equal(fork.entry.forkOf.id,e.id);assert.equal(fork.entry.id,'variant');
  const json=S.fanExport(fork.entry,fork.body);assert.equal(json.story.id,'variant');assert.equal(json.app,'mortelbook');assert.equal(json.story.chapters.length,2);
});
test('EPUB has proper uncompressed mimetype first and XML escaped content',()=>{
  const f=fixture(),b=f.bodies.histoire;{f.state.stories[0].title='A & B';b.chapters[0]='<texte>'; }
  const bytes=Buffer.from(S.epub(f.state.stories[0],b));assert.equal(bytes.readUInt32LE(0),0x04034b50);assert.equal(bytes.readUInt16LE(8),0);
  assert.equal(bytes.subarray(30,38).toString(),'mimetype');assert.equal(bytes.subarray(38,58).toString(),'application/epub+zip');
  assert.ok(bytes.includes(Buffer.from('&lt;texte&gt;')));assert.ok(bytes.includes(Buffer.from('EPUB/book.opf')));
});
test('service worker activation preserves other PWA caches',async()=>{
  const events={},deleted=[];const caches={keys:async()=>['mortelbook-v1','mortelbook-v28','fantheque-v3','recette-v7'],delete:async k=>deleted.push(k)};
  const ctx={URL,caches,location:{origin:'https://site.test'},self:{registration:{scope:'https://site.test/mortelbook/'},addEventListener:(k,fn)=>events[k]=fn,clients:{claim:async()=>{}},skipWaiting:async()=>{}}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../sw.js'),'utf8'),ctx);
  let p;events.activate({waitUntil:v=>{p=v}});await p;assert.deepEqual(deleted,['mortelbook-v1']);
});
