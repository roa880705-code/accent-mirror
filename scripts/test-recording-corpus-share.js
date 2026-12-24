"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const {createCorpusShare,installCorpusShareRoutes}=require("../src/services/recordingCorpusShare");
async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"am-share-test-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let time=Date.parse("2026-12-24T00:00:00Z");
  return {dir,share:createCorpusShare(dir,{now:()=>time}),advance:n=>time+=n,now:()=>time};
}
test("grant is absent initially, high entropy, hash only on disk, expires after 24 hours",async t=>{
  const {dir,share,advance}=await fixture(t);
  assert.equal((await share.status()).active,false);
  assert.equal(await share.accepts(""),false);
  const grant=await share.issue();
  assert.match(grant.code,/^AMR1-[A-Za-z0-9_-]{43}$/);
  assert.equal(await share.accepts(grant.code),true);
  assert.equal(await createCorpusShare(dir,{now:()=>Date.parse("2026-12-24T00:00:00Z")}).accepts(grant.code),true);
  const persisted=await fs.readFile(path.join(dir,".share-grant.json"),"utf8");
  assert.ok(!persisted.includes(grant.code));
  assert.equal(await share.accepts("AMR1-"+"x".repeat(43)),false);
  advance(24*60*60*1000);
  assert.equal(await share.accepts(grant.code),false);
  assert.equal((await share.status()).active,false);
});
test("reissue revokes earlier code; explicit revoke ends access",async t=>{
  const {share}=await fixture(t);
  const a=await share.issue(),b=await share.issue();
  assert.notEqual(a.code,b.code);
  assert.equal(await share.accepts(a.code),false);
  assert.equal(await share.accepts(b.code),true);
  await share.revoke();assert.equal(await share.accepts(b.code),false);
});
test("read route denies missing, invalid and revoked codes and cannot mutate corpus",async t=>{
  const {dir}=await fixture(t),calls=[];
  const app={use:(...a)=>calls.push(["use",...a]),get:(...a)=>calls.push(["get",...a]),post:(...a)=>calls.push(["post",...a]),delete:(...a)=>calls.push(["delete",...a])};
  installCorpusShareRoutes(app,null,fn=>fn,{snapshot:()=>({recordings:[]}),audio:()=>Buffer.from("fixture")},dir);
  const admin="/api/lab/recording-corpus/share",read="/api/lab/recording-corpus-read";
  const invoke=async(header)=>{let status,passed=false,headers={};await calls.find(c=>c[0]==="use"&&c[1]===read)[2]({get:()=>header},{set(k,v){headers[k]=v;return this;},status(n){status=n;return this;},json(){}},()=>{passed=true});return {status,passed,headers};};
  assert.equal((await invoke("")).status,401);
  let issue;
  await calls.find(c=>c[0]==="post"&&c[1]===admin)[2]({is:()=>true,body:{consent:"read-corpus-24h"}},{json(v){issue=v}});
  assert.equal((await invoke("Bearer "+issue.code)).passed,true);
  assert.equal((await invoke("Bearer "+issue.code)).headers["Cache-Control"],"private, no-store");
  assert.ok(!calls.filter(c=>c[1].startsWith(read)).some(c=>["post","delete","put"].includes(c[0])));
  await calls.find(c=>c[0]==="delete"&&c[1]===admin)[2]({}, {json(){}});
  assert.equal((await invoke("Bearer "+issue.code)).status,401);
});
