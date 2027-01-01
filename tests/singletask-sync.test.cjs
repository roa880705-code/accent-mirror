const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const appPath = process.env.SYNC_FILE || path.join(__dirname, '..', 'todo-stopwatch', 'sync.js');
const source = fs.readFileSync(appPath, 'utf8');
const generationPrefix = (user, generation) => 'todoStopwatch:profile:v2:account:'+encodeURIComponent(user.user.id)+':generation:'+generation+':';
const ACCOUNT = { user: { id: 'test-account', email: 'test@example.invalid' } };
const KEY = 'plans:v1';
const LOCAL = 'todoStopwatch:' + KEY;
const META = 'todoStopwatch:syncMeta:v1';
const ACCOUNT_B = { user: { id:'other-account', email:'other@example.invalid' } };
const prefix = user => 'todoStopwatch:profile:v1:' + (user ? 'account:'+encodeURIComponent(user.user.id) : 'guest') + ':';
const logicalKeys = new Set(['v6','history:v1','drafts:v1','plans:v1','someday:v1','dayTitles:v1','dayMarks:v1','briefingMemo:v1','dailyNotes:v1','priorityTasks:v1','timetable:v1','periodSettings:v1','calendarHourRange:v1','workHours:v1','thisWeekTasks:v1','displaySettings:v1','syncMeta:v1','timetableVisible:v1'].map(k=>'todoStopwatch:'+k));
const old = '2020-01-01T00:00:00.000Z';
const row = (value, key = KEY) => ({ key, value, updated_at: old });
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { resolve, promise };
};

function harness({ local = {}, remote = [], sharedRemote = null, session = ACCOUNT, readErrors = [], writeErrors = [], firstRead = null, sessionError = null, snapshots = [], snapshotPageSize = 1000, snapshotFailPage = 0, beforeWrite = null, failConflictSave = false, rawLocal = false, initialized = true, signOutError = null, sharedStorage = null, generationProtocol = false, generationState = {value:"0"}, rpcReadErrors = [], beforeRpcWrite = null, restoreProtocol = false, restoreRpc = null, failRestoreMarker = false, libraryMissing = false, signInErrors = [], signInPause = null, authCallbackHash = "", usageProtocol = false, usageRpc = null } = {}) {
  let now = 1798000000000;
  let idCounter = 1;
  let authHandler;
  let reloads = 0;
  let reads = 0;
  let snapshotReads = 0;
  const writes = [], oauthCalls = [];
  const rpcWrites = [], restoreCalls = [], usageCalls = [], legacyCalls = [];
  const remoteRows = sharedRemote || new Map(remote.map(r => [r.key, r]));
  // Existing logical fixture data represents a previously initialized
  // profile. New account/legacy tests can use exact physical storage.
  const initialPrefix=prefix(session);
  const localRows = sharedStorage || new Map(Object.entries(local).map(([key,val])=>[!rawLocal&&logicalKeys.has(key)?initialPrefix+key:key,val]));
  if (initialized && session) localRows.set(initialPrefix+'initialized','1');
  const timers = new Map();
  const intervals = new Map();
  const listeners = new Map();
  const status = { hidden: true, textContent: '' };
  const badge = { hidden: true, dataset: {}, setAttribute() {} };
  const retry = { hidden: true, disabled: false, addEventListener(event, fn) { listeners.set('retry:'+event, fn); } };
  const signButton = { hidden: true, disabled: false, textContent: '' };
  const localStorage = {
    get length(){return localRows.size;},
    key: index => [...localRows.keys()][index] ?? null,
    getItem: key => localRows.has(key) ? localRows.get(key) : null,
    setItem: (key,value) => {
      if (failRestoreMarker && key.includes(':restore-request:')) throw new Error('quota exceeded');
      if (failConflictSave && key.startsWith('todoStopwatch:syncConflicts:')) throw new Error('quota exceeded');
      localRows.set(key, String(value));
    },
    removeItem: key => localRows.delete(key),
  };
  const gate={hidden:true}, gateStatus={textContent:''}, classes=new Set();
  const document = {
    body:{classList:{add:name=>classes.add(name)}},
    activeElement: null,
    visibilityState: 'visible',
    getElementById: id => ({ syncStatus:status, settingsSyncBadge:badge, syncRetryBtn:retry, syncBtn:signButton,accountGate:gate,accountGateMessage:gateStatus })[id] || null,
    addEventListener: (event, fn) => listeners.set(event, fn),
  };
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const client = {
    async rpc(name, args) {
      if (name.startsWith('singletask_usage_')) {
        usageCalls.push({name,args:JSON.parse(JSON.stringify(args ?? {}))});
        assert.ok(usageProtocol);
        if (usageRpc) return usageRpc(name,args);
        return {data:name === 'singletask_usage_record_v1' ? true : null,error:null};
      }
      assert.ok(generationProtocol);
      if (name === 'singletask_read_v2') {
        reads++;
        const error=rpcReadErrors.shift();
        if (error) return {error,data:null};
        return {error:null,data:{generation:generationState.value,rows:JSON.parse(JSON.stringify([...remoteRows.values()]))}};
      }
      if (name.startsWith('singletask_restore_') || name === 'singletask_resolve_restore_v2') {
        assert.ok(restoreProtocol);
        restoreCalls.push({name,args:JSON.parse(JSON.stringify(args||{}))});
        assert.ok(restoreRpc);
        return restoreRpc(name,args,remoteRows,generationState,localRows);
      }
      assert.equal(name,'singletask_write_v2');
      rpcWrites.push(JSON.parse(JSON.stringify(args)));
      if (beforeRpcWrite) await beforeRpcWrite(args,remoteRows,generationState);
      if (args.p_generation !== generationState.value) return {error:null,data:{status:'stale-generation',generation:generationState.value}};
      const existing=remoteRows.get(args.p_key);
      if (args.p_expected_updated_at !== (existing?.updated_at ?? null)) return {error:null,data:{status:'conflict',generation:generationState.value}};
      remoteRows.set(args.p_key,{key:args.p_key,value:args.p_value,updated_at:new Date(now).toISOString()});
      return {error:null,data:{status:'written',generation:generationState.value}};
    },
    auth: {
      getSession: async () => sessionError
        ? { data: { session: null }, error: sessionError }
        : { data: { session }, error: null },
      onAuthStateChange: fn => { authHandler = fn; return { data: { subscription: {} } }; },
      signOut: async()=> signOutError ? {error:signOutError} : {error:null},
      async signInWithOAuth(options) {
        oauthCalls.push(JSON.parse(JSON.stringify(options)));
        if (signInPause) await signInPause.promise;
        const error=signInErrors.shift() || null;
        return {data:error?null:{provider:"google"},error};
      },
    },
    from(table) {
      if (table === 'app_data_snapshots') {
        let userId, before, snapshotDate, limit=1000;
        const query = {
          select() { return query; },
          eq(key, value) { if (key === 'user_id') userId=value; else { assert.equal(key,'snapshot_date'); snapshotDate=value; } return query; },
          order(key, options) { assert.equal(key,'snapshot_date'); assert.equal(options.ascending,false); return query; },
          limit(value) { limit=value; return query; },
          lt(key, value) { assert.equal(key,'snapshot_date'); before=value; return query; },
          then(resolve, reject) {
            snapshotReads++;
            const result = snapshotReads === snapshotFailPage
              ? { data:null, error:new Error('offline during backup history read') }
              : { data:snapshots.filter(r=>r.user_id===userId && (!snapshotDate || r.snapshot_date===snapshotDate) && (!before || r.snapshot_date<before))
                .sort((a,b)=>b.snapshot_date.localeCompare(a.snapshot_date))
                .slice(0,Math.min(limit,snapshotPageSize)), error:null };
            return Promise.resolve(result).then(resolve,reject);
          },
        };
        return query;
      }
      if (table !== 'app_data') {
        legacyCalls.push(table);
        return { insert: async () => ({ error: null }), upsert: async () => ({ error: null }) };
      }
      const write = async (payload, expected, insert) => {
        writes.push(JSON.parse(JSON.stringify(payload)));
        if (beforeWrite) await beforeWrite(payload, remoteRows);
        const error = writeErrors.shift();
        if (error) return { error, data:null };
        const existing = remoteRows.get(payload.key);
        if (insert && existing) return { error:Object.assign(new Error('duplicate key'),{code:'23505'}), data:null };
        if (!insert && (!existing || existing.updated_at !== expected)) return { error:null, data:[] };
        remoteRows.set(payload.key, { key:payload.key, value:payload.value, updated_at:payload.updated_at });
        return { error:null, data:[{key:payload.key}] };
      };
      return {
        select: () => {
          let keys;
          const read = async () => {
            reads++;
            if (firstRead && reads === 1) return firstRead.promise;
            const error = readErrors.shift();
            return error ? { data: null, error } : { data: [...remoteRows.values()].filter(r=>!keys||keys.includes(r.key)), error: null };
          };
          const query = {
            eq(key, userId) { assert.equal(key, 'user_id'); assert.equal(userId, session.user.id); return query; },
            in(key, values) { assert.equal(key, 'key'); keys=values; return query; },
            then(resolve,reject) { return read().then(resolve,reject); },
          };
          return query;
        },
        insert: payload => write(payload, null, true),
        update: payload => {
          let expected;
          const q={
            eq(key,value) {
              if (key === 'updated_at') expected=value;
              else assert.equal(value,payload[key]);
              return q;
            },
            select(key) { assert.equal(key,'key'); return write(payload,expected,false); },
          };
          return q;
        },
      };
    },
  };
  const window = {
    supabase: libraryMissing ? undefined : { createClient: () => client },
    location: {origin:"https://fixture.invalid",pathname:"/accent-mirror/todo-stopwatch/",href:"https://fixture.invalid/accent-mirror/todo-stopwatch/?fixture=1#previous-fragment"},
    crypto: { randomUUID: () => restoreProtocol?'10000000-0000-4000-8000-000000000001':'mock-device' },
    addEventListener: (event, fn) => listeners.set(event, fn),
  };
  const context = vm.createContext({
    window, document, localStorage, Date: FakeDate,
    location: { reload: () => { reloads++; }, hash:authCallbackHash, search:"" },
    console: { log() {}, warn() {}, error() {} },
    setTimeout: (fn,delay) => { const id=idCounter++; timers.set(id,{fn,delay}); return id; },
    clearTimeout: id => timers.delete(id),
    setInterval: (fn,delay) => { const id=idCounter++; intervals.set(id,{fn,delay}); return id; },
    clearInterval: id => intervals.delete(id),
  });
  let code=generationProtocol?source.replace("const SYNC_GENERATION_PROTOCOL = false;","const SYNC_GENERATION_PROTOCOL = true;"):source;
  if(restoreProtocol) code=code.replace("const RESTORE_EXECUTION_ENABLED = false;","const RESTORE_EXECUTION_ENABLED = true;");
  if(usageProtocol) code=code.replace("const USAGE_STATS_ENABLED = false;","const USAGE_STATS_ENABLED = true;");
  vm.runInContext(code, context, { filename: appPath });
  const drain = async () => { for (let i=0;i<20;i++) await Promise.resolve(); };
  return {
    status, badge, retry, signButton, gate,gateStatus,classes,listeners,
    localStorage:window.AppDataStorage, rawStorage:localStorage, document, window, writes, oauthCalls, rpcWrites, restoreCalls, usageCalls, legacyCalls, timers, intervals,
    get reads(){ return reads; }, get reloads(){ return reloads; },
    get snapshotReads(){ return snapshotReads; },
    ready: () => window.AppSyncReady,
    edit(value, key=KEY) {
      now++;
      window.AppDataStorage.setItem('todoStopwatch:'+key, JSON.stringify(value));
      window.AppSync.markDirty(key,value);
    },
    advance(ms){ now+=ms; },
    auth(event,newSession) { return authHandler(event,newSession); },
    setSessionError(error) { sessionError=error; },
    localEntries() { return Object.fromEntries(localRows.entries()); },
    async runTimeout(delay) {
      const timer=[...timers].find(([,t])=>t.delay===delay);
      assert.ok(timer, 'expected timeout '+delay+'; got '+[...timers.values()].map(t=>t.delay));
      timers.delete(timer[0]); now+=delay;
      await timer[1].fn();
      await drain();
    },
    async tick(delay=45000) {
      const timer=[...intervals.values()].find(t=>t.delay===delay);
      assert.ok(timer, 'expected interval '+delay);
      await timer.fn(); await drain();
    },
    drain,
  };
}

test('a failed first pull is not an empty cloud account and never seeds stale local data', async () => {
  const h=harness({local:{[LOCAL]:JSON.stringify(['existing local'])},readErrors:[new Error('offline')]});
  await h.ready();
  assert.equal(h.writes.length, 0);
  assert.deepEqual(JSON.parse(h.localStorage.getItem(LOCAL)), ['existing local']);
  assert.match(h.status.textContent, /接続できません/);
  h.edit(['new offline edit']);
  assert.equal(h.writes.length, 0);
  assert.ok(JSON.parse(h.localStorage.getItem(META))[KEY].editedAt);
  h.document.activeElement={tagName:'TEXTAREA'};
  await h.tick();
  assert.equal(h.reloads,0);
  h.document.activeElement=null;
  await h.tick();
  assert.equal(h.reloads,1);
  assert.equal(h.writes.length,0);
});

test('a genuine empty cloud account seeds a local key on successful initial read', async () => {
  const h=harness({local:{[LOCAL]:JSON.stringify(['local only'])}});
  await h.ready();
  assert.equal(h.writes.length,1);
  assert.deepEqual(h.writes[0].value,['local only']);
  assert.match(h.status.textContent,/確認済み/);
});

test('normal initial read takes the current cloud value without writing it back', async () => {
  const h=harness({local:{[LOCAL]:JSON.stringify(['old local'])},remote:[row(['cloud'])]});
  await h.ready();
  assert.equal(h.writes.length,0);
  assert.deepEqual(JSON.parse(h.localStorage.getItem(LOCAL)),['cloud']);
});

test('a pull completed after the early render deadline does not alter the local copy', async () => {
  const d=deferred();
  const h=harness({local:{[LOCAL]:JSON.stringify(['visible local'])},firstRead:d});
  await h.drain();
  assert.equal(h.reads,1);
  h.advance(4001);
  d.resolve({data:[row(['cloud'])],error:null});
  await h.ready();
  assert.deepEqual(JSON.parse(h.localStorage.getItem(LOCAL)),['visible local']);
  assert.equal(h.writes.length,0);
  assert.equal(h.reloads,0);
});

test('a failed push is retained and retried without requiring another edit', async () => {
  const h=harness({remote:[row(['cloud'])],writeErrors:[new Error('temporary network loss')]});
  await h.ready();
  h.edit(['new local']);
  await h.runTimeout(8000);
  assert.equal(h.writes.length,1);
  assert.match(h.status.textContent,/接続できません/);
  assert.deepEqual(JSON.parse(h.localStorage.getItem(LOCAL)),['new local']);
  await h.runTimeout(30000);
  assert.equal(h.writes.length,2);
  assert.deepEqual(h.writes[1].value,['new local']);
  const m=JSON.parse(h.localStorage.getItem(META))[KEY];
  assert.equal(m.editedAt,m.syncedAt);
  assert.match(h.status.textContent,/確認済み/);
});

test('a newer edit replaces a failed queued value rather than sending obsolete data', async () => {
  const h=harness({remote:[row(['cloud'])],writeErrors:[new Error('temporary')]});
  await h.ready();
  h.edit(['first edit']);
  await h.runTimeout(8000);
  h.edit(['second edit']);
  await h.runTimeout(30000);
  assert.equal(h.writes.length,2);
  assert.deepEqual(h.writes[1].value,['second edit']);
});

test('auth callback hides the guest view and schedules reload without reading the new account', async () => {
  const h=harness({session:null});
  await h.ready();
  assert.equal(h.reads,0);
  assert.match(h.status.textContent,/未ログイン/);
  const result=h.auth('SIGNED_IN',ACCOUNT);
  assert.equal(result,undefined);
  assert.equal(h.reads,0);
  assert.equal(h.gate.hidden,false);
  await h.runTimeout(0);
  assert.equal(h.reads,0);
  assert.equal(h.reloads,1);
});

test('a session-check error is surfaced without writing to the cloud', async () => {
  const h=harness({sessionError:new Error('network')});
  await h.ready();
  assert.equal(h.writes.length,0);
  assert.match(h.status.textContent,/接続できません/);
  assert.equal(h.window.AppSync.isSignedIn(),false);
  h.setSessionError(null);
  await h.tick();
  await h.runTimeout(0);
  assert.equal(h.reloads,1);
  assert.equal(h.writes.length,0);
});

function backupHistory() {
  const dates=Array.from({length:90},(_,i)=>new Date(Date.UTC(2026,11,24-i)).toISOString().slice(0,10));
  const snapshots=dates.flatMap(snapshot_date=>Array.from({length:21},(_,i)=>({user_id:ACCOUNT.user.id,snapshot_date,key:'key'+i})));
  snapshots.push({user_id:'other-user',snapshot_date:'2026-12-25'});
  return {dates,snapshots};
}

test('backup date list includes all 90 days even when a server page cuts through a day', async () => {
  const {dates,snapshots}=backupHistory();
  const h=harness({snapshots,snapshotPageSize:100});
  await h.ready();
  const result=await h.window.AppSync.listSnapshotDates();
  assert.deepEqual(Array.from(result),dates);
  assert.ok(h.snapshotReads>5);
  assert.equal(h.writes.length,0);
});

test('backup date list does not mistake a failed later page for a complete history', async () => {
  const {dates,snapshots}=backupHistory();
  const h=harness({snapshots,snapshotFailPage:2});
  await h.ready();
  assert.equal(await h.window.AppSync.listSnapshotDates(),null);
  assert.deepEqual(Array.from(await h.window.AppSync.listSnapshotDates()),dates);
  assert.equal(h.writes.length,0);
});

test('no backup records is an empty list, distinct from a failed read', async () => {
  const h=harness();
  await h.ready();
  assert.deepEqual(Array.from(await h.window.AppSync.listSnapshotDates()),[]);
  assert.equal(h.snapshotReads,1);
});

test('two isolated devices exchange edits in both directions through shared cloud state', async () => {
  const sharedRemote = new Map([[KEY,row(['original'])]]);
  const a = harness({sharedRemote});
  await a.ready();
  a.edit(['from iPhone']);
  await a.runTimeout(8000);
  const b = harness({sharedRemote});
  await b.ready();
  assert.deepEqual(JSON.parse(b.localStorage.getItem(LOCAL)),['from iPhone']);
  b.advance(10000);
  b.edit(['from PC']);
  await b.runTimeout(8000);
  const restartedA=harness({sharedRemote,local:a.localEntries()});
  await restartedA.ready();
  assert.deepEqual(JSON.parse(restartedA.localStorage.getItem(LOCAL)),['from PC']);
  assert.equal(restartedA.writes.length,0);
});

test('conditional cloud write does not overwrite a concurrent change; local edit is retained for recovery', async () => {
  const sharedRemote = new Map([[KEY,row(['original'])]]);
  let racing = true;
  const a=harness({sharedRemote,beforeWrite:(_p,db)=>{
    if(racing){racing=false;db.set(KEY,{key:KEY,value:['edit from another device'],updated_at:'2020-01-02T00:00:00Z'});}
  }});
  await a.ready();
  a.edit(['my edit']);
  await a.runTimeout(8000);
  assert.deepEqual(sharedRemote.get(KEY).value,['edit from another device']);
  assert.deepEqual(JSON.parse(a.localStorage.getItem(LOCAL)),['my edit']);
  // Timestamp is deliberately skewed backwards: the conflict marker, not
  // the device clock, must prevent a retry from overwriting the other edit.
  await a.runTimeout(30000);
  assert.deepEqual(sharedRemote.get(KEY).value,['edit from another device']);
  assert.deepEqual(JSON.parse(a.localStorage.getItem(LOCAL)),['edit from another device']);
  const archive=JSON.parse(a.window.AppSync.conflictArchive());
  assert.equal(archive.accountId,ACCOUNT.user.id);
  assert.deepEqual(archive.records[0].value,['my edit']);
  assert.match(a.status.textContent,/退避/);
});

test('conflict markers survive a reload and keep the older cloud revision intact', async () => {
  const sharedRemote=new Map([[KEY,row(['original'])]]);
  const a=harness({sharedRemote,beforeWrite:(_p,db)=>db.set(KEY,{key:KEY,value:['other device'],updated_at:'2020-01-03T00:00:00Z'})});
  await a.ready(); a.edit(['local draft']); await a.runTimeout(8000);
  const reopened=harness({sharedRemote,local:a.localEntries()});
  await reopened.ready();
  assert.deepEqual(sharedRemote.get(KEY).value,['other device']);
  assert.deepEqual(JSON.parse(reopened.window.AppSync.conflictArchive()).records[0].value,['local draft']);
  assert.equal(reopened.writes.length,0);
});

test('if local recovery storage is full, the conflicting edit is not discarded', async () => {
  const sharedRemote=new Map([[KEY,row(['original'])]]);
  const a=harness({sharedRemote,failConflictSave:true});
  await a.ready(); a.edit(['unsent edit']);
  sharedRemote.set(KEY,{key:KEY,value:['new cloud'],updated_at:'2099-01-01T00:00:00Z'});
  await a.runTimeout(8000);
  assert.deepEqual(sharedRemote.get(KEY).value,['new cloud']);
  assert.deepEqual(JSON.parse(a.localStorage.getItem(LOCAL)),['unsent edit']);
  assert.equal(a.writes.length,0);
  assert.match(a.status.textContent,/接続できません/);
});

const recoveryDate='2026-12-24';
const recoveryRows=[
  {user_id:ACCOUNT.user.id,snapshot_date:recoveryDate,key:KEY,value:[{name:'previous plan'}],captured_at:'2026-12-24T00:00:00Z'},
  {user_id:ACCOUNT.user.id,snapshot_date:recoveryDate,key:'dailyNotes:v1',value:{b:'2',a:'1'},captured_at:'2026-12-24T00:00:00Z'},
  {user_id:ACCOUNT.user.id,snapshot_date:recoveryDate,key:'history:v1',value:['historical'],captured_at:'2026-12-24T00:00:00Z'},
  {user_id:'other-user',snapshot_date:recoveryDate,key:'other',value:['not allowed']},
];

test('recovery preview identifies changed, matching, backup-only and current-only categories without writing',async()=>{
  const h=harness({snapshots:recoveryRows,remote:[row([{name:'current plan'}]),row({a:'1',b:'2'},'dailyNotes:v1'),row(['new task'],'someday:v1')]});
  await h.ready();
  const localBefore=h.localEntries();
  const preview=await h.window.AppSync.getRecoveryPreview(recoveryDate);
  const changes=Object.fromEntries(Array.from(preview.changes).map(r=>[r.key,r.status]));
  assert.deepEqual(changes,{[KEY]:'changed','dailyNotes:v1':'same','history:v1':'backup-only','someday:v1':'current-only'});
  assert.equal(preview.rows.length,3);
  const archive=JSON.parse(h.window.AppSync.recoveryArchive(preview,'snapshot'));
  assert.equal(archive.format,'schedule-for-singletask-recovery');
  assert.equal(archive.snapshotDate,recoveryDate);
  assert.equal(archive.accountId,ACCOUNT.user.id);
  assert.equal(archive.records.length,3);
  assert.ok(!JSON.stringify(archive).includes('not allowed'));
  const current=JSON.parse(h.window.AppSync.recoveryArchive(preview,'current'));
  assert.equal(current.source,'current');
  assert.deepEqual(current.records.find(r=>r.key===KEY).value,[{name:'current plan'}]);
  assert.equal(h.writes.length,0);
  assert.deepEqual(h.localEntries(),localBefore);
  h.auth('SIGNED_OUT',null);
  assert.equal(h.window.AppSync.recoveryArchive(preview,'snapshot'),null);
});

test('backup file can be saved even when comparison with current cloud fails',async()=>{
  const errors=[];
  const h=harness({snapshots:recoveryRows,remote:[row(['current'])],readErrors:errors});
  await h.ready(); errors.push(new Error('comparison offline'));
  const preview=await h.window.AppSync.getRecoveryPreview(recoveryDate);
  assert.equal(preview.currentRows,null);
  assert.equal(preview.changes.length,0);
  assert.ok(h.window.AppSync.recoveryArchive(preview,'snapshot'));
  assert.equal(h.window.AppSync.recoveryArchive(preview,'current'),null);
  assert.equal(h.writes.length,0);
});

test('sync indicator distinguishes pending, failed and confirmed states and manual retry flushes queued edit', async () => {
  const h=harness({remote:[row(['cloud'])],writeErrors:[new Error('offline')]});
  await h.ready();
  assert.equal(h.badge.dataset.syncState,'ready');
  assert.match(h.status.textContent,/最終確認/);
  assert.equal(h.retry.hidden,false);
  h.edit(['saved offline']);
  assert.equal(h.badge.dataset.syncState,'pending');
  await h.runTimeout(8000);
  assert.equal(h.badge.dataset.syncState,'error');
  const work=h.window.AppSync.syncNow();
  await h.drain();
  await work;
  assert.deepEqual(h.writes[1].value,['saved offline']);
  assert.equal(h.badge.dataset.syncState,'ready');
});

test('the online event retries immediately without waiting for the backoff timer', async () => {
  const h=harness({remote:[row(['cloud'])],writeErrors:[new Error('offline')]});
  await h.ready(); h.edit(['local']); await h.runTimeout(8000);
  await h.listeners.get('online')(); await h.drain();
  assert.equal(h.writes.length,2);
  assert.equal(h.badge.dataset.syncState,'ready');
});

test('offline device export is read-only, retains malformed data and omits metadata and credentials', async () => {
  const h=harness({session:null,local:{[LOCAL]:'["saved plan"]','todoStopwatch:dailyNotes:v1':'broken JSON','sb-secret':'test token',[META]:'{"something":"private"}'}});
  await h.ready();
  assert.equal(h.badge.dataset.syncState,'offline');
  assert.equal(h.retry.hidden,true);
  const before=h.localEntries();
  const archive=JSON.parse(h.window.AppSync.deviceArchive());
  assert.equal(archive.source,'device-local');
  assert.equal(archive.accountId,undefined);
  assert.deepEqual(archive.records,[{key:'plans:v1',value:['saved plan']},{key:'dailyNotes:v1',raw:'broken JSON',parseError:true}]);
  assert.deepEqual(h.localEntries(),before);
  assert.equal(h.writes.length,0); assert.equal(h.reads,0);
});

test('queued data is a copy of the saved edit, not a mutable in-memory reference', async () => {
  const h=harness({remote:[row(['cloud'])]}); await h.ready();
  const value=[{title:'saved'}];
  h.edit(value); value[0].title='unsaved mutation';
  await h.runTimeout(8000);
  assert.deepEqual(h.writes[0].value,[{title:'saved'}]);
});

test('object property order does not cause an unnecessary automatic reload', async () => {
  const sharedRemote=new Map([[KEY,row({a:1,b:2})]]);
  const h=harness({sharedRemote}); await h.ready();
  sharedRemote.set(KEY,row({b:2,a:1}));
  await h.tick();
  assert.equal(h.reloads,0);
  assert.equal(h.badge.dataset.syncState,'ready');
});

test('conflicting push does not replace local data or reload while text input is active', async () => {
  const sharedRemote=new Map([[KEY,row(['original'])]]);
  const h=harness({sharedRemote}); await h.ready();
  h.edit(['unsent edit']);
  sharedRemote.set(KEY,{key:KEY,value:['other device'],updated_at:'2099-01-01T00:00:00Z'});
  h.document.activeElement={tagName:'TEXTAREA'};
  await h.runTimeout(8000);
  assert.equal(h.reloads,0);
  assert.deepEqual(JSON.parse(h.localStorage.getItem(LOCAL)),['unsent edit']);
  assert.deepEqual(JSON.parse(h.window.AppSync.conflictArchive()).records[0].value,['unsent edit']);
  h.document.activeElement=null;
  await h.runTimeout(30000);
  assert.equal(h.reloads,1);
  assert.deepEqual(JSON.parse(h.localStorage.getItem(LOCAL)),['other device']);
  assert.equal(h.badge.dataset.syncState,'warning');
});

test('a new account never seeds unowned legacy data, even when its cloud is empty',async()=>{
  const legacy={ [LOCAL]:'["legacy private plans"]','todoStopwatch:dailyNotes:v1':'{"old":"private"}',[META]:'{"plans:v1":{"editedAt":999}}'};
  const h=harness({session:ACCOUNT_B,local:legacy,rawLocal:true,initialized:false});
  await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),true);
  assert.equal(h.localStorage.getItem(LOCAL),null);
  for(const [key,value] of Object.entries(legacy))assert.equal(h.rawStorage.getItem(key),value);
  assert.equal(h.writes.length,0);
  assert.equal(h.rawStorage.getItem(prefix(ACCOUNT_B)+'initialized'),'1');
  assert.equal(h.window.AppSync.deviceArchive(),null);
});

test('a first download uses only the signed-in cloud and preserves all legacy keys',async()=>{
  const h=harness({session:ACCOUNT_B,local:{[LOCAL]:'["legacy"]'},rawLocal:true,initialized:false,remote:[row(['B cloud'])]});
  await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),true);
  assert.deepEqual(JSON.parse(h.localStorage.getItem(LOCAL)),['B cloud']);
  assert.equal(h.rawStorage.getItem(LOCAL),'["legacy"]');
  assert.equal(h.writes.length,0);
  assert.equal(JSON.parse(h.window.AppSync.deviceArchive()).accountId,ACCOUNT_B.user.id);
});

test('two Google accounts and guest mode use different physical storage on one browser',async()=>{
  const sharedStorage=new Map(),aRemote=new Map([[KEY,row(['A cloud'])]]),bRemote=new Map([[KEY,row(['B cloud'])]]);
  const a=harness({session:ACCOUNT,sharedStorage,sharedRemote:aRemote,initialized:false});await a.ready();
  assert.equal(a.window.AppDataStorage.openView(),true);
  a.edit(['A saved']);await a.runTimeout(8000);
  const b=harness({session:ACCOUNT_B,sharedStorage,sharedRemote:bRemote,initialized:false});await b.ready();
  assert.equal(b.window.AppDataStorage.openView(),true);
  assert.deepEqual(JSON.parse(b.localStorage.getItem(LOCAL)),['B cloud']);
  b.advance(10000);b.edit(['B saved']);await b.runTimeout(8000);
  const guest=harness({session:null,sharedStorage,initialized:false});await guest.ready();
  assert.equal(guest.window.AppDataStorage.openView(),true);
  assert.equal(guest.localStorage.getItem(LOCAL),null);
  guest.edit(['guest only']);
  assert.equal(guest.writes.length,0);
  assert.deepEqual(JSON.parse(a.localStorage.getItem(LOCAL)),['A saved']);
  assert.deepEqual(JSON.parse(b.localStorage.getItem(LOCAL)),['B saved']);
  assert.deepEqual(JSON.parse(guest.localStorage.getItem(LOCAL)),['guest only']);
  assert.ok(a.writes.every(w=>w.user_id===ACCOUNT.user.id));
  assert.ok(b.writes.every(w=>w.user_id===ACCOUNT_B.user.id));
  assert.deepEqual(JSON.parse(JSON.stringify(aRemote.get(KEY).value)),['A saved']);
  assert.deepEqual(JSON.parse(JSON.stringify(bRemote.get(KEY).value)),['B saved']);
});

test('an account change with a queued edit hides old UI and never sends it to the new account',async()=>{
  const h=harness({remote:[row(['A cloud'])]});await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),true);
  h.edit(['A not sent']);
  h.auth('SIGNED_IN',ACCOUNT_B);
  assert.equal(h.gate.hidden,false);
  assert.ok(h.classes.has('account-gated'));
  assert.equal(h.window.AppSync.isSignedIn(),false);
  assert.equal(h.window.AppSync.deviceArchive(),null);
  assert.equal(await h.window.AppSync.listSnapshotDates(),null);
  h.edit(['A final local save']);
  await h.runTimeout(8000);
  assert.equal(h.rawStorage.getItem(prefix(ACCOUNT)+LOCAL),'["A final local save"]');
  assert.equal(h.rawStorage.getItem(prefix(ACCOUNT_B)+LOCAL),null);
  assert.equal(h.writes.length,0);
  const meta=JSON.parse(h.rawStorage.getItem(prefix(ACCOUNT)+META));
  assert.ok(meta[KEY].editedAt>meta[KEY].syncedAt);
  await h.runTimeout(0);
  assert.equal(h.reloads,1);
});

test('a delayed cloud read during account change cannot update the old or new storage',async()=>{
  const d=deferred(),h=harness({local:{[LOCAL]:'["A local"]'},firstRead:d});
  await h.drain();
  assert.equal(h.reads,1);
  h.auth('SIGNED_IN',ACCOUNT_B);
  d.resolve({data:[row(['A response'])],error:null});
  await h.ready();
  assert.equal(h.rawStorage.getItem(prefix(ACCOUNT)+LOCAL),'["A local"]');
  assert.equal(h.rawStorage.getItem(prefix(ACCOUNT_B)+LOCAL),null);
  assert.equal(h.writes.length,0);
  assert.equal(h.window.AppDataStorage.openView(),false);
});

test('an unverified session cannot open a cached signed-in profile or export any data',async()=>{
  const h=harness({local:{[prefix(ACCOUNT)+LOCAL]:'["private"]'},rawLocal:true,sessionError:new Error('verification failed')});
  await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),false);
  assert.equal(h.gate.hidden,false);
  assert.equal(h.window.AppSync.deviceArchive(),null);
  assert.equal(h.rawStorage.getItem(prefix(ACCOUNT)+LOCAL),'["private"]');
  assert.equal(h.writes.length,0);
  assert.equal(h.reads,0);
});

test('a new account with a failed first download stays locked and sends no blank defaults',async()=>{
  const h=harness({session:ACCOUNT_B,initialized:false,readErrors:[new Error('offline')]});
  await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),false);
  assert.equal(h.gate.hidden,false);
  assert.equal(h.rawStorage.getItem(prefix(ACCOUNT_B)+'initialized'),null);
  assert.equal(h.window.AppSync.deviceArchive(),null);
  assert.equal(h.writes.length,0);
});

test('a verified account with an initialized cache can still work during a cloud outage',async()=>{
  const h=harness({local:{[LOCAL]:'["cached A"]'},readErrors:[new Error('offline')]});
  await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),true);
  h.edit(['retained offline']);
  assert.equal(h.rawStorage.getItem(prefix(ACCOUNT)+LOCAL),'["retained offline"]');
  assert.equal(h.writes.length,0);
});

test('a late first download can finish while the UI is gated, then reload without sending defaults',async()=>{
  const d=deferred(),h=harness({session:ACCOUNT_B,initialized:false,firstRead:d});
  await h.drain();
  h.advance(4100);
  assert.equal(h.window.AppDataStorage.openView(),false);
  d.resolve({data:[row(['B actual cloud'])],error:null});
  await h.ready();
  assert.equal(h.rawStorage.getItem(prefix(ACCOUNT_B)+LOCAL),'["B actual cloud"]');
  assert.equal(h.rawStorage.getItem(prefix(ACCOUNT_B)+'initialized'),'1');
  assert.equal(h.writes.length,0);
  await h.runTimeout(0);
  assert.equal(h.reloads,1);
});

test('failed sign-out keeps the current account; successful sign-out gates the old view and keeps its cache',async()=>{
  const failed=harness({remote:[row(['A'])],signOutError:new Error('offline')});
  await failed.ready();
  await failed.window.AppSync.signOut();
  assert.equal(failed.window.AppSync.isSignedIn(),true);
  assert.equal(failed.gate.hidden,true);
  assert.equal(failed.reloads,0);
  const h=harness({remote:[row(['A'])]});await h.ready();
  await h.window.AppSync.signOut();
  assert.equal(h.gate.hidden,false);
  assert.equal(h.window.AppSync.isSignedIn(),false);
  assert.equal(h.rawStorage.getItem(prefix(ACCOUNT)+LOCAL),'["A"]');
  await h.runTimeout(0);
  assert.equal(h.reloads,1);
});

test('all app-owned data keys use profile storage, and only non-data per-device metadata stays global',()=>{
  const main=fs.readFileSync(path.join(__dirname,'..','todo-stopwatch','script.js'),'utf8');
  assert.match(main,/if \(!dataStorage \|\| !dataStorage\.openView\(\)\)/);
  for(const m of main.matchAll(/const (\w+_KEY) = "(todoStopwatch:[^"]+)"/g)) {
    const [,name,key]=m;
    if(!logicalKeys.has(key)) continue;
    assert.doesNotMatch(main,new RegExp('localStorage\\.(getItem|setItem|removeItem)\\('+name+'\\b'));
    assert.match(main,new RegExp('dataStorage\\.(getItem|setItem|removeItem)\\('+name+'\\b'));
  }
  const html=fs.readFileSync(path.join(__dirname,'..','todo-stopwatch','index.html'),'utf8');
  const css=fs.readFileSync(path.join(__dirname,'..','todo-stopwatch','style.css'),'utf8');
  assert.match(html,/id="accountGate"/);
  assert.match(css,/body\.account-gated \.wrap,[\s\S]*?display: none !important/);
});

const validRecoveryRows = [
  {user_id:ACCOUNT.user.id,snapshot_date:recoveryDate,key:KEY,value:{'2026-12-24':[{id:'p1',label:'previous plan'}]},captured_at:'2026-12-23T15:05:00Z'},
  {user_id:ACCOUNT.user.id,snapshot_date:recoveryDate,key:'dailyNotes:v1',value:{'2026-12-24':'old note',__fixedMemo:'old fixed memo'},captured_at:'2026-12-23T15:05:00Z'},
  {user_id:ACCOUNT.user.id,snapshot_date:recoveryDate,key:'futureKey:v9',value:{x:1},captured_at:'2026-12-23T15:05:00Z'}
];
const currentPlans = {'2026-12-24':[{id:'p2',label:'today plan'}]};
test('preparation re-reads both copies and packages cloud, account-local data and prior conflicts without writes',async()=>{
  const snapshots=[...validRecoveryRows,
  {user_id:ACCOUNT.user.id,snapshot_date:recoveryDate,key:'briefingMemo:v1',value:{'2026-12-24':'old short memo',__fixedMemo:'old fixed short memo'},captured_at:'2026-12-23T15:05:00Z'},
  ];
  const h=harness({snapshots,remote:[row(currentPlans),row({'2026-12-24':'new note'},'dailyNotes:v1'),row({later:true},'futureKey:v10')]});
  await h.ready();
  h.rawStorage.setItem('todoStopwatch:syncConflicts:v1:'+ACCOUNT.user.id,JSON.stringify([{key:KEY,value:{old:true}}]));
  h.rawStorage.setItem(prefix(ACCOUNT_B)+LOCAL,'{"otherSecret":true}');
  const preview=await h.window.AppSync.getRecoveryPreview(recoveryDate);
  const reads=h.reads, snapshotsBefore=h.snapshotReads, localBefore=h.localEntries();
  const plan=h.window.AppSync.recoveryPlan(preview);
  assert.deepEqual(Object.fromEntries(Array.from(plan.actions,r=>[r.key,r.action])),{[KEY]:'restore','dailyNotes:v1':'restore','briefingMemo:v1':'restore','futureKey:v9':'skip-unknown','futureKey:v10':'keep-unknown'});
  const result=await h.window.AppSync.prepareRecovery(preview);
  assert.equal(result.status,'prepared');
  assert.equal(h.reads,reads+1); assert.equal(h.snapshotReads,snapshotsBefore+1);
  const archive=JSON.parse(result.archive);
  assert.equal(archive.restored,false);
  assert.equal(archive.accountId,ACCOUNT.user.id);
  assert.equal(archive.snapshotDate,recoveryDate);
  assert.deepEqual(archive.currentCloud.find(r=>r.key===KEY).value,currentPlans);
  assert.deepEqual(archive.deviceLocal.find(r=>r.key===KEY).value,currentPlans);
  assert.equal(archive.selectedBackup.length,4);
  assert.deepEqual(archive.selectedBackup.find(r=>r.key==='dailyNotes:v1').value,{'2026-12-24':'old note',__fixedMemo:'old fixed memo'});
  assert.deepEqual(archive.selectedBackup.find(r=>r.key==='briefingMemo:v1').value,{'2026-12-24':'old short memo',__fixedMemo:'old fixed short memo'});
  assert.equal(archive.deviceConflicts.length,1);
  assert.equal(archive.checks.unsent.length,0);
  assert.equal(archive.checks.deviceDifferences.length,0);
  assert.ok(!result.archive.includes('otherSecret'));
  assert.deepEqual(h.localEntries(),localBefore); assert.equal(h.writes.length,0);
});
test('changed cloud version forces another review even if its value returns to the same content',async()=>{
  const remote=new Map([[KEY,row(currentPlans)]]);
  const h=harness({snapshots:validRecoveryRows,sharedRemote:remote});
  await h.ready();
  const preview=await h.window.AppSync.getRecoveryPreview(recoveryDate);
  remote.set(KEY,{...row(currentPlans),updated_at:'2026-12-24T00:00:01Z'});
  const result=await h.window.AppSync.prepareRecovery(preview);
  assert.equal(result.status,'changed'); assert.equal(result.archive,undefined);
  assert.equal(result.preview.currentRows[0].updated_at,'2026-12-24T00:00:01Z');
  assert.equal(h.writes.length,0);
});
test('expired or modified backup requires another review rather than an old package',async()=>{
  const snapshots=validRecoveryRows.slice();
  const h=harness({snapshots,remote:[row(currentPlans)]});
  await h.ready();
  const preview=await h.window.AppSync.getRecoveryPreview(recoveryDate);
  snapshots.splice(0,snapshots.length);
  const result=await h.window.AppSync.prepareRecovery(preview);
  assert.equal(result.status,'changed'); assert.equal(result.preview.rows.length,0);
  assert.equal(result.archive,undefined); assert.equal(h.writes.length,0);
});
test('preservation package identifies pending edits and differing device data without flushing them',async()=>{
  const h=harness({snapshots:validRecoveryRows,remote:[row(currentPlans)]});
  await h.ready();
  const preview=await h.window.AppSync.getRecoveryPreview(recoveryDate);
  h.edit({'2026-12-24':[{id:'local',label:'not yet sent'}]});
  const before=h.localEntries();
  const result=await h.window.AppSync.prepareRecovery(preview);
  assert.equal(result.status,'prepared');
  assert.ok(result.unsent.includes(KEY)); assert.ok(result.deviceDifferences.includes(KEY));
  const archive=JSON.parse(result.archive);
  assert.equal(archive.pendingEdits[0].value['2026-12-24'][0].label,'not yet sent');
  assert.equal(archive.deviceLocal[0].value['2026-12-24'][0].label,'not yet sent');
  assert.deepEqual(h.localEntries(),before); assert.equal(h.writes.length,0);
});
test('plan flags malformed snapshot categories and missing related categories; never proposes deletion',async()=>{
  const h=harness({snapshots:[...validRecoveryRows,{user_id:ACCOUNT.user.id,snapshot_date:recoveryDate,key:'timetable:v1',value:[],captured_at:'2026-12-23T15:05:00Z'}],remote:[row(currentPlans),row([], 'history:v1')]});
  await h.ready();
  const preview=await h.window.AppSync.getRecoveryPreview(recoveryDate);
  const plan=h.window.AppSync.recoveryPlan(preview);
  assert.ok(plan.invalid.includes('timetable:v1')); assert.ok(plan.incomplete.includes('history:v1'));
  assert.ok(plan.actions.some(r=>r.key==='history:v1' && r.action==='keep'));
  assert.equal(h.writes.length,0);
});
test('preparation refuses an old account preview or a fresh read error',async()=>{
  const errors=[];
  const h=harness({snapshots:validRecoveryRows,remote:[row(currentPlans)],readErrors:errors});
  await h.ready();
  const preview=await h.window.AppSync.getRecoveryPreview(recoveryDate);
  errors.push(new Error('read failed'));
  assert.equal((await h.window.AppSync.prepareRecovery(preview)).status,'unavailable');
  h.auth('SIGNED_IN',ACCOUNT_B);
  assert.equal(h.window.AppSync.recoveryPlan(preview),null);
  assert.equal((await h.window.AppSync.prepareRecovery(preview)).status,'unavailable');
  assert.equal(h.writes.length,0);
});

test('V2 generation boot creates a fresh isolated profile, never seeds previous-version local data',async()=>{
  const storage=new Map([[prefix(ACCOUNT)+LOCAL,JSON.stringify(['previous version'])],[prefix(ACCOUNT_B)+LOCAL,JSON.stringify(['other user'])]]);
  const h=harness({generationProtocol:true,sharedStorage:storage,remote:[row(['cloud'])]});
  await h.ready();
  const g= generationPrefix(ACCOUNT,'0');
  assert.equal(storage.get(g+LOCAL),'["cloud"]');
  assert.equal(storage.get(g+'initialized'),'1');
  assert.equal(storage.get(prefix(ACCOUNT)+LOCAL),'["previous version"]');
  assert.equal(h.rpcWrites.length,0);
  const archive=JSON.parse(h.window.AppSync.previousGenerationArchive());
  assert.equal(archive.profiles[0].generation,'before-generation-protocol');
  assert.ok(!JSON.stringify(archive).includes('other user'));
  h.edit(['approved edit']);
  await h.runTimeout(8000);
  assert.equal(h.writes.length,0);
  assert.equal(h.rpcWrites.length,1);
  assert.equal(h.rpcWrites[0].p_generation,'0');
  assert.equal(h.rpcWrites[0].p_expected_updated_at,old);
});

test('V2 detects restore before send, never merges old notes or sends stale tasks',async()=>{
  const generationState={value:'0'},remote=new Map([[KEY,row(['original'])],['dailyNotes:v1',row({day:'before'},'dailyNotes:v1')]]);
  const h=harness({generationProtocol:true,generationState,sharedRemote:remote});
  await h.ready();
  h.edit({day:'offline note'},'dailyNotes:v1');
  h.edit(['old tasks']);
  generationState.value='1';remote.set(KEY,row(['restored']));remote.set('dailyNotes:v1',row({day:'restored'},'dailyNotes:v1'));
  await h.runTimeout(1800);
  assert.equal(h.rpcWrites.length,0);assert.equal(h.writes.length,0);
  assert.ok(h.gate.hidden===false);assert.match(h.gateStatus.textContent,/復元/);
  assert.deepEqual(remote.get('dailyNotes:v1').value,{day:'restored'});
  assert.equal(h.rawStorage.getItem(generationPrefix(ACCOUNT,'0')+'todoStopwatch:dailyNotes:v1'),'{"day":"offline note"}');
});

test('V2 server rejects a restoration that races between reading and sending',async()=>{
  const generationState={value:'0'},remote=new Map([[KEY,row(['old'])]]);
  const h=harness({generationProtocol:true,sharedRemote:remote,generationState,beforeRpcWrite:async(args,rows,state)=>{
    assert.equal(args.p_generation,'0');state.value='1';rows.set(KEY,row(['restored']));
  }});
  await h.ready();
  h.edit(['stale edit']);await h.runTimeout(8000);
  assert.equal(h.rpcWrites.length,1);
  assert.equal(h.writes.length,0);
  assert.deepEqual(remote.get(KEY).value,['restored']);
  assert.equal(h.rawStorage.getItem(generationPrefix(ACCOUNT,'0')+LOCAL),'["stale edit"]');
  assert.equal(h.gate.hidden,false);
});

test('V2 same-browser old document cannot overwrite the new generation storage even through automatic saves',async()=>{
  const generationState={value:'0'},remote=new Map([[KEY,row(['before'])]]),storage=new Map();
  const oldTab=harness({generationProtocol:true,generationState,sharedRemote:remote,sharedStorage:storage});
  await oldTab.ready();
  oldTab.edit(['old unsent']);
  generationState.value='1';remote.set(KEY,row(['restored']));
  const newTab=harness({generationProtocol:true,generationState,sharedRemote:remote,sharedStorage:storage});
  await newTab.ready();
  assert.equal(storage.get(generationPrefix(ACCOUNT,'1')+LOCAL),'["restored"]');
  oldTab.edit(['late automatic save']);
  await oldTab.runTimeout(8000);
  assert.equal(oldTab.rpcWrites.length,0);
  assert.equal(storage.get(generationPrefix(ACCOUNT,'1')+LOCAL),'["restored"]');
  assert.equal(storage.get(generationPrefix(ACCOUNT,'0')+LOCAL),'["late automatic save"]');
  const archive=JSON.parse(newTab.window.AppSync.previousGenerationArchive());
  assert.equal(archive.currentGeneration,'1');
  assert.deepEqual(archive.profiles.find(p=>p.generation==='0').records[0].value,['late automatic save']);
  await newTab.tick();
  assert.equal(newTab.rpcWrites.length,0);
});

test('V2 boot while offline uses only an initialized observed generation and does not send or fall back',async()=>{
  const g=generationPrefix(ACCOUNT,'2'),storage=new Map([[g+'observed','1'],[g+'initialized','1'],[g+LOCAL,'["cached"]']]);
  const h=harness({generationProtocol:true,generationState:{value:'2'},sharedStorage:storage,rpcReadErrors:[new Error('offline')]});
  await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),true);
  assert.equal(h.localStorage.getItem(LOCAL),'["cached"]');
  h.edit(['offline edit']);
  assert.equal(h.rpcWrites.length,0);assert.equal(h.writes.length,0);
  assert.equal(storage.get(g+LOCAL),'["offline edit"]');
});

test('V2 uninitialized observed newer generation blocks using a legacy or old-generation profile offline',async()=>{
  const oldG=generationPrefix(ACCOUNT,'0'),newG=generationPrefix(ACCOUNT,'1');
  const storage=new Map([[oldG+'observed','1'],[oldG+'initialized','1'],[oldG+LOCAL,'["old"]'],[newG+'observed','1'],[prefix(ACCOUNT)+LOCAL,'["legacy"]']]);
  const h=harness({generationProtocol:true,sharedStorage:storage,rpcReadErrors:[new Error('RPC missing or offline')]});
  await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),false);
  assert.equal(h.writes.length,0);assert.equal(h.rpcWrites.length,0);
  assert.equal(storage.get(oldG+LOCAL),'["old"]');
});

test('V2 older read response cannot regress a newer observed generation',async()=>{
  const g=generationPrefix(ACCOUNT,'3'),storage=new Map([[g+'observed','1'],[g+'initialized','1'],[g+LOCAL,'["newer"]']]);
  const h=harness({generationProtocol:true,generationState:{value:'2'},sharedStorage:storage,remote:[row(['outdated'])]});
  await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),true);
  assert.equal(h.localStorage.getItem(LOCAL),'["newer"]');
  assert.equal(storage.get(generationPrefix(ACCOUNT,'2')+LOCAL),undefined);
  assert.equal(h.rpcWrites.length,0);
});

test('V2 row version races still reject writes within the same generation',async()=>{
  const remote=new Map([[KEY,row(['before'])]]);
  const h=harness({generationProtocol:true,sharedRemote:remote,beforeRpcWrite:async(args,rows)=>rows.set(KEY,{...row(['concurrent']),updated_at:'2026-12-24T12:00:00Z'})});
  await h.ready();
  h.edit(['my edit']);await h.runTimeout(8000);
  assert.equal(h.rpcWrites.length,1);assert.equal(h.writes.length,0);
  assert.deepEqual(remote.get(KEY).value,['concurrent']);
  assert.equal(h.localStorage.getItem(LOCAL),'["my edit"]');
  assert.equal(h.gate.hidden,true);
  assert.ok(JSON.parse(h.localStorage.getItem(META))[KEY].conflictPending);
});

test('V2 previous generation archive is restricted to the authenticated account and unavailable after sign-out',async()=>{
  const own=generationPrefix(ACCOUNT,'0'),other=generationPrefix(ACCOUNT_B,'0');
  const storage=new Map([[own+LOCAL,'["mine"]'],[other+LOCAL,'["not mine"]']]);
  const h=harness({generationProtocol:true,sharedStorage:storage,generationState:{value:'1'},remote:[row(['current'])]});
  await h.ready();
  const archive=h.window.AppSync.previousGenerationArchive();
  assert.ok(archive.includes('"mine"'));assert.ok(!archive.includes('not mine'));
  h.auth('SIGNED_OUT',null);
  assert.equal(h.window.AppSync.previousGenerationArchive(),null);
});

test('V2 idle device detects generation change on background refresh, with no write required',async()=>{
  const state={value:'0'},remote=new Map([[KEY,row(['old'])]]);
  const h=harness({generationProtocol:true,generationState:state,sharedRemote:remote});
  await h.ready();
  state.value='1';remote.set(KEY,row(['restored']));
  await h.tick();
  assert.equal(h.gate.hidden,false);
  assert.equal(h.rpcWrites.length,0);assert.equal(h.writes.length,0);
  assert.equal(h.rawStorage.getItem(generationPrefix(ACCOUNT,'0')+LOCAL),'["old"]');
});

test('V2 RPC write failure retains local edit and never attempts a direct write',async()=>{
  const h=harness({generationProtocol:true,remote:[row(['cloud'])],beforeRpcWrite:async()=>{throw new Error('RPC unavailable');}});
  await h.ready();
  h.edit(['local edit']);await h.runTimeout(8000);
  assert.equal(h.rpcWrites.length,1);assert.equal(h.writes.length,0);
  assert.equal(h.localStorage.getItem(LOCAL),'["local edit"]');
  assert.ok(JSON.parse(h.localStorage.getItem(META))[KEY].editedAt);
  assert.match(h.status.textContent,/接続できません/);
});

const restoreID='10000000-0000-4000-8000-000000000001';
const restoreSetup={generationProtocol:true,restoreProtocol:true,snapshots:validRecoveryRows,remote:[row(currentPlans)]};
test('actual restore remains disabled by default and explicit confirmation is required',async()=>{
  const disabled=harness({...restoreSetup,restoreProtocol:false});
  await disabled.ready();
  assert.equal(disabled.window.AppSync.restorationEnabled(),false);
  assert.equal((await disabled.window.AppSync.executeRecovery(await disabled.window.AppSync.getRecoveryPreview(recoveryDate),true)).status,'blocked');
  const enabled=harness(restoreSetup);await enabled.ready();
  const preview=await enabled.window.AppSync.getRecoveryPreview(recoveryDate);
  assert.equal((await enabled.window.AppSync.executeRecovery(preview,false)).status,'blocked');
  assert.equal(enabled.restoreCalls.length,0);
});
test('confirmed restore sends exact compared rows and persists request identity before RPC, then gates old generation',async()=>{
  const h=harness({...restoreSetup,restoreRpc:async(name,args,rows,state,local)=>{
    assert.equal(name,'singletask_restore_v2');
    assert.equal(args.p_confirmed,true);assert.equal(args.p_generation,'0');
    assert.equal(args.p_snapshot_date,recoveryDate);assert.equal(args.p_request_id,restoreID);
    assert.deepEqual(JSON.parse(JSON.stringify(args.p_expected_current))[0].value,currentPlans);
    assert.equal(args.p_expected_snapshot.length,3);
    assert.ok([...local.keys()].some(k=>k.endsWith('restore-request:'+restoreID)));
    state.value='1';
    return {data:{status:'restored',requestId:restoreID,generation:'1'},error:null};
  }});
  await h.ready();
  const preview=await h.window.AppSync.getRecoveryPreview(recoveryDate);
  const result=await h.window.AppSync.executeRecovery(preview,true);
  assert.equal(result.status,'restored');assert.equal(h.restoreCalls.length,1);
  assert.equal(h.gate.hidden,false);
  assert.equal(h.rawStorage.getItem(generationPrefix(ACCOUNT,'0')+LOCAL),JSON.stringify(currentPlans));
  assert.ok(!Object.keys(h.localEntries()).some(k=>k.includes(':restore-request:')));
  assert.equal(h.writes.length,0);assert.equal(h.rpcWrites.length,0);
});
test('changed comparison and unsent local changes prevent sending restoration request',async()=>{
  const remote=new Map([[KEY,row(currentPlans)]]);
  const h=harness({...restoreSetup,sharedRemote:remote});
  await h.ready();
  const preview=await h.window.AppSync.getRecoveryPreview(recoveryDate);
  remote.set(KEY,row({changed:true}));
  assert.equal((await h.window.AppSync.executeRecovery(preview,true)).status,'changed');
  remote.set(KEY,row(currentPlans));
  h.edit({unsent:true});
  assert.equal((await h.window.AppSync.executeRecovery(preview,true)).status,'blocked');
  assert.equal(h.restoreCalls.length,0);
});
test('active current timer blocks restoration, including from a historical non-timer backup',async()=>{
  const timer={day:'2026-12-24',items:[{running:true}],sidework:{},interrupt:{},chore:{}};
  // Include timer snapshot so the related group is complete.
  const snapshots=[...validRecoveryRows,{user_id:ACCOUNT.user.id,snapshot_date:recoveryDate,key:'v6',value:{...timer,items:[{running:false}]},captured_at:'2026-12-23T15:05:00Z'}];
  const h=harness({...restoreSetup,snapshots,remote:[row(currentPlans),row(timer,'v6')]});
  await h.ready();
  const result=await h.window.AppSync.executeRecovery(await h.window.AppSync.getRecoveryPreview(recoveryDate),true);
  assert.equal(result.status,'active-timer');assert.equal(h.restoreCalls.length,0);
});
test('lost restore response leaves marker, pauses sends and permits explicit cancellation but never retries original mutation',async()=>{
  const h=harness({...restoreSetup,restoreRpc:async(name,args)=>{
    if(name==='singletask_restore_v2') throw new Error('connection lost');
    assert.equal(name,'singletask_resolve_restore_v2');
    return {data:{status:'cancelled',requestId:args.p_request_id},error:null};
  }});
  await h.ready();
  const preview=await h.window.AppSync.getRecoveryPreview(recoveryDate);
  assert.equal((await h.window.AppSync.executeRecovery(preview,true)).status,'unknown');
  assert.equal(h.window.AppSync.pendingRestoreRequests().length,1);
  assert.equal((await h.window.AppSync.executeRecovery(preview,true)).status,'blocked');
  h.edit({localAfter:true});
  assert.equal(h.rpcWrites.length,0);
  assert.equal((await h.window.AppSync.resolveRecovery(restoreID)).status,'cancelled');
  assert.equal(h.window.AppSync.pendingRestoreRequests().length,0);
  assert.deepEqual(h.restoreCalls.map(call=>call.name),['singletask_restore_v2','singletask_resolve_restore_v2']);
  await h.runTimeout(8000);
  assert.equal(h.rpcWrites.length,1);
});
test('lost completed response survives reload and status check does not repeat restore',async()=>{
  const state={value:'0'},storage=new Map(),remote=new Map([[KEY,row(currentPlans)]]);
  const h=harness({...restoreSetup,generationState:state,sharedStorage:storage,sharedRemote:remote,restoreRpc:async()=>{
    state.value='1';remote.set(KEY,row({restored:true}));throw new Error('response lost after commit');
  }});
  await h.ready();
  assert.equal((await h.window.AppSync.executeRecovery(await h.window.AppSync.getRecoveryPreview(recoveryDate),true)).status,'unknown');
  const h2=harness({...restoreSetup,generationState:state,sharedStorage:storage,sharedRemote:remote,restoreRpc:async(name,args)=>{
    assert.equal(name,'singletask_resolve_restore_v2');
    return {data:{status:'restored',requestId:args.p_request_id,generation:'1'},error:null};
  }});
  await h2.ready();
  assert.equal(h2.window.AppSync.pendingRestoreRequests().length,1);
  assert.equal((await h2.window.AppSync.resolveRecovery(restoreID)).status,'restored');
  assert.equal(h2.window.AppSync.pendingRestoreRequests().length,0);
  assert.deepEqual(JSON.parse(h2.localStorage.getItem(LOCAL)),{restored:true});
  assert.equal(h2.restoreCalls.length,1);
});
test('failure to save restore request marker prevents any server mutation',async()=>{
  const h=harness({...restoreSetup,failRestoreMarker:true});await h.ready();
  const result=await h.window.AppSync.executeRecovery(await h.window.AppSync.getRecoveryPreview(recoveryDate),true);
  assert.equal(result.status,'blocked');assert.equal(h.restoreCalls.length,0);
});
test('server recheck rejects comparison racing after client preparation and clears terminal marker',async()=>{
  const h=harness({...restoreSetup,restoreRpc:async(name,args)=>({data:{status:'changed',requestId:args.p_request_id},error:null})});
  await h.ready();
  const result=await h.window.AppSync.executeRecovery(await h.window.AppSync.getRecoveryPreview(recoveryDate),true);
  assert.equal(result.status,'changed');assert.equal(h.window.AppSync.pendingRestoreRequests().length,0);
  assert.equal(h.gate.hidden,true);
});
test('restore archive refuses account mismatch and cannot be retrieved after sign-out',async()=>{
  const h=harness({...restoreSetup,restoreRpc:async(name,args)=>({data:{accountId:'other-account',requestId:args.p_request_id,beforeRows:[]},error:null})});
  await h.ready();
  assert.equal(await h.window.AppSync.restoreBackupArchive(restoreID),null);
  h.auth('SIGNED_OUT',null);
  assert.equal(await h.window.AppSync.restoreBackupArchive(restoreID),null);
  assert.equal(h.restoreCalls.length,1);
});

test('configured CDN failure on a fresh browser is visible; guest editing stays local and retry reloads',async()=>{
  const h=harness({session:null,libraryMissing:true,initialized:false});
  await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),true);
  assert.equal(h.window.AppSync.isSignedIn(),false);
  assert.equal(h.badge.dataset.syncState,'error');
  assert.equal(h.status.hidden,false);
  assert.match(h.status.textContent,/ログイン機能を読み込めません/);
  assert.equal(h.retry.hidden,false);
  assert.equal(h.retry.textContent,'再読み込み');
  h.edit(['fixture guest only']);
  assert.equal(h.rawStorage.getItem(prefix(null)+LOCAL),'["fixture guest only"]');
  assert.equal(h.writes.length,0);
  h.listeners.get('retry:click')();
  assert.equal(h.reloads,1);
});

test('CDN failure never opens guest or touches a previously signed-in, cached, or returning OAuth account',async()=>{
  const accountKey=prefix(ACCOUNT)+LOCAL;
  for(const state of [
    {local:{'todoStopwatch:authPresence:v1':'signed-in'}},
    {local:{[accountKey]:'["account-only"]'}},
    {local:{'todoStopwatch:authPresence:v1':'guest','sb-nfwjtyfiljkbchwdybep-auth-token':'fixture-never-read'}},
    {local:{'todoStopwatch:authPresence:v1':'guest'},authCallbackHash:'#access_token=fictional'},
  ]){
    const h=harness({...state,session:null,libraryMissing:true,initialized:false,rawLocal:true});
    const before=h.localEntries();
    await h.ready();
    assert.equal(h.window.AppDataStorage.openView(),false);
    assert.equal(h.gate.hidden,false);
    assert.match(h.gateStatus.textContent,/ログイン機能を読み込めません/);
    assert.equal(h.writes.length,0);
    assert.deepEqual(h.localEntries(),before);
  }
});

test('confirmed signed-out browser can open only its guest profile during CDN failure',async()=>{
  const local={'todoStopwatch:authPresence:v1':'guest',[prefix(ACCOUNT)+LOCAL]:'["account-only"]',[prefix(null)+LOCAL]:'["guest-only"]'};
  const h=harness({local,session:null,rawLocal:true,initialized:false,libraryMissing:true});await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),true);
  assert.deepEqual(JSON.parse(h.localStorage.getItem(LOCAL)),['guest-only']);
  assert.equal(h.rawStorage.getItem(prefix(ACCOUNT)+LOCAL),'["account-only"]');
  assert.equal(h.badge.dataset.syncState,'error');
});

test('OAuth start errors are shown, duplicate requests are suppressed and retry preserves the path without query or fragment',async()=>{
  const pause=deferred();
  const h=harness({session:null,initialized:false,signInErrors:[new Error('fictional OAuth unavailable')],signInPause:pause});
  await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),true);
  const first=h.window.AppSync.signIn();
  const duplicate=h.window.AppSync.signIn();
  assert.equal(h.signButton.disabled,true);
  assert.equal(h.oauthCalls.length,1);
  pause.resolve();
  await Promise.all([first,duplicate]);
  assert.equal(h.signButton.disabled,false);
  assert.equal(h.badge.dataset.syncState,'error');
  assert.match(h.status.textContent,/Googleログインを開始できません/);
  assert.equal(h.writes.length,0);
  await h.window.AppSync.signIn();
  assert.equal(h.oauthCalls.length,2);
  assert.deepEqual(h.oauthCalls[1],{provider:'google',options:{redirectTo:'https://fixture.invalid/accent-mirror/todo-stopwatch/'}});
  assert.equal(h.status.textContent.includes('開始できません'),false);
});

test('draft usage is off even with old device tracking keys or previous consent', async () => {
  const consentKey = 'todoStopwatch:usageConsent:v1:test-account';
  const h = harness({local:{[consentKey]:'1','todoStopwatch:deviceId:v1':'fictional'}});
  await h.ready();
  assert.equal(h.window.AppDataStorage.openView(),true);
  h.window.AppSync.recordEdit();
  h.window.AppSync.setUsageConsent(true);
  assert.equal(await h.window.AppSync.getUsageSummary(),null);
  await h.drain();
  assert.deepEqual(h.usageCalls,[]);
  assert.deepEqual(h.legacyCalls,[]);
});

test('enabled proposal still never records guests or unconsenting users', async () => {
  const guest = harness({session:null,usageProtocol:true});
  await guest.ready();
  assert.equal(guest.window.AppDataStorage.openView(),true);
  guest.window.AppSync.setUsageConsent(true);
  guest.window.AppSync.recordEdit();
  assert.equal(await guest.window.AppSync.getUsageSummary(),null);
  assert.deepEqual(guest.usageCalls,[]);
  const user = harness({usageProtocol:true});
  await user.ready();
  user.window.AppDataStorage.openView();
  user.window.AppSync.recordEdit();
  await user.drain();
  assert.deepEqual(user.usageCalls,[]);
  assert.equal(user.window.AppSync.hasUsageConsent(),false);
});

test('usage sends only consented daily visit/edit booleans, stops on opt out and account switch', async () => {
  const h = harness({usageProtocol:true});
  await h.ready();
  h.window.AppDataStorage.openView();
  h.window.AppSync.setUsageConsent(true);
  await h.drain();
  for(let i=0;i<5;i++) h.window.AppSync.recordEdit();
  await h.drain();
  assert.deepEqual(h.usageCalls,[
    {name:'singletask_usage_record_v1',args:{p_edited:false}},
    {name:'singletask_usage_record_v1',args:{p_edited:true}}
  ]);
  h.advance(86400000);
  await h.tick();
  assert.equal(h.usageCalls.length,3);
  h.window.AppSync.setUsageConsent(false);
  h.window.AppSync.recordEdit();
  await h.drain();
  assert.equal(h.usageCalls.length,3);
  h.window.AppSync.setUsageConsent(true);
  h.auth('SIGNED_IN',ACCOUNT_B);
  h.window.AppSync.recordEdit();
  await h.drain();
  assert.equal(h.usageCalls.length,3);
  assert.equal(await h.window.AppSync.getUsageSummary(),null);
});

test('aggregate accepts four valid counts only and discards an old account response', async () => {
  const good = {today:2,last7:3,last30:4,editedToday:1};
  let answer = good;
  const h = harness({usageProtocol:true,usageRpc:async()=>({data:answer,error:null})});
  await h.ready();
  h.window.AppDataStorage.openView();
  assert.deepEqual(JSON.parse(JSON.stringify(await h.window.AppSync.getUsageSummary())),good);
  answer = {...good,device_id:'fictional'};
  assert.equal(await h.window.AppSync.getUsageSummary(),null);
  answer = {...good,editedToday:3};
  assert.equal(await h.window.AppSync.getUsageSummary(),null);
  const pause = deferred();
  const other = harness({usageProtocol:true,usageRpc:()=>pause.promise});
  await other.ready();
  other.window.AppDataStorage.openView();
  const request = other.window.AppSync.getUsageSummary();
  other.auth('SIGNED_IN',ACCOUNT_B);
  pause.resolve({data:good,error:null});
  assert.equal(await request,null);
});

const NOTE='dailyNotes:v1', SHORT_NOTE='briefingMemo:v1', NOTE_DAY='2026-12-25', NEXT_NOTE_DAY='2026-12-26';
const noteLocal=(h,key=NOTE)=>JSON.parse(h.localStorage.getItem('todoStopwatch:'+key)||'{}');
const noteValue=text=>({[NOTE_DAY]:text});
const cloudNote=(db,key=NOTE)=>db.has(key)?JSON.parse(JSON.stringify(db.get(key).value)):undefined;
const noteEdit=(h,value,key=NOTE)=>h.edit(value,key);
function memoFixture(text, key=NOTE) {
  return new Map([[key,row(noteValue(text),key)]]);
}

test('ordinary memo corrections and deletions propagate; stale devices never concatenate old text',async()=>{
  for (const key of [NOTE,SHORT_NOTE]) {
    const db=memoFixture('【架空名】\n・元の文章',key);
    const a=harness({sharedRemote:db}),b=harness({sharedRemote:db});
    await Promise.all([a.ready(),b.ready()]);
    noteEdit(a,noteValue('【架空名】\n・訂正済み'),key);
    await a.runTimeout(1800);
    assert.deepEqual(cloudNote(db,key),noteValue('【架空名】\n・訂正済み'));
    const reopened=harness({sharedRemote:db,local:b.localEntries()});
    await reopened.ready();
    assert.deepEqual(noteLocal(reopened,key),cloudNote(db,key));
    assert.equal(reopened.writes.length,0);
    noteEdit(reopened,{},key);
    await reopened.runTimeout(1800);
    assert.deepEqual(cloudNote(db,key),{});
    const stale=harness({sharedRemote:db,local:a.localEntries()});
    await stale.ready();
    assert.deepEqual(noteLocal(stale,key),{});
    assert.equal(stale.writes.length,0);
  }
});

test('two independent same-day edits and a third date change merge, with no duplicated base',async()=>{
  const base='朝：確認\n昼：準備\n夜：終了';
  const db=memoFixture(base),a=harness({sharedRemote:db}),b=harness({sharedRemote:db});
  await Promise.all([a.ready(),b.ready()]);
  noteEdit(a,noteValue('朝：確認済み\n昼：準備\n夜：終了'));
  noteEdit(b,{[NOTE_DAY]:'朝：確認\n昼：準備\n夜：片付け', [NEXT_NOTE_DAY]:'翌日'});
  await a.runTimeout(1800);await b.runTimeout(1800);
  assert.deepEqual(cloudNote(db),{[NOTE_DAY]:'朝：確認済み\n昼：準備\n夜：片付け',[NEXT_NOTE_DAY]:'翌日'});
  assert.equal(b.window.AppSync.conflictArchive(),null);
  assert.equal(b.reloads,0);
});

test('fixed long and short memos and dated entries merge independently, including edits and deletion from older clients',async()=>{
  for (const key of [NOTE,SHORT_NOTE]) {
    const base={[NOTE_DAY]:'今日の記録',__fixedMemo:'共通：準備'};
    const db=new Map([[key,row(base,key)]]);
    const a=harness({sharedRemote:db}),b=harness({sharedRemote:db});
    await Promise.all([a.ready(),b.ready()]);
    noteEdit(a,{...base,__fixedMemo:'共通：準備済み'},key);
    noteEdit(b,{...base,[NOTE_DAY]:'今日の記録・更新',[NEXT_NOTE_DAY]:'翌日'},key);
    await a.runTimeout(1800); await b.runTimeout(1800);
    const merged={[NOTE_DAY]:'今日の記録・更新',[NEXT_NOTE_DAY]:'翌日',__fixedMemo:'共通：準備済み'};
    assert.deepEqual(cloudNote(db,key),merged);
    const reopened=harness({sharedRemote:db,local:a.localEntries()});await reopened.ready();
    assert.deepEqual(noteLocal(reopened,key),merged);
    const {__fixedMemo,...datedOnly}=merged;
    noteEdit(reopened,datedOnly,key);await reopened.runTimeout(1800);
    // A previously open client that edits only a date must not revive fixed text.
    noteEdit(b,{...merged,[NEXT_NOTE_DAY]:'翌日・更新'},key);await b.runTimeout(1800);
    assert.deepEqual(cloudNote(db,key),{...datedOnly,[NEXT_NOTE_DAY]:'翌日・更新'});
    assert.equal(b.window.AppSync.conflictArchive(),null);
  }
});

test('simultaneous inserts at the same position retain both once, including emoji',async()=>{
  const db=memoFixture('見出し\n'),a=harness({sharedRemote:db}),b=harness({sharedRemote:db});
  await Promise.all([a.ready(),b.ready()]);
  noteEdit(a,noteValue('見出し\n甲😀\n'));
  noteEdit(b,noteValue('見出し\n乙🍀\n'));
  await a.runTimeout(1800);await b.runTimeout(1800);
  assert.deepEqual(cloudNote(db),noteValue('見出し\n甲😀\n乙🍀\n'));
  const reopen=harness({sharedRemote:db,local:a.localEntries()});await reopen.ready();
  assert.deepEqual(noteLocal(reopen),cloudNote(db));
  assert.equal(reopen.writes.length,0);
});

test('overlapping replacements preserve losing original in recovery and apply disjoint changes', async()=>{
  const db=memoFixture('ABC\nold\nXYZ'),a=harness({sharedRemote:db}),b=harness({sharedRemote:db});
  await Promise.all([a.ready(),b.ready()]);
  noteEdit(a,noteValue('ABC\nred\nXYZ')); noteEdit(b,noteValue('ABC\nblue\nXYZ!'));
  await a.runTimeout(1800);await b.runTimeout(1800);
  assert.deepEqual(cloudNote(db),noteValue('ABC\nred\nXYZ!'));
  const backup=JSON.parse(b.window.AppSync.conflictArchive());
  assert.deepEqual(backup.records[0].value,noteValue('ABC\nblue\nXYZ!'));
  assert.match(b.status.textContent,/退避/);
});

test('concurrent clear and edit keep cloud winner and archive the local alternative',async()=>{
  const db=memoFixture('元のメモ'),a=harness({sharedRemote:db}),b=harness({sharedRemote:db});
  await Promise.all([a.ready(),b.ready()]);
  noteEdit(a,{}); noteEdit(b,noteValue('元のメモに追記'));
  await a.runTimeout(1800); await b.runTimeout(1800);
  assert.deepEqual(cloudNote(db),{});
  assert.deepEqual(JSON.parse(b.window.AppSync.conflictArchive()).records[0].value,noteValue('元のメモに追記'));
});

test('a pre-upgrade dirty memo with unknown ancestor is archived, never appended to cloud',async()=>{
  const db=memoFixture('クラウドで訂正済み');
  const h=harness({sharedRemote:db,local:{
    ['todoStopwatch:'+NOTE]:JSON.stringify(noteValue('端末の未送信')),
    [META]:JSON.stringify({[NOTE]:{editedAt:1798000000000,syncedAt:1797999999999}})
  }});
  await h.ready();
  assert.deepEqual(noteLocal(h),cloudNote(db));
  assert.deepEqual(JSON.parse(h.window.AppSync.conflictArchive()).records[0].value,noteValue('端末の未送信'));
  assert.equal(h.writes.length,0);
});

test('user can remove legacy duplicate text without it coming back after another device reopens',async()=>{
  const duplicate='架空の内容\n\n----- 他端末の内容 -----\n\n架空の内容（旧）';
  const db=memoFixture(duplicate),a=harness({sharedRemote:db}),b=harness({sharedRemote:db});
  await Promise.all([a.ready(),b.ready()]);
  noteEdit(a,noteValue('架空の内容'));await a.runTimeout(1800);
  const reopened=harness({sharedRemote:db,local:b.localEntries()});await reopened.ready();
  assert.deepEqual(noteLocal(reopened),noteValue('架空の内容'));
  assert.equal(reopened.writes.length,0);
});

test('memo merge retries conditional write races using the original base after reload',async()=>{
  const db=memoFixture('ABC\nXYZ'),a=harness({sharedRemote:db,beforeWrite:(_p,rows)=>{
    rows.set(NOTE,{key:NOTE,value:noteValue('ABC!\nXYZ'),updated_at:'2020-01-02T00:00:00Z'});
  }});
  await a.ready();noteEdit(a,noteValue('ABC\nXYZ?'));await a.runTimeout(1800);
  assert.deepEqual(noteLocal(a),noteValue('ABC\nXYZ?'));
  const reopened=harness({sharedRemote:db,local:a.localEntries()});await reopened.ready();
  assert.deepEqual(cloudNote(db),noteValue('ABC!\nXYZ?'));
  assert.deepEqual(noteLocal(reopened),cloudNote(db));
});

test('memo edit arriving during a successful merged write does not erase unseen remote text',async()=>{
  const db=memoFixture('ABC\nXYZ'),hold=deferred();let entered=false;
  const a=harness({sharedRemote:db,beforeWrite:async()=>{if(!entered){entered=true;await hold.promise;}}});
  await a.ready();db.set(NOTE,{key:NOTE,value:noteValue('ABC!\nXYZ'),updated_at:'2020-01-02T00:00:00Z'});
  noteEdit(a,noteValue('ABC\nXYZ?'));const first=a.runTimeout(1800);await a.drain();assert.ok(entered);
  noteEdit(a,noteValue('ABC\nXYZ??'));hold.resolve();await first;
  await a.runTimeout(1800);
  assert.deepEqual(cloudNote(db),noteValue('ABC!\nXYZ??'));
  assert.deepEqual(noteLocal(a),cloudNote(db));
});

test('live memo polling skips active IME conversion, applies remote only after composition, and never reloads',async()=>{
  const db=memoFixture('元のメモ'),a=harness({sharedRemote:db});
  await a.ready();assert.equal(a.window.AppDataStorage.openView(),true);
  let composing=true, applied=[];
  a.window.AppSync.registerMemoView({visible:()=>true,composing:key=>key===NOTE&&composing,
    apply:(key,value,patches)=>applied.push({key,value:JSON.parse(JSON.stringify(value)),patches:patches('😀abc','😀aXbc')})});
  db.set(NOTE,{key:NOTE,value:noteValue('新しいメモ'),updated_at:'2020-01-02T00:00:00Z'});
  await a.tick(5000);
  assert.equal(applied.length,0);assert.deepEqual(noteLocal(a),noteValue('元のメモ'));
  composing=false;await a.tick(5000);
  assert.deepEqual(noteLocal(a),noteValue('新しいメモ'));
  assert.equal(applied.length,1);assert.equal(applied[0].patches[0].start,3);
  assert.equal(a.reloads,0);assert.equal(a.writes.length,0);
});

test('failed memo conflict archive never discards an unsent conflicting edit',async()=>{
  const db=memoFixture('ABC'),a=harness({sharedRemote:db,failConflictSave:true});
  await a.ready();noteEdit(a,noteValue('111'));
  db.set(NOTE,{key:NOTE,value:noteValue('222'),updated_at:'2020-01-02T00:00:00Z'});
  await a.runTimeout(1800);
  assert.deepEqual(cloudNote(db),noteValue('222'));
  assert.deepEqual(noteLocal(a),noteValue('111'));
  assert.equal(a.writes.length,0);
});

test('disjoint changes on the same line merge and an overlapping incremental insertion is not doubled',async()=>{
  const db=memoFixture('ABC時間XYZ'),a=harness({sharedRemote:db}),b=harness({sharedRemote:db});
  await Promise.all([a.ready(),b.ready()]);
  noteEdit(a,noteValue('ABC!時間XYZ'));noteEdit(b,noteValue('ABC時間XYZ?'));
  await a.runTimeout(1800);await b.runTimeout(1800);
  assert.deepEqual(cloudNote(db),noteValue('ABC!時間XYZ?'));
  const c=harness({sharedRemote:db}),d=harness({sharedRemote:db});
  await Promise.all([c.ready(),d.ready()]);
  noteEdit(c,noteValue('ABC!時間XYZ?追加'));noteEdit(d,noteValue('ABC!時間XYZ?追加の文章'));
  await c.runTimeout(1800);await d.runTimeout(1800);
  assert.deepEqual(cloudNote(db),noteValue('ABC!時間XYZ?追加の文章'));
});

// Exercise the actual startup migration with the real sync engine: an
// empty legacy row is still a real cloud row, not a deleted local key.
function runPriorityMigration(h, items=[]) {
  const script=fs.readFileSync(path.join(__dirname,'..','todo-stopwatch','script.js'),'utf8');
  const start=script.indexOf('  function migratePriorityTasksToItems() {');
  const end=script.indexOf('  // 学校の時限表示',start);
  assert(start>=0&&end>start);
  const context={
    dataStorage:h.localStorage, window:h.window,
    PRIORITY_TASKS_KEY:'todoStopwatch:priorityTasks:v1',
    freshItem:label=>({label,priority:false}),
    ensureItemsArrayForDate:()=>items,
    saveState(){},saveDrafts(){},
  };
  vm.runInNewContext(script.slice(start,end)+'\nmigratePriorityTasksToItems();',context);
}

test('an already empty legacy priority row does not trigger idle reloads',async()=>{
  const key='priorityTasks:v1',local='todoStopwatch:'+key;
  const h=harness({remote:[row({},key)]});
  await h.ready();
  runPriorityMigration(h);
  // Advance three background polling cycles. Run the second-read timer
  // if an unexpected difference is detected, so the old bug reproduces.
  for(let i=0;i<3;i++){
    await h.tick();
    if([...h.timers.values()].some(t=>t.delay===1500))await h.runTimeout(1500);
  }
  assert.equal(h.reloads,0);
  assert.equal(h.localStorage.getItem(local),'{}');
  assert.equal(h.writes.length,0);
});

test('legacy priority migration keeps its empty marker and never imports tasks twice',async()=>{
  const key='priorityTasks:v1',local='todoStopwatch:'+key;
  const items=[];
  const h=harness({remote:[row({'2026-12-25':[{label:'架空の優先タスク'}]},key)]});
  await h.ready();
  runPriorityMigration(h,items);
  runPriorityMigration(h,items);
  assert.deepEqual(items,[{label:'架空の優先タスク',priority:false}]);
  assert.equal(h.localStorage.getItem(local),'{}');
  await h.runTimeout(8000);
  assert.equal(h.writes.length,1);
  assert.deepEqual(h.writes[0].value,{});
  await h.tick();
  if([...h.timers.values()].some(t=>t.delay===1500))await h.runTimeout(1500);
  assert.equal(h.reloads,0);
});

test('work hours use an isolated synchronized profile key', async () => {
  const key='workHours:v1', local='todoStopwatch:'+key;
  const value={enabled:true,startMin:510,endMin:1080};
  const h=harness({remote:[row(value,key)]});
  await h.ready();
  assert.deepEqual(JSON.parse(h.localStorage.getItem(local)),value);
  assert.equal(h.writes.length,0);
  const next={enabled:true,startMin:480,endMin:1200};
  h.edit(next,key);
  await h.runTimeout(8000);
  assert.equal(h.writes.length,1);
  assert.equal(h.writes[0].key,key);
  assert.deepEqual(h.writes[0].value,next);
  assert.deepEqual(JSON.parse(h.localStorage.getItem(local)),next);
});

test('day marks sync as their own profile key without changing plans or work hours', async () => {
  const key='dayMarks:v1', local='todoStopwatch:'+key;
  const value={'2027-01-01':'holiday'};
  const plans={'2027-01-01':[{label:'test plan'}]};
  const h=harness({remote:[row(value,key),row(plans)]});
  await h.ready();
  assert.deepEqual(JSON.parse(h.localStorage.getItem(local)),value);
  assert.equal(h.writes.length,0);
  const next={'2027-01-01':'paidLeave','2027-01-02':'holiday'};
  h.edit(next,key);
  await h.runTimeout(8000);
  assert.equal(h.writes.length,1);
  assert.equal(h.writes[0].key,key);
  assert.deepEqual(h.writes[0].value,next);
  assert.deepEqual(JSON.parse(h.localStorage.getItem(LOCAL)),plans);
});
