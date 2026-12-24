"use strict";
const $=id=>document.getElementById(id);
const API="/api/lab/recording-corpus";
let state=null, recorder=null, draft=null, busy=false, timer=null, objectUrl=null;
const status=msg=>$("status").textContent=msg;
const fmtDate=at=>new Date(at).toLocaleString("ja-JP");
const pattern=()=>state?.patterns.find(p=>p.id===$("pattern").value);
const takes=()=>state?.recordings.filter(r=>r.patternId===$("pattern").value)||[];
async function request(url,options={}){
  const r=await fetch(url,{cache:"no-store",...options});
  if(!r.ok){let msg="通信に失敗しました ("+r.status+")";try{msg=(await r.json()).error||msg;}catch{}if(r.status===401){$("auth").hidden=false;$("authStatus").textContent="接続が切れました。再度管理キーを入力してください。";}throw Error(msg);}
  return r;
}
function option(value,label){return new Option(label,value);}
function controls(){
  const lock=busy||!!recorder||!!draft;
  ["pattern","kind","pair","prev","next","refresh","note"].forEach(id=>$(id).disabled=lock);
  $("record").disabled=busy||!!draft||($("kind").value==="japanese"&&!$("pair").value);
  $("record").textContent=recorder?"録音を停止":"録音を開始";
  $("record").classList.toggle("recording",!!recorder);
  $("draft").hidden=!draft;$("save").disabled=busy;$("discard").disabled=busy;
  $("back").setAttribute("aria-disabled",lock?"true":"false");
  $("takes").querySelectorAll("button").forEach(b=>b.disabled=lock);
}
function render(){
  const p=pattern();if(!p)return;
  const english=state.recordings.filter(r=>r.kind==="english");
  const complete=new Set(english.map(r=>r.patternId));
  $("progress").max=state.patterns.length;$("progress").value=complete.size;
  $("progressText").textContent=complete.size+" / "+state.patterns.length+" パターン収集済み";
  $("quota").textContent="英語 "+english.length+" 件・日本語 "+(state.recordings.length-english.length)+" 件 ／ "+(state.quota.bytes/1048576).toFixed(1)+" MB";
  const prev=$("pattern").value;
  $("pattern").replaceChildren(...state.patterns.map(p=>option(p.id,(complete.has(p.id)?"✓ ":"")+p.label)));
  $("pattern").value=prev;
  const jp=$("kind").value==="japanese";
  $("phrase").textContent=jp?state.reference.japanese:state.reference.english;
  $("translation").textContent=jp?"元の英文： "+state.reference.english:"ミラー用和訳： "+state.reference.japanese;
  $("instruction").textContent=jp?"対応する英語録音を聴き、同じ種類・位置・程度の違和感がこの日本語訳に出るように発音してください。":"対象："+p.location+"。"+p.instruction;
  $("pairArea").hidden=!jp;
  const oldPair=$("pair").value, corresponding=takes().filter(r=>r.kind==="english");
  $("pair").replaceChildren(...(corresponding.length?corresponding.map(r=>option(r.id,fmtDate(r.createdAt)+"・"+(r.durationMs/1000).toFixed(1)+"秒")):[option("","先に英語を保存してください")]));
  if(corresponding.some(r=>r.id===oldPair))$("pair").value=oldPair;
  $("takes").replaceChildren();
  if(!takes().length){$("takes").textContent="まだ録音はありません。";}
  for(const r of takes()){
    const item=document.createElement("div");item.className="take";
    const meta=document.createElement("div");meta.className="meta";meta.textContent=(r.kind==="english"?"英語":"理想の日本語")+" ／ "+fmtDate(r.createdAt)+" ／ "+(r.durationMs/1000).toFixed(1)+"秒";
    const note=document.createElement("p");note.className="muted";note.textContent=(r.kind==="japanese" ? "録音時の訳文："+(r.reference?.japanese || "不明")+"　" : "")+(r.note||"");
    if(r.pairId){const pair=state.recordings.find(x=>x.id===r.pairId);note.textContent+="（対応する英語："+(pair?fmtDate(pair.createdAt):"不明")+"）";}
    const audio=document.createElement("audio");audio.controls=true;audio.preload="none";audio.src=API+"/"+r.id+"/audio";audio.setAttribute("playsinline","");
    const row=document.createElement("div");row.className="row";const del=document.createElement("button");del.className="danger";del.textContent="削除";del.onclick=async()=>{if(!confirm("この録音を削除しますか？"))return;busy=true;controls();try{await request(API+"/"+r.id,{method:"DELETE"});await refresh();status("削除しました。");}catch(e){status(e.message);}finally{busy=false;controls();}};
    if(r.kind==="english"){const re=document.createElement("button");re.textContent="Labで再分析";re.onclick=()=>location.assign("/?corpus="+encodeURIComponent(r.id));row.append(re);const jpButton=document.createElement("button");jpButton.textContent="理想の日本語を録る";jpButton.onclick=()=>{$("kind").value="japanese";render();$("pair").value=r.id;$("record").scrollIntoView({block:"center"});};row.append(jpButton);}
    row.append(del);item.append(meta,note,audio,row);$("takes").append(item);
  }
  controls();
}
const SHARE=API+"/share";
let shareBusy=false;
function clearShareCode(){$("shareCode").value="";$("shareResult").hidden=true;}
async function refreshShare(){
  try{
    const info=await (await request(SHARE)).json();
    $("shareStatus").textContent=info.active?"共有中・期限："+fmtDate(info.expiresAt):"共有していません。";
    $("revokeShare").disabled=!info.active||shareBusy;
    if(!info.active)clearShareCode();
  }catch(e){$("shareStatus").textContent="共有状態を確認できません："+e.message;}
}
$("issueShare").onclick=async()=>{
  if(shareBusy||busy||recorder||draft)return;
  if(!confirm("現在と今後24時間の収集録音・メモを、コードを知る相手に読み取り専用で許可しますか？発行済みのコードは無効になります。"))return;
  shareBusy=true;$("issueShare").disabled=true;$("revokeShare").disabled=true;clearShareCode();
  try{
    const grant=await (await request(SHARE,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({consent:"read-corpus-24h"})})).json();
    $("shareCode").value=grant.code;$("shareResult").hidden=false;
    $("shareStatus").textContent="共有中・期限："+fmtDate(grant.expiresAt);$("shareCode").select();
  }catch(e){$("shareStatus").textContent=e.message;}
  finally{shareBusy=false;$("issueShare").disabled=false;await refreshShare();}
};
$("revokeShare").onclick=async()=>{
  if(shareBusy||busy||recorder||draft)return;shareBusy=true;$("issueShare").disabled=true;$("revokeShare").disabled=true;
  try{await request(SHARE,{method:"DELETE"});clearShareCode();}catch(e){$("shareStatus").textContent=e.message;}
  finally{shareBusy=false;$("issueShare").disabled=false;await refreshShare();}
};
$("copyShare").onclick=async()=>{
  const input=$("shareCode");if(!input.value)return;
  try{await navigator.clipboard.writeText(input.value);$("copyShare").textContent="コピーしました";}catch{input.focus();input.select();$("copyShare").textContent="選択済み。コピーしてください。";}
};
async function refresh(initial=false){
  const previous=$("pattern").value;
  state=await (await request(API)).json();
  $("pattern").replaceChildren(...state.patterns.map(p=>option(p.id,p.label)));
  const done=new Set(state.recordings.filter(r=>r.kind==="english").map(r=>r.patternId));
  $("pattern").value=state.patterns.some(p=>p.id===previous)&&!initial?previous:state.patterns.find(p=>!done.has(p.id))?.id||state.patterns[0].id;
  $("auth").hidden=true;$("content").hidden=false;render();void refreshShare();
}
async function init(){try{const s=await (await request("/api/validation-session")).json();if(s.authenticated)await refresh(true);else $("authStatus").textContent=s.configured?"既存の検証ログと同じ管理キーを使用します。":"管理キーがサーバーに設定されていません。";}catch(e){$("authStatus").textContent=e.message;}}
$("login").onsubmit=async e=>{e.preventDefault();const key=$("key").value;$("key").value="";try{await request("/api/validation-session",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({key})});if(draft){$("auth").hidden=true;status("接続しました。保存を再試行してください。");}else await refresh(!state);}catch(e){$("authStatus").textContent=e.message;}};
function go(next){if(busy||recorder||draft)return;const i=state.patterns.findIndex(p=>p.id===$("pattern").value), done=new Set(state.recordings.filter(r=>r.kind==="english").map(r=>r.patternId));const idx=next?(state.patterns.slice(i+1).find(p=>!done.has(p.id))||state.patterns.slice(0,i).find(p=>!done.has(p.id))||state.patterns[(i+1)%state.patterns.length]).id:state.patterns[(i+state.patterns.length-1)%state.patterns.length].id;$("pattern").value=idx;$("kind").value="english";$("note").value="";status("録音は最大30秒です。");render();}
$("prev").onclick=()=>go(false);$("next").onclick=()=>go(true);
$("pattern").onchange=()=>{$("note").value="";$("kind").value="english";render();};$("kind").onchange=render;
$("refresh").onclick=()=>refresh().catch(e=>status(e.message));
function encode(chunks,rate){
  const count=Math.min(Math.floor(rate*30),chunks.reduce((n,c)=>n+c.length,0));if(count<rate*.25)throw Error("録音が短すぎます。もう一度お試しください。");
  const buffer=new ArrayBuffer(44+count*2),view=new DataView(buffer);
  const str=(at,s)=>{for(let i=0;i<s.length;i++)view.setUint8(at+i,s.charCodeAt(i));};
  str(0,"RIFF");view.setUint32(4,36+count*2,true);str(8,"WAVE");str(12,"fmt ");view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,rate,true);view.setUint32(28,rate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);str(36,"data");view.setUint32(40,count*2,true);
  let i=0;for(const chunk of chunks)for(const v of chunk){if(i>=count)break;const clamped=Math.max(-1,Math.min(1,v));view.setInt16(44+2*i++,clamped<0?clamped*32768:clamped*32767,true);}
  return new Blob([buffer],{type:"audio/wav"});
}
async function stop(){
  if(!recorder)return;const r=recorder;recorder=null;clearTimeout(timer);busy=true;controls();
  try{r.processor.onaudioprocess=null;r.processor.disconnect();r.source.disconnect();r.stream.getTracks().forEach(t=>t.stop());draft={id:crypto.randomUUID(),blob:encode(r.chunks,r.ctx.sampleRate),meta:r.meta};objectUrl=URL.createObjectURL(draft.blob);$("preview").src=objectUrl;status("録音できました。聞き直してから保存してください。");}
  catch(e){status(e.message);}finally{r.stream.getTracks().forEach(t=>t.stop());await r.ctx.close().catch(()=>{});busy=false;controls();}
}
$("record").onclick=async()=>{
  if(recorder){await stop();return;}if(busy||draft)return;
  busy=true;controls();let stream,ctx;
  try{
    if(!navigator.mediaDevices?.getUserMedia)throw Error("Safari または Edge で開き、マイクの利用を許可してください。");
    ctx=new (window.AudioContext||window.webkitAudioContext)();await ctx.resume();
    stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:false,noiseSuppression:false,autoGainControl:false}});
    const source=ctx.createMediaStreamSource(stream),processor=ctx.createScriptProcessor(4096,1,1),chunks=[];
    const meta={patternId:pattern().id,kind:$("kind").value,pairId:$("kind").value==="japanese"?$("pair").value:null,note:$("note").value.trim(),referenceJapanese:state.reference.japanese};
    recorder={ctx,stream,source,processor,chunks,meta};
    processor.onaudioprocess=e=>chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    source.connect(processor);processor.connect(ctx.destination);timer=setTimeout(stop,30000);status("録音中です。読み終えたら「録音を停止」を押してください。");
  }catch(e){recorder=null;stream?.getTracks().forEach(t=>t.stop());await ctx?.close().catch(()=>{});status("マイクを準備できませんでした："+e.message);}
  finally{busy=false;controls();}
};
function clearDraft(){draft=null;if(objectUrl)URL.revokeObjectURL(objectUrl);objectUrl=null;$("preview").removeAttribute("src");$("preview").load();}
$("discard").onclick=()=>{clearDraft();status("録り直せます。");controls();};
$("save").onclick=async()=>{
  if(!draft||busy)return;busy=true;controls();status("サーバーに保存しています。");
  try{await request(API+"/"+draft.id,{method:"PUT",headers:{"Content-Type":"audio/wav","X-Corpus-Metadata":encodeURIComponent(JSON.stringify(draft.meta))},body:draft.blob});clearDraft();$("note").value="";status("録音を保存しました。");try{await refresh();}catch(e){status("保存済みです。一覧の更新に失敗しました："+e.message);}}
  catch(e){status("保存できませんでした。録音はこの画面に残っています："+e.message);}
  finally{busy=false;controls();}
};
$("back").onclick=e=>{if(recorder||draft||busy){e.preventDefault();status("録音を停止し、保存するか録り直しを押してください。");}};
window.addEventListener("beforeunload",e=>{if(draft||recorder||busy){e.preventDefault();e.returnValue="";}});
init();
