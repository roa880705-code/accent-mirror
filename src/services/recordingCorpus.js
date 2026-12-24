"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const { COULD_HELP_ME } = require("../config/mirrorTranslations");
const LEGACY_REFERENCE = Object.freeze({ setId: "lab-could", english: COULD_HELP_ME.english, japanese: COULD_HELP_ME.japanese });
const REFERENCE = Object.freeze({ ...LEGACY_REFERENCE, japanese: COULD_HELP_ME.mirrorJapanese, translationVersion: COULD_HELP_ME.translationVersion });
const PATTERNS = [
  ["natural","自然な発音（基準）","全体","普段の自然な英語で、意図的な癖を加えずに読む。"],
  ["vowel-could","母音追加：could","could・語末付近","could だけを「クルド」に近づける。残りは自然に。"],
  ["vowel-help","母音追加：help","help・中盤〜語末","help の子音間や末尾に母音を足す。子音自体は消さない。"],
  ["katakana-all","カタカナ英語","文全体","全体をカタカナ英語らしく、母音を加え、音を粒立てる。"],
  ["weak-head","子音弱化：先頭","help・語頭 h","help の h の輪郭だけを弱め、残りは自然に。"],
  ["weak-middle","子音弱化：中盤","help・語中 l","help の l の輪郭だけを弱め、残りは自然に。"],
  ["weak-end","子音弱化：語尾","help・語末 p","help の p の輪郭だけを弱める。母音は足さない。"],
  ["mumble","もごもご","文全体","音の輪郭を弱め、口の動きが小さく不明瞭な発音にする。速度は変えない。"],
  ["length-start","音を伸ばす：前半","could・母音","could の母音だけを意図的に長くする。他は自然に。"],
  ["length-middle","音を伸ばす：中盤","help・母音","help の母音だけを意図的に長くする。他は自然に。"],
  ["length-end","音を伸ばす：語尾","me・母音","me の母音だけを意図的に長くする。他は自然に。"],
  ["slow","ゆっくり","文全体","全体をゆっくり、音の種類や抑揚はなるべく自然に。"],
  ["fast","早口","文全体","全体を早く、音の種類はなるべく自然に。"],
  ["local-fast","部分早口（Rule 11）","could you","could you だけを早くし、help me は普段の速さで。"],
  ["pause","区切り","you と help の間","you の直後で不自然に間を空ける。それ以外は自然に。"],
  ["segmented","一語ずつ区切る","文全体","各単語の間に短い間を入れ、連結を減らす。"],
  ["pitch-zigzag","音程の上げ下げ","文全体","速さや母音を変えず、音程の上下だけを大きくする。"],
  ["pitch-end","文末の音程","me・文末","文末だけを普段と異なる大きな下降または上昇にする。方向をメモに残す。"]
].map(([id,label,location,instruction])=>({id,label,location,instruction}));
const MAX_BYTES = 150*1024*1024, MAX_COUNT = 200, MAX_SECONDS = 30;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function fail(status,message){ throw Object.assign(new Error(message),{status}); }
function checkId(id){if(typeof id!=="string" || !UUID.test(id)) fail(400,"録音IDが不正です。");}
function wavInfo(b){
  if(!Buffer.isBuffer(b)||b.length<44||b.toString("ascii",0,4)!=="RIFF"||b.toString("ascii",8,16)!=="WAVEfmt "||b.toString("ascii",36,40)!=="data") fail(400,"WAV録音が必要です。");
  const rate=b.readUInt32LE(24), bytes=b.readUInt32LE(40);
  if(b.readUInt32LE(4)!==b.length-8||b.readUInt32LE(16)!==16||b.readUInt16LE(20)!==1||b.readUInt16LE(22)!==1||b.readUInt16LE(34)!==16||b.readUInt16LE(32)!==2||rate<8000||rate>96000||b.readUInt32LE(28)!==rate*2||bytes!==b.length-44||bytes%2) fail(400,"録音の形式が不正です。");
  const seconds=bytes/(rate*2);
  if(seconds<0.25||seconds>MAX_SECONDS) fail(400,"録音は0.25〜30秒にしてください。");
  return {durationMs:Math.round(seconds*1000),sampleRate:rate,bytes:b.length};
}
function createRecordingCorpus(dir){
  let pending=Promise.resolve();
  const serial=fn=>{const result=pending.then(fn);pending=result.catch(()=>{});return result;};
  async function list(){
    await fs.mkdir(dir,{recursive:true,mode:0o700});
    const entries=await fs.readdir(dir,{withFileTypes:true});
    const recordings=await Promise.all(entries.filter(e=>e.isDirectory()&&UUID.test(e.name)).map(e=>fs.readFile(path.join(dir,e.name,"meta.json"),"utf8").then(JSON.parse)));
    return recordings.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  }
  async function get(id){checkId(id);try{return JSON.parse(await fs.readFile(path.join(dir,id,"meta.json"),"utf8"));}catch(e){if(e.code==="ENOENT")fail(404,"録音が見つかりません。");throw e;}}
  async function snapshot(){const recordings=await list();return {reference:REFERENCE,patterns:PATTERNS,recordings,quota:{bytes:recordings.reduce((n,r)=>n+r.bytes,0),maxBytes:MAX_BYTES,maxCount:MAX_COUNT,maxSeconds:MAX_SECONDS}};}
  async function save(id,meta,buffer){return serial(async()=>{
    checkId(id);
    const pattern=PATTERNS.find(p=>p.id===meta?.patternId);
    if(!pattern||!["english","japanese"].includes(meta?.kind)||typeof meta.note!=="string"||meta.note.length>500)fail(400,"録音条件が不正です。");
    const pairId=meta.kind==="japanese"?meta.pairId:null;
    if(meta.kind==="japanese"){const pair=await get(pairId);if(pair.kind!=="english"||pair.patternId!==pattern.id)fail(400,"対応する英語録音を選んでください。");}
    const info=wavInfo(buffer), hash=crypto.createHash("sha256").update(buffer).digest("hex");
    const fields={id,patternId:pattern.id,kind:meta.kind,pairId,note:meta.note,...info,sha256:hash};
    const state=await snapshot(), old=state.recordings.find(r=>r.id===id);
    if(old){if(Object.entries(fields).every(([key,value])=>old[key]===value) && (meta.referenceJapanese == null || old.reference?.japanese === meta.referenceJapanese))return old;fail(409,"同じ録音IDに異なるデータがあります。");}
    // Record the actual displayed text, not the current server default. An old
    // recording page may still contain a pre-update draft. Japanese recordings
    // without an explicit displayed translation must not be silently relabelled.
    if(meta.kind==="japanese" && !meta.referenceJapanese)fail(409,"録音時の日本語訳を確認できません。旧画面の録音は保存できないため、画面を更新して録り直してください。");
    const reference = meta.referenceJapanese === LEGACY_REFERENCE.japanese ? LEGACY_REFERENCE
      : meta.referenceJapanese === REFERENCE.japanese || (meta.kind==="english" && meta.referenceJapanese == null) ? REFERENCE : null;
    if(!reference)fail(400,"録音時の日本語訳が不正です。");
    if(state.recordings.length>=MAX_COUNT||state.quota.bytes+info.bytes>MAX_BYTES)fail(507,"録音保存の上限に達しました。不要な録音を削除してください。");
    const record={...fields,createdAt:new Date().toISOString(),reference};
    const temp=await fs.mkdtemp(path.join(dir,".upload-"));
    try{await fs.writeFile(path.join(temp,"audio.wav"),buffer,{mode:0o600});await fs.writeFile(path.join(temp,"meta.json"),JSON.stringify(record),{mode:0o600});await fs.rename(temp,path.join(dir,id));}
    finally{await fs.rm(temp,{recursive:true,force:true});}
    return record;
  });}
  async function audio(id){await get(id);return fs.readFile(path.join(dir,id,"audio.wav"));}
  async function remove(id){return serial(async()=>{await get(id);if((await list()).some(r=>r.pairId===id))fail(409,"先に対応する日本語録音を削除してください。");await fs.rm(path.join(dir,id),{recursive:true,force:true});});}
  return {snapshot,get,save,audio,remove};
}
// Private operational receipt: do not include IDs, audio, notes, hashes, paths or credentials.
function corpusReceipt(snapshot) {
  const counts = PATTERNS.map(({id})=>({patternId:id,english:0,japanese:0}));
  for (const r of snapshot.recordings) {
    const count=counts.find(c=>c.patternId===r.patternId);
    if (count && (r.kind==="english"||r.kind==="japanese")) count[r.kind]++;
  }
  return {total:snapshot.recordings.length,english:counts.reduce((n,c)=>n+c.english,0),
    japanese:counts.reduce((n,c)=>n+c.japanese,0),completedPatterns:counts.filter(c=>c.english>0).length,
    patternCount:PATTERNS.length,patterns:counts.filter(c=>c.english||c.japanese)};
}
function installRecordingCorpusRoutes(app,express,access,dir){
  const base="/api/lab/recording-corpus", store=createRecordingCorpus(dir);
  // A deployment or restart also verifies the existing on-disk index.
  // No extra calls to audio providers; the receipt is never exposed by a public API.
  async function reportReceipt(reason) {
    try {
      const receipt=corpusReceipt(await store.snapshot());
      console.info("[recording-corpus-receipt]", JSON.stringify({reason,...receipt}));
    } catch(e) {
      console.warn("[recording-corpus-receipt] unavailable", e.code||e.name);
    }
  }
  void reportReceipt("startup");
  app.use(base,access.requireAccess);
  const route=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){if(!e.status)console.error("Recording corpus operation failed:",e.code||e.name);res.status(e.status||500).json({error:e.status?e.message:"録音データの処理に失敗しました。"});}};
  require("./recordingCorpusShare").installCorpusShareRoutes(app,access,route,store,dir);
  app.get(base,route(async(_req,res)=>res.json(await store.snapshot())));
  app.get(base+"/:id",route(async(req,res)=>res.json(await store.get(req.params.id))));
  app.get(base+"/:id/audio",route(async(req,res)=>res.type("audio/wav").send(await store.audio(req.params.id))));
  app.put(base+"/:id",express.raw({type:"audio/wav",limit:"6mb"}),route(async(req,res)=>{
    let meta;try{meta=JSON.parse(decodeURIComponent(req.get("X-Corpus-Metadata")||""));}catch{fail(400,"録音条件を取得できません。");}
    const saved=await store.save(req.params.id,meta,req.body);
    await reportReceipt("save");
    res.json(saved);
  }));
  app.delete(base+"/:id",route(async(req,res)=>{await store.remove(req.params.id);await reportReceipt("delete");res.json({ok:true});}));
}
module.exports={createRecordingCorpus,installRecordingCorpusRoutes,PATTERNS,REFERENCE,LEGACY_REFERENCE,wavInfo,corpusReceipt};
