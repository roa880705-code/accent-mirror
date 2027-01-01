// やることウォッチ: optional Google-account sync across devices, via Supabase.
//
// With SUPABASE_URL / SUPABASE_ANON_KEY deliberately blank the app is
// local-storage only. A configured app whose auth library fails to load
// must instead show the connection problem and preserve account boundaries. See
// supabase/schema.sql and the setup notes in the project README for what
// to fill in and how.
(() => {
  const SUPABASE_URL = "https://nfwjtyfiljkbchwdybep.supabase.co";
  const SUPABASE_ANON_KEY =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5md2p0eWZpbGprYmNod2R5YmVwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODg2MDMxODgsImV4cCI6MjEwNDE3OTE4OH0.c6FQylm8D7BqrD4Nu_xqFzcpgT4RUOXOXl4ZjAM9Ng0";

  // Maps the sync table's "key" column to the localStorage key script.js
  // already reads/writes, so no other file needs to know both names.
  // Development-only until the database RPCs and cutover are verified
  // with disposable data. Never silently fall back to direct table writes.
  const SYNC_GENERATION_PROTOCOL = false;
  const RESTORE_EXECUTION_ENABLED = false;
  // Enable only after separate privacy, database and retention review.
  const USAGE_STATS_ENABLED = false;
  let restoreInFlight = false;
  const LOCAL_KEY_MAP = {
    "v6": "todoStopwatch:v6",
    "history:v1": "todoStopwatch:history:v1",
    "drafts:v1": "todoStopwatch:drafts:v1",
    "plans:v1": "todoStopwatch:plans:v1",
    "someday:v1": "todoStopwatch:someday:v1",
    "dayTitles:v1": "todoStopwatch:dayTitles:v1",
    "dayMarks:v1": "todoStopwatch:dayMarks:v1",
    "briefingMemo:v1": "todoStopwatch:briefingMemo:v1",
    "dailyNotes:v1": "todoStopwatch:dailyNotes:v1",
    "priorityTasks:v1": "todoStopwatch:priorityTasks:v1",
    "timetable:v1": "todoStopwatch:timetable:v1",
    "periodSettings:v1": "todoStopwatch:periodSettings:v1",
    "calendarHourRange:v1": "todoStopwatch:calendarHourRange:v1",
    "workHours:v1": "todoStopwatch:workHours:v1",
    "thisWeekTasks:v1": "todoStopwatch:thisWeekTasks:v1",
    "displaySettings:v1": "todoStopwatch:displaySettings:v1",
  };

  // Compare memo edits against the last text this document knew about.
  // Old snapshots are not new edits: never concatenate whole documents.
  // These baselines are account/generation-local, not cloud data.
  const MERGEABLE_TEXT_KEYS = ["briefingMemo:v1", "dailyNotes:v1"];
  const memoBases = Object.create(null);
  const memoVersions = Object.create(null);
  let memoView = null;
  const memoMap = value => value !== null && typeof value === "object" &&
    !Array.isArray(value) && Object.values(value).every(text => typeof text === "string");
  const isMemo = key => MERGEABLE_TEXT_KEYS.includes(key);
  const bumpMemo = key => { memoVersions[key] = (memoVersions[key] || 0) + 1; };

  // Character-level diffs in Unicode code points, with a bounded LCS
  // for the changed middle. Very large rewrites use one conservative
  // replacement instead of blocking the main thread.
  function memoEdits(before, after) {
    if (before === after) return [];
    const a = Array.from(before), b = Array.from(after);
    let start = 0, endA = a.length, endB = b.length;
    while (start < endA && start < endB && a[start] === b[start]) start++;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA--; endB--;
    }
    const n = endA - start, m = endB - start;
    if (!n || !m || (n + 1) * (m + 1) > 1000000) {
      return [{ start, end: endA, text: b.slice(start, endB).join("") }];
    }
    const width = m + 1;
    const dp = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        const k = i * width + j;
        dp[k] = a[start + i] === b[start + j] ? dp[k + width + 1] + 1 :
          Math.max(dp[k + width], dp[k + 1]);
      }
    }
    const edits = [];
    let i = 0, j = 0, hunk = null;
    function flush() {
      if (hunk) { edits.push(hunk); hunk = null; }
    }
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        flush(); i++; j++;
      } else {
        if (!hunk) hunk = { start: start + i, end: start + i, text: "" };
        if (j < m && (i === n || dp[i * width + j + 1] > dp[(i + 1) * width + j])) {
          hunk.text += b[start + j++];
        } else {
          i++; hunk.end = start + i;
        }
      }
    }
    flush();
    return edits;
  }

  // Convert positions back to textarea's UTF-16 offsets; applying edits
  // right-to-left preserves the live selection and avoids splitting emoji.
  function memoTextareaEdits(before, after) {
    const offsets = [0];
    for (const ch of before) offsets.push(offsets[offsets.length - 1] + ch.length);
    return memoEdits(before, after).map(h => ({
      start: offsets[h.start], end: offsets[h.end], text: h.text,
    })).reverse();
  }

  function mergeMemoText(base, local, remote) {
    if (local === remote || local === base) return { text: remote, conflict: false };
    if (remote === base) return { text: local, conflict: false };
    // Clearing an entire memo is an explicit deletion, not an insertion
    // alongside a different edit to the old text. Keep the cloud version
    // and archive the losing local version if both changed.
    if (base && (!local || !remote)) return { text: remote, conflict: true };
    const remoteEdits = memoEdits(base, remote);
    const localEdits = memoEdits(base, local);
    const accepted = remoteEdits.map(h => ({ ...h, source: 0 }));
    const chars = Array.from(base);
    const lineNumbers = [0];
    for (const ch of chars) lineNumbers.push(lineNumbers[lineNumbers.length - 1] + (ch === "\n" ? 1 : 0));
    const linesOf = h => [lineNumbers[h.start], lineNumbers[Math.max(h.start, h.end - 1)]];
    const sameEdit = (h, r) => h.start === r.start && h.end === r.end && h.text === r.text;
    const overlaps = (h, r) => {
      if (h.start === h.end) return r.start < h.start && h.start < r.end;
      if (r.start === r.end) return h.start < r.start && r.start < h.end;
      return h.start < r.end && r.start < h.end;
    };
    // If the two versions replace overlapping characters, reject the
    // losing edits on that whole base line (archive the complete memo).
    // Otherwise a diff can turn e.g. "red"/"blue" into a garbled word by
    // accepting an unrelated-looking suffix of the losing replacement.
    const conflictLines = [];
    for (const h of localEdits) {
      if (!remoteEdits.some(r => sameEdit(h, r))) {
        for (const r of remoteEdits) {
          if (overlaps(h, r)) conflictLines.push(linesOf(h), linesOf(r));
        }
      }
    }
    for (const h of localEdits) {
      if (remoteEdits.some(r => sameEdit(h, r))) continue;
      const [first, last] = linesOf(h);
      if (conflictLines.some(([a, b]) => first <= b && a <= last)) continue;
      const sameInsert = accepted.find(r => r.source === 0 && h.start === h.end &&
        r.start === r.end && r.start === h.start);
      if (sameInsert && (sameInsert.text.startsWith(h.text) || sameInsert.text.endsWith(h.text))) continue;
      if (sameInsert && (h.text.startsWith(sameInsert.text) || h.text.endsWith(sameInsert.text))) {
        sameInsert.text = h.text;
        continue;
      }
      accepted.push({ ...h, source: 1 });
    }
    // Same-position insertions are both kept in server-then-local order.
    // Insertions at a replacement boundary precede that replacement.
    accepted.sort((a, b) => a.start - b.start || a.end - b.end || a.source - b.source);
    let pos = 0, text = "";
    for (const h of accepted) {
      text += chars.slice(pos, h.start).join("") + h.text;
      pos = h.end;
    }
    text += chars.slice(pos).join("");
    return { text, conflict: conflictLines.length > 0 };
  }

  function mergeMemoMaps(base, local, remote) {
    if (!memoMap(local) || !memoMap(remote)) throw new Error("Invalid memo data");
    if (!memoMap(base)) {
      // A pre-upgrade unsent edit has no trustworthy ancestor. Preserve
      // its full copy for recovery rather than resurrecting deleted text.
      return { value: remote, conflict: canonicalJson(local) !== canonicalJson(remote) };
    }
    const value = {};
    let conflict = false;
    for (const date of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
      const read = obj => Object.prototype.hasOwnProperty.call(obj, date) ? obj[date] : "";
      const result = mergeMemoText(read(base), read(local), read(remote));
      if (result.text) Object.defineProperty(value, date, {value: result.text, enumerable: true, writable: true, configurable: true});
      conflict ||= result.conflict;
    }
    return { value, conflict };
  }

  // A running timer calls its save function once a second regardless of
  // whether anything actually changed (see script.js's tick interval) — so
  // pushes are throttled to at most one per key per PUSH_THROTTLE_MS,
  // trailing-edge (the latest value always wins), with a forced flush when
  // the tab is hidden/closed so nothing sits unsynced for long.
  const PUSH_THROTTLE_MS = 8000;
  const PUSH_RETRY_MS = 30000;
  const MEMO_PUSH_MS = 1800;
  const MEMO_RETRY_MS = 4000;
  const MEMO_POLL_MS = 5000;
  // script.js renders its local copy after 4s even if sync is still loading.
  // Never replace that copy from a late initial pull; retry via a fresh boot.
  const BOOT_APPLY_DEADLINE = Date.now() + 3500;

  // Tracks, per key, the local time of the last edit (editedAt) versus the
  // last time we know this device's copy matched the server (syncedAt) —
  // written synchronously to localStorage so it survives an immediate
  // refresh, even though the actual push is throttled/async. Without this, a
  // boot-time initialSync() has no way to tell "local is newer, don't
  // overwrite it" from "local is stale, cloud should win", and a refresh
  // within the throttle window (or a push cut off by navigation) would
  // silently discard the not-yet-pushed edit.
  const SYNC_META_KEY = "todoStopwatch:syncMeta:v1";
  const CONFLICT_PREFIX = "todoStopwatch:syncConflicts:v1:";

  // One immutable storage scope per loaded document. Never route a late
  // save from an old UI to a newly signed-in account. Legacy keys have no
  // trustworthy owner, so they remain untouched (including unsent edits).
  const PROFILE_PREFIX = "todoStopwatch:profile:v1:";
  const GENERATION_PREFIX = "todoStopwatch:profile:v2:account:";
  // Presence only, not identity or authorization. This belongs to the
  // browser, never to an account or a synced storage key.
  const AUTH_PRESENCE_KEY = "todoStopwatch:authPresence:v1";
  const LIBRARY_BLOCKED_MESSAGE = "ログイン機能を読み込めませんでした。データを保護するため、アカウントを確認できるまで画面を開きません。通信状態を確認して再読み込みしてください。";
  function rememberVerifiedAuthPresence(userId) {
    try { localStorage.setItem(AUTH_PRESENCE_KEY, userId ? "signed-in" : "guest"); } catch {}
  }
  function couldHaveSignedInSession() {
    try {
      const known = localStorage.getItem(AUTH_PRESENCE_KEY);
      if (known === "signed-in") return true;
      // Only inspect key names, never OAuth token contents. Also catch a
      // returned OAuth callback the SDK has not yet been able to handle.
      if (/(?:[?#&])(?:access_token|refresh_token|code|error_code)=/.test(
          String(location.search || "") + String(location.hash || ""))) return true;
      const ref = SUPABASE_URL.match(/^https:\/\/([^./]+)\.supabase\.co(?:\/|$)/)?.[1];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (typeof key !== "string") continue;
        if (ref && (key === "sb-" + ref + "-auth-token" || key.startsWith("sb-" + ref + "-auth-token-"))) return true;
        if (known !== "guest" && (key.startsWith(PROFILE_PREFIX + "account:") || key.startsWith(GENERATION_PREFIX))) return true;
      }
      return false;
    } catch { return true; }
  }
  let scopeGeneration = null;
  const PROFILE_KEYS = new Set([...Object.values(LOCAL_KEY_MAP), SYNC_META_KEY,
    "todoStopwatch:timetableVisible:v1"]);
  let scopeChosen = false;
  let scopeUserId = null;
  let scopeMismatch = false;
  let viewActivated = false;
  let gateVisible = false;
  let accountReloadQueued = false;

  function userIdOf(value) {
    return typeof value?.user?.id === "string" && value.user.id ? value.user.id : null;
  }

  function chooseScope(userId) {
    if (scopeChosen) return scopeUserId === userId;
    scopeUserId = userId;
    scopeChosen = true;
    return true;
  }

  function validGeneration(value) {
    return typeof value === "string" && /^(0|[1-9]\d{0,18})$/.test(value) &&
      BigInt(value) <= 9223372036854775807n;
  }

  function generationAccountPrefix() {
    if (!scopeUserId) throw new Error("No account for generation");
    return GENERATION_PREFIX + encodeURIComponent(scopeUserId) + ":";
  }

  function generationStoragePrefix(generation) {
    if (!validGeneration(generation)) throw new Error("Invalid sync generation");
    return generationAccountPrefix() + "generation:" + generation + ":";
  }

  function cachedGeneration() {
    // Distinct observed markers avoid a cross-tab read/modify/write race
    // that could move a single "latest" pointer backwards.
    const base = generationAccountPrefix() + "generation:";
    let latest = null;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (typeof key !== "string" || !key.startsWith(base) || !key.endsWith(":observed")) continue;
      const value = key.slice(base.length, -":observed".length);
      if (validGeneration(value) && (latest === null || BigInt(value) > BigInt(latest))) latest = value;
    }
    return latest;
  }

  const validRestoreId = id => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  function restoreEnabled() {
    return SYNC_GENERATION_PROTOCOL && RESTORE_EXECUTION_ENABLED && accountMatchesScope() && scopeGeneration !== null;
  }

  function restoreRequestPrefix() {
    return generationAccountPrefix() + "restore-request:";
  }

  function pendingRestoreRequests() {
    if (!restoreEnabled()) return [];
    const base = restoreRequestPrefix(), records = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (typeof key !== "string" || !key.startsWith(base)) continue;
      const id = key.slice(base.length);
      if (!validRestoreId(id)) continue;
      try {
        const record = JSON.parse(localStorage.getItem(key));
        records.push({ requestId: id, snapshotDate: record?.snapshotDate || null });
      } catch { records.push({ requestId: id, snapshotDate: null }); }
    }
    return records;
  }

  function restorePausesWrites() {
    if (!restoreEnabled()) return false;
    try { return restoreInFlight || pendingRestoreRequests().length > 0; }
    catch { return true; } // fail closed if local recovery markers cannot be read
  }

  function restoreResultReload(generation) {
    if (!validGeneration(generation)) return;
    // A status query may report a completed *earlier* restore. Only reload
    // when a newer generation was observed, never regress the local scope.
    if (scopeGeneration !== null && BigInt(generation) > BigInt(scopeGeneration)) {
      try { acceptCloudGeneration(generation); } catch {}
      requestAccountReload("復元が完了しました。復元後のデータを読み込みます。");
    }
  }

  function runningTimer(value) {
    if (!value || typeof value !== "object") return false;
    return [value.sidework, value.interrupt, value.chore, ...(Array.isArray(value.items) ? value.items : []), ...(Array.isArray(value.taskTimers) ? value.taskTimers : [])]
      .some(item => item?.running === true);
  }

  function acceptCloudGeneration(generation) {
    if (!validGeneration(generation)) throw new Error("Invalid cloud generation");
    const cached = cachedGeneration();
    if (cached !== null && BigInt(generation) < BigInt(cached)) {
      if (scopeGeneration !== null && BigInt(scopeGeneration) < BigInt(cached)) {
        requestAccountReload("別の画面で復元後のデータを確認しました。以前の端末データは保持します。");
      }
      throw new Error("Cloud response predates a known restoration");
    }
    if (cached === null || BigInt(generation) > BigInt(cached)) {
      localStorage.setItem(generationStoragePrefix(generation) + "observed", "1");
    }
    if (scopeGeneration === null) {
      scopeGeneration = generation;
    } else if (scopeGeneration !== generation) {
      // Keep all older data in its own storage namespace. Never assimilate
      // a new generation into a document still holding old in-memory data.
      requestAccountReload("クラウドで復元が行われました。以前の端末データを残したまま、新しいデータを読み込みます。");
      throw new Error("Cloud generation changed");
    }
  }

  function profilePrefix() {
    if (!scopeChosen) throw new Error("Storage owner not established");
    if (SYNC_GENERATION_PROTOCOL && scopeUserId) return generationStoragePrefix(scopeGeneration);
    return PROFILE_PREFIX + (scopeUserId ? "account:" + encodeURIComponent(scopeUserId) : "guest") + ":";
  }

  function profileKey(key) {
    if (!PROFILE_KEYS.has(key)) throw new Error("Unknown profile key");
    return profilePrefix() + key;
  }

  const profileStorage = {
    getItem: key => localStorage.getItem(profileKey(key)),
    setItem: (key, value) => localStorage.setItem(profileKey(key), value),
    removeItem: key => localStorage.removeItem(profileKey(key)),
  };

  function hasEstablishedProfile() {
    if (!scopeChosen) return false;
    if (!scopeUserId) return true;
    try { return localStorage.getItem(profilePrefix() + "initialized") === "1"; }
    catch { return false; }
  }

  function legacyDataExists() {
    try { return [...PROFILE_KEYS].some(key => localStorage.getItem(key) !== null); }
    catch { return false; }
  }

  function showAccountGate(message) {
    gateVisible = true;
    document.body?.classList?.add("account-gated");
    const gate = document.getElementById("accountGate");
    const status = document.getElementById("accountGateMessage");
    const logout = document.getElementById("accountGateLogout");
    if (gate) gate.hidden = false;
    if (status) status.textContent = message;
    if (logout) logout.hidden = !session || scopeMismatch;
  }

  function requestAccountReload(message = "アカウントが変わりました。安全のため画面を切り替えています。") {
    // A new account or a sign-out is a security boundary, not a normal
    // background refresh. Hide the old DOM immediately, including modals.
    scopeMismatch = true;
    if (accountReloadQueued) return;
    accountReloadQueued = true;
    showAccountGate(message);
    setTimeout(() => location.reload(), 0);
  }

  function accountMatchesScope() {
    return scopeChosen && !!scopeUserId && !scopeMismatch && userIdOf(session) === scopeUserId;
  }

  window.AppDataStorage = {
    ...profileStorage,
    openView() {
      if (!scopeChosen || scopeMismatch || !hasEstablishedProfile()) {
        showAccountGate(scopeMismatch ? "アカウントを切り替えています。" :
          libraryMissing ? LIBRARY_BLOCKED_MESSAGE :
          "安全のため、ログイン状態と初回の同期を確認しています。データには変更を加えません。通信状態をご確認ください。");
        return false;
      }
      viewActivated = true;
      if (USAGE_STATS_ENABLED) recordUsage(false);
      return true;
    },
  };


  function readConflictCopies(userId) {
    if (!userId) return [];
    const raw = localStorage.getItem(CONFLICT_PREFIX + userId);
    if (raw === null) return [];
    const copies = JSON.parse(raw);
    if (!Array.isArray(copies)) throw new Error("Invalid conflict backup");
    return copies;
  }

  function preserveConflict(userId, key, value, editedAt, serverUpdatedAt) {
    // Save first, then adopt the remote value. If storage is full or the
    // backup cannot be saved, throw and leave the edit queued and untouched.
    const copies = readConflictCopies(userId);
    if (copies.some(copy => copy.key === key && copy.editedAt === editedAt &&
      JSON.stringify(copy.value) === JSON.stringify(value))) return;
    copies.push({ key, value, editedAt, serverUpdatedAt, savedAt: new Date().toISOString() });
    localStorage.setItem(CONFLICT_PREFIX + userId, JSON.stringify(copies));
  }

  function canonicalJson(value) {
    return JSON.stringify(value, (_, item) => {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
      }
      return item;
    });
  }

  // A restore must treat related categories as one set: task IDs, timer
  // records, and timetable period IDs cross these storage boundaries.
  const RECOVERY_GROUPS = [
    ["v6", "history:v1", "drafts:v1", "plans:v1", "someday:v1", "priorityTasks:v1", "thisWeekTasks:v1"],
    ["timetable:v1", "periodSettings:v1"],
  ];
  const objectValue = value => value !== null && typeof value === "object" && !Array.isArray(value);
  function recoveryShapeMatches(key, value) {
    if (key === "v6") return objectValue(value) && typeof value.day === "string" &&
      Array.isArray(value.items) && ["sidework", "interrupt", "chore"].every(k => objectValue(value[k]));
    if (["history:v1", "someday:v1"].includes(key)) return Array.isArray(value);
    if (key === "dayMarks:v1") return objectValue(value) && Object.entries(value).every(([date, mark]) =>
      /^\d{4}-\d{2}-\d{2}$/.test(date) && ["holiday", "paidLeave"].includes(mark));
    if (key === "dayTitles:v1") return Array.isArray(value) || objectValue(value);
    if (key === "periodSettings:v1") return objectValue(value) && Array.isArray(value.periods);
    if (key === "calendarHourRange:v1") return objectValue(value) &&
      Number.isFinite(value.startMin) && Number.isFinite(value.endMin) && value.endMin - value.startMin >= 60;
    if (key === "workHours:v1") return objectValue(value) && typeof value.enabled === "boolean" &&
      Number.isInteger(value.startMin) && Number.isInteger(value.endMin) &&
      value.startMin % 5 === 0 && value.endMin % 5 === 0 &&
      value.startMin >= 0 && value.endMin <= 1440 && value.endMin > value.startMin;
    return objectValue(value);
  }

  // Only compare known row fields, independent of API ordering. Including
  // version stamps detects an intervening edit even when its value matches.
  function recoveryRowsEqual(a, b, timestampKey) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    const index = new Map(b.map(row => [row.key, row]));
    return index.size === b.length && a.every(row => {
      const other = index.get(row.key);
      return other && row[timestampKey] === other[timestampKey] &&
        canonicalJson(row.value) === canonicalJson(other.value);
    });
  }

  function makeRecoveryPlan(preview) {
    const snapshot = new Map(preview.rows.map(row => [row.key, row.value]));
    const current = new Set(preview.currentRows.map(row => row.key));
    const actions = preview.changes.map(({ key, status }) => {
      const known = Object.prototype.hasOwnProperty.call(LOCAL_KEY_MAP, key);
      let action = "keep";
      if (!known) action = current.has(key) ? "keep-unknown" : "skip-unknown";
      else if (snapshot.has(key) && !recoveryShapeMatches(key, snapshot.get(key))) action = "invalid";
      else if (status === "changed" || status === "backup-only") action = "restore";
      else if (status === "same") action = "same";
      return { key, action };
    });
    const invalid = actions.filter(row => row.action === "invalid").map(row => row.key);
    const incomplete = RECOVERY_GROUPS.flatMap(group =>
      group.some(key => actions.some(row => row.key === key && row.action === "restore")) ?
        group.filter(key => current.has(key) && !snapshot.has(key)) : []);
    return { actions, invalid, incomplete };
  }

  function readRecoveryDeviceRows(prefix = profilePrefix()) {
    const records = [];
    for (const [key, localKey] of Object.entries(LOCAL_KEY_MAP)) {
      const raw = localStorage.getItem(prefix + localKey);
      if (raw === null) continue;
      try { records.push({ key, value: JSON.parse(raw) }); }
      catch { records.push({ key, raw, parseError: true }); }
    }
    return records;
  }

  function loadMeta() {
    try {
      return JSON.parse(profileStorage.getItem(SYNC_META_KEY)) || {};
    } catch {
      return {};
    }
  }

  function saveMeta(meta) {
    profileStorage.setItem(SYNC_META_KEY, JSON.stringify(meta));
  }

  function markEdited(syncKey) {
    const meta = loadMeta();
    meta[syncKey] = { ...meta[syncKey], editedAt: isMemo(syncKey) ?
      Math.max(Date.now(), (meta[syncKey]?.editedAt || 0) + 1, (meta[syncKey]?.syncedAt || 0) + 1) : Date.now() };
    saveMeta(meta);
  }

  // `atLeast` pins syncedAt to the specific edit this push/pull actually
  // covers (not "now") — otherwise a push that was already in flight when a
  // newer edit landed would, on completing, mark the NEWER edit as synced
  // too, even though only the older value made it to the server.
  function markSynced(syncKey, atLeast, memoBase) {
    const meta = loadMeta();
    const prevSyncedAt = (meta[syncKey] && meta[syncKey].syncedAt) || 0;
    const ts = atLeast != null ? atLeast : Date.now();
    meta[syncKey] = { ...meta[syncKey], syncedAt: Math.max(prevSyncedAt, ts) };
    delete meta[syncKey].conflictPending;
    if (isMemo(syncKey) && memoMap(memoBase)) meta[syncKey].memoBase = memoBase;
    saveMeta(meta);
    if (isMemo(syncKey) && memoMap(memoBase)) {
      memoBases[syncKey] = { ...memoBase };
      bumpMemo(syncKey);
    }
  }

  function markConflict(syncKey) {
    const meta = loadMeta();
    meta[syncKey] = { ...meta[syncKey], conflictPending: true };
    saveMeta(meta);
  }

  function hasUnsyncedLocalEdit(syncKey) {
    const entry = loadMeta()[syncKey];
    if (entry?.conflictPending) return true;
    if (!entry || !entry.editedAt) return false;
    return !entry.syncedAt || entry.editedAt > entry.syncedAt;
  }

  const syncExpected = !!(SUPABASE_URL && SUPABASE_ANON_KEY);
  const configured = syncExpected && typeof window.supabase?.createClient === "function";
  const libraryMissing = syncExpected && !configured;
  let signInInFlight = false;
  let signInFailed = false;
  let client = null;
  let session = null;
  let authChecking = true;
  let syncError = false;
  let initialSyncNeeded = false;
  let lastConfirmedSyncAt = null;
  const pending = {}; // syncKey -> latest value waiting to be pushed
  const timers = {}; // syncKey -> pending setTimeout id
  // markDirty(syncKey, value)へ最後に渡した値のJSON文字列 — 中身が前回と
  // 同一なら「編集」として扱わない(下記参照)ためのキャッシュ。
  const lastMarkedJson = {};
  // syncKey -> 現在サーバーへ送信中(通信待ち)のpushのPromise。
  // checkForRemoteUpdates()がこのタブ自身の未完了のpushと競合して
  // pull(読み取り)してしまう(=まだ書き込みが確定していない古い値を
  // 誤って正としてしまう)のを避けるためのガード(下のawaitPendingPushes
  // 参照)。
  const inFlightPushes = {};

  function knownMemoBase(key) {
    return Object.prototype.hasOwnProperty.call(memoBases, key) ?
      memoBases[key] : loadMeta()[key]?.memoBase;
  }

  function memoComposing(key) {
    return !!memoView?.composing(key);
  }

  function applyMemoValue(key, value, editedAt) {
    if (!memoMap(value)) throw new Error("Invalid memo value");
    const json = JSON.stringify(value);
    profileStorage.setItem(LOCAL_KEY_MAP[key], json);
    markSynced(key, editedAt, value);
    lastMarkedJson[key] = json;
    // The live UI receives only the changed memo. No page reload.
    if (viewActivated) memoView?.apply(key, value, memoTextareaEdits);
  }

  function memoBusy(key) {
    return memoComposing(key) || hasUnsyncedLocalEdit(key) ||
      Object.prototype.hasOwnProperty.call(pending, key) ||
      Object.prototype.hasOwnProperty.call(inFlightPushes, key);
  }

  function renderSyncStatus() {
    const label = document.getElementById("syncStatus");
    const badge = document.getElementById("settingsSyncBadge");
    const retry = document.getElementById("syncRetryBtn");
    const signButton = document.getElementById("syncBtn");
    const legacyNotice = document.getElementById("legacyDataNotice");
    if (legacyNotice) legacyNotice.hidden = !legacyDataExists();
    const busy = authChecking || signInInFlight || !!syncInFlight || backgroundCheckInFlight;
    let state = "offline";
    let message = "未ログイン（このブラウザのゲスト領域に保存）";
    if (libraryMissing) {
      state = "error";
      message = "ログイン機能を読み込めませんでした。通信状態を確認して「再読み込み」をお試しください。";
    } else if (scopeMismatch) {
      state = "pending";
      message = "アカウントの切り替え中…";
    } else if (syncError) {
      state = "error";
      message = "クラウド同期に接続できません。端末内のデータは保持されます。「今すぐ同期」で再試行できます。";
    } else if (signInInFlight) {
      state = "pending";
      message = "Googleログインを開いています…";
    } else if (signInFailed) {
      state = "error";
      message = "Googleログインを開始できませんでした。通信状態を確認して、もう一度「Googleでログイン」をお試しください。";
    } else if (busy || initialSyncNeeded) {
      state = "pending";
      message = "クラウドとの同期を確認中…";
    } else if (session && (Object.keys(pending).length || Object.keys(inFlightPushes).length)) {
      state = "pending";
      message = "未送信の変更があります（端末内に保存済み）";
    } else if (session) {
      state = "ready";
      message = "クラウド同期の接続を確認済み";
      if (lastConfirmedSyncAt !== null) {
        message += "（最終確認: " + new Date(lastConfirmedSyncAt).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }) + "）";
      }
    }
    if (accountMatchesScope()) {
      if (restorePausesWrites()) {
        state = "warning";
        message = restoreInFlight ? "復元処理中です。端末の変更は送信せず保持します。" :
          "復元の結果を確認してください。設定のバックアップ履歴から確認するまで端末の変更を送信しません。";
      }
      try {
        if (readConflictCopies(session.user.id).length) {
          if (state === "ready") state = "warning";
          message += "。別端末との競合で退避した編集があります。設定のバックアップ履歴で保存できます。";
        }
      } catch (err) {
        if (state === "ready") state = "warning";
        message += "。端末の退避データを読み込めません。";
      }
    }
    if (label) {
      label.hidden = !syncExpected;
      if (label.textContent !== message) label.textContent = message;
    }
    if (badge) {
      badge.hidden = !syncExpected;
      badge.dataset.syncState = state;
      badge.title = message;
      badge.setAttribute("aria-label", message);
    }
    if (retry) {
      retry.hidden = !syncExpected || (!libraryMissing && !session && !syncError);
      retry.textContent = libraryMissing ? "再読み込み" : "今すぐ同期";
      retry.disabled = busy;
    }
    if (signButton) {
      signButton.hidden = !configured;
      signButton.disabled = authChecking || signInInFlight || scopeMismatch;
      const email = session?.user?.email || "";
      signButton.textContent = session ? (email ? email.split("@")[0] + " ログアウト" : "ログアウト") : "Googleでログイン";
    }
  }

  function log(...args) {
    console.log("[AppSync]", ...args);
  }

  function finishMemoPush(key, localSnapshot, value, editedAtSnapshot) {
    const newer = Object.prototype.hasOwnProperty.call(pending, key) ||
      (editedAtSnapshot != null && (loadMeta()[key] || {}).editedAt > editedAtSnapshot);
    if (newer || memoComposing(key)) {
      // The editor still knows the submitted local snapshot, not the
      // reconciled cloud text. Future edits must be compared against that
      // snapshot, otherwise unseen remote text could look like a deletion.
      markSynced(key, editedAtSnapshot, localSnapshot);
      if (!newer) { markConflict(key); return false; }
      return true;
    }
    applyMemoValue(key, value, editedAtSnapshot);
    return true;
  }

  async function upsertKey(syncKey, value, editedAtSnapshot) {
    if (!client || !accountMatchesScope() || value === undefined || restorePausesWrites()) return false;
    const userId = session.user.id;
    try {
      const known = SYNC_GENERATION_PROTOCOL ? cachedGeneration() : null;
      if (known !== null && scopeGeneration !== null && BigInt(known) > BigInt(scopeGeneration)) {
        requestAccountReload("別の画面で復元後のデータを確認しました。以前の端末データは保持します。");
        return false;
      }
      const isMergeable = isMemo(syncKey);
      const localSnapshot = value;
      if (isMergeable && (memoComposing(syncKey) || !memoMap(value))) return false;
      const existing = (await fetchAllRows(isMergeable ? [syncKey] : null))[syncKey];
      if (!accountMatchesScope() || session.user.id !== userId) return false;
      // A newer edit arrived during the read. Leave it queued.
      if (editedAtSnapshot != null &&
          ((loadMeta()[syncKey] || {}).editedAt > editedAtSnapshot ||
           Object.prototype.hasOwnProperty.call(pending, syncKey))) return true;
      if (isMergeable && existing) {
        if (memoComposing(syncKey)) return false;
        const merged = mergeMemoMaps(knownMemoBase(syncKey), value, existing.value);
        if (merged.conflict) preserveConflict(userId, syncKey, localSnapshot, editedAtSnapshot, existing.updated_at);
        value = merged.value;
      } else if (isMergeable) {
        // First write (including a race with another device creating it).
        if (!memoMap(knownMemoBase(syncKey))) memoBases[syncKey] = {};
      } else if (existing && (editedAtSnapshot == null || (loadMeta()[syncKey] || {}).conflictPending || new Date(existing.updated_at).getTime() > editedAtSnapshot)) {
        // サーバー側の方が新しい — この古い内容では上書きせず、
        // 代わりにサーバー側を取り込んで諦める(次のリロードで反映)。
        const localKey = LOCAL_KEY_MAP[syncKey];
        if (localKey) {
          if (canonicalJson(value) !== canonicalJson(existing.value)) {
            preserveConflict(userId, syncKey, value, editedAtSnapshot, existing.updated_at);
          }
          // A retry may arrive while the user is typing in an unrelated
          // task or note. Do not replace data and reload under their input.
          if (isUserTyping() && Date.now() >= BOOT_APPLY_DEADLINE) {
            markConflict(syncKey);
            return false;
          }
          const json = JSON.stringify(existing.value);
          profileStorage.setItem(localKey, json);
          lastMarkedJson[syncKey] = json;
        }
        markSynced(syncKey, editedAtSnapshot);
        log("push superseded by newer server value for", syncKey, "— adopted server value");
        location.reload();
        return true;
      }
      if (isMergeable && existing && canonicalJson(value) === canonicalJson(existing.value)) {
        return finishMemoPush(syncKey, localSnapshot, value, editedAtSnapshot);
      }
      // supabase-js resolves this even on a server-side rejection (e.g. an
      // RLS policy violation) rather than throwing — the failure only shows
      // up in the returned `error`, never as a caught exception.
      // Conditional write: if the row changes between the read and write,
      // retain the edit for retry instead of overwriting another device.
      const nextTime = existing ? Math.max(Date.now(), new Date(existing.updated_at).getTime() + 1) : Date.now();
      const payload = {
        user_id: userId,
        key: syncKey,
        value,
        updated_at: new Date(nextTime).toISOString(),
      };
      if (SYNC_GENERATION_PROTOCOL) {
        const { data, error } = await client.rpc("singletask_write_v2", {
          p_generation: scopeGeneration, p_key: syncKey, p_value: value,
          p_expected_updated_at: existing ? existing.updated_at : null,
        });
        if (error) throw error;
        if (!accountMatchesScope() || session.user.id !== userId) return false;
        if (data?.status === "stale-generation") {
          acceptCloudGeneration(data.generation); // records newer generation and gates old tab
          throw new Error("Cloud rejected old generation");
        }
        if (data?.status === "conflict") {
          markConflict(syncKey);
          throw new Error("Concurrent cloud edit");
        }
        if (data?.status !== "written" || data.generation !== scopeGeneration) throw new Error("Invalid sync write response");
      } else if (existing) {
        const { data, error } = await client.from("app_data").update(payload)
          .eq("user_id", userId).eq("key", syncKey).eq("updated_at", existing.updated_at)
          .select("key");
        if (error) throw error;
        if (!Array.isArray(data) || data.length !== 1) {
          if (accountMatchesScope() && session.user.id === userId) markConflict(syncKey);
          throw new Error("Concurrent cloud edit");
        }
      } else {
        const { error } = await client.from("app_data").insert(payload);
        if (error) {
          if (error.code === "23505" && accountMatchesScope() && session.user.id === userId) markConflict(syncKey);
          throw error;
        }
      }
      if (!accountMatchesScope() || session.user.id !== userId) return false;
      if (isMergeable) return finishMemoPush(syncKey, localSnapshot, value, editedAtSnapshot);
      markSynced(syncKey, editedAtSnapshot);
      return true;
    } catch (err) {
      log("push failed for", syncKey, err);
      syncError = true;
      renderSyncStatus();
      return false;
    }
  }

  async function pushKey(syncKey) {
    if (timers[syncKey]) clearTimeout(timers[syncKey]);
    delete timers[syncKey];
    if (!accountMatchesScope() || initialSyncNeeded || restorePausesWrites() ||
        !Object.prototype.hasOwnProperty.call(pending, syncKey)) return;
    if (inFlightPushes[syncKey]) {
      schedulePush(syncKey);
      return inFlightPushes[syncKey];
    }
    const userId = session.user.id;
    const value = pending[syncKey];
    const editedAtSnapshot = (loadMeta()[syncKey] || {}).editedAt;
    delete pending[syncKey];
    const promise = upsertKey(syncKey, value, editedAtSnapshot);
    inFlightPushes[syncKey] = promise;
    renderSyncStatus();
    let ok = false;
    try {
      ok = await promise;
      // Do not lose a failed send; keep the newest value queued. The
      // local edit metadata also survives a page close or refresh.
      if (!ok && accountMatchesScope() && session.user.id === userId &&
          !Object.prototype.hasOwnProperty.call(pending, syncKey)) {
        pending[syncKey] = value;
      }
    } finally {
      if (inFlightPushes[syncKey] === promise) delete inFlightPushes[syncKey];
      if (Object.prototype.hasOwnProperty.call(pending, syncKey)) {
        schedulePush(syncKey, ok ? (isMemo(syncKey) ? MEMO_PUSH_MS : PUSH_THROTTLE_MS) :
          (isMemo(syncKey) ? MEMO_RETRY_MS : PUSH_RETRY_MS));
      }
      if (ok && !Object.keys(pending).length && !Object.keys(inFlightPushes).length) syncError = false;
      renderSyncStatus();
    }
  }

  function schedulePush(syncKey, delay = isMemo(syncKey) ? MEMO_PUSH_MS : PUSH_THROTTLE_MS) {
    if (initialSyncNeeded || !accountMatchesScope() || timers[syncKey] || restorePausesWrites()) return;
    timers[syncKey] = setTimeout(() => pushKey(syncKey), delay);
  }

  function flushAll() {
    Object.keys(pending).forEach((syncKey) => {
      if (timers[syncKey]) {
        clearTimeout(timers[syncKey]);
        delete timers[syncKey];
      }
      pushKey(syncKey);
    });
  }

  // 保留中(間引き待ち)のpushをすぐに発火させ、さらに現在通信中のpushも
  // 含めて、このタブが抱えるpushが全て決着する(成功/失敗が確定する)まで
  // 待つ。checkForRemoteUpdates()がこの直後にpull(読み取り)することで、
  // 「ついさっき自分がpushした内容が、まだサーバー側で読み取り可能に
  // なっていないタイミングでたまたま読みに行ってしまい、古い値を正だと
  // 誤認してこのタブ自身の編集を上書きしてしまう」競合を避けるための
  // もの(flushAllは発火させるだけで完了を待たないため、ここは別関数)。
  async function awaitPendingPushes() {
    Object.keys(pending).forEach((syncKey) => {
      if (timers[syncKey]) {
        clearTimeout(timers[syncKey]);
        delete timers[syncKey];
      }
      pushKey(syncKey);
    });
    await Promise.all(Object.values(inFlightPushes));
  }

  // key -> {value, updated_at} for every synced row this account has. Both
  // pullAll() (key/value only, for the existing pull-and-compare callers)
  // and upsertKey()'s staleness check (which additionally needs updated_at)
  // share this single query shape instead of each filtering by key
  // server-side, so both keep working against the same simple
  // select().eq("user_id", …) mock used throughout the test suite.
  async function fetchAllRows(keys = null) {
    if (!client || !accountMatchesScope()) throw new Error("Cloud account has changed");
    const userId = session.user.id;
    let result;
    if (SYNC_GENERATION_PROTOCOL) result = await client.rpc("singletask_read_v2");
    else {
      const query = client.from("app_data").select("key, value, updated_at").eq("user_id", userId);
      result = await (keys ? query.in("key", keys) : query);
    }
    if (result.error) throw result.error;
    if (!accountMatchesScope() || session.user.id !== userId) throw new Error("Cloud account has changed");
    const data = SYNC_GENERATION_PROTOCOL ? result.data?.rows : result.data;
    if (!Array.isArray(data)) throw new Error("Invalid cloud response");
    const out = Object.create(null);
    data.forEach((row) => {
      if (!row || typeof row.key !== "string" || !Object.prototype.hasOwnProperty.call(row, "value") ||
          !Number.isFinite(new Date(row.updated_at).getTime()) || Object.prototype.hasOwnProperty.call(out, row.key)) throw new Error("Invalid cloud row");
      out[row.key] = { value: row.value, updated_at: row.updated_at };
    });
    if (SYNC_GENERATION_PROTOCOL) acceptCloudGeneration(result.data.generation);
    return out;
  }

  async function pullAll() {
    if (!client || !accountMatchesScope()) throw new Error("Cloud account has changed");
    // A failed read is NOT an empty account. The caller must stop on
    // failure instead of seeding potentially stale local values.
    const rows = await fetchAllRows();
    const out = {};
    Object.entries(rows).forEach(([key, row]) => {
      out[key] = row.value;
    });
    return out;
  }

  // On sign-in, the cloud copy (if any) wins over whatever happens to be
  // sitting in THIS browser's localStorage — the common case is signing in
  // on a second/new device that has no meaningful local data yet. If the
  // cloud has nothing for a given key (first time this account has ever
  // synced), the current local value is pushed up immediately so signing in
  // alone — with no further edit — is enough to seed the cloud (several of
  // these keys are only ever saved on an explicit user edit, so waiting for
  // "the next save call" could mean waiting forever).
  //
  // This same function also runs on every ordinary boot of an already
  // signed-in device (see init() below), where "cloud wins" is the wrong
  // default: if this device has a local edit that hasn't been confirmed
  // pushed yet (hasUnsyncedLocalEdit), pulling remote here would silently
  // discard it — e.g. an edit followed by an immediate refresh, before the
  // throttled push fires. So for any key with an unsynced local edit, this
  // device's copy wins instead and is pushed up, same as the "cloud has
  // nothing yet" case.
  //
  // Guards against overlapping calls — onAuthStateChange can fire more than
  // once for what is effectively the same sign-in (e.g. an immediate
  // INITIAL_SESSION event alongside the explicit check in init()), and
  // without this guard each overlapping call independently sees the same
  // "cloud has nothing for this key yet" snapshot and re-seeds it.
  let syncInFlight = null;

  async function initialSync() {
    if (syncInFlight) return syncInFlight;
    if (!accountMatchesScope()) return false;
    const userId = session.user.id;
    initialSyncNeeded = true;
    renderSyncStatus();
    syncInFlight = (async () => {
      const remote = await pullAll();
      if (!accountMatchesScope() || session.user.id !== userId) return false;
      // After the main app has begun rendering, it owns the in-memory copy.
      // Wait for a safe reload rather than changing localStorage underneath it.
      if (Date.now() >= BOOT_APPLY_DEADLINE && (!gateVisible || viewActivated)) return false;
      const established = hasEstablishedProfile();
      if (!established) profileStorage.removeItem(SYNC_META_KEY);
      const pushes = [];
      Object.entries(LOCAL_KEY_MAP).forEach(([syncKey, localKey]) => {
        const remoteHasKey = Object.prototype.hasOwnProperty.call(remote, syncKey);
        if (!established && !remoteHasKey) {
          // Incomplete first download is not a user edit and must never
          // be sent to the cloud. A view cannot open before initialization.
          profileStorage.removeItem(localKey);
          if (isMemo(syncKey)) markSynced(syncKey, Date.now(), {});
          return;
        }
        if (remoteHasKey && (!established || !hasUnsyncedLocalEdit(syncKey))) {
          const valueToStore = remote[syncKey];
          if (isMemo(syncKey)) {
            applyMemoValue(syncKey, valueToStore, Date.now());
          } else {
            const json = JSON.stringify(valueToStore);
            profileStorage.setItem(localKey, json);
            markSynced(syncKey, Date.now());
            lastMarkedJson[syncKey] = json;
          }
        } else {
          const raw = profileStorage.getItem(localKey);
          if (raw !== null) {
            try {
              const editedAtSnapshot = (loadMeta()[syncKey] || {}).editedAt;
              lastMarkedJson[syncKey] = raw;
              pushes.push(upsertKey(syncKey, JSON.parse(raw), editedAtSnapshot));
            } catch (err) {
              log("seed parse failed for", syncKey, err);
            }
          } else if (isMemo(syncKey)) {
            markSynced(syncKey, Date.now(), {});
          }
        }
      });
      const results = await Promise.all(pushes);
      if (!results.every(Boolean) || !accountMatchesScope()) return false;
      localStorage.setItem(profilePrefix() + "initialized", "1");
      return true;
    })();
    try {
      const ok = await syncInFlight;
      initialSyncNeeded = !ok;
      if (ok) {
        syncError = false;
        lastConfirmedSyncAt = Date.now();
        Object.keys(pending).forEach((key) => schedulePush(key));
        if (gateVisible && !viewActivated) requestAccountReload();
      }
      return ok;
    } catch (err) {
      syncError = true;
      log("initial sync failed; local data retained", err);
      // Offline boot may open only a previously initialized generation,
      // never a legacy profile or an unverified/empty new generation.
      if (SYNC_GENERATION_PROTOCOL && scopeGeneration === null && accountMatchesScope()) {
        try {
          const cached = cachedGeneration();
          if (cached !== null && localStorage.getItem(generationStoragePrefix(cached) + "initialized") === "1") {
            scopeGeneration = cached;
          }
        } catch (cacheError) { log("generation cache unavailable", cacheError); }
      }
      return false;
    } finally {
      syncInFlight = null;
      renderSyncStatus();
    }
  }

  // Optional account-level usage. No identifier, date, task payload or
  // increment is supplied by the browser; the server derives identity/day.
  let usageDay = "";
  let usageVisitSent = false;
  let usageEditSent = false;
  let usageInFlight = false;
  let usageEditPending = false;
  const usageAvailable = () => USAGE_STATS_ENABLED && !!client && viewActivated && accountMatchesScope();
  const usageConsentKey = () => "todoStopwatch:usageConsent:v1:" + encodeURIComponent(scopeUserId);
  function hasUsageConsent() {
    if (!usageAvailable()) return false;
    try { return localStorage.getItem(usageConsentKey()) === "1"; }
    catch { return false; }
  }
  function setUsageConsent(allowed) {
    if (!usageAvailable()) return;
    try {
      if (allowed === true) {
        localStorage.setItem(usageConsentKey(), "1");
        recordUsage(false);
      } else {
        localStorage.removeItem(usageConsentKey());
        usageEditPending = false;
      }
    } catch { /* Consent failure leaves collection unavailable. */ }
  }
  async function recordUsage(edited) {
    if (!hasUsageConsent()) return;
    const day = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
    if (day !== usageDay) {
      usageDay = day;
      usageVisitSent = false;
      usageEditSent = false;
      usageEditPending = false;
    }
    if (edited === true && !usageEditSent) usageEditPending = true;
    if (usageInFlight || (usageVisitSent && !usageEditPending)) return;
    const sendingEdit = usageEditPending;
    usageInFlight = true;
    let succeeded = false;
    try {
      const { error, data } = await client.rpc("singletask_usage_record_v1", { p_edited: sendingEdit });
      if (!error && data === true && hasUsageConsent() && usageDay === day) {
        usageVisitSent = true;
        if (sendingEdit) {
          usageEditSent = true;
          usageEditPending = false;
        }
        succeeded = true;
      }
    } catch { /* Usage must never interfere with the planner or sync. */ }
    finally { usageInFlight = false; }
    if (succeeded && usageEditPending) recordUsage(true);
  }
  function recordEdit() { if (USAGE_STATS_ENABLED) recordUsage(true); }

  // 入力中(INPUT/TEXTAREA/contentEditableにフォーカスがある)場合は、たとえ
  // 他端末からの更新を検知しても今リロードすると入力中の内容が消えてしまう
  // ため、このtickではリロードを見送り次回に回す。
  function isUserTyping() {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || !!el.isContentEditable;
  }

  // 「重い」完全リアルタイム同期(Supabase Realtimeでの購読・差分マージ)
  // までは実装せず、軽量な「一定間隔+タブ復帰時にバックグラウンドで
  // クラウド側を覗きに行き、変化があれば(サインイン直後と同じ)
  // initialSync()+リロードで丸ごと反映する」方式。既存のinitialSync()の
  // 「未pushのローカル編集があるキーは触らない」判定をそのまま流用する
  // ため、他端末の更新を取りこぼさずに済み、かつ自分がまさに編集中の
  // データを誤って上書きすることもない。
  const BACKGROUND_SYNC_CHECK_MS = 45000;
  let backgroundCheckInFlight = false;

  let memoCheckInFlight = false;
  function memoVersionSnapshot() {
    return Object.fromEntries(MERGEABLE_TEXT_KEYS.map(key => [key, memoVersions[key] || 0]));
  }

  function applyRemoteMemos(remote, versions) {
    if (restorePausesWrites()) return;
    for (const key of MERGEABLE_TEXT_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(remote, key) || memoBusy(key) ||
          (memoVersions[key] || 0) !== versions[key]) continue;
      const raw = lastMarkedJson[key] ?? profileStorage.getItem(LOCAL_KEY_MAP[key]);
      if (raw !== null && canonicalJson(JSON.parse(raw)) === canonicalJson(remote[key])) continue;
      applyMemoValue(key, remote[key], Date.now());
    }
  }

  // Lightweight polling on the visible daily page: only the two memo rows,
  // no extra realtime publication or database permission changes.
  async function checkForMemoUpdates() {
    if (!accountMatchesScope() || !viewActivated || !memoView?.visible() ||
        document.visibilityState !== "visible" || initialSyncNeeded || syncInFlight ||
        backgroundCheckInFlight || memoCheckInFlight || restorePausesWrites()) return;
    if (MERGEABLE_TEXT_KEYS.every(memoBusy)) return;
    memoCheckInFlight = true;
    const userId = session.user.id, versions = memoVersionSnapshot();
    try {
      const rows = await fetchAllRows(MERGEABLE_TEXT_KEYS);
      if (!accountMatchesScope() || session.user.id !== userId || restorePausesWrites()) return;
      const remote = Object.fromEntries(Object.entries(rows).filter(([key]) => isMemo(key)).map(([key, row]) => [key, row.value]));
      applyRemoteMemos(remote, versions);
    } catch (err) {
      syncError = true;
      log("memo sync check failed", err);
      renderSyncStatus();
    } finally { memoCheckInFlight = false; }
  }

  // Non-memo data keeps the existing safe-reload path. Memos are applied
  // in place, never compared as a reason to reload the page.
  async function remoteDiffersFromLocal() {
    const versions = memoVersionSnapshot();
    const remote = await pullAll();
    applyRemoteMemos(remote, versions);
    let changed = false;
    Object.entries(LOCAL_KEY_MAP).forEach(([syncKey, localKey]) => {
      if (changed || isMemo(syncKey)) return;
      if (!Object.prototype.hasOwnProperty.call(remote, syncKey)) return;
      if (hasUnsyncedLocalEdit(syncKey)) return;
      const raw = profileStorage.getItem(localKey);
      if (raw === null) { changed = true; return; }
      try {
        if (canonicalJson(remote[syncKey]) !== canonicalJson(JSON.parse(raw))) changed = true;
      } catch { changed = true; }
    });
    return changed;
  }

  async function checkForRemoteUpdates() {
    if (!configured || !accountMatchesScope()) return;
    if (syncInFlight || backgroundCheckInFlight || memoCheckInFlight || restoreInFlight) return;
    backgroundCheckInFlight = true;
    renderSyncStatus();
    try {
      if (initialSyncNeeded) {
        // Confirm that the backend is reachable before attempting a fresh
        // boot. A failed pull must not trigger uploads or a reload loop.
        await pullAll();
        if (!isUserTyping()) location.reload();
        return;
      }
      await awaitPendingPushes();
      const differs = await remoteDiffersFromLocal();
      if (!Object.keys(pending).length && !Object.keys(inFlightPushes).length) syncError = false;
      renderSyncStatus();
      if (!differs) {
        if (!Object.keys(pending).length && !Object.keys(inFlightPushes).length) lastConfirmedSyncAt = Date.now();
        return;
      }
      // ここで一度差分ありと出ても即リロードしない: 直前のawaitPendingPushes
      // でこのタブのpushは確実に完了させているとはいえ、pull自体が読み取り
      // 用の別リクエストである以上、サーバー側の反映タイミング次第で
      // ごく短い間だけ実際より古い値を読んでしまう可能性を完全には排除
      // できない。少し間を置いてもう一度確認し、2回とも差分ありの場合に
      // 限ってリロードすることで、そうした瞬間的なズレによる誤反応を防ぐ。
      await new Promise((r) => setTimeout(r, 1500));
      if (!(await remoteDiffersFromLocal())) return;
      if (isUserTyping()) return; // 次のtick/タブ復帰時に再チェック
      // ここで initialSync() を呼んでから reload しない: await を挟むと、
      // その間に script.js の毎秒自動保存(このタブに残っている古い
      // メモリ上のstateをそのままlocalStorageへ書き戻す処理)が割り込み、
      // 今まさに書いたはずの最新値を古い値で上書きしてしまう競合が起き
      // うる。reload()自体は新しいページの起動シーケンス
      // (AppSyncReady → initialSync())で改めて最新値を取り込むので、
      // ここでは即座にreloadするだけでよい。
      location.reload();
    } catch (err) {
      syncError = true;
      log("background sync check failed", err);
    } finally {
      backgroundCheckInFlight = false;
      renderSyncStatus();
    }
  }

  // client.auth.getSession()は、端末をしばらく放置した後(セッションの
  // 更新が必要になるタイミングなど)、ネットワークの状態やSupabase-js内部
  // のロック待ちが原因で、応答が永久に返ってこないことがある。ここが
  // 止まるとinit()自体も完了しないため、以降のonAuthStateChange登録や
  // 定期的な同期チェックすら始まらず、同期機能全体が固まったままになって
  // しまう。一定時間で諦めて未サインイン扱いとして進めることで、少なくとも
  // アプリ本体の初期描画(script.js側のAppSyncReady待ちタイムアウト)を
  // 塞がないようにする。
  const SESSION_FETCH_TIMEOUT_MS = 6000;
  async function getSessionWithTimeout() {
    let timeout;
    try {
      const result = await Promise.race([
        client.auth.getSession(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Session check timed out")), SESSION_FETCH_TIMEOUT_MS);
        }),
      ]);
      if (result.error) throw result.error;
      return result.data.session;
    } finally {
      clearTimeout(timeout);
    }
  }

  function retrySessionCheck() {
    if (session || authChecking || !syncError || !client || scopeMismatch) return;
    authChecking = true;
    renderSyncStatus();
    return getSessionWithTimeout().then((newSession) => {
      if (session || scopeMismatch) return;
      session = newSession;
      syncError = false;
      if (!scopeChosen || userIdOf(newSession) !== scopeUserId) requestAccountReload();
    }).catch((err) => {
      log("session retry failed", err);
    }).finally(() => {
      authChecking = false;
      renderSyncStatus();
    });
  }

  async function init() {
    if (!configured) {
      // An explicitly local-only installation can always open the guest
      // profile. A CDN failure is different: never guess a prior account's
      // identity or silently present unrelated guest data to that user.
      if (libraryMissing && couldHaveSignedInSession()) {
        showAccountGate(LIBRARY_BLOCKED_MESSAGE);
      } else {
        chooseScope(null);
      }
      authChecking = false;
      renderSyncStatus();
      return;
    }
    client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    renderSyncStatus();
    let bootAuthEvent;
    let bootAuthEventSeen = false;
    let bootAuthPending = true;
    // Do not await Supabase calls inside onAuthStateChange: the callback
    // holds an auth lock in supabase-js. Schedule database work afterward.
    client.auth.onAuthStateChange((_event, newSession) => {
      if (bootAuthPending) {
        bootAuthEvent = newSession;
        bootAuthEventSeen = true;
        return;
      }
      session = newSession;
      const nextUser = userIdOf(newSession);
      if (!scopeChosen || nextUser !== scopeUserId) {
        initialSyncNeeded = true;
        lastConfirmedSyncAt = null;
        requestAccountReload();
      }
      renderSyncStatus();
    });
    setInterval(() => {
      if (USAGE_STATS_ENABLED && document.visibilityState === "visible") recordUsage(false);
      if (session) checkForRemoteUpdates();
      else retrySessionCheck();
    }, BACKGROUND_SYNC_CHECK_MS);
    setInterval(checkForMemoUpdates, MEMO_POLL_MS);
    try {
      const newSession = await getSessionWithTimeout();
      session = bootAuthEventSeen ? bootAuthEvent : newSession;
      chooseScope(userIdOf(session));
      rememberVerifiedAuthPresence(userIdOf(session));
      syncError = false;
    } catch (err) {
      log("session check failed", err);
      syncError = true;
      // A failed session check is ambiguous even if an earlier auth
      // event supplied a cached session. Do not open either profile.
      session = null;
    } finally {
      bootAuthPending = false;
      authChecking = false;
      renderSyncStatus();
    }
    if (accountMatchesScope()) await initialSync();
    else if (scopeChosen && scopeUserId === null && gateVisible) requestAccountReload();
  }

  const ready = init().catch((err) => {
    authChecking = false;
    syncError = true;
    log("init failed", err);
    renderSyncStatus();
  });

  window.AppSyncReady = ready;
  window.AppSync = {
    isConfigured: () => configured,
    isLibraryMissing: () => libraryMissing,
    isSignedIn: () => accountMatchesScope(),
    userEmail: () => accountMatchesScope() ? (session.user.email || null) : null,
    // Call after every localStorage.setItem for one of the six keys above —
    // a no-op when sync isn't configured or no one is signed in.
    markDirty(syncKey, value) {
      // Still record edits under the immutable old profile if another
      // tab signs out during a local save; sending is separately guarded.
      if (!configured || !scopeUserId || !hasEstablishedProfile()) return;
      // script.js は実行中タイマーの有無に関わらず毎秒1回save*()を呼ぶ
      // (クラッシュ時の保険)ため、ここで中身が前回と全く同じ(=本当は
      // 何も変わっていない)呼び出しを弾かないと、「編集した」印
      // (editedAt)が実質ずっと更新され続けてしまう。その状態だと、次に
      // この端末を開いた時にinitialSync()が「まだ端末側の編集がpushし
      // 切れていない」と誤認してクラウド側の最新値を取り込まず、代わりに
      // この端末の(他の端末での更新を知らない)古いローカル値でクラウドを
      // 上書きしてしまい、結果的に別端末で追加したはずの最優先/今日中
      // タスクなどが同期されず消えたように見える不具合の原因だった。
      let json;
      try {
        json = JSON.stringify(value);
      } catch {
        json = undefined; // couldn't stringify — fall through and mark dirty as before
      }
      if (json !== undefined) {
        if (lastMarkedJson[syncKey] === json) return; // 前回と同一 — 実質無変更
        lastMarkedJson[syncKey] = json;
      }
      markEdited(syncKey);
      if (isMemo(syncKey)) bumpMemo(syncKey);
      // Copy the saved JSON, not a live object that subsequent UI edits can mutate.
      pending[syncKey] = json === undefined ? value : JSON.parse(json);
      schedulePush(syncKey);
      renderSyncStatus();
    },
    registerMemoView(view) { memoView = view; },
    recordEdit,
    usageAvailable,
    hasUsageConsent,
    setUsageConsent,
    // Same guarded path as the periodic/background check; no new writes
    // unless an edit was already queued (or initial sync is required).
    syncNow() {
      if (session) return checkForRemoteUpdates();
      return retrySessionCheck();
    },
    // Offline emergency copy. This explicitly describes the device, not
    // the cloud account; no network call or localStorage change.
    deviceArchive() {
      if (!scopeChosen || scopeMismatch || !hasEstablishedProfile()) return null;
      const records = readRecoveryDeviceRows();
      if (!records.length) return null;
      return JSON.stringify({ format: "schedule-for-singletask-recovery", version: 1,
        source: "device-local", ...(scopeUserId ? { accountId: scopeUserId } : {}),
        exportedAt: new Date().toISOString(), records }, null, 2);
    },
    previousGenerationArchive() {
      if (!SYNC_GENERATION_PROTOCOL || !accountMatchesScope() || scopeGeneration === null) return null;
      const base = generationAccountPrefix() + "generation:";
      const prefixes = new Map();
      const legacy = PROFILE_PREFIX + "account:" + encodeURIComponent(scopeUserId) + ":";
      prefixes.set(legacy, "before-generation-protocol");
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (typeof key !== "string" || !key.startsWith(base)) continue;
        const generation = key.slice(base.length).split(":")[0];
        if (!validGeneration(generation) || BigInt(generation) >= BigInt(scopeGeneration)) continue;
        prefixes.set(generationStoragePrefix(generation), generation);
      }
      const profiles = [];
      for (const [prefix, generation] of prefixes) {
        const records = readRecoveryDeviceRows(prefix);
        if (!records.length) continue;
        const rawMeta = localStorage.getItem(prefix + SYNC_META_KEY);
        profiles.push({ generation, records, syncMetadata: rawMeta });
      }
      if (!profiles.length) return null;
      return JSON.stringify({ format: "schedule-for-singletask-recovery", version: 1,
        source: "previous-device-generations", accountId: scopeUserId,
        currentGeneration: scopeGeneration, exportedAt: new Date().toISOString(), profiles }, null, 2);
    },
    // The response is a fixed aggregate object or null. Discard stale
    // responses at account boundaries and fail closed when not authorized.
    async getUsageSummary() {
      if (!usageAvailable()) return null;
      try {
        const { data, error } = await client.rpc("singletask_usage_summary_v1");
        if (error || !usageAvailable() || !data || typeof data !== "object") return null;
        const keys = ["today", "last7", "last30", "editedToday"];
        if (Object.keys(data).length !== keys.length ||
            !keys.every(key => Number.isSafeInteger(data[key]) && data[key] >= 0) ||
            data.editedToday > data.today || data.today > data.last7 || data.last7 > data.last30) return null;
        return Object.fromEntries(keys.map(key => [key, data[key]]));
      } catch { return null; }
    },
    // 設定ページ「バックアップ履歴」パネル用: Supabase側でpg_cronが1日
    // 1回自動保存しているapp_data_snapshots(直近90日分、schema.sql参照)
    // から、この端末がサインインしているアカウント自身の分だけを読む。
    // 日付一覧(新しい順、重複無し)を返す — 実際の中身はgetSnapshot()で
    // 選ばれた日付ごとに取りに行く(一覧表示のたびに全件は読まない)。
    async listSnapshotDates() {
      if (!configured || !client || !accountMatchesScope()) return null;
      const userId = session.user.id;
      try {
        const seen = new Set();
        const dates = [];
        let before = null;
        // A day's backup contains multiple rows. Page by the oldest date,
        // not by row offset, so the API row limit cannot hide older days.
        while (true) {
          let query = client
            .from("app_data_snapshots")
            .select("snapshot_date")
            .eq("user_id", userId)
            .order("snapshot_date", { ascending: false })
            .limit(500);
          if (before !== null) query = query.lt("snapshot_date", before);
          const { data, error } = await query;
          if (error) throw error;
          if (!accountMatchesScope() || session.user.id !== userId) return null;
          if (!Array.isArray(data)) throw new Error("Invalid backup history response");
          if (data.length === 0) return dates;
          for (const row of data) {
            if (!seen.has(row.snapshot_date)) {
              seen.add(row.snapshot_date);
              dates.push(row.snapshot_date);
            }
          }
          const oldest = data[data.length - 1].snapshot_date;
          if (!oldest || (before !== null && oldest >= before)) {
            throw new Error("Backup history pagination did not advance");
          }
          before = oldest;
        }
      } catch (err) {
        log("snapshot dates fetch failed", err);
        return null;
      }
    },
    // 指定した日付(snapshot_date、"YYYY-MM-DD")のスナップショット本体
    // (key/value/captured_atの配列)を返す。
    async getSnapshot(snapshotDate) {
      if (!configured || !client || !accountMatchesScope()) return null;
      if (typeof snapshotDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(snapshotDate)) return null;
      const userId = session.user.id;
      try {
        const { data, error } = await client
          .from("app_data_snapshots")
          .select("key, value, captured_at")
          .eq("user_id", userId)
          .eq("snapshot_date", snapshotDate);
        if (error) throw error;
        if (!accountMatchesScope() || session.user.id !== userId || !Array.isArray(data)) return null;
        const keys = new Set();
        for (const row of data) {
          if (!row || typeof row.key !== "string" || keys.has(row.key) ||
              !Object.prototype.hasOwnProperty.call(row, "value")) throw new Error("Invalid snapshot response");
          keys.add(row.key);
        }
        return data;
      } catch (err) {
        log("snapshot fetch failed", err);
        return null;
      }
    },
    // Restoration preparation is read-only: compare whole data categories
    // against today's cloud copy, without touching app_data or localStorage.
    async getRecoveryPreview(snapshotDate) {
      if (!accountMatchesScope()) return null;
      const userId = session.user.id;
      const rows = await window.AppSync.getSnapshot(snapshotDate);
      if (rows === null || !accountMatchesScope() || session.user.id !== userId) return null;
      let currentRows = null;
      try {
        const current = await fetchAllRows();
        if (!accountMatchesScope() || session.user.id !== userId) return null;
        currentRows = Object.entries(current).map(([key, row]) => ({ key, value: row.value, updated_at: row.updated_at }));
      } catch (err) {
        log("recovery comparison failed", err);
      }
      if (!accountMatchesScope() || session.user.id !== userId) return null;
      const changes = [];
      if (currentRows !== null) {
        const before = new Map(rows.map(row => [row.key, row.value]));
        const after = new Map(currentRows.map(row => [row.key, row.value]));
        for (const key of new Set([...before.keys(), ...after.keys()])) {
          const status = !before.has(key) ? "current-only" : !after.has(key) ? "backup-only" :
            canonicalJson(before.get(key)) === canonicalJson(after.get(key)) ? "same" : "changed";
          changes.push({ key, status });
        }
      }
      return { userId, generation: scopeGeneration, snapshotDate, rows, currentRows, changes, comparedAt: new Date().toISOString() };
    },
    recoveryPlan(preview) {
      if (!accountMatchesScope() || !preview || session.user.id !== preview.userId ||
          !Array.isArray(preview.rows) || !preview.rows.length || !Array.isArray(preview.currentRows)) return null;
      return makeRecoveryPlan(preview);
    },
    // Stage a read-only recovery package. Re-read both versions instead of
    // reusing a potentially stale settings-screen comparison. Never call
    // syncNow(), markDirty(), or any server write here.
    async prepareRecovery(preview) {
      if (!accountMatchesScope() || !preview || session.user.id !== preview.userId ||
          !Array.isArray(preview.rows) || !preview.rows.length || !Array.isArray(preview.currentRows)) {
        return { status: "unavailable" };
      }
      const userId = session.user.id;
      try {
        const fresh = await window.AppSync.getRecoveryPreview(preview.snapshotDate);
        if (!accountMatchesScope() || session.user.id !== userId || !fresh ||
            !Array.isArray(fresh.currentRows)) return { status: "unavailable" };
        if (!recoveryRowsEqual(preview.rows, fresh.rows, "captured_at") ||
            !recoveryRowsEqual(preview.currentRows, fresh.currentRows, "updated_at")) {
          return { status: "changed", preview: fresh };
        }
        const plan = makeRecoveryPlan(fresh);
        const deviceRows = readRecoveryDeviceRows();
        const cloud = new Map(fresh.currentRows.map(row => [row.key, row.value]));
        const unsent = Object.keys(LOCAL_KEY_MAP).filter(key =>
          Object.prototype.hasOwnProperty.call(pending, key) ||
          Object.prototype.hasOwnProperty.call(inFlightPushes, key) || hasUnsyncedLocalEdit(key));
        const deviceDifferences = deviceRows.filter(row => row.parseError || !cloud.has(row.key) ||
          canonicalJson(row.value) !== canonicalJson(cloud.get(row.key))).map(row => row.key);
        const syncBusy = authChecking || initialSyncNeeded || syncError || !!syncInFlight || backgroundCheckInFlight ||
          (restoreEnabled() && pendingRestoreRequests().length > 0);
        const conflicts = readConflictCopies(userId);
        const pendingRows = Object.entries(pending).map(([key, value]) => ({ key, value }));
        const archive = JSON.stringify({
          format: "schedule-for-singletask-recovery", version: 1, source: "pre-restore-preparation",
          accountId: userId, snapshotDate: fresh.snapshotDate, exportedAt: new Date().toISOString(),
          // This is a safety copy, NOT a server-authorized restore token.
          restored: false, comparedAt: fresh.comparedAt, currentCloud: fresh.currentRows,
          selectedBackup: fresh.rows, deviceLocal: deviceRows, deviceConflicts: conflicts, pendingEdits: pendingRows,
          plan, checks: { unsent, deviceDifferences, syncBusy },
        }, null, 2);
        return { status: "prepared", plan, unsent, deviceDifferences, syncBusy, archive };
      } catch (err) {
        log("recovery preparation failed", err);
        return { status: "unavailable" };
      }
    },
    restorationEnabled: restoreEnabled,
    pendingRestoreRequests,
    // Explicit, non-retrying mutation; the server compares the exact
    // displayed data again in the same transaction as backup + restoration.
    async executeRecovery(preview, confirmed) {
      if (!restoreEnabled() || confirmed !== true || restoreInFlight || !preview ||
          preview.userId !== scopeUserId || preview.generation !== scopeGeneration) return { status: "blocked" };
      const userId = scopeUserId, generation = scopeGeneration;
      let marker = null, dispatched = false;
      try {
        if (pendingRestoreRequests().length || !hasEstablishedProfile()) return { status: "blocked" };
        restoreInFlight = true;
        renderSyncStatus();
        // Re-check data and device state without ever flushing edits.
        const prepared = await window.AppSync.prepareRecovery(preview);
        if (!accountMatchesScope() || scopeUserId !== userId || scopeGeneration !== generation) return { status: "blocked" };
        if (prepared.status !== "prepared") return prepared;
        if (prepared.plan.invalid.length || prepared.plan.incomplete.length ||
            prepared.unsent.length || prepared.deviceDifferences.length || prepared.syncBusy ||
            pendingRestoreRequests().length) return { status: "blocked" };
        if (!prepared.plan.actions.some(row => row.action === "restore")) return { status: "no-changes" };
        if (runningTimer(preview.currentRows.find(row => row.key === "v6")?.value)) return { status: "active-timer" };
        const id = window.crypto?.randomUUID?.();
        if (!validRestoreId(id)) return { status: "blocked" };
        // Persist BEFORE calling RPC, to survive lost response, navigation or reload.
        marker = restoreRequestPrefix() + id;
        localStorage.setItem(marker, JSON.stringify({ requestId: id, snapshotDate: preview.snapshotDate, generation }));
        dispatched = true;
        const { data, error } = await client.rpc("singletask_restore_v2", {
          p_request_id: id, p_generation: generation, p_snapshot_date: preview.snapshotDate,
          p_expected_current: preview.currentRows, p_expected_snapshot: preview.rows, p_confirmed: true,
        });
        if (error || !accountMatchesScope() || scopeUserId !== userId || !data || data.requestId !== id) return { status: "unknown" };
        if (data.status === "restored" && (!validGeneration(data.generation) || BigInt(data.generation) !== BigInt(generation) + 1n)) return { status: "unknown" };
        if (!["restored", "changed", "invalid", "blocked", "no-changes", "active-timer", "cancelled"].includes(data.status)) return { status: "unknown" };
        localStorage.removeItem(marker);
        if (data.status === "restored") restoreResultReload(data.generation);
        return { status: data.status };
      } catch (err) {
        log("restore execution failed", err);
        return { status: dispatched ? "unknown" : "blocked" };
      } finally {
        restoreInFlight = false;
        Object.keys(pending).forEach(key => schedulePush(key));
        renderSyncStatus();
      }
    },
    // Never retry the original write on uncertain response. Explicitly
    // confirm success OR cancel a not-yet-executed request on the server.
    async resolveRecovery(requestId) {
      if (!restoreEnabled() || restoreInFlight || !validRestoreId(requestId) ||
          !pendingRestoreRequests().some(row => row.requestId === requestId)) return {status:"blocked"};
      const userId = scopeUserId, marker = restoreRequestPrefix() + requestId;
      restoreInFlight = true;
      renderSyncStatus();
      try {
        const { data, error } = await client.rpc("singletask_resolve_restore_v2", {p_request_id:requestId});
        if (error || !accountMatchesScope() || scopeUserId !== userId || data?.requestId !== requestId ||
            !["restored","cancelled"].includes(data.status) || (data.status==="restored" && !validGeneration(data.generation))) return {status:"unknown"};
        localStorage.removeItem(marker);
        if (data.status === "restored") restoreResultReload(data.generation);
        return {status:data.status};
      } catch { return {status:"unknown"}; }
      finally {
        restoreInFlight = false;
        Object.keys(pending).forEach(key => schedulePush(key));
        renderSyncStatus();
      }
    },
    async listRestoreBackups() {
      if (!restoreEnabled()) return null;
      const userId = scopeUserId;
      try {
        const {data,error} = await client.rpc("singletask_restore_history_v2");
        if (error || !accountMatchesScope() || scopeUserId !== userId || !Array.isArray(data)) return null;
        return data.filter(row => validRestoreId(row.requestId));
      } catch { return null; }
    },
    async restoreBackupArchive(requestId) {
      if (!restoreEnabled() || !validRestoreId(requestId)) return null;
      const userId = scopeUserId;
      try {
        const {data,error} = await client.rpc("singletask_restore_archive_v2",{p_request_id:requestId});
        if (error || !accountMatchesScope() || scopeUserId !== userId || data?.accountId !== userId ||
            data.requestId !== requestId || !Array.isArray(data.beforeRows)) return null;
        return JSON.stringify(data,null,2);
      } catch { return null; }
    },
    recoveryArchive(preview, source) {
      // Never create an archive for a previously signed-in account.
      if (!accountMatchesScope() || !preview || session.user.id !== preview.userId) return null;
      const records = source === "snapshot" ? preview.rows : source === "current" ? preview.currentRows : null;
      if (!Array.isArray(records) || !records.length) return null;
      return JSON.stringify({
        format: "schedule-for-singletask-recovery", version: 1, source,
        accountId: session.user.id, snapshotDate: source === "snapshot" ? preview.snapshotDate : null,
        comparedAt: preview.comparedAt, exportedAt: new Date().toISOString(), records,
      }, null, 2);
    },
    conflictArchive() {
      if (!accountMatchesScope()) return null;
      const userId = session.user.id;
      try {
        const records = readConflictCopies(userId);
        if (!records.length) return null;
        return JSON.stringify({ format: "schedule-for-singletask-recovery", version: 1,
          source: "device-conflicts", accountId: userId, exportedAt: new Date().toISOString(), records }, null, 2);
      } catch (err) {
        log("conflict export failed", err);
        return null;
      }
    },
    async signIn() {
      if (!client || scopeMismatch || !scopeChosen || scopeUserId || signInInFlight) return;
      signInInFlight = true;
      signInFailed = false;
      renderSyncStatus();
      try {
        // Preserve the app path, but never include query parameters or
        // a previous authentication fragment in the OAuth redirect target.
        const redirectTo = window.location.origin + window.location.pathname;
        const { error } = await client.auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
        if (error) throw error;
      } catch (err) {
        signInFailed = true;
        log("Google sign-in could not start");
      } finally {
        signInInFlight = false;
        renderSyncStatus();
      }
    },
    async signOut() {
      if (!client) return;
      flushAll();
      try {
        const { error } = await client.auth.signOut();
        if (error) throw error;
        session = null;
        requestAccountReload();
      } catch (err) {
        syncError = true;
        log("sign-out failed", err);
        renderSyncStatus();
        if (gateVisible) showAccountGate("ログアウトできませんでした。通信状態を確認して、もう一度お試しください。");
      }
    },
  };

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushAll();
    } else if (document.visibilityState === "visible") {
      if (USAGE_STATS_ENABLED) recordUsage(false);
      // タブに戻ってきたタイミングで、次の定期チェックを待たずに
      // すぐ他端末の更新を確認する。
      if (session) checkForRemoteUpdates();
      else retrySessionCheck();
    }
  });
  document.getElementById("accountGateRetry")?.addEventListener("click", () => location.reload());
  document.getElementById("accountGateLogout")?.addEventListener("click", () => window.AppSync.signOut());
  window.addEventListener("online", () => window.AppSync.syncNow());
  document.getElementById("syncRetryBtn")?.addEventListener("click", () => {
    if (libraryMissing) location.reload();
    else window.AppSync.syncNow();
  });
  window.addEventListener("beforeunload", flushAll);
})();
