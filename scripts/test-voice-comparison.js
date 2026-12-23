"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {EventEmitter}=require("node:events");
const fs=require("node:fs");
const vm=require("node:vm");
const {createMirrorVoiceComparison,cleanPlan,makeInstructions,pcmToWav}=require("../src/services/mirrorVoiceComparisonService");
const env={AZURE_SPEECH_KEY:"test",AZURE_SPEECH_REGION:"test",OPENAI_API_KEY:"test-only-openai",GEMINI_API_KEY:"test-only-gemini",VALIDATION_ACCESS_KEY:"test-only-validation-key",LAB_GENERATIVE_VOICE_ENABLED:"true"};
const body=(provider="azure",take=1,attemptId="attempt-test")=>({provider,take,attemptId,rate:"-4%",pitch:"+0%",profile:{gender:"male",age:"20s",scene:"daily"},voiceScript:{segments:[{text:"こんーにちは、",rate:"-4%",pitch:"+0%",articulation:"clear",breakAfterMs:170,pitchCurve:[{text:"こんー",pitch:"+3%"},{text:"にちは、",pitch:"+0%"}]},{text:"はじめまして。",rate:"-4%",pitch:"+0%",articulation:"clear",breakAfterMs:0}],transferPlan:{localEvents:{events:[{voiceEligible:false,evidence:"IGNORE THIS TRACE"}]}}},rawAudio:"DO NOT SEND",raw:"DO NOT SEND",feedback:"DO NOT SEND"});
const fixtureWav=pcmToWav(Buffer.alloc(48)); // synthetic test bytes, never used for playback
const azureSpeech=async()=>({audio:Buffer.from("test-mp3"),contentType:"audio/mpeg"});
test("provider status never exposes keys, new providers disabled by default", async()=>{
  const service=createMirrorVoiceComparison({env:{...env,LAB_GENERATIVE_VOICE_ENABLED:"false"},azureSpeech,fetchImpl:()=>assert.fail("must not call provider")});
  const settings=service.status();
  assert.deepEqual(settings.providers.map(p=>p.available),[true,false,false]);
  assert.ok(!JSON.stringify(settings).includes("test-only"));
  await assert.rejects(service.generate(body("gemini")),e=>e.statusCode===503);
});
test("clean plan preserves transformed text, pitch contour, break, local clarity and excludes trace and unrelated data",()=>{
  const plan=cleanPlan(body());assert.equal(plan.transcript,"こんーにちは、はじめまして。");
  assert.equal(plan.segments[0].breakAfterMs,170);assert.equal(plan.segments[1].articulation,"clear");
  assert.equal(plan.segments[0].pitchCurve[0].pitch,"+3%");
  const instructions=makeInstructions(plan);assert.match(instructions,/こんー/);assert.match(instructions,/170ms/);
  assert.doesNotMatch(instructions,/TRACE|DO NOT SEND/);
  assert.throws(()=>cleanPlan({...body(),voiceScript:{segments:[{text:"a".repeat(301)}]}}));
  assert.throws(()=>cleanPlan({...body(),rate:"-101%"}));
});
test("Azure baseline receives same numeric segments; comparison IDs and takes are stable",async()=>{
  let planSeen,voiceSeen;
  const service=createMirrorVoiceComparison({env,azureSpeech:async(plan,voice)=>{planSeen=plan;voiceSeen=voice;return azureSpeech();}});
  const first=await service.generate(body());
  assert.equal(voiceSeen,"ja-JP-KeitaNeural");
  assert.equal(planSeen.transcript,"こんーにちは、はじめまして。");
  await assert.rejects(service.generate(body()),e=>e.statusCode===409);
  await assert.rejects(service.generate({...body("azure",2),rate:"+1%"}),e=>e.statusCode===409);
  const second=await service.generate(body("azure",2));
  assert.equal(second.metadata.planId,first.metadata.planId);
  assert.equal(second.metadata.take,2);
  assert.equal(second.metadata.characters,[...planSeen.transcript].length);
});
test("Gemini transport uses stateless official API, exact text; does not transmit learner data",async()=>{
  let sent;
  const service=createMirrorVoiceComparison({env,azureSpeech,fetchImpl:async(url,options)=>{
    assert.equal(url,"https://generativelanguage.googleapis.com/v1beta/interactions");
    assert.equal(options.headers["x-goog-api-key"],env.GEMINI_API_KEY);
    sent=JSON.parse(options.body);
    return {ok:true,json:async()=>({status:"completed",steps:[{type:"model_output",content:[{type:"audio",data:fixtureWav.toString("base64")}]}],usage:{total_tokens:10}})};
  }});
  const a=await service.generate(body("azure")),g=await service.generate(body("gemini"));
  assert.equal(g.metadata.planId,a.metadata.planId);
  assert.equal(g.metadata.usage.total_tokens,10);
  assert.equal(sent.model,"gemini-3.8-flash-tts");assert.equal(sent.store,false);
  assert.equal(sent.input[0].content[0].text,"こんーにちは、はじめまして。");
  assert.match(sent.input[0].content[0].annotations[0].style,/区間/);
  assert.doesNotMatch(JSON.stringify(sent),/DO NOT SEND|IGNORE THIS TRACE|test-only/);
  assert.deepEqual(g.audio,fixtureWav);
});
class MockSocket extends EventEmitter {
  static last;
  constructor(url,options){super();this.url=url;this.options=options;this.messages=[];MockSocket.last=this;queueMicrotask(()=>this.emit("open"));}
  send(data){const event=JSON.parse(data);this.messages.push(event);
    if(event.type==="session.update")queueMicrotask(()=>this.emit("message",Buffer.from(JSON.stringify({type:"session.updated"}))));
    if(event.type==="response.create")queueMicrotask(()=>{this.emit("message",Buffer.from(JSON.stringify({type:"response.output_audio.delta",delta:Buffer.alloc(48).toString("base64")})));this.emit("message",Buffer.from(JSON.stringify({type:"response.done",response:{status:"completed",usage:{output_tokens:3,output_token_details:{audio_tokens:2}}}})));});
  }
  terminate(){this.terminated=true;}
}
test("OpenAI websocket uses successor, audio chunks are returned in a WAV container",async()=>{
  const service=createMirrorVoiceComparison({env,azureSpeech,WebSocketImpl:MockSocket});
  const result=await service.generate(body("openai"));
  const ws=MockSocket.last;
  assert.match(ws.url,/gpt-realtime-2\.1-mini$/);
  assert.equal(ws.options.headers.Authorization,"Bearer "+env.OPENAI_API_KEY);
  assert.notEqual(ws.options.headers["OpenAI-Safety-Identifier"],env.VALIDATION_ACCESS_KEY);
  assert.equal(ws.messages[1].item.content[0].text,"こんーにちは、はじめまして。");
  assert.equal(ws.messages[0].session.audio.output.voice,"cedar");
  assert.equal(ws.messages[0].session.audio.input.turn_detection,null);
  assert.doesNotMatch(JSON.stringify(ws.messages),/DO NOT SEND|IGNORE THIS TRACE|test-only/);
  assert.deepEqual(result.audio,fixtureWav);assert.ok(ws.terminated);
  assert.equal(result.metadata.usage.output_token_details.audio_tokens,2);
});
test("failures never masquerade as Azure/browser audio or trigger a retry",async()=>{
  let calls=0;
  const service=createMirrorVoiceComparison({env,azureSpeech,fetchImpl:async()=>{calls++;return {ok:false};}});
  await assert.rejects(service.generate(body("gemini")),e=>e.statusCode===502);
  await assert.rejects(service.generate(body("gemini")),e=>e.statusCode===409);
  assert.equal(calls,1);
});
test("global comparison limit and duplicate prevention, reset at Japan day boundary",async()=>{
  let clock=Date.parse("2026-12-24T00:00:00Z");let calls=0;
  const service=createMirrorVoiceComparison({env,now:()=>clock,azureSpeech:async()=>{calls++;return azureSpeech();}});
  for(let i=0;i<18;i++)await service.generate(body("azure",1,"attempt-"+i));
  await assert.rejects(service.generate(body("azure",1,"attempt-new")),e=>e.statusCode===429);
  assert.equal(calls,18);
  clock+=24*3600*1000;
  await service.generate(body("azure",1,"attempt-new"));assert.equal(calls,19);
});
test("concurrent generation blocked without billing a second request",async()=>{
  let release,called=0;
  const service=createMirrorVoiceComparison({env,azureSpeech:()=>{called++;return new Promise(resolve=>{release=()=>resolve(azureSpeech());});}});
  const pending=service.generate(body());
  await assert.rejects(service.generate(body("azure",1,"attempt-2")),e=>e.statusCode===429);
  assert.equal(called,1);release();await pending;
});
test("Lab routes protected, ordinary route untouched; comparison metadata belongs to same validation attempt",()=>{
  const server=fs.readFileSync("server.js","utf8"), html=fs.readFileSync("public/index.html","utf8");
  assert.match(server,/app\.get\("\/api\/lab\/voice-comparison", validationAccess\.requireAccess/);
  assert.match(server,/app\.post\("\/api\/lab\/voice-comparison", validationAccess\.requireAccess/);
  assert.match(server,/app\.post\("\/api\/mirror-voice", async/);
  assert.match(html,/labVoiceComparison/);assert.match(html,/AI生成音声/);
  const script=fs.readFileSync("public/app.js","utf8").split('$("startStoryModeButton").onclick')[0];
  const nodes=new Map(), context=vm.createContext({document:{getElementById(id){if(!nodes.has(id))nodes.set(id,{value:"",textContent:"",classList:{remove(){},toggle(){}}});return nodes.get(id);}},console});
  vm.runInContext(script,context);
  const log=vm.runInContext(`latestAttempt={id:"attempt-test",createdAt:"2026-12-24",labPlan:{condition:"single"},mirror:{topQuirks:[]}};
    comparisonTakes["gemini-1"]={provider:"gemini",take:1,status:"generated",planId:"abc",played:true,evaluation:{location:"wide"},note:"scope"};
    makeValidationLog();`,context);
  assert.equal(log.attemptId,"attempt-test");
  assert.equal(log.lab.voiceComparison.takes[0].evaluation.location,"wide");
  assert.equal(log.lab.voiceComparison.takes[0].planId,"abc");
});
