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

function harness({ local = {}, remote = [], session = ACCOUNT, readErrors = [], writeErrors = [], firstRead = null, sessionError = null, snapshots = [], snapshotPageSize = 1000, snapshotFailPage = 0 } = {}) {
  let now = 1798000000000;
  let idCounter = 1;
  let authHandler;
  let reloads = 0;
  let reads = 0;
  let snapshotReads = 0;
  const writes = [];
  const remoteRows = new Map(remote.map(r => [r.key, r]));
  const localRows = new Map(Object.entries(local));
  const timers = new Map();
  const intervals = new Map();
  const listeners = new Map();
  const status = { hidden: true, textContent: '' };
  const localStorage = {
    getItem: key => localRows.has(key) ? localRows.get(key) : null,
    setItem: (key,value) => localRows.set(key, String(value)),
    removeItem: key => localRows.delete(key),
  };
  const document = {
    activeElement: null,
    visibilityState: 'visible',
    getElementById: id => id === 'syncStatus' ? status : null,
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
        let userId, before, limit=1000;
        const query = {
          select() { return query; },
          eq(key, value) { assert.equal(key, 'user_id'); userId=value; return query; },
          order(key, options) { assert.equal(key,'snapshot_date'); assert.equal(options.ascending,false); return query; },
          limit(value) { limit=value; return query; },
          lt(key, value) { assert.equal(key,'snapshot_date'); before=value; return query; },
          then(resolve, reject) {
            snapshotReads++;
            const result = snapshotReads === snapshotFailPage
              ? { data:null, error:new Error('offline during backup history read') }
              : { data:snapshots.filter(r=>r.user_id===userId && (!before || r.snapshot_date<before))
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
      return {
        select: () => ({
          eq: async () => {
            reads++;
            if (firstRead && reads === 1) return firstRead.promise;
            const error = readErrors.shift();
            return error ? { data: null, error } : { data: [...remoteRows.values()], error: null };
          },
        }),
        upsert: async payload => {
          writes.push(JSON.parse(JSON.stringify(payload)));
          const error = writeErrors.shift();
          if (!error) remoteRows.set(payload.key, { key: payload.key, value: payload.value, updated_at: payload.updated_at });
          return { error: error || null };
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
    status, localStorage, document, window, writes, timers, intervals,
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
