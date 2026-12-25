"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createValidationAccess } = require("../src/services/validationAccess");
const { createValidationLogStore } = require("../src/services/validationLogStore");

function response() {
  return { code: 200, set() { return this; }, status(code) { this.code=code; return this; },
    json(body) { this.body=body; return this; }, cookie(name,value,options) { this.savedCookie={name,value,options}; return this; } };
}
const request = (headers={}, key) => ({ headers, body: { key }, ip:"test", is: type => type==="application/json" });
test("log access fails closed, login issues an HttpOnly cookie and wrong keys cannot read", () => {
  let next = false;
  const noKey = createValidationAccess("");
  let res = response();
  noKey.requireAccess(request(), res, () => { next=true; });
  assert.equal(res.code,503);
  const key="synthetic-test-secret-only-123456789";
  const access=createValidationAccess(key);
  res=response(); access.requireAccess(request(),res,()=>{next=true;});
  assert.equal(res.code,401); assert.equal(next,false);
  res=response(); access.login(request({}, "incorrect"),res); assert.equal(res.code,401);
  res=response(); access.login(request({},key),res);
  assert.equal(res.code,200); assert.ok(res.savedCookie.options.httpOnly);
  assert.equal(res.savedCookie.options.sameSite,"strict");
  const cookie=res.savedCookie.name+"="+res.savedCookie.value;
  res=response(); access.requireAccess(request({cookie}),res,()=>{next=true;}); assert.equal(next,true);
  next=false; res=response(); access.requireAccess(request({cookie:cookie+"x"}),res,()=>{next=true;}); assert.equal(next,false); assert.equal(res.code,401);
});
test("log revisions survive reopening, concurrent updates and retries; no older overwrite", async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"accent-mirror-test-"));
  try {
    const file=path.join(dir,"validation-log.jsonl"), store=createValidationLogStore(file);
    const first={id:"test-1",verdict:"unsure",createdAt:"2026-01-01T00:00:00.000Z",updatedAt:"2026-01-01T00:00:00.001Z"};
    const latest={...first,updatedAt:"2026-01-01T00:00:00.002Z",quirkFeedback:[{id:"q",evaluation:"partial",note:"具体的な癖"}],syncPending:true};
    await Promise.all([store.append(first),store.append(latest),store.append(first),store.append(latest)]);
    const rows=await createValidationLogStore(file).recent();
    assert.equal(rows.length,1); assert.deepEqual(rows[0].quirkFeedback,latest.quirkFeedback);
    assert.equal(rows[0].syncPending,undefined);
    assert.equal((await fs.readFile(file,"utf8")).trim().split("\n").length,2);
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});
test("phone feedback is attached to one attempt, local autosave and retry keep newest revision", async () => {
  const script=(await fs.readFile(path.join(__dirname,"../public/app.js"),"utf8")).split('$("startStoryModeButton").onclick')[0];
  const storage=new Map(), nodes=new Map();
  const dom={getElementById(id){ if(!nodes.has(id))nodes.set(id,{value:"",textContent:"",classList:{remove(){},toggle(){}}}); return nodes.get(id); }};
  const context=vm.createContext({document:dom,localStorage:{setItem(k,v){storage.set(k,v);},getItem(k){return storage.get(k)||null;}},console,setTimeout:()=>1,clearTimeout(){},fetch:async()=>({ok:false,status:401,json:async()=>({error:"not connected"})})});
  vm.runInContext(script,context);
  vm.runInContext(`
    renderValidationLogs = () => {};
    latestAttempt={id:"attempt-test",createdAt:"2026-01-01T00:00:00.000Z",mirror:{topQuirks:[{id:"q1",explanation:"母音追加"}]}};
    topQuirkEvaluations.q1="wrong";
    topQuirkNotes.q1="最初のメモ";
    queueValidationSave();
    topQuirkNotes.q1="最新のメモ";
    queueValidationSave();`,context);
  let logs=JSON.parse(storage.get("accentMirrorValidationLogs"));
  assert.equal(logs.length,1);
  assert.equal(logs[0].itemFeedback["quirk:q1"].verdict,"miss");
  assert.equal(logs[0].quirkFeedback[0].note,"最新のメモ");
  assert.equal(logs[0].syncPending,true);
  await vm.runInContext("syncPendingValidationLogs()", context);
  assert.equal(JSON.parse(storage.get("accentMirrorValidationLogs"))[0].syncPending,true);
  context.fetch=async()=>({ok:true,json:async()=>({savedAt:"2026-01-01T00:00:01.000Z"})});
  await vm.runInContext("syncPendingValidationLogs()", context);
  logs=JSON.parse(storage.get("accentMirrorValidationLogs"));
  assert.equal(logs[0].syncPending,undefined);
  assert.equal(logs[0].quirkFeedback[0].note,"最新のメモ");
});

test("Lab corpus has twelve distinct cases with standard mirror translations and preserves ordinary modes", () => {
  const {contrastSets,getContrastSet}=require("../src/config/contrastSets");
  const {findMeaning}=require("../src/services/mirrorGeneratorService");
  const sets=contrastSets.filter(s=>s.labOnly);
  assert.equal(sets.length,12);
  assert.equal(new Set(contrastSets.map(s=>s.id)).size,contrastSets.length);
  assert.equal(contrastSets.filter(s=>!s.stage&&!s.labOnly).length,9);
  assert.equal(contrastSets.filter(s=>s.stage&&!s.labOnly).length,30);
  for (const s of sets) {
    assert.equal(getContrastSet(s.id),s);
    assert.equal(findMeaning(s.text).japanese,s.japanese);
    assert.ok(s.critical.length && s.intonationTarget && s.focus);
  }
});

test("Lab evaluations distinguish missing detection, wrong transfer, and incomplete assessment", async () => {
  const script=(await fs.readFile(path.join(__dirname,"../public/app.js"),"utf8")).split('$("startStoryModeButton").onclick')[0];
  const storage=new Map(), nodes=new Map();
  const dom={getElementById(id){ if(!nodes.has(id))nodes.set(id,{value:"",textContent:"",classList:{remove(){},toggle(){}}}); return nodes.get(id); }};
  const context=vm.createContext({document:dom,localStorage:{setItem(k,v){storage.set(k,v);},getItem(k){return storage.get(k)||null;}},console,setTimeout:()=>1,clearTimeout(){},fetch:async()=>({ok:true,json:async()=>({savedAt:"2026-01-01T00:00:02.000Z"})})});
  vm.runInContext(script,context);
  vm.runInContext(`
    renderValidationLogs=()=>{};
    practiceViewMode="lab";
    latestAttempt={id:"lab-test",createdAt:"2026-01-01T00:00:00.000Z",referenceText:"Could you help me?",
      mirror:{topQuirks:[]},labPlan:{condition:"single",intended:"could の母音追加",profile:{gender:"male",age:"30s",scene:"daily"}}};
    mirrorProfile={gender:"female",age:"20s",scene:"business"};
    labFeedback={detection:"missed",reproduction:"",missing:"could の母音追加",note:""};
    queueValidationSave();`,context);
  let logs=JSON.parse(storage.get("accentMirrorValidationLogs"));
  assert.equal(logs.length,1);
  assert.equal(logs[0].verdict,"miss");
  assert.equal(logs[0].lab.detection,"missed");
  assert.equal(logs[0].lab.reproduction,"");
  assert.equal(logs[0].lab.missing,"could の母音追加");
  assert.equal(logs[0].profile.gender,"male");
  assert.deepEqual(logs[0].quirkFeedback,[]);
  assert.equal(logs[0].itemFeedback["lab:detection"].verdict,"miss");
  assert.equal(logs[0].itemFeedback["lab:reproduction"].verdict,"unsure");
  vm.runInContext(`labMirrorSource="azure"; labFeedback={detection:"correct",reproduction:"wrong_kind",missing:"",note:"別の癖になった"}; queueValidationSave();`,context);
  logs=JSON.parse(storage.get("accentMirrorValidationLogs"));
  assert.equal(logs.length,1);
  assert.equal(logs[0].lab.reproduction,"wrong_kind");
  assert.equal(logs[0].lab.mirrorSource,"azure");
  assert.equal(logs[0].verdict,"miss");
  vm.runInContext(`labFeedback={detection:"correct",reproduction:"correct",missing:"",note:""}; queueValidationSave();`,context);
  await vm.runInContext("syncPendingValidationLogs()",context);
  logs=JSON.parse(storage.get("accentMirrorValidationLogs"));
  assert.equal(logs[0].verdict,"match");
  assert.equal(logs[0].syncPending,undefined);
  assert.equal(vm.runInContext('labFeedbackVerdict({detection:"correct",reproduction:""})',context),"unsure");
  assert.equal(vm.runInContext('setMatchesMode({labOnly:true},"drill")',context),false);
  assert.equal(vm.runInContext('setMatchesMode({labOnly:true},"lab")',context),true);
});

test("Lab model playback uses the explicit mirror translation before recording", async () => {
  const {getContrastSet}=require("../src/config/contrastSets");
  const script=(await fs.readFile(path.join(__dirname,"../public/app.js"),"utf8")).split('$("startStoryModeButton").onclick')[0];
  const nodes=new Map(), requests=[];
  const dom={getElementById(id){ if(!nodes.has(id))nodes.set(id,{value:"",textContent:"",getAttribute(){return null;},play:async()=>{},classList:{remove(){},toggle(){}}}); return nodes.get(id); }};
  const context=vm.createContext({document:dom,console,URL:{createObjectURL:()=>"blob:synthetic-test"},setTimeout:()=>1,clearTimeout(){},localStorage:{getItem:()=>null,setItem(){}},fetch:async(url,opts)=>{requests.push({url,body:JSON.parse(opts.body)});return {ok:true,blob:async()=>({})};}});
  vm.runInContext(script,context);
  context.testSet=getContrastSet("lab-could");
  await vm.runInContext(`renderLabControls=()=>{}; practiceViewMode="lab"; validationAuthenticated=true; contrastSets=[testSet]; playModelMirrorVoice()`,context);
  assert.equal(requests.length,1);
  assert.equal(requests[0].url,"/api/mirror-voice");
  assert.equal(requests[0].body.voiceText,"私を手伝ってもらえますか？");
  assert.equal(requests[0].body.source,"model-japanese-mirror");
  assert.equal(vm.runInContext("labModelSource",context),"azure");
});

async function guidedLabFixture() {
  const script=(await fs.readFile(path.join(__dirname,"../public/app.js"),"utf8")).split('$("startStoryModeButton").onclick')[0];
  const {contrastSets}=require("../src/config/contrastSets");
  const nodes=new Map(), storage=new Map(), requests=[];
  function node() {
    const classes=new Set(), attrs=new Map();
    return {value:"",textContent:"",children:[],dataset:{},disabled:false,
      classList:{contains:k=>classes.has(k),toggle(k,v){const next=v===undefined?!classes.has(k):v;next?classes.add(k):classes.delete(k);return next;},remove:k=>classes.delete(k),add:k=>classes.add(k)},
      setAttribute(k,v){attrs.set(k,v);},getAttribute:k=>attrs.get(k)||null,removeAttribute:k=>attrs.delete(k),
      replaceChildren(){this.children=[];},appendChild(child){this.children.push(child);child.parentNode=this;},querySelectorAll:()=>[],scrollIntoView(){}};
  }
  const dom={getElementById(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);},createElement:node,querySelectorAll:()=>[]};
  const context=vm.createContext({document:dom,console,URLSearchParams,setTimeout:()=>1,clearTimeout(){},
    localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},
    fetch:async(url,opts)=>{requests.push({url,opts});return {ok:true,json:async()=>({savedAt:"2026-01-01T00:00:01.000Z"})};}});
  vm.runInContext(script,context);
  context.testSets=contrastSets;
  const run=src=>vm.runInContext(src,context);
  // Isolate the setup UI from audio playback, visualization, and older
  // evaluation widgets while retaining the actual selection/logging functions.
  run(`
    renderValidationLogs=()=>{};
    renderLabControls=()=>{if(isLabMode()){renderLabSentencePicker();renderLabPatternControls();}};
    renderPracticeModeTabs=()=>{};
    clearModelVoice=()=>{};
    clearResult=()=>{latestAttempt=null;latestAssessment=null;labRecordingPlan=null;lastRecording=null;renderLabControls();};
    practiceViewMode="lab";
    validationAuthenticated=true;
    contrastSets=testSets;
    selectContrastSet(testSets.findIndex(s=>s.id==="lab-could"));
  `);
  return {run,dom,nodes,requests,storage};
}

test("Lab shows a persistent selected sentence and all twelve clickable choices", async () => {
  const {run,dom}=await guidedLabFixture();
  const get=id=>dom.getElementById(id);
  assert.equal(get("labSetCurrent").textContent,"Could you help me?");
  assert.equal(get("labSetOptions").children.length,12);
  run("setLabPickerOpen(true); renderLabSentencePicker()");
  assert.equal(get("labSetToggle").getAttribute("aria-expanded"),"true");
  const selected=get("labSetOptions").children[0];
  assert.equal(selected.getAttribute("aria-pressed"),"true");
  get("labSetOptions").children[1].onclick();
  assert.equal(get("labSetCurrent").textContent,"Please help me.");
  assert.equal(get("labSetToggle").getAttribute("aria-expanded"),"false");
  assert.equal(get("labPatternSection").classList.contains("hidden"),true);
  assert.equal(get("labManualFields").classList.contains("hidden"),false);
  assert.equal(get("labSetOptions").children.length,12);
  get("labSetOptions").children[0].onclick();
  assert.equal(get("labSetCurrent").textContent,"Could you help me?");
  assert.equal(get("labPatternChoices").children.length,4);
});

test("Guided Lab patterns populate both fields and save immutable attempt metadata without biasing assessment", async () => {
  const {run,dom,requests,storage}=await guidedLabFixture();
  const get=id=>dom.getElementById(id);
  assert.equal(run("readLabPlan().guidedPattern.id"),"natural");
  assert.equal(get("labCondition").value,"natural");
  get("labPatternChoices").children[1].onclick();
  assert.equal(get("labCondition").value,"single");
  assert.match(get("labIntended").value,/me の語頭の m/);
  assert.match(get("labPresetExpected").textContent,/わ/);
  run(`labRecordingPlan=readLabPlan(); lastRecording={durationMs:1000,features:{},wavBlob:"original-recording"};
    renderLabControls();`);
  assert.equal(get("labPatternChoices").children[2].disabled,true);
  assert.equal(get("labSetToggle").disabled,true);
  get("labPatternChoices").children[2].onclick(); // guarded even if called directly
  assert.equal(run("labRecordingPlan.guidedPattern.id"),"me-weak-m");
  assert.equal(run("currentLabPattern().id"),"me-weak-m");
  await run("postAssessment()");
  const req=requests.at(-1);
  assert.ok(req.url.startsWith("/api/assess?"));
  const params=new URLSearchParams(req.url.split("?")[1]);
  assert.equal(params.get("referenceText"),"Could you help me?");
  assert.ok(!params.has("condition")&&!params.has("intended")&&!params.has("guidedPattern"));
  assert.equal(req.opts.body,"original-recording");
  run(`latestAttempt={id:"guided-attempt",createdAt:"2026-01-01T00:00:00.000Z",referenceText:currentSet().text,mirror:{},labPlan:labRecordingPlan};
    labFeedback={detection:"missed",reproduction:"",missing:"m",note:"検証用"};
    repeatLab(true);`);
  assert.equal(run("currentLabPattern().id"),"me-long-vowel");
  assert.equal(get("labCondition").value,"single");
  assert.match(get("labIntended").value,/2〜3倍/);
  const stored=JSON.parse(storage.get("accentMirrorValidationLogs"))[0];
  assert.equal(stored.lab.guidedPattern.id,"me-weak-m");
  assert.equal(stored.lab.guidedPattern.target,"me の語頭 m");
  assert.equal(stored.lab.missing,"m");
  assert.match(stored.lab.intended,/me の語頭の m/);
  run("repeatLab(false)");
  assert.equal(run("currentLabPattern().id"),"me-long-vowel");
  run("repeatLab(true)");
  assert.equal(get("labSetCurrent").textContent,"Please help me.");
  assert.equal(run("readLabPlan().guidedPattern"),undefined);
});

test("Guided Lab preserves manual entry and never labels a corpus import as the current preset", async () => {
  const {run,dom}=await guidedLabFixture();
  const get=id=>dom.getElementById(id);
  get("labPatternChoices").children[3].onclick();
  assert.equal(get("labManualFields").classList.contains("hidden"),false);
  get("labCondition").value="combined";
  get("labIntended").value="自由記入の条件";
  assert.equal(run("readLabPlan().guidedPattern"),undefined);
  assert.equal(run("readLabPlan().intended"),"自由記入の条件");
  get("labPatternChoices").children[2].onclick();
  run('applyLabPattern(null); $("labCondition").value="single"; $("labIntended").value="保存済み録音の条件"; labRecordingPlan={...readLabPlan(),corpusPatternId:"weak-head"}; renderLabControls()');
  assert.equal(run("labRecordingPlan.guidedPattern"),undefined);
  assert.equal(run("labRecordingPlan.corpusPatternId"),"weak-head");
  assert.equal(run("labRecordingPlan.intended"),"保存済み録音の条件");
  assert.equal(get("labPatternChoices").children[0].disabled,true);
});

test("Lab never offers a blank or actionable sentence picker before catalog loading", async () => {
  const {run,dom}=await guidedLabFixture();
  const get=id=>dom.getElementById(id);
  run("contrastSets=[];selectedIndex=0;renderLabSentencePicker()");
  assert.match(get("labSetCurrent").textContent,/読み込み中/);
  assert.equal(get("labSetToggle").disabled,true);
  run('labSetLoadError="再読み込みしてください。";renderLabSentencePicker()');
  assert.match(get("labSetCurrent").textContent,/読み込めません/);
  assert.equal(get("labSetError").classList.contains("hidden"),false);
});
