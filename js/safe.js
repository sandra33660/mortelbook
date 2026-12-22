/* Pure helpers shared by the app and regression tests (no external dependency). */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.MBSafe=api})(typeof globalThis==='object'?globalThis:this,function(){
'use strict';
const clone=v=>JSON.parse(JSON.stringify(v));
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const validId=v=>typeof v==='string'&&/^[\p{L}\p{N}_-]{1,120}$/u.test(v)&&!['__proto__','constructor','prototype'].includes(v);
const check=(ok,message)=>{if(!ok)throw new Error(message)};
function scopeStorage(storage,account,workspace='legacy'){
  const prefix='mortelbook:'+account+':'+workspace+':';
  check(validId(account)&&validId(workspace),'Compte ou espace invalide');
  return {getItem:k=>storage.getItem(prefix+k),setItem:(k,v)=>storage.setItem(prefix+k,v),removeItem:k=>storage.removeItem(prefix+k),keys:()=>Array.from({length:storage.length},(_,i)=>storage.key(i)).filter(k=>k&&k.startsWith(prefix)).map(k=>k.slice(prefix.length))};
}
function verifyTree(v,depth=0){
  check(depth<45,'Sauvegarde trop imbriquée');
  if(Array.isArray(v))v.forEach(x=>verifyTree(x,depth+1));
  else if(plain(v))for(const [k,x] of Object.entries(v)){
    check(!['__proto__','prototype','constructor'].includes(k),'Clé de donnée invalide');
    if(['id','from','author','who','repostOf','dateWith','groupWith'].includes(k)&&x!==null&&x!==undefined)check(validId(x),'Identifiant de donnée invalide');
    if(['score','ts','savedAt','lastSeen','words','total','done','readCh','users','limit','eur','pin','pout','hours','maxPosts'].includes(k)&&x!==null&&x!==undefined&&typeof x!=='boolean')check(typeof x==='number'&&Number.isFinite(x),'Valeur numérique invalide : '+k);
    verifyTree(x,depth+1);
  }
}
const finite=v=>typeof v==='number'&&Number.isFinite(v);
function verifyList(list,label,validator){
  check(Array.isArray(list),label+' invalide');const ids=new Set();
  for(const entry of list){check(plain(entry)&&validId(entry.id)&&!ids.has(entry.id),label+' : identifiant invalide ou dupliqué');ids.add(entry.id);validator&&validator(entry)}
  return ids;
}
function validateBackup(value){
  check(plain(value)&&value.app==='mortelbook'&&[1,2].includes(value.version)&&plain(value.state),'Format ou version de sauvegarde non reconnu');
  verifyTree(value);
  const st=value.state,bodies=value.bodies||{};
  check(plain(st.me)&&typeof st.me.name==='string'&&typeof st.me.emoji==='string','Profil invalide');
  const charIds=verifyList(st.chars,'Personnages',c=>check(typeof c.name==='string'&&typeof c.emoji==='string'&&typeof c.universe==='string'&&finite(c.score)&&(!c.memories||(Array.isArray(c.memories)&&c.memories.every(x=>typeof x==='string'))),'Personnage incomplet'));
  verifyList(st.posts,'Publications',p=>check(typeof p.text==='string'&&typeof p.author==='string'&&Array.isArray(p.comments)&&p.comments.every(c=>plain(c)&&typeof c.text==='string'),'Publication incomplète'));
  const storyIds=verifyList(st.stories||[],'Histoires',s=>check(typeof s.title==='string'&&Array.isArray(s.chars)&&s.chars.every(c=>typeof c==='string'),'Histoire invalide'));
  const msgs=x=>Array.isArray(x)&&x.every(m=>plain(m)&&typeof m.text==='string'&&typeof m.from==='string');
  check(plain(st.dms||{})&&Object.entries(st.dms||{}).every(([k,m])=>validId(k)&&msgs(m)),'Messages invalides');
  verifyList(st.groups||[],'Groupes',g=>check(typeof g.name==='string'&&Array.isArray(g.members)&&g.members.every(validId)&&msgs(g.msgs||[]),'Groupe invalide'));
  if(st.lists)verifyList(st.lists,'Listes',l=>check(typeof l.name==='string','Liste invalide'));
  for(const c of st.chars){
    if(c.album)verifyList(c.album,'Album',x=>check(typeof x.title==='string'&&typeof x.note==='string','Souvenir invalide'));
    if(c.pins)check(Array.isArray(c.pins)&&c.pins.every(x=>plain(x)&&typeof x.t==='string'&&validId(x.who)),'Message épinglé invalide');
  }
  for(const e of st.stories||[])if(e.saga)check(plain(e.saga)&&Number.isInteger(e.saga.total)&&Array.isArray(e.saga.plan)&&Array.isArray(e.saga.summaries)&&Array.isArray(e.saga.titles),'Saga invalide');
  check(plain(bodies)&&Object.entries(bodies).every(([k,b])=>storyIds.has(k)&&plain(b)&&Array.isArray(b.chapters)&&b.chapters.every(c=>typeof c==='string')),'Chapitres invalides');
  check([...storyIds].every(id=>Object.hasOwn(bodies,id)),'Sauvegarde incomplète : contenu d’histoire manquant');
  return clone({app:'mortelbook',version:2,state:st,bodies});
}
function backupSummary(b){return {characters:b.state.chars.length,stories:Object.keys(b.bodies).length,messages:Object.values(b.state.dms||{}).reduce((n,m)=>n+m.length,0)+(b.state.groups||[]).reduce((n,g)=>n+(g.msgs||[]).length,0)}}
function splitText(j,limit=50000){const out=[];let i=0;while(i<j.length){let end=Math.min(j.length,i+limit);if(end<j.length&&/[\uD800-\uDBFF]/.test(j[end-1]))end--;out.push(j.slice(i,end));i=end}return out.length?out:['']}
function chunkRows(coll,id,data,at,revision){
  const parts=splitText(JSON.stringify(data));
  if(parts.length===1)return [{coll,id,data:{s:parts[0],at}}];
  return [...parts.map((s,i)=>({coll,id:id+'~'+revision+'~'+i,data:{s}})),{coll,id,data:{n:parts.length,v:revision,at}}];
}
/* The old workspace stays intact. Activation is an optimistic pointer compare-and-swap. */
async function installWorkspace({backup,account,revision,previous,writeRows,activate,at=Date.now()}){
  const b=validateBackup(backup),coll='data/users/'+account+'/v/'+revision;
  check(validId(account)&&validId(revision),'Espace invalide');
  const state={...b.state,storageVersion:2,savedAt:at,lastSeen:at,sid:'import-'+revision};delete state.fresh;
  const rows=chunkRows(coll,'state',state,at,revision);
  for(const [id,body] of Object.entries(b.bodies))rows.push(...chunkRows(coll,'story-'+id,body,at,revision));
  await writeRows(rows);await activate({id:revision,previous:previous||'legacy',at});
  return {id:revision,count:rows.length};
}
function shouldUseLocal({remoteRevision,localRevision,dirty,hasLocal,hasRemote}){
  if(!hasLocal)return 'remote';
  if(!hasRemote)return 'local';
  if(!dirty)return 'remote';
  return localRevision&&remoteRevision===localRevision?'local':'conflict';
}
function forkStory(entry,body,keep,newId,at,title){
  check(Number.isInteger(keep)&&keep>=0&&keep<=body.chapters.length,'Chapitre de bifurcation invalide');
  const e={...clone(entry),id:newId,title: title||entry.title+' — Variante',ts:at,fav:false,readCh:Math.max(0,keep-1),newCh:[],forkOf:{id:entry.id,afterChapter:keep}};
  const b={chapters:body.chapters.slice(0,keep),savedAt:at};
  if(e.saga){e.saga.summaries=(e.saga.summaries||[]).slice(0,keep);e.saga.titles=(e.saga.titles||[]).slice(0,keep);e.saga.done=keep;e.saga.facts=[]}
  e.words=b.chapters.join(' ').trim().split(/\s+/).filter(Boolean).length;
  return {entry:e,body:b};
}
function fanExport(entry,body){return {app:'mortelbook',version:1,story:{id:entry.id,title:entry.title,author:'Mortelbook',summary:(entry.saga?.summaries||[]).join(' ').slice(0,4000),chapters:body.chapters.map(String),characters:entry.chars||[],createdAt:new Date(entry.ts||Date.now()).toISOString()}}}
const xml=s=>String(s??'').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,'').replace(/[<>&"']/g,k=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[k]));
const bytes=s=>new TextEncoder().encode(s); 
function crc32(buf){let c=-1;for(const oct of buf){c^=oct;for(let i=0;i<8;i++)c=(c>>>1)^((0-(c&1))&0xedb88320)}return(c^-1)>>>0}
function zip(files){
  const pieces=[],central=[];let offset=0,size=0;
  const make=n=>new Uint8Array(n),set=(a,o,v,n=4)=>new DataView(a.buffer).setUint32(o,v,true);
  const u16=(a,o,v)=>new DataView(a.buffer).setUint16(o,v,true);
  for(const [path,content] of files){const name=bytes(path),data=bytes(content),crc=crc32(data),local=make(30),dir=make(46);set(local,0,0x04034b50);u16(local,4,20);u16(local,6,0x0800);set(local,14,crc);set(local,18,data.length);set(local,22,data.length);u16(local,26,name.length);
    set(dir,0,0x02014b50);u16(dir,4,20);u16(dir,6,20);u16(dir,8,0x0800);set(dir,16,crc);set(dir,20,data.length);set(dir,24,data.length);u16(dir,28,name.length);set(dir,42,offset);
    pieces.push(local,name,data);central.push(dir,name);offset+=local.length+name.length+data.length;size+=dir.length+name.length}
  const end=make(22);set(end,0,0x06054b50);u16(end,8,files.length);u16(end,10,files.length);set(end,12,size);set(end,16,offset);
  const result=make(offset+size+22);let p=0;for(const x of [...pieces,...central,end]){result.set(x,p);p+=x.length}return result;
}
function epub(entry,body){
  const title=xml(entry.title),chapters=body.chapters.map((c,i)=>({name:'chapter-'+(i+1)+'.xhtml',title:xml(entry.saga?.titles?.[i]||'Chapitre '+(i+1)),content:String(c)}));
  const html=(heading,inner)=>'<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="fr" xml:lang="fr"><head><title>'+heading+'</title></head><body>'+inner+'</body></html>';
  const opf='<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">urn:mortelbook:'+xml(entry.id)+'</dc:identifier><dc:title>'+title+'</dc:title><dc:language>fr</dc:language><dc:creator>Mortelbook</dc:creator><meta property="dcterms:modified">'+new Date(entry.ts||Date.now()).toISOString().replace(/\.\d{3}Z$/,'Z')+'</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'+chapters.map((c,i)=>'<item id="c'+i+'" href="'+c.name+'" media-type="application/xhtml+xml"/>').join('')+'</manifest><spine>'+chapters.map((_,i)=>'<itemref idref="c'+i+'"/>').join('')+'</spine></package>';
  return zip([['mimetype','application/epub+zip'],['META-INF/container.xml','<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],['EPUB/book.opf',opf],['EPUB/nav.xhtml',html(title,'<nav epub:type="toc" id="toc"><h1>'+title+'</h1><ol>'+chapters.map(c=>'<li><a href="'+c.name+'">'+c.title+'</a></li>').join('')+'</ol></nav>')],...chapters.map(c=>['EPUB/'+c.name,html(c.title,'<h1>'+c.title+'</h1>'+c.content.split(/\n+/).filter(x=>x.trim()).map(x=>'<p>'+xml(x)+'</p>').join(''))])]);
}
return {scopeStorage,validateBackup,backupSummary,chunkRows,installWorkspace,shouldUseLocal,forkStory,fanExport,epub};
});
