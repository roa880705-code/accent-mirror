const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'..','todo-stopwatch','script.js'),'utf8');
class El {
  constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.attributes={};this.events={};this.textContent='';this.className='';this.hidden=false;this.classList={toggle(){}};}
  set innerHTML(_){this.children=[];this.textContent='';}
  appendChild(el){this.children.push(el);return el;}
  append(...els){els.forEach(el=>this.appendChild(el));}
  setAttribute(k,v){this.attributes[k]=v;}
  addEventListener(k,fn){this.events[k]=fn;}
  click(){this.events.click?.();}
  remove(){this.removed=true;}
}
const all=(el,tag)=> (el.tag===tag?[el]:[]).concat(el.children.flatMap(c=>all(c,tag)));
function harness(){
  const root=new El('div'),body=new El('body'),deviceBtn=new El('button'),deviceMessage=new El('p'), downloads=[],revoked=[];
  const appSync={recoveryArchive:(p,source)=>JSON.stringify({source,records:source==='snapshot'?p.rows:p.currentRows}),conflictArchive:()=>null};
  const sandbox={snapshotDetail:root,window:{AppSync:appSync},document:{createElement:tag=>new El(tag),getElementById:id=>({deviceBackupBtn:deviceBtn,deviceBackupMessage:deviceMessage})[id]||null,body},
    Blob,URL:{createObjectURL:blob=>{downloads.push(blob);return 'blob:test';},revokeObjectURL:url=>revoked.push(url)},setTimeout:fn=>fn(),Intl,Date,todayStr:()=> '2026-12-24'};
  const a=source.indexOf('  const SNAPSHOT_KEY_LABELS ='); const b=source.indexOf('  async function loadSnapshotDetail(',a);
  assert(a>=0&&b>a);vm.runInNewContext(source.slice(a,b),sandbox);
  return {root,body,deviceBtn,deviceMessage,downloads,revoked,sandbox,appSync};
}
const fixture={snapshotDate:'2026-12-24',comparedAt:'2026-12-24T01:00:00Z',rows:[{key:'plans:v1',value:[{name:'以前の予定'}],captured_at:'2026-12-23T21:48:00Z'}],currentRows:[{key:'plans:v1',value:[{name:'現在の予定'}]}],changes:[{key:'plans:v1',status:'changed'}]};
test('recovery UI shows capture time, difference and two explicit download controls; opening is read-only',async()=>{
  const h=harness();h.sandbox.renderSnapshotDetail(fixture);
  const buttons=all(h.root,'button');assert.deepEqual(buttons.map(e=>e.textContent),['この日のバックアップを保存','比較時のクラウドデータを保存']);
  assert.equal(h.downloads.length,0);assert.ok(all(h.root,'summary')[0].textContent.includes('変更あり'));
  buttons[0].click();assert.equal(h.downloads.length,1);
  const saved=JSON.parse(await h.downloads[0].text());assert.equal(saved.source,'snapshot');assert.equal(saved.records[0].value[0].name,'以前の予定');
  assert.equal(h.body.children[0].download,'singletask-backup-2026-12-24.json');assert.equal(h.revoked.length,1);
});
test('failed current comparison still enables only the historical backup download',()=>{
  const h=harness();h.sandbox.renderSnapshotDetail({...fixture,currentRows:null,changes:[]});
  assert.deepEqual(all(h.root,'button').map(e=>e.textContent),['この日のバックアップを保存']);
  assert.ok(all(h.root,'p').some(e=>e.textContent.includes('比較に失敗')));
});
test('archive unavailable after account change is not downloaded',()=>{
  const h=harness();h.sandbox.renderSnapshotDetail(fixture);h.appSync.recoveryArchive=()=>null;
  all(h.root,'button')[0].click();assert.equal(h.downloads.length,0);
  assert.ok(all(h.root,'p').some(e=>e.textContent.includes('データを取得できません')));
});

test('device backup button downloads without needing the cloud, then displays a clear result',async()=>{
  const h=harness();
  h.appSync.deviceArchive=()=>JSON.stringify({source:'device-local',records:[{key:'plans:v1',value:['test']}]});
  h.deviceBtn.click();
  assert.equal(h.downloads.length,1);
  assert.equal(JSON.parse(await h.downloads[0].text()).source,'device-local');
  assert.match(h.deviceMessage.textContent,/保存を開始/);
  h.appSync.deviceArchive=()=>null;
  h.deviceBtn.click();
  assert.equal(h.downloads.length,1);
  assert.match(h.deviceMessage.textContent,/データがありません/);
});
