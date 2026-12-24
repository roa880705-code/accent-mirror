"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const {randomUUID}=require("node:crypto");
const {createRecordingCorpus,installRecordingCorpusRoutes,PATTERNS,REFERENCE,LEGACY_REFERENCE,wavInfo,corpusReceipt}=require("../src/services/recordingCorpus");
const {createValidationAccess}=require("../src/services/validationAccess");
function wav(seconds=.5,rate=16000){const n=Math.round(seconds*rate)*2,b=Buffer.alloc(44+n);b.write("RIFF",0);b.writeUInt32LE(n+36,4);b.write("WAVEfmt ",8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*2,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write("data",36);b.writeUInt32LE(n,40);return b;}
const english=(patternId="natural")=>({patternId,kind:"english",note:"検証メモ",pairId:null});
async function fixture(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),"am-recording-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return {dir,store:createRecordingCorpus(dir)};}
test("all patterns have unique IDs, positional types and fixed reference",()=>{assert.equal(new Set(PATTERNS.map(x=>x.id)).size,PATTERNS.length);assert.equal(REFERENCE.english,"Could you help me?");for(const id of ["weak-head","weak-middle","weak-end","local-fast","natural"])assert.ok(PATTERNS.find(x=>x.id===id));});
test("persist original WAV and metadata across store reinitialization; retry idempotent",async t=>{const {dir,store}=await fixture(t),id=randomUUID(),audio=wav();const a=await store.save(id,english(),audio);const b=await createRecordingCorpus(dir).save(id,english(),audio);assert.deepEqual(a,b);assert.equal((await store.snapshot()).recordings.length,1);assert.deepEqual(await store.audio(id),audio);assert.equal(a.durationMs,500);await assert.rejects(store.save(id,{...english(),note:"different"},audio),{status:409});});
test("multiple takes are retained and Japanese is explicitly paired",async t=>{const {store}=await fixture(t),a=randomUUID(),b=randomUUID(),j=randomUUID();await Promise.all([store.save(a,english("weak-head"),wav()),store.save(b,english("weak-head"),wav())]);await store.save(j,{...english("weak-head"),kind:"japanese",pairId:a,referenceJapanese:REFERENCE.japanese},wav());assert.equal((await store.snapshot()).recordings.length,3);await assert.rejects(store.save(randomUUID(),{...english("weak-end"),kind:"japanese",pairId:a,referenceJapanese:REFERENCE.japanese},wav()),{status:400});await assert.rejects(store.remove(a),{status:409});await store.remove(j);await store.remove(a);assert.equal((await store.snapshot()).recordings.length,1);});
test("invalid ids, malformed WAV, oversized duration and invalid metadata rejected",async t=>{const {store}=await fixture(t);await assert.rejects(store.save("../../file",english(),wav()),{status:400});await assert.rejects(store.save(randomUUID(),english("wrong"),wav()),{status:400});await assert.rejects(store.save(randomUUID(),english(),Buffer.alloc(100)),{status:400});assert.throws(()=>wavInfo(wav(31)),{status:400});assert.throws(()=>wavInfo(wav(.1)),{status:400});await assert.rejects(store.get(randomUUID()),{status:404});assert.equal((await store.snapshot()).recordings.length,0);});
test("all corpus routes are mounted after existing access middleware",async t=>{const {dir}=await fixture(t);const calls=[],app={use:(...a)=>calls.push(["use",...a]),get:(...a)=>calls.push(["get",...a]),put:(...a)=>calls.push(["put",...a]),post:(...a)=>calls.push(["post",...a]),delete:(...a)=>calls.push(["delete",...a])};const access=createValidationAccess("a-test-only-key-not-used-in-production");installRecordingCorpusRoutes(app,{raw:()=>()=>{}},access,dir);assert.equal(calls[0][0],"use");assert.equal(calls[0][1],"/api/lab/recording-corpus");assert.equal(calls[0][2],access.requireAccess);let status;calls[0][2]({headers:{}},{set(){return this},status(n){status=n;return this},json(){}},()=>assert.fail("unauthenticated request accepted"));assert.equal(status,401);assert.equal(calls.length,12);assert.equal(calls.filter(c=>c[1]==="/api/lab/recording-corpus-read"&&c[0]==="use").length,1);assert.ok(!calls.some(c=>["put","delete","post"].includes(c[0])&&c[1].startsWith("/api/lab/recording-corpus-read")));});

test("private operational receipt contains only aggregated pattern counts",()=>{
  const receipt=corpusReceipt({recordings:[
    {id:"private-id",patternId:"natural",kind:"english",note:"private-note",sha256:"private-hash"},
    {id:"private-id2",patternId:"natural",kind:"japanese",pairId:"private-id"},
    {id:"private-id3",patternId:"weak-end",kind:"english"}
  ]});
  assert.equal(receipt.total,3);assert.equal(receipt.english,2);assert.equal(receipt.japanese,1);
  assert.equal(receipt.completedPatterns,2);
  assert.deepEqual(receipt.patterns,[{patternId:"natural",english:1,japanese:1},{patternId:"weak-end",english:1,japanese:0}]);
  assert.doesNotMatch(JSON.stringify(receipt),/private|sha256|note|pairId/);
});

test("Japanese reference revision is saved per take without relabelling legacy recordings",async t=>{
  const {dir,store}=await fixture(t),eng=randomUUID(),oldId=randomUUID(),newId=randomUUID(),audio=wav();
  await store.save(eng,{...english(),referenceJapanese:LEGACY_REFERENCE.japanese},audio);
  const old=await store.save(oldId,{...english(),kind:"japanese",pairId:eng,referenceJapanese:LEGACY_REFERENCE.japanese},audio);
  const newer=await store.save(newId,{...english(),kind:"japanese",pairId:eng,referenceJapanese:REFERENCE.japanese},audio);
  const reopened=createRecordingCorpus(dir);
  assert.equal((await reopened.snapshot()).reference.japanese,"私を手伝ってもらえますか？");
  assert.deepEqual(await reopened.get(oldId),old);
  assert.deepEqual(await reopened.get(newId),newer);
  assert.equal(old.reference.japanese,"手伝ってもらえますか？");
  assert.equal(newer.reference.japanese,"私を手伝ってもらえますか？");
  assert.deepEqual(await reopened.audio(oldId),audio);
  await assert.rejects(store.save(randomUUID(),{...english(),kind:"japanese",pairId:eng},audio),{status:409});
  await assert.rejects(store.save(oldId,{...english(),kind:"japanese",pairId:eng,referenceJapanese:REFERENCE.japanese},audio),{status:409});
});
