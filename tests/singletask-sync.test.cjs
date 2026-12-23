const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const appPath = process.env.SYNC_FILE || path.join(__dirname, '..', 'todo-stopwatch', 'sync.js');
const source = fs.readFileSync(appPath, 'utf8');
const ACCOUNT = { user: { id: 'test-account', email: 'test@example.invalid' } };
const KEY = 'plans:v1';
const LOCAL = 'todoStopwatch:' + KEY;
const META = 'todoStopwatch:syncMeta:v1';
const old = '2020-01-01T00:00:00.000Z';
const row = (value, key = KEY) => ({ key, value, updated_at: old });
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { resolve, promise };
};

function harness({ local = {}, remote = [], sharedRemote = null, session = ACCOUNT, readErrors = [], writeErrors = [], firstRead = null, sessionError = null, snapshots = [], snapshotPageSize = 1000, snapshotFailPage = 0, beforeWrite = null, failConflictSave = false } = {}) {
  let now = 1798000000000;
  let idCounter = 1;
  let authHandler;
  let reloads = 0;
  let reads = 0;
  let snapshotReads = 0;
  const writes = [];
  const remoteRows = sharedRemote || new Map(remote.map(r => [r.key, r]));
  const localRows = new Map(Object.entries(local));
  const timers = new Map();
  const intervals = new Map();
  const listeners = new Map();
  const status = { hidden: true, textContent: '' };
  const badge = { hidden: true, dataset: {}, setAttribute() {} };
  const retry = { hidden: true, disabled: false, addEventListener(event, fn) { listeners.set('retry:'+event, fn); } };
  const signButton = { hidden: true, disabled: false, textContent: '' };
  const localStorage = {
    getItem: key => localRows.has(key) ? localRows.get(key) : null,
    setItem: (key,value) => {
      if (failConflictSave && key.startsWith('todoStopwatch:syncConflicts:')) throw new Error('quota exceeded');
      localRows.set(key, String(value));
    },
    removeItem: key => localRows.delete(key),
  };
  const document = {
    activeElement: null,
    visibilityState: 'visible',
    getElementById: id => ({ syncStatus:status, settingsSyncBadge:badge, syncRetryBtn:retry, syncBtn:signButton })[id] || null,
    addEventListener: (event, fn) => listeners.set(event, fn),
  };
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const client = {
    auth: {
      getSession: async () => sessionError
        ? { data: { session: null }, error: sessionError }
        : { data: { session }, error: null },
      onAuthStateChange: fn => { authHandler = fn; return { data: { subscription: {} } }; },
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
        select: () => ({
          eq: async () => {
            reads++;
            if (firstRead && reads === 1) return firstRead.promise;
            const error = readErrors.shift();
            return error ? { data: null, error } : { data: [...remoteRows.values()], error: null };
          },
        }),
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
    supabase: { createClient: () => client },
    crypto: { randomUUID: () => 'mock-device' },
    addEventListener: (event, fn) => listeners.set(event, fn),
  };
  const context = vm.createContext({
    window, document, localStorage, Date: FakeDate,
    location: { reload: () => { reloads++; } },
    console: { log() {}, warn() {}, error() {} },
    setTimeout: (fn,delay) => { const id=idCounter++; timers.set(id,{fn,delay}); return id; },
    clearTimeout: id => timers.delete(id),
    setInterval: (fn,delay) => { const id=idCounter++; intervals.set(id,{fn,delay}); return id; },
    clearInterval: id => intervals.delete(id),
  });
  vm.runInContext(source, context, { filename: appPath });
  const drain = async () => { for (let i=0;i<20;i++) await Promise.resolve(); };
  return {
    status, badge, retry, signButton, listeners, localStorage, document, window, writes, timers, intervals,
    get reads(){ return reads; }, get reloads(){ return reloads; },
    get snapshotReads(){ return snapshotReads; },
    ready: () => window.AppSyncReady,
    edit(value, key=KEY) {
      now++;
      localStorage.setItem('todoStopwatch:'+key, JSON.stringify(value));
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

test('auth callback returns synchronously and schedules the database read out of the callback', async () => {
  const h=harness({session:null});
  await h.ready();
  assert.equal(h.reads,0);
  assert.match(h.status.textContent,/未ログイン/);
  const result=h.auth('SIGNED_IN',ACCOUNT);
  assert.equal(result,undefined);
  assert.equal(h.reads,0);
  await h.runTimeout(0);
  assert.equal(h.reads,1);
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
