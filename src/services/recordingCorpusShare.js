"use strict";
const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");
const SHARE_TTL_MS=24*60*60*1000;
const TOKEN_PATTERN=/^AMR1-[A-Za-z0-9_-]{43}$/;
function digest(code){return crypto.createHash("sha256").update(code).digest();}
function createCorpusShare(dir,{now=Date.now,ttlMs=SHARE_TTL_MS}={}){
  const file=path.join(dir,".share-grant.json");
  let pending=Promise.resolve();
  const serial=fn=>{const next=pending.then(fn);pending=next.catch(()=>{});return next;};
  async function read(){
    try{
      const data=JSON.parse(await fs.readFile(file,"utf8"));
      if(!Number.isFinite(data.expiresAt)||!/^[a-f0-9]{64}$/.test(data.hash||""))return null;
      return data;
    }catch(e){if(e.code==="ENOENT"||e instanceof SyntaxError)return null;throw e;}
  }
  async function issue(){return serial(async()=>{
    await fs.mkdir(dir,{recursive:true,mode:0o700});
    const code="AMR1-"+crypto.randomBytes(32).toString("base64url");
    const expiresAt=now()+ttlMs;
    const temp=path.join(dir,".share-"+crypto.randomUUID()+".tmp");
    try{
      await fs.writeFile(temp,JSON.stringify({hash:digest(code).toString("hex"),expiresAt}),{mode:0o600,flag:"wx"});
      await fs.rename(temp,file);
    }finally{await fs.rm(temp,{force:true});}
    return {code,expiresAt:new Date(expiresAt).toISOString()};
  });}
  async function revoke(){return serial(()=>fs.rm(file,{force:true}));}
  async function status(){const grant=await read();return grant&&grant.expiresAt>now()?{active:true,expiresAt:new Date(grant.expiresAt).toISOString()}:{active:false,expiresAt:null};}
  async function accepts(code){
    if(typeof code!=="string"||!TOKEN_PATTERN.test(code))return false;
    const grant=await read();
    return !!grant&&grant.expiresAt>now()&&crypto.timingSafeEqual(digest(code),Buffer.from(grant.hash,"hex"));
  }
  return {issue,revoke,status,accepts};
}
// All administrative controls remain behind the pre-existing validation login.
// The separate public-facing prefix only accepts the explicit short-lived bearer code.
function installCorpusShareRoutes(app,access,route,store,dir){
  const share=createCorpusShare(dir);
  const admin="/api/lab/recording-corpus/share";
  const read="/api/lab/recording-corpus-read";
  app.get(admin,route(async(_req,res)=>res.json(await share.status())));
  app.post(admin,route(async(req,res)=>{
    if(!req.is("application/json")||req.body?.consent!=="read-corpus-24h")return res.status(400).json({error:"共有範囲への同意が必要です。"});
    res.json(await share.issue());
  }));
  app.delete(admin,route(async(_req,res)=>{await share.revoke();res.json({ok:true});}));
  app.use(read,async(req,res,next)=>{
    res.set("Cache-Control","private, no-store");
    res.set("Vary","Authorization");
    res.set("X-Content-Type-Options","nosniff");
    try{
      const match=/^Bearer (AMR1-[A-Za-z0-9_-]{43})$/.exec(req.get("Authorization")||"");
      if(!match||!await share.accepts(match[1]))return res.status(401).json({error:"共有コードが無効、または期限切れです。"});
      next();
    }catch(e){console.warn("Recording share access check failed:",e.code||e.name);res.status(503).json({error:"共有状態を確認できません。"});}
  });
  app.get(read,route(async(_req,res)=>res.json(await store.snapshot())));
  app.get(read+"/:id/audio",route(async(req,res)=>res.type("audio/wav").send(await store.audio(req.params.id))));
}
module.exports={createCorpusShare,installCorpusShareRoutes,SHARE_TTL_MS};
