(async () => {
  // If sync.js is configured (see its SUPABASE_URL/SUPABASE_ANON_KEY) and a
  // session already exists, it pulls cloud data into localStorage before
  // this resolves, so the very first render below already reflects it.
  // Unconfigured (the default), this resolves immediately — no delay.
  //
  // 久しぶりに開いた端末など、Supabase側のセッション確認
  // (client.auth.getSession())がネットワークや内部ロックの問題で止まって
  // しまうことがあり、その場合AppSyncReadyが永久に解決せず、ここで画面が
  // 丸ごと固まってしまう(設定タブ=HTMLの先頭のまま、どのボタンも反応
  // しない)不具合があった。一定時間待っても終わらなければ諦めて描画を
  // 進める — 同期が後から終わっても、次の自動更新チェック(約45秒おき)で
  // 追って反映される。
  const APP_SYNC_READY_TIMEOUT_MS = 4000;
  await Promise.race([
    window.AppSyncReady || Promise.resolve(),
    new Promise((resolve) => setTimeout(resolve, APP_SYNC_READY_TIMEOUT_MS)),
  ]);

  const dataStorage = window.AppDataStorage;
  // Never fall back to the old shared data keys. If auth is not verified,
  // sync.js displays a recovery/retry gate and the main UI does not load.
  if (!dataStorage || !dataStorage.openView()) {
    if (!dataStorage) {
      document.body.classList.add("account-gated");
      const gate = document.getElementById("accountGate");
      if (gate) gate.hidden = false;
      const message = document.getElementById("accountGateMessage");
      if (message) message.textContent = "安全のため、アカウントの確認が必要です。ページを再読み込みしてください。";
      document.getElementById("accountGateRetry")?.addEventListener("click", () => location.reload());
    }
    return;
  }

  const STORAGE_KEY = "todoStopwatch:v6";
  const HISTORY_KEY = "todoStopwatch:history:v1";
  const DRAFTS_KEY = "todoStopwatch:drafts:v1";
  const PLANS_KEY = "todoStopwatch:plans:v1";
  const SOMEDAY_KEY = "todoStopwatch:someday:v1";
  const DAY_TITLES_KEY = "todoStopwatch:dayTitles:v1";
  const DAY_MARKS_KEY = "todoStopwatch:dayMarks:v1";
  const BRIEFING_MEMO_KEY = "todoStopwatch:briefingMemo:v1";
  const DAILY_NOTES_KEY = "todoStopwatch:dailyNotes:v1";
  // Reserved non-date entry: the existing memo map already merges each
  // entry independently, and account backups already include the entire map.
  const FIXED_MEMO_ENTRY = "__fixedMemo";
  const DAILY_MEMO_TAB_KEY = "todoStopwatch:dailyMemoTab:v1";
  const BRIEFING_MEMO_TAB_KEY = "todoStopwatch:briefingMemoTab:v1";
  const PRIORITY_TASKS_KEY = "todoStopwatch:priorityTasks:v1";
  // 曜日ごとの時間割データ(科目名)自体は他の実データと同じく端末間で
  // 同期する。表示のオン/オフ(ウィークリー/デイリーのボタン)は端末
  // ごとの表示設定として同期しない(時限表示のenabledと同じ扱い)。
  const TIMETABLE_KEY = "todoStopwatch:timetable:v1";
  const TIMETABLE_VISIBLE_KEY = "todoStopwatch:timetableVisible:v1";
  const TIMETABLE_FEATURE_KEY = "todoStopwatch:timetableFeature:v1";
  // 端末ローカルの表示設定(今のところ同期はしない)。
  const PERIOD_SETTINGS_KEY = "todoStopwatch:periodSettings:v1";
  // ウィークリー/デイリーの時間軸に表示する時間帯(例: 7:00〜21:00のみ)。
  // 範囲外の時間はグリッド自体の高さから切り詰めて完全に表示しない
  // (スクロールしても出てこない)。
  const CALENDAR_HOUR_RANGE_KEY = "todoStopwatch:calendarHourRange:v1";
  const WORK_HOURS_KEY = "todoStopwatch:workHours:v1";
  // 「今週中」欄: 週(月曜日の日付文字列)ごとに持つ、階層を持たないフラット
  // なタスク一覧。いつか(無期限)と今日中(その日限定)の中間の置き場。
  const THIS_WEEK_TASKS_KEY = "todoStopwatch:thisWeekTasks:v1";
  // カレンダー系ページの「今週中」「いつか」欄そのものの表示/非表示設定
  // (中身の移動機能自体は非表示時も裏で維持される — タスクページなど別の
  // 場所から引き続き操作できる)。
  const DISPLAY_SETTINGS_KEY = "todoStopwatch:displaySettings:v1";
  // 直近開いていたタブ(設定/タスク/月/週/日/ログ)。他端末の更新を
  // 取り込むための自動リロード(sync.jsのcheckForRemoteUpdates、約45秒
  // ごと)のたびに、このタブへ戻す — 他端末の内容と紐づく話ではなく
  // 「今この端末でどのタブを見ていたか」というこの端末だけのUI状態
  // なので、あえてクラウド同期はしない(LOCAL_KEY_MAPに載せない)。
  const LAST_PAGE_KEY = "todoStopwatch:lastPage:v1";
  // Viewport only: do not put this in the Supabase sync key map.
  const VIEW_MEMORY_KEY = "todoStopwatch:viewMemory:v1";
  const MAX_HISTORY = 60;
  const MAX_COUNT = 40;
  const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function formatDateLabel(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return `${m}/${d}(${WEEKDAYS[dt.getDay()]})`;
  }

  function freshItem(label) {
    return {
      label: label || "",
      elapsedMs: 0,
      running: false,
      startedAt: null,
      planId: null,
      showOnMonthly: false,
      priority: false,
      completed: false,
    };
  }

  function loadState() {
    try {
      const raw = dataStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (
          parsed &&
          typeof parsed.day === "string" &&
          Array.isArray(parsed.items) &&
          parsed.sidework &&
          parsed.interrupt &&
          parsed.chore
        ) {
          if (!Array.isArray(parsed.segments)) parsed.segments = [];
          if (!Array.isArray(parsed.completedTaskHistory)) parsed.completedTaskHistory = [];
          if (!Array.isArray(parsed.taskTimers)) parsed.taskTimers = [];
          if (!Array.isArray(parsed.carriedPlanKeys)) parsed.carriedPlanKeys = [];
          // Items with no linked plan (old free-typed rows, or ones added via
          // the + button) are kept as-is; sortItemsByPlan() groups them after
          // all planned items whenever the list is sorted.
          parsed.items.forEach((it) => {
            if (it.planId === undefined) it.planId = null;
            if (it.showOnMonthly === undefined) it.showOnMonthly = false;
            if (it.priority === undefined) it.priority = false;
          });
          // 予定外タスクのデフォルト名を「予定外タスク」→「予定外」に短縮
          // した際、旧デフォルトのままだった(=一度も自分で名前を変えて
          // いない)既存ユーザーの保存済みラベルだけ、一度だけ新表記へ
          // 移行する — 自分で別の名前に変えていた場合はそのまま触らない。
          if (parsed.chore.label === "予定外タスク") parsed.chore.label = "予定外";
          return parsed;
        }
      }
    } catch (e) {
      // corrupt storage, fall through to defaults
    }
    return {
      day: todayStr(),
      items: [], // items are now meant to come from calendar plans (or the manual + button)
      sidework: freshItem("割込"),
      interrupt: freshItem("割込対応"),
      chore: freshItem("予定外"),
      segments: [],
      completedTaskHistory: [],
      taskTimers: [],
      carriedPlanKeys: [],
    };
  }

  function loadHistory() {
    try {
      const raw = dataStorage.getItem(HISTORY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      // corrupt storage, fall through to empty
    }
    return [];
  }

  function loadDrafts() {
    try {
      const raw = dataStorage.getItem(DRAFTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          // Older versions stored each date as a plain array of label strings.
          // Upgrade those to full item objects so planId links survive.
          Object.keys(parsed).forEach((dateStr) => {
            if (!Array.isArray(parsed[dateStr])) return;
            parsed[dateStr] = parsed[dateStr].map((it) =>
              typeof it === "string"
                ? freshItem(it)
                : {
                    ...it,
                    planId: it.planId ?? null,
                    showOnMonthly: it.showOnMonthly ?? false,
                    priority: it.priority ?? false,
                  }
            );
          });
          return parsed;
        }
      }
    } catch (e) {
      // corrupt storage, fall through to empty
    }
    return {};
  }

  function loadPlans() {
    try {
      const raw = dataStorage.getItem(PLANS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      // corrupt storage, fall through to empty
    }
    return {};
  }

  function loadThisWeekTasks() {
    try {
      const raw = dataStorage.getItem(THIS_WEEK_TASKS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      // corrupt storage, fall through to empty
    }
    return {};
  }

  // ウィークリー/デイリーは互いに独立した表示設定を持つ(以前は1つの
  // 共通設定で両方を制御していた)。旧データ(showThisWeekBox/showSomedayBox
  // がboolean)しか無い場合は、その値をウィークリー/デイリー両方の初期値
  // として引き継ぐ(移行直後にどちらかが急に表示/非表示へ変わらないため)。
  function loadDisplaySettings() {
    try {
      const raw = dataStorage.getItem(DISPLAY_SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          const legacyThisWeek = parsed.showThisWeekBox !== false;
          const legacySomeday = parsed.showSomedayBox !== false;
          return {
            showThisWeekBoxWeekly: parsed.showThisWeekBoxWeekly !== undefined ? parsed.showThisWeekBoxWeekly !== false : legacyThisWeek,
            showThisWeekBoxDaily: parsed.showThisWeekBoxDaily !== undefined ? parsed.showThisWeekBoxDaily !== false : legacyThisWeek,
            showSomedayBoxWeekly: parsed.showSomedayBoxWeekly !== undefined ? parsed.showSomedayBoxWeekly !== false : legacySomeday,
            showSomedayBoxDaily: parsed.showSomedayBoxDaily !== undefined ? parsed.showSomedayBoxDaily !== false : legacySomeday,
            // 「当日中」はウィークリーだけの設定(デイリーは今日中トレイが
            // 常設なのでこの設定の対象外)。
            showUnscheduledBoxWeekly: parsed.showUnscheduledBoxWeekly !== false,
          };
        }
      }
    } catch (e) {
      // corrupt storage, fall through to defaults
    }
    return { showThisWeekBoxWeekly: true, showThisWeekBoxDaily: true, showSomedayBoxWeekly: true, showSomedayBoxDaily: true, showUnscheduledBoxWeekly: true };
  }

  function saveDisplaySettings() {
    dataStorage.setItem(DISPLAY_SETTINGS_KEY, JSON.stringify(displaySettings));
    window.AppSync?.markDirty("displaySettings:v1", displaySettings);
  }

  function loadSomeday() {
    try {
      const raw = dataStorage.getItem(SOMEDAY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        // parentId links a subtask to its parent いつか task; older saves
        // predate this and never set it, so normalize those to top-level.
        if (Array.isArray(parsed)) return parsed.map((t) => ({ ...t, parentId: t.parentId || null }));
      }
    } catch (e) {
      // corrupt storage, fall through to empty
    }
    return [];
  }

  // 日付タイトルは他のカレンダーアプリの複数日イベントのように、開始日
  // 〜終了日の範囲を持てる(時刻・終日設定は持たない、常に日付だけの
  // イベント)。{id, label, start, end} のフラットな配列で保持し、ある
  // 日付に該当するかは start <= dateStr <= end で判定する(dayTitlesForDate
  // 参照)。旧バージョンは {dateStr: string | string[]} の形で保存していた
  // ので、読み込み時に単日(start===end)のエントリへ移行する。
  function loadDayTitles() {
    try {
      const raw = dataStorage.getItem(DAY_TITLES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed
            .filter((e) => e && typeof e.label === "string" && typeof e.start === "string" && typeof e.end === "string")
            .map((e) => ({
              id: e.id || `title_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              label: e.label,
              start: e.start,
              end: e.end,
            }));
        }
        if (parsed && typeof parsed === "object") {
          const migrated = [];
          Object.keys(parsed).forEach((dateStr) => {
            const v = parsed[dateStr];
            const titles = Array.isArray(v) ? v : typeof v === "string" && v ? [v] : [];
            titles.forEach((label) => {
              migrated.push({
                id: `title_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                label,
                start: dateStr,
                end: dateStr,
              });
            });
          });
          return migrated;
        }
      }
    } catch (e) {
      // corrupt storage, fall through to empty
    }
    return [];
  }

  function loadBriefingMemos() {
    try {
      const raw = dataStorage.getItem(BRIEFING_MEMO_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      // corrupt storage, fall through to empty
    }
    return {};
  }

  function loadDailyNotes() {
    try {
      const raw = dataStorage.getItem(DAILY_NOTES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      // corrupt storage, fall through to empty
    }
    return {};
  }

  // 最優先タスクは元々「priorityTasks」という別ストアに保存する、通常の
  // itemとは無関係な階層なしタスクだった。ログの並び順(最優先→
  // スケジュール済み→今日中)を実現するため、通常のitem(item.priority=
  // trueのフラグ付き、時間未定と同様プランIdなし)へ統合した。旧ストアに
  // 残っているデータがあれば、起動時に一度だけ通常のitemへ変換して
  // 吸収し、旧キーは空オブジェクトとして保持する(呼び出し側はensurePriorityTasksArrayForDateの
  // 代わりにensureItemsArrayForDateを使う)。
  function migratePriorityTasksToItems() {
    let raw;
    try {
      raw = dataStorage.getItem(PRIORITY_TASKS_KEY);
    } catch (e) {
      return;
    }
    if (!raw) return;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      parsed = null;
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      let changed = false;
      Object.keys(parsed).forEach((dateStr) => {
        const list = Array.isArray(parsed[dateStr]) ? parsed[dateStr] : [];
        list.forEach((task) => {
          if (!task || typeof task.label !== "string") return;
          const item = freshItem(task.label);
          ensureItemsArrayForDate(dateStr).push(item);
          changed = true;
        });
      });
      if (changed) {
        saveState();
        saveDrafts();
      }
    }
    // The cloud keeps an empty object to mark migration complete. Removing
    // only the local key makes every background check see a difference
    // and reload the whole app even when nobody has edited anything.
    // Keep both sides identical, including during subsequent idle boots.
    dataStorage.setItem(PRIORITY_TASKS_KEY, JSON.stringify({}));
    // 他のsave*()と違い、このキーは書き込むための専用ラッパーを持たない
    // ままここでbareにremoveItemしていたため、クラウド側の(移行前の)古い
    // 値がいつまでも残り続けていた — サインイン中の別端末がリロードする
    // たびにその古い値を「まだ移行されていないデータ」として再度pullして
    // きて、ここでもう一度itemへ変換・追記してしまい、最優先タスクが
    // リロードのたびに増殖する不具合の原因だった。ここでも明示的に空を
    // 同期しておくことで、クラウド側も空に収束させる。
    window.AppSync?.markDirty("priorityTasks:v1", {});
  }

  // 学校の時限表示のデフォルト: 8-9時を0限、9-13時を1-4限、13-14時は
  // 昼休みで表示なし、14-20時を5-10限として、各時間枠の開始〜終了で
  // 振る。設定ページ(時限表示のオン/オフ、各時限ごとの記号・開始/終了
  // 時刻・表示位置(始まり/中間)・個別のオン/オフ)で編集できる。時刻は
  // hour:minuteの組で持ち、minuteは常に5分刻み(0,5,10,...,55)。
  const DEFAULT_PERIOD_SETTINGS = {
    enabled: true,
    periods: [
      { id: "p0", hour: 8, minute: 0, endHour: 9, endMinute: 0, symbol: "0", enabled: true, placement: "middle" },
      { id: "p1", hour: 9, minute: 0, endHour: 10, endMinute: 0, symbol: "1", enabled: true, placement: "middle" },
      { id: "p2", hour: 10, minute: 0, endHour: 11, endMinute: 0, symbol: "2", enabled: true, placement: "middle" },
      { id: "p3", hour: 11, minute: 0, endHour: 12, endMinute: 0, symbol: "3", enabled: true, placement: "middle" },
      { id: "p4", hour: 12, minute: 0, endHour: 13, endMinute: 0, symbol: "4", enabled: true, placement: "middle" },
      { id: "p5", hour: 14, minute: 0, endHour: 15, endMinute: 0, symbol: "5", enabled: true, placement: "middle" },
      { id: "p6", hour: 15, minute: 0, endHour: 16, endMinute: 0, symbol: "6", enabled: true, placement: "middle" },
      { id: "p7", hour: 16, minute: 0, endHour: 17, endMinute: 0, symbol: "7", enabled: true, placement: "middle" },
      { id: "p8", hour: 17, minute: 0, endHour: 18, endMinute: 0, symbol: "8", enabled: true, placement: "middle" },
      { id: "p9", hour: 18, minute: 0, endHour: 19, endMinute: 0, symbol: "9", enabled: true, placement: "middle" },
      { id: "p10", hour: 19, minute: 0, endHour: 20, endMinute: 0, symbol: "10", enabled: true, placement: "middle" },
    ],
  };

  function normalizePeriodMinute(raw) {
    if (!Number.isFinite(raw)) return 0;
    let m = Math.round(raw / 5) * 5;
    if (m < 0) m = 0;
    if (m > 55) m = 55;
    return m;
  }

  // ウィークリー/デイリーの時間軸に表示する時間帯。startMin/endMinは0時
  // からの分数(5分刻み)で、既定は0:00〜24:00(=制限なし、これまで通り
  // 24時間分すべて表示)。壊れたデータ(範囲が1時間未満など)は既定へ
  // 戻す。
  function loadCalendarHourRange() {
    try {
      const raw = dataStorage.getItem(CALENDAR_HOUR_RANGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Number.isFinite(parsed.startMin) && Number.isFinite(parsed.endMin)) {
          const startMin = Math.max(0, Math.min(1435, Math.round(parsed.startMin / 5) * 5));
          const endMin = Math.max(0, Math.min(1440, Math.round(parsed.endMin / 5) * 5));
          if (endMin - startMin >= 60) return { startMin, endMin };
        }
      }
    } catch (e) {
      // corrupt storage, fall through to default
    }
    return { startMin: 0, endMin: 1440 };
  }

  // Work hours are separate from the visible grid range. Opt in so existing
  // users are not assigned a working day or shown additional UI unexpectedly.
  function validWorkHours(value) {
    return !!value && typeof value.enabled === "boolean"
      && Number.isInteger(value.startMin) && Number.isInteger(value.endMin)
      && value.startMin % 5 === 0 && value.endMin % 5 === 0
      && value.startMin >= 0 && value.endMin <= 1440 && value.startMin < value.endMin;
  }

  function loadWorkHours() {
    try {
      const value = JSON.parse(dataStorage.getItem(WORK_HOURS_KEY));
      if (validWorkHours(value)) return { enabled: value.enabled, startMin: value.startMin, endMin: value.endMin };
    } catch (e) {
      // Corrupt local or cloud data falls back to an opt-in default.
    }
    return { enabled: false, startMin: 540, endMin: 1080 };
  }

  // Union every reserved interval, clipped to the working day. Completed
  // plans still occupied their scheduled time; actual stopwatch logs,
  // unscheduled tasks and date-only titles are not planned reservations.
  function workFreeMinutes(range, dayPlans) {
    if (!validWorkHours(range) || !range.enabled) return null;
    const { startMin, endMin } = range;
    const intervals = [];
    for (const plan of dayPlans || []) {
      if (!plan || !Number.isFinite(plan.startMin) || !Number.isFinite(plan.endMin)
          || plan.endMin <= plan.startMin) continue;
      const before = Number.isFinite(plan.beforeBufferMin) ? Math.max(0, plan.beforeBufferMin) : 0;
      const after = Number.isFinite(plan.afterBufferMin) ? Math.max(0, plan.afterBufferMin) : 0;
      const start = Math.max(startMin, plan.startMin - before);
      const end = Math.min(endMin, plan.endMin + after);
      if (end > start) intervals.push([start, end]);
    }
    intervals.sort((a, b) => a[0] - b[0]);
    let occupied = 0, cursor = startMin;
    for (const [start, end] of intervals) {
      if (end <= cursor) continue;
      occupied += end - Math.max(start, cursor);
      cursor = end;
    }
    return Math.max(0, Math.round(endMin - startMin - occupied));
  }

  function clippedWorkHours(range, visible) {
    if (!validWorkHours(range) || !range.enabled) return null;
    const start = Math.max(range.startMin, visible.startMin);
    const end = Math.min(range.endMin, visible.endMin);
    if (end <= start) return null;
    return { start, end, showStart: start === range.startMin, showEnd: end === range.endMin };
  }

  function loadPeriodSettings() {
    try {
      const raw = dataStorage.getItem(PERIOD_SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && Array.isArray(parsed.periods)) {
          return {
            enabled: parsed.enabled !== false,
            periods: parsed.periods
              .filter((p) => p && Number.isFinite(p.hour))
              .map((p) => {
                const hour = Math.max(0, Math.min(23, Math.round(p.hour)));
                const minute = normalizePeriodMinute(p.minute);
                const startMin = hour * 60 + minute;
                // 旧データ(終了時刻を持たない)は開始の60分後をデフォルトの
                // 終了時刻とする。終了が開始以前になっている壊れたデータも
                // 同様に開始+5分へ補正する。
                let endMin = Number.isFinite(p.endHour)
                  ? Math.max(0, Math.min(23, Math.round(p.endHour))) * 60 + normalizePeriodMinute(p.endMinute)
                  : Math.min(23 * 60 + 55, startMin + 60);
                if (endMin <= startMin) endMin = Math.min(23 * 60 + 55, startMin + 5);
                return {
                  // 時間割(曜日ごとの科目名)は時限をidで参照する。この
                  // フィールドを持たない旧データ(時間割機能より前に保存
                  // された時限)には、ここで一度だけ新しいidを振る。
                  id: typeof p.id === "string" && p.id ? p.id : `period_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                  hour,
                  minute,
                  endHour: Math.floor(endMin / 60),
                  endMinute: endMin % 60,
                  symbol: String(p.symbol ?? ""),
                  enabled: p.enabled !== false,
                  placement: p.placement === "start" ? "start" : "middle",
                };
              }),
          };
        }
      }
    } catch (e) {
      // corrupt storage, fall through to defaults
    }
    return { enabled: true, periods: DEFAULT_PERIOD_SETTINGS.periods.map((p) => ({ ...p })) };
  }

  // 曜日ごとの時間割: { [weekday(0=日..6=土, Date.getDay()と同じ)]: {
  // [periodId]: "科目名" } }。
  function loadTimetable() {
    try {
      const raw = dataStorage.getItem(TIMETABLE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      // corrupt storage, fall through to empty
    }
    return {};
  }

  // 時間割の表示オン/オフは日付ごとに独立して持つ(ウィークリーで複数日を
  // 同時に見るときも、日ごとに個別のオン/オフができるように) — 端末ごとの
  // 表示設定なので同期しない。{ [dateStr]: true } のみを保持し、オフは
  // キー自体を持たないことで表す(触っていない日は常にオフがデフォルト)。
  function loadTimetableVisibleDates() {
    try {
      const raw = dataStorage.getItem(TIMETABLE_VISIBLE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      // corrupt storage, fall through to empty
    }
    return {};
  }

  let state = loadState();
  let history = loadHistory();
  let drafts = loadDrafts();
  let plans = loadPlans();
  let someday = loadSomeday(); // tasks with no day or time assigned yet ("いつか")
  let thisWeekTasks = loadThisWeekTasks(); // { [その週の月曜日]: [{label, memo}, ...] } ("今週中")
  // day titles are a label on the DATE itself (e.g. "旅行"), distinct from
  // any plan or task placed on that date — a flat array of {id, label,
  // start, end}, since one title can span a range of dates (no time-of-day
  // or all-day setting, always date-only).
  let dayTitles = loadDayTitles();
  // Independent date decorations; never modify task, title or work-hour data.
  let dayMarks = {};
  try {
    const saved = JSON.parse(dataStorage.getItem(DAY_MARKS_KEY) || "{}");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      dayMarks = Object.fromEntries(Object.entries(saved).filter(([date, mark]) =>
        /^\d{4}-\d{2}-\d{2}$/.test(date) && ["holiday", "paidLeave"].includes(mark)));
    }
  } catch {}
  // デイリーページ上部のブリーフィングメモ、およびスケジュール欄右半分の
  // 自由記述メモ。どちらも表示中の日付(dateStr)をキーに持つ。
  let briefingMemos = loadBriefingMemos();
  let dailyNotes = loadDailyNotes();
  let periodSettings = loadPeriodSettings();
  let timetable = loadTimetable();
  let timetableVisibleDates = loadTimetableVisibleDates();
  // New users opt in; existing timetable users keep their configured workflow.
  // Feature visibility is a browser display preference, not schedule data.
  function timetableFeatureDefault(saved, timetableData, visibleDates) {
    if (saved === "1" || saved === "0") return saved === "1";
    return Object.values(visibleDates).some(Boolean) ||
      Object.values(timetableData).some(day => day && typeof day === "object" &&
        Object.values(day).some(subject => typeof subject === "string" && subject.trim()));
  }
  let timetableFeatureEnabled = timetableFeatureDefault(
    localStorage.getItem(TIMETABLE_FEATURE_KEY), timetable, timetableVisibleDates);

  let displaySettings = loadDisplaySettings();
  let calendarHourRange = loadCalendarHourRange();
  let workHours = loadWorkHours();

  function saveState() {
    dataStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    window.AppSync?.markDirty("v6", state);
  }

  function saveHistory() {
    dataStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    window.AppSync?.markDirty("history:v1", history);
  }

  function saveDrafts() {
    dataStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
    window.AppSync?.markDirty("drafts:v1", drafts);
  }

  function savePlans() {
    dataStorage.setItem(PLANS_KEY, JSON.stringify(plans));
    window.AppSync?.markDirty("plans:v1", plans);
  }

  function saveSomeday() {
    dataStorage.setItem(SOMEDAY_KEY, JSON.stringify(someday));
    window.AppSync?.markDirty("someday:v1", someday);
  }

  function saveThisWeekTasks() {
    dataStorage.setItem(THIS_WEEK_TASKS_KEY, JSON.stringify(thisWeekTasks));
    window.AppSync?.markDirty("thisWeekTasks:v1", thisWeekTasks);
  }

  function itemsArrayForWeek(weekStart) {
    return thisWeekTasks[weekStart] || [];
  }

  function ensureItemsArrayForWeek(weekStart) {
    if (!thisWeekTasks[weekStart]) thisWeekTasks[weekStart] = [];
    return thisWeekTasks[weekStart];
  }

  function persistItemsForWeek(weekStart) {
    if (thisWeekTasks[weekStart] && !thisWeekTasks[weekStart].length) delete thisWeekTasks[weekStart];
    saveThisWeekTasks();
  }

  function saveDayMarks() {
    dataStorage.setItem(DAY_MARKS_KEY, JSON.stringify(dayMarks));
    window.AppSync?.markDirty("dayMarks:v1", dayMarks);
  }

  function saveDayTitles() {
    dataStorage.setItem(DAY_TITLES_KEY, JSON.stringify(dayTitles));
    window.AppSync?.markDirty("dayTitles:v1", dayTitles);
  }

  function saveBriefingMemos() {
    dataStorage.setItem(BRIEFING_MEMO_KEY, JSON.stringify(briefingMemos));
    window.AppSync?.markDirty("briefingMemo:v1", briefingMemos);
  }

  function saveDailyNotes() {
    dataStorage.setItem(DAILY_NOTES_KEY, JSON.stringify(dailyNotes));
    window.AppSync?.markDirty("dailyNotes:v1", dailyNotes);
  }

  // 時限(各時限の開始/終了時刻や記号)は時間割(曜日ごとの科目名、
  // timetable:v1)が時限idで参照する実データなので、こちらも同期する
  // ―― 以前は「端末ごとの表示設定」と誤って扱いここを同期しておらず、
  // 別端末(や別オリジンのミラー)では時間割の科目名だけが同期されて
  // 時限定義が無いまま=登録した時間割が消えて見える不具合だった。
  function savePeriodSettings() {
    dataStorage.setItem(PERIOD_SETTINGS_KEY, JSON.stringify(periodSettings));
    window.AppSync?.markDirty("periodSettings:v1", periodSettings);
  }

  function saveCalendarHourRange() {
    dataStorage.setItem(CALENDAR_HOUR_RANGE_KEY, JSON.stringify(calendarHourRange));
    window.AppSync?.markDirty("calendarHourRange:v1", calendarHourRange);
  }

  function saveWorkHours() {
    dataStorage.setItem(WORK_HOURS_KEY, JSON.stringify(workHours));
    window.AppSync?.markDirty("workHours:v1", workHours);
  }

  function saveTimetable() {
    dataStorage.setItem(TIMETABLE_KEY, JSON.stringify(timetable));
    window.AppSync?.markDirty("timetable:v1", timetable);
  }

  // 端末ごとの表示設定なので、他の設定と違いデバイス間の同期はしない。
  function saveTimetableVisibleDates() {
    dataStorage.setItem(TIMETABLE_VISIBLE_KEY, JSON.stringify(timetableVisibleDates));
  }

  function isTimetableVisibleForDate(dateStr) {
    return timetableFeatureEnabled && !!timetableVisibleDates[dateStr];
  }

  // 時間割は「今日は午前のみ」「短縮日課」「木曜だけど月曜時間割」のような
  // 例外に対応できるよう、読み取り専用の背景表示ではなく通常の予定と全く
  // 同じもの(編集・移動・削除ができる)として追加する。オンにした時点の
  // 時間割データをその日の予定として書き込むだけの一度きりの操作で、
  // その後は普通の予定として扱われる — トグル自体は「今この状態を保存
  // している/していない」を表すフラグではなく、あくまでON/OFFのボタン
  // 操作そのもの。
  //
  // オフにした時は、時間割から追加されて以来一度も編集(改名/移動/
  // リサイズ)されていないもの(plan.fromTimetable)だけをまとめて削除する
  // — 手を加えた予定はもう独立した普通の予定なので残る。再度オンにすると
  // (残っている編集済みのものと重複する可能性はあるが)その時点の時間割
  // データからまた追加される。
  function addTimetablePlansForDate(dateStr) {
    const weekday = parseDateStr(dateStr).getDay();
    const dayTimetable = timetable[weekday] || {};
    let changed = false;
    periodSettings.periods.forEach((period) => {
      if (!period.enabled) return;
      const subject = dayTimetable[period.id];
      if (!subject) return;
      const startMin = period.hour * 60 + period.minute;
      const endMin = period.endHour * 60 + period.endMinute;
      const id = `plan_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      addPlan(dateStr, { id, label: subject, startMin, endMin, fromTimetable: true });
      const item = freshItem(subject);
      item.planId = id;
      ensureItemsArrayForDate(dateStr).push(item);
      changed = true;
    });
    if (changed) {
      sortItemsByPlan(dateStr);
      persistItemsForDate(dateStr);
      refreshTimerIfShowing(dateStr);
    }
  }

  function removeUneditedTimetablePlansForDate(dateStr) {
    const untouched = plansForDate(dateStr).filter((p) => p.fromTimetable);
    if (!untouched.length) return;
    untouched.forEach((plan) => {
      removePlan(dateStr, plan.id);
      const items = itemsArrayForDate(dateStr);
      const idx = items.findIndex((it) => it.planId === plan.id);
      if (idx < 0) return;
      if (items[idx].elapsedMs > 0 || items[idx].running) {
        // real recorded time exists: keep the item as a record, just unlink it
        items[idx].planId = null;
      } else {
        items.splice(idx, 1);
      }
    });
    sortItemsByPlan(dateStr);
    persistItemsForDate(dateStr);
    refreshTimerIfShowing(dateStr);
  }

  function toggleTimetableVisibleForDate(dateStr) {
    if (!timetableFeatureEnabled) return;
    captureUndoSnapshot();
    if (timetableVisibleDates[dateStr]) {
      delete timetableVisibleDates[dateStr];
      removeUneditedTimetablePlansForDate(dateStr);
    } else {
      timetableVisibleDates[dateStr] = true;
      addTimetablePlansForDate(dateStr);
    }
    saveTimetableVisibleDates();
  }

  // dayTitles(配列)のうち、この日付が start〜end の範囲に含まれるものだけ
  // を返す — デイリーや印刷用の従来の縦積み表示にも使用する。
  function dayTitleEntriesForDate(dateStr) {
    return dayTitles.filter((e) => e.start <= dateStr && dateStr <= e.end);
  }

  // Lay out each actual entry, not each name. Inclusive date intervals
  // sharing a date must use different lanes; non-overlapping ones may share
  // a lane. Clip to the currently displayed dates (including 5-day weeks).
  function layoutDayTitleSpans(entries, dates, maxLanes, includeSingles = false) {
    const candidates = entries.map((entry, order) => {
      const from = dates.findIndex(date => entry.start <= date && date <= entry.end);
      if (from < 0) return null;
      let to = from;
      while (to + 1 < dates.length && dates[to + 1] <= entry.end) to++;
      return { entry, order, from, to, continuesStart: entry.start < dates[from], continuesEnd: entry.end > dates[to] };
    }).filter(Boolean);
    if (!includeSingles && !candidates.some(({entry}) => entry.start !== entry.end)) return null;
    candidates.sort((a,b) => a.from - b.from || a.entry.start.localeCompare(b.entry.start) ||
      b.to - a.to || b.entry.end.localeCompare(a.entry.end) || a.order - b.order);
    const laneEnds = [], slots = dates.map(() => []), hidden = dates.map(() => 0), segments = [];
    for (const candidate of candidates) {
      let lane = laneEnds.findIndex(end => end < candidate.from);
      if (lane === -1) lane = laneEnds.length;
      laneEnds[lane] = candidate.to;
      const segment = { ...candidate, lane };
      if (lane < maxLanes) segments.push(segment);
      for (let i = candidate.from; i <= candidate.to; i++) {
        if (lane < maxLanes) slots[i][lane] = segment;
        else hidden[i]++;
      }
    }
    return { dates, slots, hidden, segments };
  }

  function createDayTitleElement(entry, drag, band = false) {
    const titleEl = document.createElement(band ? "button" : "span");
    if (band) titleEl.type = "button";
    titleEl.className = "mc-day-title";
    titleEl.dataset.dayTitleId = entry.id;
    titleEl.textContent = entry.label;
    titleEl.title = (entry.start === entry.end ? "" : `${entry.start}〜${entry.end}・`) +
      (drag ? "タップして編集、長押ししてスケジュールへコピー" : "タップしてタイトルを編集");
    if (drag) {
      titleEl.addEventListener("pointerdown", e => startDayTitleDrag(e, titleEl, entry));
      titleEl.addEventListener("click", e => e.stopPropagation());
      if (band) titleEl.addEventListener("keydown", e => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault(); e.stopPropagation(); editDayTitleEntry(entry);
      });
    } else {
      titleEl.addEventListener("click", e => { e.stopPropagation(); editDayTitleEntry(entry); });
    }
    return titleEl;
  }

  function createDayTitleAdd(dateStr, hasTitles) {
    const addEl = document.createElement("span");
    addEl.className = "mc-day-title empty";
    addEl.textContent = "+";
    addEl.title = hasTitles ? "タップしてタイトルを追加" : "タップして日付にタイトルを追加";
    addEl.addEventListener("click", e => { e.stopPropagation(); addDayTitle(dateStr); });
    return addEl;
  }

  // Each column reserves just its occupied lanes. Multi-date bars sit in
  // a separate, pointer-transparent row layer, whereas local single-date
  // titles and the original + control stay inside their own date cell.
  function appendDayTitleTracks(container, layout, index, drag) {
    const stack = document.createElement("div");
    stack.className = "mc-title-stack";
    const slots = layout.slots[index];
    for (let i = 0; i < slots.length; i++) {
      const slot = document.createElement("div");
      slot.className = "mc-title-track";
      const segment = slots[i];
      if (segment && segment.entry.start === segment.entry.end) {
        slot.appendChild(createDayTitleElement(segment.entry, drag));
      }
      stack.appendChild(slot);
    }
    const addRow = document.createElement("div");
    addRow.className = "mc-title-controls";
    const dateStr = layout.dates[index];
    addRow.appendChild(createDayTitleAdd(dateStr, slots.length || layout.hidden[index]));
    const count = layout.hidden[index];
    if (count) {
      const more = document.createElement("span");
      more.className = "mc-day-title mc-title-overflow";
      more.textContent = `+${count}`;
      more.title = `ほか${count}件の日付タイトルをデイリーで表示`;
      more.setAttribute("aria-label", more.title);
      more.addEventListener("click", e => { e.stopPropagation(); jumpDailyToDate(dateStr); });
      addRow.appendChild(more);
    }
    stack.appendChild(addRow);
    container.appendChild(stack);
    return slots.length + 1;
  }

  function positionDayTitleSpanLayer(container) {
    const layer = container.querySelector(":scope > .mc-title-span-layer");
    const stack = container.querySelector(".mc-title-stack");
    if (!layer || !stack) return;
    const bounds = container.getBoundingClientRect();
    if (!bounds.height) return;
    layer.style.top = `${stack.getBoundingClientRect().top - bounds.top}px`;
  }

  function appendDayTitleSpanLayer(container, layout, drag, month = null) {
    if (!layout?.segments.some(({entry}) => entry.start !== entry.end)) return;
    const layer = document.createElement("div");
    layer.className = "mc-title-span-layer";
    layer.style.setProperty("--title-columns", layout.dates.length);
    for (const segment of layout.segments) {
      const {entry, from, to, lane, continuesStart, continuesEnd} = segment;
      if (entry.start === entry.end) continue;
      const bar = createDayTitleElement(entry, drag, true);
      bar.classList.add("mc-title-span");
      bar.dataset.spanFrom = layout.dates[from];
      bar.dataset.spanTo = layout.dates[to];
      bar.dataset.continuesStart = String(continuesStart);
      bar.dataset.continuesEnd = String(continuesEnd);
      bar.setAttribute("aria-label", `${entry.label}、${entry.start}から${entry.end}`);
      if (month && !layout.dates.slice(from, to + 1).some(date => date.startsWith(month))) bar.classList.add("other-month");
      bar.style.gridColumn = `${from + 1} / ${to + 2}`;
      bar.style.gridRow = String(lane + 1);
      const label = document.createElement("span");
      label.className = "mc-title-span-label";
      label.textContent = entry.label;
      bar.replaceChildren();
      // Continuation arrows are decorative; the whole original date range
      // is always included in the accessible name and the edit dialog.
      for (const [show, mark] of [[continuesStart, "‹"], [true, null], [continuesEnd, "›"]]) {
        if (!show) continue;
        if (mark === null) bar.appendChild(label);
        else {
          const arrow = document.createElement("span");
          arrow.className = "mc-title-continuation";
          arrow.setAttribute("aria-hidden", "true");
          arrow.textContent = mark;
          bar.appendChild(arrow);
        }
      }
      layer.appendChild(bar);
    }
    container.appendChild(layer);
    positionDayTitleSpanLayer(container);
  }

  // 日付タイトルを縦積みの.mc-day-title(マンスリーの日付セルと同じ見た目)
  // で描画する — デイリー/ウィークリーどちらの日付ヘッダーからも呼ぶ、
  // 共通の描画ロジック。
  function appendDayTitleStack(container, dateStr) {
    const titles = dayTitleEntriesForDate(dateStr);
    titles.forEach(entry => container.appendChild(createDayTitleElement(entry, true)));
    container.appendChild(createDayTitleAdd(dateStr, titles.length));
  }

  async function addDayTitle(dateStr) {
    const result = await openDayTitleModal({ label: "", start: dateStr, end: dateStr });
    if (result === null) return;
    const label = result.label.trim();
    if (!label) return;
    captureUndoSnapshot("dayTitles");
    dayTitles.push({
      id: `title_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      label,
      start: result.start,
      end: result.end,
    });
    saveDayTitles();
    renderCalendar();
  }

  async function editDayTitleEntry(entry) {
    const result = await openDayTitleModal(entry);
    if (result === null) return;
    const label = result.label.trim();
    captureUndoSnapshot("dayTitles");
    if (!label) {
      dayTitles = dayTitles.filter((e) => e.id !== entry.id);
    } else {
      entry.label = label;
      entry.start = result.start;
      entry.end = result.end;
    }
    saveDayTitles();
    renderCalendar();
  }

  // viewingDate is the date currently shown in the タスク list. It usually
  // tracks state.day, but the day picker can point it at a future date to
  // edit that date's task list without touching today's live tracking.
  let viewingDate = state.day;

  function isLive() {
    return viewingDate === state.day;
  }

  // Every date has its own item list: today's is state.items, any other
  // date's lives in drafts[dateStr]. This is what keeps a calendar plan and
  // its linked timer task in sync across any day, not just today.
  function itemsArrayForDate(dateStr) {
    return dateStr === state.day ? state.items : drafts[dateStr] || [];
  }

  // Same as itemsArrayForDate, but materializes drafts[dateStr] first if it
  // doesn't exist yet — use this before pushing a new item onto a date.
  function ensureItemsArrayForDate(dateStr) {
    if (dateStr === state.day) return state.items;
    if (!drafts[dateStr]) drafts[dateStr] = [];
    return drafts[dateStr];
  }

  function persistItemsForDate(dateStr) {
    if (dateStr === state.day) {
      saveState();
    } else {
      if (drafts[dateStr] && !drafts[dateStr].length) delete drafts[dateStr];
      saveDrafts();
    }
  }

  function refreshTimerIfShowing(dateStr) {
    if (viewingDate === dateStr) {
      buildRows();
      render();
    }
  }

  function currentItemsArray() {
    return itemsArrayForDate(viewingDate);
  }

  function persistItemsChange() {
    persistItemsForDate(viewingDate);
  }

  function labelOf(item, fallback) {
    return item.label.trim() || fallback;
  }

  function currentElapsed(item) {
    if (item.running && item.startedAt) {
      return item.elapsedMs + (Date.now() - item.startedAt);
    }
    return item.elapsedMs;
  }

  function formatTime(ms) {
    const totalSeconds = Math.floor(ms / 1000);
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  }

  function taskTimerFor(task) {
    return task?.taskTimerId ? state.taskTimers.find(timer => timer.id === task.taskTimerId) : undefined;
  }

  function taskTimerLink(task) {
    // Both are durable task metadata that follow the task when it moves.
    return { ...(task?.taskTimerId ? { taskTimerId: task.taskTimerId } : {}), ...taskWorkflowLink(task) };
  }

  function taskWorkflowLink(task) {
    return task?.flow ? { flow: JSON.parse(JSON.stringify(task.flow)) } : {};
  }

  // The timer is kept in v6, with a durable ID that follows the task across
  // lists, dates and child-tree transformations. Legacy item time is adopted
  // only when the user actually uses its inline stopwatch or moves the item.
  function ensureTaskTimer(task) {
    if (!task.taskTimerId) task.taskTimerId = `timer_${Date.now()}_${Math.random().toString(36).slice(2, 14)}`;
    let timer = taskTimerFor(task);
    if (!timer) {
      timer = { ...freshItem(task.label), id: task.taskTimerId };
      state.taskTimers.push(timer);
    }
    if (task.elapsedMs > 0 || task.running) {
      timer.elapsedMs += Number(task.elapsedMs) || 0;
      if (task.running && task.startedAt) {
        timer.running = true;
        timer.startedAt = task.startedAt;
      }
      task.elapsedMs = 0;
      task.running = false;
      task.startedAt = null;
    }
    timer.label = task.label;
    return timer;
  }

  // Preserve a native (pre-upgrade) daily timer when a task is moved into
  // another kind of list. An already-linked task needs no conversion.
  function adoptLegacyTaskTimer(task) {
    if (task?.elapsedMs > 0 || task?.running) {
      ensureTaskTimer(task);
      saveState();
    }
    return taskTimerLink(task);
  }

  // A timer survives deletion as today's work record, but cannot keep
  // running for a task that no longer exists or is complete. Metadata is
  // refreshed by ID, never by a possibly duplicated title.
  function reconcileTaskTimers() {
    if (!state.taskTimers.length) return;
    const sources = new Map();
    const add = (task, completed = !!(task.completed || task.done), allowed = true) => {
      if (!task.taskTimerId) return;
      sources.set(task.taskTimerId, { task, completed, allowed });
    };
    for (const [date, items] of [[state.day, state.items], ...Object.entries(drafts)]) {
      if (date < state.day) continue;
      for (const item of items) {
        add(item, !!item.completed, greenTaskItem(date, item));
        for (const child of item.children || []) add(child);
      }
    }
    for (const [date, datedPlans] of Object.entries(plans)) {
      if (date < state.day) continue;
      for (const plan of datedPlans) {
        const item = itemsArrayForDate(date).find(it => it.planId === plan.id);
        if (!item) add(plan, false, plannerInkForPlan(plan) === "green");
        for (const child of plan.children || []) add(child);
      }
    }
    for (const tasks of Object.values(thisWeekTasks)) {
      for (const task of tasks) {
        add(task);
        for (const child of task.children || []) add(child);
      }
    }
    for (const task of someday) add(task);
    let dirty = false;
    for (const timer of state.taskTimers) {
      const source = sources.get(timer.id);
      if (source) {
        const { task, completed, allowed } = source;
        if (timer.label !== task.label) { timer.label = task.label; dirty = true; }
        const completionId = completed && task.tasklistCompletionId || null;
        if (timer.tasklistCompletionId !== completionId || !!timer.completed !== completed) {
          timer.tasklistCompletionId = completionId;
          timer.completed = completed;
          dirty = true;
        }
        if ((completed || !allowed) && timer.running) { stopIfRunning(timer); dirty = true; }
      } else if (timer.running) {
        stopIfRunning(timer);
        dirty = true;
      }
    }
    if (dirty) saveState();
  }

  function allTrackedEntries() {
    return [
      ...state.items.map((it, i) => ({ item: it, fallback: `タスク${i + 1}` })),
      ...state.taskTimers.map(item => ({ item, fallback: "タスク" })),
      { item: state.sidework, fallback: "割込" },
      { item: state.interrupt, fallback: "割込対応" },
      { item: state.chore, fallback: "予定外" },
    ];
  }

  // --- history archiving ---

  function archiveDay(dayStr) {
    const snapshot = allTrackedEntries()
      .map(({ item, fallback }) => ({ label: labelOf(item, fallback), elapsedMs: currentElapsed(item),
        ...(item.completed && item.tasklistCompletionId ? { completionId: item.tasklistCompletionId } : {}) }))
      .filter((e) => e.elapsedMs > 0)
      .sort((a, b) => b.elapsedMs - a.elapsedMs);
    const totalMs = snapshot.reduce((s, e) => s + e.elapsedMs, 0);
    if (totalMs <= 0) return;

    const record = { date: dayStr, totalMs, items: snapshot, segments: state.segments.slice() };
    const idx = history.findIndex((h) => h.date === dayStr);
    if (idx >= 0) history[idx] = record;
    else history.unshift(record);
    history.sort((a, b) => b.date.localeCompare(a.date));
    if (history.length > MAX_HISTORY) history = history.slice(0, MAX_HISTORY);
    saveHistory();
  }

  function resetAllTracking() {
    [...state.items, ...state.taskTimers].forEach((item) => {
      item.elapsedMs = 0;
      item.running = false;
      item.startedAt = null;
    });
    state.sidework.elapsedMs = 0;
    state.sidework.running = false;
    state.sidework.startedAt = null;
    state.interrupt.elapsedMs = 0;
    state.interrupt.running = false;
    state.interrupt.startedAt = null;
    state.chore.elapsedMs = 0;
    state.chore.running = false;
    state.chore.startedAt = null;
  }

  // Completion snapshots stay in the existing account-scoped v6 document.
  // The original item remains the authority for its live completion status.
  function recordTasklistCompletion(target, date = todayStr(), parentLabel = "") {
    if (!target.tasklistCompletionId) {
      target.tasklistCompletionId = `completion_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
      target.tasklistCompletedOn = date;
    }
    const timer = taskTimerFor(target);
    if (timer) {
      stopIfRunning(timer);
      timer.completed = true;
      timer.tasklistCompletionId = target.tasklistCompletionId;
    }
    const existing = state.completedTaskHistory.find(entry => entry.id === target.tasklistCompletionId);
    if (!existing) state.completedTaskHistory.push({
      id: target.tasklistCompletionId,
      date: target.tasklistCompletedOn || date,
      label: labelOf(target, "タスク"),
      ...(parentLabel ? { parentLabel } : {}),
    });
  }

  function updateTasklistCompletionLabel(target) {
    const entry = target.tasklistCompletionId && state.completedTaskHistory.find(e => e.id === target.tasklistCompletionId);
    if (entry) entry.label = labelOf(target, "タスク");
  }

  function forgetTasklistCompletion(target) {
    if (target.tasklistCompletionId) {
      state.completedTaskHistory = state.completedTaskHistory.filter(entry => entry.id !== target.tasklistCompletionId);
    }
    const timer = taskTimerFor(target);
    if (timer) {
      timer.completed = false;
      timer.tasklistCompletionId = null;
    }
    delete target.tasklistCompletionId;
    delete target.tasklistCompletedOn;
    delete target.tasklistCompletedIndex;
  }

  function completionArchived(target) {
    return !!target.tasklistCompletedOn && target.tasklistCompletedOn < state.day;
  }

  function greenTaskItem(dateStr, item) {
    const plan = item.planId && plansForDate(dateStr).find(p => p.id === item.planId);
    return !plan || plannerInkForPlan(plan) === "green";
  }

  // Preserve the completed tasks still available at the first midnight after
  // upgrade, before the existing rollover removes yesterday's log rows.
  function archiveRolloverCompletions() {
    state.items.forEach(item => {
      if (item.completed && greenTaskItem(state.day, item)) recordTasklistCompletion(item, state.day);
      for (const child of item.children || []) if (child.done) recordTasklistCompletion(child, state.day, item.label);
    });
    let plansChanged = false;
    plansForDate(state.day).forEach(plan => (plan.children || []).forEach(child => {
      if (child.done && !child.tasklistCompletionId) {
        recordTasklistCompletion(child, state.day, plan.label);
        plansChanged = true;
      }
    }));
    if (plansChanged) savePlans();
    let weekChanged = false;
    itemsArrayForWeek(mondayOfWeek(state.day)).forEach(item => (item.children || []).forEach(child => {
      if (child.done && !child.tasklistCompletionId) {
        recordTasklistCompletion(child, state.day, item.label);
        weekChanged = true;
      }
    }));
    if (weekChanged) saveThisWeekTasks();
  }

  // The old priority flag is retained as a storage-compatible ordering bit.
  // Only a dated carryover marker authorizes membership in the new group.
  function migrateLegacyPriorityToToday() {
    let stateChanged = false, draftsChanged = false;
    function migrate(items) {
      let changed = false;
      for (const item of items) {
        if (item.carryoverFrom && !item.planId) continue;
        if (item.priority) { item.priority = false; changed = true; }
        if (item.wasPriorityBeforeCompleted) {
          item.wasPriorityBeforeCompleted = false;
          changed = true;
        }
      }
      return changed;
    }
    stateChanged = migrate(state.items);
    for (const items of Object.values(drafts)) {
      if (Array.isArray(items) && migrate(items)) draftsChanged = true;
    }
    if (stateChanged) saveState();
    if (draftsChanged) saveDrafts();
  }

  // Keep incomplete descendants and their metadata, not a second reference
  // to yesterday's calendar objects. A completed branch never revives.
  function unfinishedCarryoverChildren(root) {
    const result = [];
    function walk(parentId) {
      for (const child of planChildrenOf(root, parentId)) {
        if (child.done) continue;
        result.push({...child});
        walk(child.id);
      }
    }
    walk(null);
    return result;
  }

  // A source is recorded together with today's item in the same synced v6
  // document. Keep the record when the item is moved, deleted or completed.
  // Date + plan ID distinguishes two separate scheduled occurrences.
  function carryoverPlanKey(date, plan) {
    return JSON.stringify([date, plan.id]);
  }

  function planAlreadyCarried(date, plan) {
    return (state.carriedPlanKeys || []).includes(carryoverPlanKey(date, plan));
  }

  function markPlanCarried(date, plan) {
    if (!state.carriedPlanKeys) state.carriedPlanKeys = [];
    if (!planAlreadyCarried(date, plan)) state.carriedPlanKeys.push(carryoverPlanKey(date, plan));
  }

  function makeCarryoverItem(date, item, plan) {
    const next = {...item, planId: null, priority: true,
      carryoverFrom: item.carryoverFrom || date,
      elapsedMs: 0, running: false, startedAt: null};
    if (plan?.memo !== undefined) next.memo = plan.memo;
    if (plan?.flow) Object.assign(next, taskWorkflowLink(plan));
    if (plan?.somedayParentId !== undefined) next.somedayParentId = plan.somedayParentId;
    const children = unfinishedCarryoverChildren(plan || item);
    if (children.length) next.children = children;
    else delete next.children;
    delete next.wasPriorityBeforeCompleted;
    return next;
  }

  // Historical plans from before carryover was introduced have no reliable
  // transfer marker. Do not sweep them. Offer a deliberate per-plan recovery.
  // Detect identical durable timer IDs elsewhere; names alone are ambiguous.
  function historicalPlanRecoveryStatus(date, plan, item) {
    if (date >= state.day || plannerInkForPlan(plan) !== "green" || item?.completed) return "unavailable";
    if (planAlreadyCarried(date, plan)) return "handled";
    const timerId = item?.taskTimerId || plan.taskTimerId;
    if (timerId) {
      const matches = task => task.taskTimerId === timerId || (task.children || []).some(c => c.taskTimerId === timerId);
      if (state.items.some(matches) ||
          Object.entries(drafts).some(([d, items]) => d >= state.day && items.some(matches)) ||
          Object.entries(plans).some(([d, entries]) => d >= state.day && entries.some(matches)) ||
          Object.values(thisWeekTasks).some(entries => entries.some(matches)) ||
          someday.some(matches)) return "linked";
    }
    return "ready";
  }

  function historicalPlanPossibleDuplicate(date, plan) {
    const matches = task => task.label === plan.label || (task.children || []).some(c => c.label === plan.label);
    return state.items.some(matches) ||
      (state.completedTaskHistory || []).some(entry => entry.date >= date && entry.label === plan.label) ||
      Object.entries(drafts).some(([d, items]) => d >= state.day && items.some(matches)) ||
      Object.entries(plans).some(([d, entries]) => d > date && entries.some(matches)) ||
      Object.values(thisWeekTasks).some(entries => entries.some(matches)) ||
      someday.some(matches);
  }

  function recoverHistoricalPlan(date, plan, item) {
    if (historicalPlanRecoveryStatus(date, plan, item) !== "ready") return false;
    // Do not copy recorded work time, completion state or monthly visibility.
    const root = {...freshItem(plan.label), ...taskTimerLink(plan), ...taskTimerLink(item)};
    if (item?.memo !== undefined) root.memo = item.memo;
    state.items.push(makeCarryoverItem(date, root, plan));
    markPlanCarried(date, plan);
    return true;
  }

  function carryoverTasksForDay(date, items, dayPlans) {
    const result = [];
    const linked = new Set(items.map(item => item.planId).filter(Boolean));
    for (const item of [...items, ...dayPlans.filter(p => !linked.has(p.id) && plannerInkForPlan(p) === "green")
      .map(plan => ({...freshItem(plan.label), ...taskTimerLink(plan), planId: plan.id}))]) {
      if (item.completed) continue;
      const plan = item.planId && dayPlans.find(p => p.id === item.planId);
      if (plan && (plannerInkForPlan(plan) !== "green" || planAlreadyCarried(date, plan))) continue;
      result.push(makeCarryoverItem(date, item, plan));
      if (plan) markPlanCarried(date, plan);
    }
    // A red/blue/pencil appointment itself never rolls over. Its green
    // child tasks remain real unfinished tasks, with their own hierarchy.
    for (const plan of dayPlans) {
      if (plannerInkForPlan(plan) === "green" || items.some(it => it.planId === plan.id && it.completed)) continue;
      const children = unfinishedCarryoverChildren(plan);
      for (const child of children.filter(c => !c.parentId)) {
        const next = {...freshItem(child.label), ...taskTimerLink(child), priority: true, carryoverFrom: date};
        if (child.memo !== undefined) next.memo = child.memo;
        const descendants = [];
        function walk(parent, newParent) {
          for (const node of children.filter(c => c.parentId === parent)) {
            descendants.push({...node, parentId: newParent});
            walk(node.id, node.id);
          }
        }
        walk(child.id, null);
        if (descendants.length) next.children = descendants;
        result.push(next);
      }
    }
    return result;
  }

  function rolloverIfNeeded() {
    const today = todayStr();
    if (state.day >= today) return false;
    // 今週中の引き継ぎ(下記)用に、state.dayを上書きする前の「直前に
    // 開いていた週」を覚えておく。
    const oldDayWeekStart = mondayOfWeek(state.day);

    const wasFollowingToday = viewingDate === state.day;
    // ウィークリー/デイリーの表示アンカーも、まだ(ロールオーバー前の)今日を
    // 指していた分だけ今日側へ進める — 他の日付へ手動移動済みのアンカーは
    // そのまま(勝手に今日へ引き戻さない)。ウィークリーは月曜始まりの暦週
    // 固定なので、日付そのものではなく「今日を含む週の月曜日」で比較する。
    const dailyWasFollowingToday = dailyWeekAnchor === state.day;
    const threeDayWasFollowingToday = threeDayAnchor === state.day;
    const weeklyWasFollowingToday = weeklyWeekAnchor === mondayOfWeek(state.day);
    const weekAnchorWasFollowingToday =
      activePage === WEEKLY_PAGE ? weekAnchor === mondayOfWeek(state.day) : weekAnchor === state.day;
    const now = Date.now();
    const midnight = parseDateStr(addDaysStr(state.day, 1)).getTime();
    state.taskTimers.forEach(timer => stopIfRunning(timer, Math.min(now, midnight)));
    closeRunningSegments(now);
    archiveRolloverCompletions();
    archiveDay(state.day);
    state.taskTimers = [];
    // Undo is local to the day: yesterday's snapshots must not replace today's
    // active items or newly archived completion records after midnight.
    for (const page of [MONTHLY_PAGE, WEEKLY_PAGE, DAILY_PAGE, THREE_DAY_PAGE]) {
      undoStacks[page].length = 0;
      redoStacks[page].length = 0;
    }

    // The active day's unfinished tasks and any intervening drafts (when
    // the app was closed for several days) become a single ordered list.
    // Do not sweep arbitrary older drafts: those are historical records.
    const carryOver = carryoverTasksForDay(state.day, state.items, plansForDate(state.day));
    const skipped = new Set([...Object.keys(drafts), ...Object.keys(plans)]
      .filter(date => date > state.day && date < today));
    for (const date of [...skipped].sort()) {
      const items = drafts[date] || [];
      for (const item of items) {
        if (item.completed && greenTaskItem(date, item)) recordTasklistCompletion(item, date);
        for (const child of item.children || []) if (child.done) recordTasklistCompletion(child, date, item.label);
      }
      for (const plan of plansForDate(date)) {
        for (const child of plan.children || []) if (child.done) recordTasklistCompletion(child, date, plan.label);
      }
      carryOver.push(...carryoverTasksForDay(date, items, plansForDate(date)));
      // Keep completed scheduled items for their original calendar display.
      const historic = items.filter(it => it.planId && it.completed);
      if (historic.length) drafts[date] = historic;
      else delete drafts[date];
    }
    const historic = state.items.filter(it => it.planId && it.completed);
    if (historic.length) drafts[state.day] = historic.map(it => ({...it, running: false, startedAt: null}));
    const draftForToday = drafts[today] || [];
    for (const item of draftForToday) {
      if (item.completed && greenTaskItem(today, item)) recordTasklistCompletion(item, item.tasklistCompletedOn || today);
    }
    state.items = [...draftForToday, ...carryOver];
    delete drafts[today];
    saveDrafts();
    if (state.sidework.running) state.sidework.startedAt = now;
    state.sidework.elapsedMs = 0;
    if (state.chore.running) state.chore.startedAt = now;
    state.chore.elapsedMs = 0;
    state.interrupt.elapsedMs = 0;
    state.segments = [];
    state.day = today;
    sortItemsByPlan(today);
    saveState();

    // 今週中(=完了/削除されずthisWeekTasksに残っている=未完了のタスク)
    // も、最優先/今日中と同じ「1歩ずつ」引き継ぐ考え方で、直前に開いて
    // いた週(oldDayWeekStart)に残っている分だけを今週へ引き継ぐ。以前は
    // 今週より前のどの週の残骸でもまとめて引き継いでいたが、複数端末
    // での同時編集のずれで、実際には完了/削除済みのはずのタスクが
    // たまたま古い週に残ってしまっていた場合、それも一緒に呼び戻して
    // しまう(=消したはずのタスクが復活して見える)ことがあったため、
    // 直前の1週間分だけに絞る。
    const todayWeekStart = mondayOfWeek(today);
    if (oldDayWeekStart !== todayWeekStart) {
      const leftover = thisWeekTasks[oldDayWeekStart];
      if (leftover && leftover.length) {
        ensureItemsArrayForWeek(todayWeekStart).push(...leftover);
        delete thisWeekTasks[oldDayWeekStart];
        saveThisWeekTasks();
      }
    }

    if (wasFollowingToday) viewingDate = today;
    if (dailyWasFollowingToday) dailyWeekAnchor = today;
    if (threeDayWasFollowingToday) threeDayAnchor = today;
    if (weeklyWasFollowingToday) weeklyWeekAnchor = mondayOfWeek(today);
    if (weekAnchorWasFollowingToday) weekAnchor = activePage === WEEKLY_PAGE ? mondayOfWeek(today) : today;
    return true;
  }

  // --- timer list ---

  const list = document.getElementById("list");
  const template = document.getElementById("rowTemplate");
  const totalTimeEl = document.getElementById("totalTime");
  const resetAllBtn = document.getElementById("resetAllBtn");
  const syncBtn = document.getElementById("syncBtn");
  const settingsSyncBadge = document.getElementById("settingsSyncBadge");
  const settingsAnnouncementsList = document.getElementById("settingsAnnouncementsList");
  const settingsFaqList = document.getElementById("settingsFaqList");
  const usageConsentSection = document.getElementById("usageConsentSection");
  const usageConsentToggle = document.getElementById("usageConsentToggle");
  const usageAdminSection = document.getElementById("usageAdminSection");
  const usageSummary = document.getElementById("usageSummary");
  const usageRefreshBtn = document.getElementById("usageRefreshBtn");
  const snapshotHistorySection = document.getElementById("snapshotHistorySection");
  const snapshotHistoryMessage = document.getElementById("snapshotHistoryMessage");
  const snapshotConflictPanel = document.getElementById("snapshotConflictPanel");
  const snapshotDateList = document.getElementById("snapshotDateList");
  const snapshotDetail = document.getElementById("snapshotDetail");
  const periodEnabledToggle = document.getElementById("periodEnabledToggle");
  const calendarHourRangeStartHour = document.getElementById("calendarHourRangeStartHour");
  const calendarHourRangeStartMinute = document.getElementById("calendarHourRangeStartMinute");
  const calendarHourRangeEndHour = document.getElementById("calendarHourRangeEndHour");
  const calendarHourRangeEndMinute = document.getElementById("calendarHourRangeEndMinute");
  const showThisWeekBoxWeeklyToggle = document.getElementById("showThisWeekBoxWeeklyToggle");
  const showSomedayBoxWeeklyToggle = document.getElementById("showSomedayBoxWeeklyToggle");
  const showThisWeekBoxDailyToggle = document.getElementById("showThisWeekBoxDailyToggle");
  const showSomedayBoxDailyToggle = document.getElementById("showSomedayBoxDailyToggle");
  // 「当日中」はウィークリーだけの設定(デイリーの今日中トレイは常設)。
  const showUnscheduledBoxWeeklyToggle = document.getElementById("showUnscheduledBoxWeeklyToggle");
  // 設定ページのチェックボックスと同じ状態を指す、ウィークリー/デイリー
  // 各ページ自身のヘッダーに置くトグルボタン。3箇所どこから切り替えても
  // 即座に他へ連動する(updateBoxDisplayToggleUI参照)。
  const weeklyThisWeekToggleBtn = document.getElementById("weeklyThisWeekToggleBtn");
  const weeklySomedayToggleBtn = document.getElementById("weeklySomedayToggleBtn");
  const weeklyUnscheduledToggleBtn = document.getElementById("weeklyUnscheduledToggleBtn");
  const calendarThisWeekToggleBtn = document.getElementById("calendarThisWeekToggleBtn");
  const calendarSomedayToggleBtn = document.getElementById("calendarSomedayToggleBtn");
  const monthlyUnplannedBoxEl = document.getElementById("monthlyUnplannedBox");
  const periodSettingsList = document.getElementById("periodSettingsList");
  const periodAddBtn = document.getElementById("periodAddBtn");
  const timetableDayTabs = document.getElementById("timetableDayTabs");
  const timetablePeriodList = document.getElementById("timetablePeriodList");
  const calendarTimetableToggleBtn = document.getElementById("calendarTimetableToggleBtn");
  const weeklyPrintBtn = document.getElementById("weeklyPrintBtn");
  const dailyPrintBtn = document.getElementById("dailyPrintBtn");
  const monthlyPrintBtn = document.getElementById("monthlyPrintBtn");
  const printArea = document.getElementById("printArea");
  const printPageStyle = document.getElementById("printPageStyle");
  const appHeaderEl = document.querySelector(".app-header");
  const breakdownEl = document.getElementById("breakdown");
  const historyEl = document.getElementById("history");
  const listWrap = document.querySelector(".list-wrap");
  // デイリー(1日だけ)とウィークリー(7日間)は同じ時間軸グリッドUIを共有する。
  // DOMは2ページ分(id違い)存在するが、レンダリング関数群は今まで通り
  // calendarWeekGrid 等の単一の名前を参照し続けられるよう、それらを
  // "現在アクティブなページの実体を指すポインタ" にしている ―
  // enterCalendarPage() がタブ切り替え時にこのポインタの向き先と
  // CAL_DAYS/weekAnchor を差し替える。dailyXxxEl/weeklyXxxEl は
  // 差し替えられない、各ページ固有の実体そのもの。
  const dailyWeekLabelEl = document.getElementById("calendarWeekLabel");
  const dailyWeekHeaderEl = document.getElementById("calendarWeekHeader");
  const dailyWeekBodyEl = document.getElementById("calendarWeekBody");
  const dailyHoursEl = document.getElementById("calendarHours");
  const dailyWeekGridEl = document.getElementById("calendarWeekGrid");
  const dailyDetailEl = document.getElementById("calendarDetail");
  const dailyUnscheduledRowEl = document.getElementById("calendarUnscheduledRow");
  // 「今週中」欄: いつかと違い週によって内容が変わるが、いつかと同じく
  // ウィークリー/デイリー両方に常に存在する固定の実体を直接参照する
  // (swap不要 — レンダリング側でどちらにも同じ内容を書き込む)。
  const weeklyThisWeekList = document.getElementById("weeklyThisWeekList");
  const weeklyThisWeekAddBtn = document.getElementById("weeklyThisWeekAddBtn");
  const dailyThisWeekList = document.getElementById("calendarThisWeekList");
  const dailyThisWeekAddBtn = document.getElementById("calendarThisWeekAddBtn");
  // 予定をドラッグして今週中欄へ落とせるようにするための当たり判定
  // (onPlanDragMove等)は、いつか同様「現在アクティブな方の箱」だけが
  // 画面上に存在する側なので、こちらはcalendarUnplannedBoxと同じくswapする。
  const weeklyThisWeekBoxEl = document.getElementById("weeklyThisWeekBox");
  const dailyThisWeekBoxEl = document.getElementById("calendarThisWeekBox");
  const weeklyThisWeekDrilldownEl = document.getElementById("weeklyThisWeekDrilldown");
  const weeklyThisWeekDrilldownListEl = document.getElementById("weeklyThisWeekDrilldownList");
  const dailyThisWeekDrilldownEl = document.getElementById("calendarThisWeekDrilldown");
  const dailyThisWeekDrilldownListEl = document.getElementById("calendarThisWeekDrilldownList");
  const briefingMemoInput = document.getElementById("briefingMemoInput");
  const fixedBriefingMemoInput = document.getElementById("fixedBriefingMemoInput");
  const briefingMemoReverseBtn = document.getElementById("briefingMemoReverseBtn");
  const briefingMemoPanels = [document.getElementById("briefingMemoPanel"), document.getElementById("fixedBriefingMemoPanel")];
  const dailyNotesInput = document.getElementById("dailyNotesInput");
  const fixedMemoInput = document.getElementById("fixedMemoInput");
  const dailyMemoReverseBtn = document.getElementById("dailyMemoReverseBtn");
  const dailyMemoPanels = [document.getElementById("dailyNotesPanel"), document.getElementById("fixedMemoPanel")];
  const weeklyWeekLabelEl = document.getElementById("weeklyWeekLabel");
  const weeklyWeekHeaderEl = document.getElementById("weeklyWeekHeader");
  const weeklyWeekBodyEl = document.getElementById("weeklyWeekBody");
  const weeklyHoursEl = document.getElementById("weeklyHours");
  const weeklyWeekGridEl = document.getElementById("weeklyWeekGrid");
  const weeklyDetailEl = document.getElementById("weeklyDetail");
  const weeklyUnscheduledRowEl = document.getElementById("weeklyUnscheduledRow");
  const dailyCalScrollbarEl = document.getElementById("calendarCalScrollbar");
  const dailyCalScrollbarThumbEl = document.getElementById("calendarCalScrollbarThumb");
  const weeklyCalScrollbarEl = document.getElementById("weeklyCalScrollbar");
  const weeklyCalScrollbarThumbEl = document.getElementById("weeklyCalScrollbarThumb");
  let calendarWeekLabel = dailyWeekLabelEl;
  let calendarWeekHeader = dailyWeekHeaderEl;
  let calendarWeekBody = dailyWeekBodyEl;
  let calendarHours = dailyHoursEl;
  let calendarWeekGrid = dailyWeekGridEl;
  let calendarDetail = dailyDetailEl;
  let calendarUnscheduledRow = dailyUnscheduledRowEl;
  const dailyUnplannedBoxEl = document.getElementById("calendarUnplannedBox");
  // 予定/時間未定タスクのドラッグ判定(onPlanDragMove等)がいつかトレイの
  // 位置を調べるのに使う、"現在アクティブな方のいつかトレイ" へのポインタ。
  // ウィークリー表示中はweeklyUnplannedBoxElへ差し替わる。
  let calendarUnplannedBox = dailyUnplannedBoxEl;
  let calendarThisWeekBox = dailyThisWeekBoxEl;
  const calendarUnplannedList = document.getElementById("calendarUnplannedList");
  const calendarSomedayAddBtn = document.getElementById("calendarSomedayAddBtn");
  const calendarSomedayTree = document.getElementById("calendarSomedayTree");
  // デイリーの繰越トレイ。旧IDは既存のドラッグ・レイアウト処理と互換。
  const calendarPriorityBox = document.getElementById("calendarPriorityBox");
  const calendarPriorityList = document.getElementById("calendarPriorityList");
  const calendarSubtaskBox = document.getElementById("calendarSubtaskBox");
  const calendarSubtaskList = document.getElementById("calendarSubtaskList");
  const calendarGrandchildBox = document.getElementById("calendarGrandchildBox");
  const calendarGrandchildList = document.getElementById("calendarGrandchildList");
  const calendarGreatGrandchildBox = document.getElementById("calendarGreatGrandchildBox");
  const calendarGreatGrandchildList = document.getElementById("calendarGreatGrandchildList");
  const calendarPrevBtn = document.getElementById("calendarPrevBtn");
  const calendarNextBtn = document.getElementById("calendarNextBtn");
  const weeklyUnplannedBoxEl = document.getElementById("weeklyUnplannedBox");
  const weeklyUnplannedList = document.getElementById("weeklyUnplannedList");
  const weeklySomedayAddBtn = document.getElementById("weeklySomedayAddBtn");
  const weeklySomedayTree = document.getElementById("weeklySomedayTree");
  const weeklySubtaskBox = document.getElementById("weeklySubtaskBox");
  const weeklySubtaskList = document.getElementById("weeklySubtaskList");
  const weeklyGrandchildBox = document.getElementById("weeklyGrandchildBox");
  const weeklyGrandchildList = document.getElementById("weeklyGrandchildList");
  const weeklyGreatGrandchildBox = document.getElementById("weeklyGreatGrandchildBox");
  const weeklyGreatGrandchildList = document.getElementById("weeklyGreatGrandchildList");
  const weeklyPrevBtn = document.getElementById("weeklyPrevBtn");
  const weeklyNextBtn = document.getElementById("weeklyNextBtn");
  const monthlyLabel = document.getElementById("monthlyLabel");
  const monthlyWeekdayRow = document.getElementById("monthlyWeekdayRow");
  const monthlyWeeks = document.getElementById("monthlyWeeks");
  const monthlyPrevBtn = document.getElementById("monthlyPrevBtn");
  const monthlyNextBtn = document.getElementById("monthlyNextBtn");
  const monthlyUnplannedList = document.getElementById("monthlyUnplannedList");
  const monthlySomedayAddBtn = document.getElementById("monthlySomedayAddBtn");
  const monthlySomedayTree = document.getElementById("monthlySomedayTree");
  const monthlySubtaskBox = document.getElementById("monthlySubtaskBox");
  const monthlySubtaskList = document.getElementById("monthlySubtaskList");
  const monthlyGrandchildBox = document.getElementById("monthlyGrandchildBox");
  const monthlyGrandchildList = document.getElementById("monthlyGrandchildList");
  const monthlyGreatGrandchildBox = document.getElementById("monthlyGreatGrandchildBox");
  const monthlyGreatGrandchildList = document.getElementById("monthlyGreatGrandchildList");
  // タスクページ: 最優先/スケジュール内(子タスクを持つ予定)/今日中/
  // 今週中/いつかのカテゴリ見出しを一切出さず、時系列順に1本の縦並びで
  // 並べる唯一の入れ物(renderTasklistUnifiedList参照)。
  const tasklistUnifiedList = document.getElementById("tasklistUnifiedList");
  // タスクページの実際のスクロール要素(.tasklist-page自身はスクロール
  // しない — updateTasklistScrollbar/startTasklistChipDrag参照)。
  const tasklistScrollArea = document.getElementById("tasklistScrollArea");
  const tasklistScrollbar = document.getElementById("tasklistScrollbar");
  const tasklistScrollbarThumb = document.getElementById("tasklistScrollbarThumb");
  // ページ順(calendar/weekly/monthly)はsomedayLevelEls等の既存の並びに
  // 合わせる — 全展開ツリー(家族ごとに列、深さごとに行)は横積みのこの
  // 3ページだけの機能。タスクページ(縦一覧)は別の専用レンダラを持ち、
  // ログにはそもそも「いつか」欄自体が無いので、どちらも対象外。
  const somedayTreeEls = [calendarSomedayTree, weeklySomedayTree, monthlySomedayTree];
  const calendarSubtaskConnector = document.getElementById("calendarSubtaskConnector");
  const calendarGrandchildConnector = document.getElementById("calendarGrandchildConnector");
  const calendarGreatGrandchildConnector = document.getElementById("calendarGreatGrandchildConnector");
  const weeklySubtaskConnector = document.getElementById("weeklySubtaskConnector");
  const weeklyGrandchildConnector = document.getElementById("weeklyGrandchildConnector");
  const weeklyGreatGrandchildConnector = document.getElementById("weeklyGreatGrandchildConnector");
  const monthlySubtaskConnector = document.getElementById("monthlySubtaskConnector");
  const monthlyGrandchildConnector = document.getElementById("monthlyGrandchildConnector");
  const monthlyGreatGrandchildConnector = document.getElementById("monthlyGreatGrandchildConnector");
  const breakdownModal = document.getElementById("breakdownModal");
  const historyModal = document.getElementById("historyModal");
  const openBreakdownBtn = document.getElementById("openBreakdownBtn");
  const openHistoryBtn = document.getElementById("openHistoryBtn");
  const breakdownModalClose = document.getElementById("breakdownModalClose");
  const historyModalClose = document.getElementById("historyModalClose");

  let rowEls = [];

  function buildRows() {
    list.innerHTML = "";
    rowEls = [];
    const live = isLive();
    currentItemsArray().forEach((item) => {
      const node = template.content.firstElementChild.cloneNode(true);
      const input = node.querySelector(".row-input");
      const timeDisplay = node.querySelector(".row-time");
      const toggleBtn = node.querySelector(".row-toggle");
      const resetBtn = node.querySelector(".row-reset");

      input.value = item.label;
      let tasklistRefreshQueued = false;
      input.addEventListener("input", () => {
        item.label = input.value;
        updateTasklistCompletionLabel(item);
        if (item.planId) {
          const plan = plansForDate(viewingDate).find((p) => p.id === item.planId);
          if (plan) {
            plan.label = item.label;
            savePlans();
          }
        }
        persistItemsChange();
        // Both representations now share one page. Refresh its task label
        // without rebuilding the timer input or interrupting text entry.
        if (activePage === TASKLIST_PAGE && !tasklistRefreshQueued) {
          tasklistRefreshQueued = true;
          requestAnimationFrame(() => {
            tasklistRefreshQueued = false;
            if (activePage === TASKLIST_PAGE) renderTasklistUnifiedList();
          });
        }
      });

      node.classList.toggle("row-completed", !!item.completed);
      const linkedPlan = item.planId && plansForDate(viewingDate).find((p) => p.id === item.planId);
      node.dataset.plannerInk = linkedPlan ? plannerInkForPlan(linkedPlan) : "green";
      setElapsedAppointmentElement(node, appointmentEndTimestamp(viewingDate, linkedPlan));

      if (live) {
        toggleBtn.addEventListener("click", () => toggleExclusive(item));
        resetBtn.addEventListener("click", () => resetItem(item));
        timeDisplay.addEventListener("click", () => addManualTime(item));
      } else {
        toggleBtn.disabled = true;
        resetBtn.disabled = true;
        timeDisplay.disabled = true;
        timeDisplay.textContent = "--:--:--";
      }
      // 完了済みは実績として見るだけ — 開始/停止で再度時間を積み増さない
      // ようにする(リセット/手動入力での修正はそのまま許可)。
      if (item.completed) toggleBtn.disabled = true;
      node.addEventListener("pointerdown", (e) => onRowPointerDown(e, node, input, item));

      rowEls.push({ node, input, timeDisplay, toggleBtn, item });
      list.appendChild(node);
    });

    const empty = rowEls.length === 0;
    if (empty) {
      const hint = document.createElement("p");
      hint.id = "logEmptyHint";
      hint.className = "empty-start-panel log-empty-hint";
      hint.textContent = live
        ? "タスクを追加して名前を入力し、「開始」で計測しましょう。"
        : "タスクを追加して名前を入力できます。時間の計測は今日の画面で行います。";
      list.appendChild(hint);
    }
    const addRow = document.createElement("button");
    addRow.type = "button";
    addRow.className = empty ? "add-row log-empty-add" : "add-row";
    addRow.textContent = "＋ タスクの追加";
    addRow.addEventListener("click", addWatch);
    list.appendChild(addRow);
  }

  // Long-press anywhere on a row except its dedicated buttons (which already
  // have their own tap behavior) opens the 変更修正/削除 choice, the same
  // pattern used for いつかタスク — a plain tap still just focuses the name
  // field for live inline editing, unchanged.
  function onRowPointerDown(e, node, input, item) {
    if (e.target.closest(".row-time, .row-toggle, .row-reset")) return;
    if (e.button !== undefined && e.button !== 0) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let timer = setTimeout(() => {
      timer = null;
      cleanup();
      input.blur();
      vibrate(10);
      promptRegularTaskEdit(viewingDate, item);
    }, PLAN_LONGPRESS_MS);

    function onMove(ev) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > PLAN_MOVE_TOLERANCE) cleanup();
    }
    function cleanup() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", cleanup);
      document.removeEventListener("pointercancel", cleanup);
    }

    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", cleanup);
    document.addEventListener("pointercancel", cleanup);
  }

  function addWatch() {
    const items = ensureItemsArrayForDate(viewingDate);
    if (items.length >= MAX_COUNT) return;
    const first = items.length === 0;
    items.push(freshItem(""));
    persistItemsChange();
    buildRows();
    render();
    // The user's explicit first-add tap leads directly to naming the row.
    if (first) rowEls[0]?.input.focus({preventScroll: true});
    requestAnimationFrame(() => {
      if (activePage === TASKLIST_PAGE && tasklistTimerDetails.open) rowEls.at(-1)?.node.scrollIntoView({block: "nearest", inline: "nearest"});
    });
  }

  function fallbackLabelFor(item) {
    if (item === state.sidework) return "割込";
    if (item === state.chore) return "予定外";
    if (item === state.interrupt) return "割込対応";
    const idx = state.items.indexOf(item);
    return idx >= 0 ? `タスク${idx + 1}` : "無題";
  }

  function stopIfRunning(item, endMs = Date.now()) {
    if (!item.running) return;
    if (Number.isFinite(item.startedAt) && endMs > item.startedAt) {
      state.segments.push({ label: labelOf(item, fallbackLabelFor(item)), startMs: item.startedAt, endMs });
      item.elapsedMs += endMs - item.startedAt;
    }
    item.running = false;
    item.startedAt = null;
  }

  function subtractElapsed(item, amount) {
    if (amount <= 0) return;
    if (item.running && item.startedAt) {
      const runningDuration = Date.now() - item.startedAt;
      const fromRunning = Math.min(amount, runningDuration);
      item.startedAt += fromRunning;
      amount -= fromRunning;
    }
    if (amount > 0) {
      item.elapsedMs = Math.max(0, item.elapsedMs - amount);
    }
  }

  function exclusiveGroup() {
    return [...state.items, ...state.taskTimers, state.chore];
  }

  function toggleExclusive(target) {
    if (target.running) {
      stopIfRunning(target);
    } else {
      exclusiveGroup().forEach((item) => {
        if (item !== target) stopIfRunning(item);
      });
      target.running = true;
      target.startedAt = Date.now();
    }

    saveState();
    render();
  }

  async function resetItem(item) {
    const index = state.items.indexOf(item);
    const ok = await openConfirmModal(`「${labelOf(item, `タスク${index + 1}`)}」の記録をリセットしますか?(履歴には保存されません)`);
    if (!ok) return;
    item.elapsedMs = 0;
    item.running = false;
    item.startedAt = null;
    saveState();
    render();
  }

  async function addManualTime(item) {
    const index = state.items.indexOf(item);
    const result = await openDurationModal(`「${labelOf(item, `タスク${index + 1}`)}」に時間を追加`);
    if (!result) return;
    const ms = (result.hours * 60 + result.minutes) * 60000;
    if (ms <= 0) return;
    item.elapsedMs += ms;
    saveState();
    render();
  }

  // --- sidework (割込) widget ---

  const sideworkInput = document.getElementById("sideworkInput");
  const sideworkCircle = document.getElementById("sideworkCircle");
  const sideworkTime = document.getElementById("sideworkTime");
  const sideworkWidget = document.getElementById("sideworkWidget");
  const deductPrevBtn = document.getElementById("deductPrevBtn");

  sideworkInput.value = state.sidework.label;
  sideworkInput.addEventListener("input", () => {
    state.sidework.label = sideworkInput.value;
    saveState();
  });

  // Undo only the visible memo document, not calendar actions or another
  // date/side. Keep history in memory so old edits cannot overwrite newer
  // synced content after reload. The two fixed memos each have one entry.
  const memoInputs = {
    "briefingMemo:v1": [
      { input: briefingMemoInput, entry: () => weekAnchor, getMap: () => briefingMemos, save: saveBriefingMemos },
      { input: fixedBriefingMemoInput, entry: () => FIXED_MEMO_ENTRY, getMap: () => briefingMemos, save: saveBriefingMemos },
    ],
    "dailyNotes:v1": [
      { input: dailyNotesInput, entry: () => weekAnchor, getMap: () => dailyNotes, save: saveDailyNotes },
      { input: fixedMemoInput, entry: () => FIXED_MEMO_ENTRY, getMap: () => dailyNotes, save: saveDailyNotes },
    ],
  };
  const composingMemos = new Set();
  const memoUndoGroups = [
    { button: document.getElementById("briefingMemoUndoBtn"), fields: memoInputs["briefingMemo:v1"] },
    { button: document.getElementById("dailyMemoUndoBtn"), fields: memoInputs["dailyNotes:v1"] },
  ];
  const MEMO_UNDO_LIMIT = 20;
  function memoUndoField(fields) {
    return fields.find(({ input }) => !input.parentElement.hidden);
  }
  function refreshMemoUndoButtons() {
    for (const { button, fields } of memoUndoGroups) {
      const field = memoUndoField(fields);
      button.disabled = !field || composingMemos.has(field.input) || !field.history?.size || !field.history.get(field.entry())?.length;
      const label = (field?.input.getAttribute("aria-label") || "メモ") + "の入力を戻す";
      button.title = label;
      button.setAttribute("aria-label", label);
    }
  }
  function persistMemoField(field) {
    const value = field.input.value;
    const map = field.getMap();
    const entry = field.entry();
    if (value) map[entry] = value;
    else delete map[entry];
    field.save();
  }
  for (const fields of Object.values(memoInputs)) {
    for (const field of fields) {
      field.history = new Map();
      field.compositionRecorded = false;
      const { input } = field;
      input.addEventListener("input", () => {
        const entry = field.entry();
        const previous = field.getMap()[entry] || "";
        if (input.value !== previous && (!composingMemos.has(input) || !field.compositionRecorded)) {
          const stack = field.history.get(entry) || [];
          stack.push(previous);
          if (stack.length > MEMO_UNDO_LIMIT) stack.shift();
          field.history.set(entry, stack);
          // Bound the number of date-specific histories as well.
          if (field.history.size > 60) field.history.delete(field.history.keys().next().value);
          if (composingMemos.has(input)) field.compositionRecorded = true;
        }
        persistMemoField(field);
        refreshMemoUndoButtons();
      });
      input.addEventListener("compositionstart", () => {
        composingMemos.add(input);
        field.compositionRecorded = false;
        refreshMemoUndoButtons();
      });
      input.addEventListener("compositionend", () => {
        // Save the committed conversion while it is still one undo step.
        input.dispatchEvent(new Event("input"));
        composingMemos.delete(input);
        refreshMemoUndoButtons();
      });
      input.addEventListener("blur", () => {
        composingMemos.delete(input);
        refreshMemoUndoButtons();
      });
    }
  }
  for (const { button, fields } of memoUndoGroups) {
    button.addEventListener("click", () => {
      const field = memoUndoField(fields);
      if (!field || composingMemos.has(field.input)) return;
      const entry = field.entry();
      const stack = field.history.get(entry);
      if (!stack?.length) return;
      // A keyboard/browser edit and sync patch must not be undone using a
      // stale value from a different document.
      if (field.input.value !== (field.getMap()[entry] || "")) {
        field.history.delete(entry);
      } else {
        field.input.value = stack.pop();
        persistMemoField(field);
      }
      refreshMemoUndoButtons();
    });
  }

  // Independent device preferences: switching dates or the other memo
  // never changes the selected side. Retain the existing preference keys.
  function setupMemoReverse(button, panels, preferenceKey, modeNames) {
    let fixed = false;
    function select(next, remember = true) {
      fixed = next;
      panels[0].hidden = fixed;
      panels[1].hidden = !fixed;
      button.setAttribute("aria-pressed", String(fixed));
      button.title = modeNames[fixed ? 0 : 1] + "に切り替え";
      refreshMemoUndoButtons();
      if (remember) {
        try { localStorage.setItem(preferenceKey, fixed ? "fixed" : "daily"); } catch {}
      }
    }
    let initial = false;
    try { initial = localStorage.getItem(preferenceKey) === "fixed"; } catch {}
    select(initial, false);
    button.addEventListener("click", () => select(!fixed));
  }
  setupMemoReverse(briefingMemoReverseBtn, briefingMemoPanels, BRIEFING_MEMO_TAB_KEY, ["日次メモ", "固定メモ（小）"]);
  setupMemoReverse(dailyMemoReverseBtn, dailyMemoPanels, DAILY_MEMO_TAB_KEY, ["メモ", "固定メモ"]);

  // Live memo reconciliation: update only these fields, never redraw the
  // calendar or replace an unfinished Japanese IME conversion.
  window.AppSync?.registerMemoView({
    visible: () => !!document.querySelector(".tab-daily.active"),
    composing: key => !!memoInputs[key]?.some(({ input }) => composingMemos.has(input)),
    apply(key, value, patchesForText) {
      // Replace the in-memory map too, so a later edit to another date
      // cannot accidentally overwrite newly received text.
      const fields = memoInputs[key];
      if (!fields) return;
      // A remote change invalidates only the old undo history for the
      // affected entry, including dates not currently on screen.
      for (const field of fields) {
        const previous = field.getMap();
        for (const entry of field.history.keys()) {
          if ((previous[entry] || "") !== (value[entry] || "")) field.history.delete(entry);
        }
      }
      if (key === "briefingMemo:v1") briefingMemos = value;
      else if (key === "dailyNotes:v1") dailyNotes = value;
      refreshMemoUndoButtons();
      if (!document.querySelector(".tab-daily.active")) return;
      for (const { input, entry } of memoInputs[key]) {
        const next = value[entry()] || "";
        if (input.value === next) continue;
        const scrollTop = input.scrollTop, scrollLeft = input.scrollLeft;
        for (const patch of patchesForText(input.value, next)) {
          input.setRangeText(patch.text, patch.start, patch.end, "preserve");
        }
        input.scrollTop = scrollTop;
        input.scrollLeft = scrollLeft;
      }
    },
  });

  sideworkCircle.addEventListener("click", () => {
    // Runs independently: does not stop whichever regular watch is active.
    if (state.sidework.running) {
      stopIfRunning(state.sidework);
    } else {
      state.sidework.running = true;
      state.sidework.startedAt = Date.now();
    }
    saveState();
    render();
  });

  deductPrevBtn.addEventListener("click", () => {
    stopIfRunning(state.sidework);
    const elapsed = state.sidework.elapsedMs;
    if (elapsed <= 0) return;
    const prev = exclusiveGroup().find((it) => it.running);
    if (prev) {
      subtractElapsed(prev, elapsed);
    }
    state.sidework.elapsedMs = 0;
    saveState();
    render();
  });

  // --- modal (custom, since window.prompt/confirm are blocked in sandboxed views) ---

  const nameModal = document.getElementById("nameModal");
  const nameModalTitle = document.getElementById("nameModalTitle");
  const nameModalInput = document.getElementById("nameModalInput");
  const nameModalDuration = document.getElementById("nameModalDuration");
  const durationHoursInput = document.getElementById("durationHoursInput");
  const durationMinutesInput = document.getElementById("durationMinutesInput");
  const nameModalDateRange = document.getElementById("nameModalDateRange");
  const dateRangeStartInput = document.getElementById("dateRangeStartInput");
  const dateRangeEndInput = document.getElementById("dateRangeEndInput");
  const nameModalDelete = document.getElementById("nameModalDelete");
  const nameModalOk = document.getElementById("nameModalOk");
  const nameModalCancel = document.getElementById("nameModalCancel");

  function openModal({ title, showInput, showDuration, showDateRange, showDelete, initialValue, initialStart, initialEnd, notice = false }) {
    return new Promise((resolve) => {
      nameModalTitle.textContent = title;
      nameModalInput.hidden = !showInput;
      nameModalDuration.hidden = !showDuration;
      nameModalDateRange.hidden = !showDateRange;
      nameModalDelete.hidden = !showDelete;
      nameModalCancel.hidden = notice;
      if (showInput) nameModalInput.value = initialValue || "";
      if (showDuration) {
        durationHoursInput.value = "0";
        durationMinutesInput.value = "0";
      }
      if (showDateRange) {
        dateRangeStartInput.value = initialStart || todayStr();
        dateRangeEndInput.value = initialEnd || initialStart || todayStr();
      }
      nameModal.hidden = false;
      if (showInput) {
        nameModalInput.focus();
        nameModalInput.select();
      } else if (showDuration) {
        durationHoursInput.focus();
        durationHoursInput.select();
      } else {
        nameModalOk.focus();
      }

      // The date-title editor can open on pointerup; WebKit may still
      // dispatch the compatibility mouse events of that same touch over
      // the newly opened dialog. Require a fresh physical press for
      // date-title dialog actions, as in the task choice dialog.
      let dateDialogPressed = false;
      const backdropEvent = showDateRange ? "pointerdown" : "mousedown";
      function acceptsAction(e) {
        return !showDateRange || !e || e.detail === 0 || dateDialogPressed;
      }

      function cleanup(result) {
        nameModal.hidden = true;
        nameModalInput.hidden = false;
        nameModalDuration.hidden = true;
        nameModalDateRange.hidden = true;
        nameModalDelete.hidden = true;
        nameModalCancel.hidden = false;
        nameModalOk.removeEventListener("click", onOk);
        nameModalDelete.removeEventListener("click", onDelete);
        nameModalCancel.removeEventListener("click", onCancel);
        nameModal.removeEventListener(backdropEvent, onBackdrop);
        document.removeEventListener("keydown", onKeydown);
        resolve(result);
      }
      function onOk(e) {
        if (!acceptsAction(e)) return;
        if (showDateRange) {
          let start = dateRangeStartInput.value || initialStart || todayStr();
          let end = dateRangeEndInput.value || start;
          if (end < start) {
            const t = start;
            start = end;
            end = t;
          }
          cleanup({ label: nameModalInput.value, start, end });
        } else if (showInput) {
          cleanup(nameModalInput.value);
        } else if (showDuration) {
          const hours = Math.max(0, parseInt(durationHoursInput.value, 10) || 0);
          const minutes = Math.max(0, parseInt(durationMinutesInput.value, 10) || 0);
          cleanup({ hours, minutes });
        } else {
          cleanup(true);
        }
      }
      // 削除は「名前欄を空にしてOKする」のと同じ扱い(既存の空欄=削除の
      // 判定ロジックをそのまま使い回す)。
      function onDelete(e) {
        if (!acceptsAction(e)) return;
        nameModalInput.value = "";
        onOk();
      }
      function onCancel(e) {
        if (!acceptsAction(e)) return;
        cleanup(showInput || showDuration || showDateRange ? null : false);
      }
      function onBackdrop(e) {
        if (e.target === nameModal) onCancel();
        else dateDialogPressed = true;
      }
      function onKeydown(e) {
        if (e.key === "Enter") {
          e.preventDefault();
          onOk();
        } else if (e.key === "Escape") {
          onCancel();
        }
      }

      nameModalOk.addEventListener("click", onOk);
      nameModalDelete.addEventListener("click", onDelete);
      nameModalCancel.addEventListener("click", onCancel);
      nameModal.addEventListener(backdropEvent, onBackdrop);
      document.addEventListener("keydown", onKeydown);
    });
  }

  function openNameModal(initial, title = "タスク名を入力") {
    return openModal({ title, showInput: true, initialValue: initial });
  }

  function openConfirmModal(message) {
    return openModal({ title: message, showInput: false });
  }

  // 日付タイトル(複数日にまたがれる、時刻・終日設定を持たない日付だけの
  // イベント)の名前+開始日+終了日をまとめて入力する。
  function openDayTitleModal(entry) {
    return openModal({
      title: "日付のタイトルを入力",
      showInput: true,
      showDateRange: true,
      showDelete: !!entry.id,
      initialValue: entry.label || "",
      initialStart: entry.start,
      initialEnd: entry.end,
    });
  }

  function openDurationModal(title) {
    return openModal({ title, showDuration: true });
  }

  // 予定/タスク1件ごとに持たせる自由記述メモ用の専用モーダル。改行を
  // 許すためtextareaを使うので、Enterで送信するnameModal(openModal)とは
  // 別に持つ(Enterは改行として使わせる)。
  const itemMemoModal = document.getElementById("itemMemoModal");
  const itemMemoModalInput = document.getElementById("itemMemoModalInput");
  const itemMemoModalOk = document.getElementById("itemMemoModalOk");
  const itemMemoModalDelete = document.getElementById("itemMemoModalDelete");
  const itemMemoModalCancel = document.getElementById("itemMemoModalCancel");

  // タスクページから予定(スケジュール内、子タスクを持つもの)をタップ
  // した時に開く、予定詳細パネルのモーダル版。中身(タスクページ上部
  // #tasklistPlanDetailContent)自体はshowPlanDetailが組み立てる既存の
  // weekly/daily用パネルと全く同じ内容を再利用する(planDetailOverrideEl
  // 参照) — タスクページにはweekly/dailyのようなデイリーへの遷移を伴わず
  // その場で編集できるようにするため。
  const tasklistPlanDetailModal = document.getElementById("tasklistPlanDetailModal");
  const tasklistPlanDetailContent = document.getElementById("tasklistPlanDetailContent");
  const tasklistPlanDetailCloseBtn = document.getElementById("tasklistPlanDetailCloseBtn");

  function openMemoModal(initial) {
    return new Promise((resolve) => {
      itemMemoModalInput.value = initial || "";
      itemMemoModal.hidden = false;
      itemMemoModalInput.focus();

      function cleanup(result) {
        itemMemoModal.hidden = true;
        itemMemoModalOk.removeEventListener("click", onOk);
        itemMemoModalDelete.removeEventListener("click", onDelete);
        itemMemoModalCancel.removeEventListener("click", onCancel);
        itemMemoModal.removeEventListener("mousedown", onBackdrop);
        document.removeEventListener("keydown", onKeydown);
        resolve(result);
      }
      function onOk() {
        cleanup(itemMemoModalInput.value);
      }
      function onDelete() {
        cleanup("");
      }
      function onCancel() {
        cleanup(null);
      }
      function onBackdrop(e) {
        if (e.target === itemMemoModal) onCancel();
      }
      function onKeydown(e) {
        if (e.key === "Escape") onCancel();
      }

      itemMemoModalOk.addEventListener("click", onOk);
      itemMemoModalDelete.addEventListener("click", onDelete);
      itemMemoModalCancel.addEventListener("click", onCancel);
      itemMemoModal.addEventListener("mousedown", onBackdrop);
      document.addEventListener("keydown", onKeydown);
    });
  }

  const newTaskBtn = document.getElementById("newTaskBtn");

  newTaskBtn.addEventListener("click", async () => {
    stopIfRunning(state.sidework);
    const elapsed = state.sidework.elapsedMs;
    if (elapsed <= 0) return;

    const name = await openNameModal("");
    if (name === null) return;

    const prev = exclusiveGroup().find((it) => it.running);
    if (prev) {
      subtractElapsed(prev, elapsed);
    }

    const newTask = freshItem(name);
    newTask.elapsedMs = elapsed;
    state.items.unshift(newTask);
    state.sidework.elapsedMs = 0;
    saveState();
    buildRows();
    render();
  });

  // --- chore (予定外タスク) widget: joins the exclusive group, unlike sidework ---

  const choreInput = document.getElementById("choreInput");
  const choreCircle = document.getElementById("choreCircle");
  const choreTime = document.getElementById("choreTime");
  const choreWidget = document.getElementById("choreWidget");

  choreInput.value = state.chore.label;
  choreInput.addEventListener("input", () => {
    state.chore.label = choreInput.value;
    saveState();
  });

  choreCircle.addEventListener("click", () => toggleExclusive(state.chore));

  resetAllBtn.addEventListener("click", async () => {
    const ok = await openConfirmModal("今日の記録を履歴に保存してリセットします。よろしいですか?");
    if (!ok) return;
    closeRunningSegments();
    archiveDay(state.day);
    resetAllTracking();
    state.segments = [];
    saveState();
    renderHistory();
    render();
  });

  // 複数デバイス間の同期(Googleログイン)は sync.js 側の SUPABASE_URL /
  // SUPABASE_ANON_KEY が未設定の間は完全に無効なので、その場合はボタン自体
  // を表示しない。
  if (window.AppSync?.isConfigured()) {
    // sync.js updates the label, indicator and disabled state dynamically.
    syncBtn.addEventListener("click", async () => {
      if (window.AppSync.isSignedIn()) {
        const ok = await openConfirmModal("ログアウトします。よろしいですか?");
        if (!ok) return;
        await window.AppSync.signOut();
      } else {
        await window.AppSync.signIn();
      }
    });
  }

  // --- 設定ページ: 時限表示 ---

  function sortPeriodsByStartTime() {
    periodSettings.periods.sort((a, b) => (a.hour * 60 + a.minute) - (b.hour * 60 + b.minute));
  }

  function renderPeriodSettingsUI() {
    periodEnabledToggle.checked = periodSettings.enabled;
    periodSettingsList.innerHTML = "";
    periodSettings.periods.forEach((period, idx) => {
      const row = document.createElement("div");
      row.className = "period-row";
      row.classList.toggle("period-row-disabled", !period.enabled);

      const top = document.createElement("div");
      top.className = "period-row-top";

      const enabledCheckbox = document.createElement("input");
      enabledCheckbox.type = "checkbox";
      enabledCheckbox.className = "period-enabled-checkbox";
      enabledCheckbox.checked = period.enabled;
      enabledCheckbox.setAttribute("aria-label", "この時限を表示する");
      enabledCheckbox.addEventListener("change", () => {
        period.enabled = enabledCheckbox.checked;
        row.classList.toggle("period-row-disabled", !period.enabled);
        savePeriodSettings();
        refreshCalendarHours();
        renderTimetableSettingsUI();
        renderCalendar();
      });

      const symbolInput = document.createElement("input");
      symbolInput.type = "text";
      symbolInput.className = "period-symbol-input";
      symbolInput.maxLength = 3;
      symbolInput.value = period.symbol;
      symbolInput.setAttribute("aria-label", "時限の表示記号");
      symbolInput.addEventListener("change", () => {
        period.symbol = symbolInput.value;
        savePeriodSettings();
        refreshCalendarHours();
        renderTimetableSettingsUI();
        renderCalendar();
      });

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "period-delete-btn";
      deleteBtn.setAttribute("aria-label", "この時限を削除");
      deleteBtn.textContent = "×";
      deleteBtn.addEventListener("click", () => {
        periodSettings.periods.splice(idx, 1);
        savePeriodSettings();
        // この時限を参照していた時間割の科目名も一緒に手放す(削除した
        // 時限の枠だけ残り続けても表示のしようがないため)。
        Object.keys(timetable).forEach((day) => {
          if (timetable[day] && period.id in timetable[day]) delete timetable[day][period.id];
        });
        saveTimetable();
        renderPeriodSettingsUI();
        refreshCalendarHours();
        renderTimetableSettingsUI();
        renderCalendar();
      });

      top.append(enabledCheckbox, symbolInput, deleteBtn);

      // 開始時刻が終了時刻以降にならないよう、変更のたびに揃え直す
      // (終了 <= 開始になったら終了を開始+5分へ押し出す)。
      function clampPeriodTimes() {
        const startMin = period.hour * 60 + period.minute;
        const endMin = period.endHour * 60 + period.endMinute;
        if (endMin <= startMin) {
          const fixed = Math.min(23 * 60 + 55, startMin + 5);
          period.endHour = Math.floor(fixed / 60);
          period.endMinute = fixed % 60;
        }
      }

      function onPeriodTimeChange() {
        clampPeriodTimes();
        sortPeriodsByStartTime();
        savePeriodSettings();
        renderPeriodSettingsUI();
        refreshCalendarHours();
        renderCalendar();
      }

      // 開始/終了、どちらも同じ形(時セレクト:分セレクト)なので共通化 —
      // getter/setterで対象のフィールド(hour/minuteかendHour/endMinuteか)
      // だけを切り替える。
      function buildTimeSelects(getHour, setHour, getMinute, setMinute, hourLabel, minuteLabel) {
        const hourSelect = document.createElement("select");
        hourSelect.className = "period-hour-select";
        hourSelect.setAttribute("aria-label", hourLabel);
        for (let h = 0; h < 24; h++) {
          const opt = document.createElement("option");
          opt.value = String(h);
          opt.textContent = `${h}時`;
          if (h === getHour()) opt.selected = true;
          hourSelect.appendChild(opt);
        }
        hourSelect.addEventListener("change", () => {
          setHour(Number(hourSelect.value));
          onPeriodTimeChange();
        });

        const minuteSelect = document.createElement("select");
        minuteSelect.className = "period-minute-select";
        minuteSelect.setAttribute("aria-label", minuteLabel);
        for (let m = 0; m < 60; m += 5) {
          const opt = document.createElement("option");
          opt.value = String(m);
          opt.textContent = String(m).padStart(2, "0");
          if (m === getMinute()) opt.selected = true;
          minuteSelect.appendChild(opt);
        }
        minuteSelect.addEventListener("change", () => {
          setMinute(Number(minuteSelect.value));
          onPeriodTimeChange();
        });

        return [hourSelect, minuteSelect];
      }

      const timeRow = document.createElement("div");
      timeRow.className = "period-row-time";

      const [startHourSelect, startMinuteSelect] = buildTimeSelects(
        () => period.hour,
        (v) => (period.hour = v),
        () => period.minute,
        (v) => (period.minute = v),
        "時限の開始時(時)",
        "時限の開始時(分・5分刻み)"
      );
      const startSep = document.createElement("span");
      startSep.className = "period-row-time-sep";
      startSep.textContent = ":";

      const rangeSep = document.createElement("span");
      rangeSep.className = "period-row-time-range-sep";
      rangeSep.textContent = "〜";

      const [endHourSelect, endMinuteSelect] = buildTimeSelects(
        () => period.endHour,
        (v) => (period.endHour = v),
        () => period.endMinute,
        (v) => (period.endMinute = v),
        "時限の終了時(時)",
        "時限の終了時(分・5分刻み)"
      );
      const endSep = document.createElement("span");
      endSep.className = "period-row-time-sep";
      endSep.textContent = ":";

      timeRow.append(startHourSelect, startSep, startMinuteSelect, rangeSep, endHourSelect, endSep, endMinuteSelect);

      // 時限マークをその枠の「始まり」と「中間(開始〜終了の中央)」の
      // どちらに表示するか — initCalendarHours側でこの値を見て位置を
      // 決める(cal-period-labelはtranslateY(-50%)で縦中心に揃うので、
      // どちらの位置指定でも見た目の高さは同じ考え方で扱える)。
      const placementRow = document.createElement("div");
      placementRow.className = "period-row-placement";

      const placementLabel = document.createElement("span");
      placementLabel.className = "period-row-placement-label";
      placementLabel.textContent = "表示位置";

      const placementSelect = document.createElement("select");
      placementSelect.className = "period-placement-select";
      placementSelect.setAttribute("aria-label", "時限マークの表示位置");
      [
        { value: "start", label: "始まりに配置" },
        { value: "middle", label: "中間に配置" },
      ].forEach(({ value, label }) => {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = label;
        if (value === period.placement) opt.selected = true;
        placementSelect.appendChild(opt);
      });
      placementSelect.addEventListener("change", () => {
        period.placement = placementSelect.value;
        savePeriodSettings();
        refreshCalendarHours();
      });

      placementRow.append(placementLabel, placementSelect);

      row.append(top, timeRow, placementRow);
      periodSettingsList.appendChild(row);
    });
  }

  periodEnabledToggle.addEventListener("change", () => {
    periodSettings.enabled = periodEnabledToggle.checked;
    savePeriodSettings();
    refreshCalendarHours();
  });

  // 設定ページのチェックボックス4つ(ウィークリー用/デイリー用それぞれの
  // 今週中・いつか) + ウィークリー/デイリー各ページのボタン4つ、計8箇所の
  // 見た目を1箇所にまとめて揃える。ウィークリーとデイリーは互いに独立
  // (どちらかを切り替えてももう片方には影響しない)。「当日中」はウィーク
  // リーだけの設定なので、チェックボックス・ボタンともに1箇所ずつ。
  function updateBoxDisplayToggleUI() {
    showThisWeekBoxWeeklyToggle.checked = displaySettings.showThisWeekBoxWeekly;
    showThisWeekBoxDailyToggle.checked = displaySettings.showThisWeekBoxDaily;
    showSomedayBoxWeeklyToggle.checked = displaySettings.showSomedayBoxWeekly;
    showSomedayBoxDailyToggle.checked = displaySettings.showSomedayBoxDaily;
    showUnscheduledBoxWeeklyToggle.checked = displaySettings.showUnscheduledBoxWeekly;
    weeklyThisWeekToggleBtn.classList.toggle("active", displaySettings.showThisWeekBoxWeekly);
    weeklyThisWeekToggleBtn.setAttribute("aria-pressed", String(displaySettings.showThisWeekBoxWeekly));
    calendarThisWeekToggleBtn.classList.toggle("active", displaySettings.showThisWeekBoxDaily);
    calendarThisWeekToggleBtn.setAttribute("aria-pressed", String(displaySettings.showThisWeekBoxDaily));
    weeklySomedayToggleBtn.classList.toggle("active", displaySettings.showSomedayBoxWeekly);
    weeklySomedayToggleBtn.setAttribute("aria-pressed", String(displaySettings.showSomedayBoxWeekly));
    calendarSomedayToggleBtn.classList.toggle("active", displaySettings.showSomedayBoxDaily);
    calendarSomedayToggleBtn.setAttribute("aria-pressed", String(displaySettings.showSomedayBoxDaily));
    weeklyUnscheduledToggleBtn.classList.toggle("active", displaySettings.showUnscheduledBoxWeekly);
    weeklyUnscheduledToggleBtn.setAttribute("aria-pressed", String(displaySettings.showUnscheduledBoxWeekly));
  }

  // 端末ごと・日/週ごとの表示専用設定。予定やタスク、同期データは変更しない。
  // 新規・未設定時は予定を広く見るためOFF。各欄の個別設定とは独立する。
  const TASK_TRAY_VISIBILITY_KEY = "todoStopwatch:calendarTaskTrays:v1";
  // Weekly and 3-day use the same visual DOM but keep separate device preferences.
  let multiDayViewKey = "weekly";
  const calendarTaskTrays = { weekly: false, daily: false, threeDay: true };
  try {
    const stored = JSON.parse(localStorage.getItem(TASK_TRAY_VISIBILITY_KEY) || "null");
    for (const key of Object.keys(calendarTaskTrays)) {
      if (typeof stored?.[key] === "boolean") calendarTaskTrays[key] = stored[key];
    }
  } catch {}
  // Device-local daily arrangement; keep the original memo and task nodes,
  // including the editor state, event listeners and data/storage identity.
  const DAILY_LAYOUT_KEY = "todoStopwatch:dailyLayout:v1";
  let dailyLayout = { tasksRight: false, memoVisible: true };
  try {
    const stored = JSON.parse(localStorage.getItem(DAILY_LAYOUT_KEY) || "null");
    dailyLayout.tasksRight = stored?.tasksRight === true;
    dailyLayout.memoVisible = stored?.memoVisible !== false;
  } catch {}
  const dailyCalendarView = document.getElementById("calendarCalendarView");
  const dailyRightColumn = dailyCalendarView.querySelector(".daily-right-col");
  const dailyMemoRow = document.getElementById("dailyMemoRow");
  const dailyTaskStack = document.getElementById("dailyTaskStack");
  const dailyLayoutToggleBtn = document.getElementById("dailyLayoutToggleBtn");
  const dailyMemoSections = [dailyCalendarView.querySelector(".briefing-memo-section"), dailyCalendarView.querySelector(".daily-memo-section")];
  const dailyTaskSections = ["ThisWeekBox", "ThisWeekDrilldown", "UnplannedBox",
    "SubtaskConnector", "SubtaskBox", "GrandchildConnector", "GrandchildBox",
    "GreatGrandchildConnector", "GreatGrandchildBox"].map(suffix => document.getElementById("calendar" + suffix));
  function saveDailyLayout() {
    try { localStorage.setItem(DAILY_LAYOUT_KEY, JSON.stringify(dailyLayout)); } catch {}
  }
  function updateDailyLayoutUI() {
    const tasksRight = dailyLayout.tasksRight;
    dailyCalendarView.classList.toggle("daily-tasks-right", tasksRight);
    if (tasksRight && dailyTaskSections[0].parentElement !== dailyTaskStack) {
      dailyTaskStack.append(...dailyTaskSections);
      dailyMemoRow.append(...dailyMemoSections);
    } else if (!tasksRight && dailyTaskSections[0].parentElement !== dailyCalendarView) {
      dailyTaskSections.forEach(section => dailyCalendarView.insertBefore(section, dailyDetailEl));
      dailyRightColumn.append(...dailyMemoSections);
    }
    dailyTaskStack.hidden = !tasksRight;
    dailyMemoRow.hidden = !tasksRight || !dailyLayout.memoVisible;
    dailyLayoutToggleBtn.setAttribute("aria-pressed", String(tasksRight));
    dailyLayoutToggleBtn.textContent = tasksRight ? "配置：タスク右" : "配置：メモ右";
  }
  function updateCalendarTaskTraysUI() {
    updateDailyLayoutUI();
    for (const [key, prefix] of [["weekly", "weekly"], ["daily", "calendar"]]) {
      const memoSwitch = key === "daily" && dailyLayout.tasksRight;
      const trayKey = key === "weekly" ? multiDayViewKey : key;
      const visible = memoSwitch ? dailyLayout.memoVisible : calendarTaskTrays[trayKey];
      const button = document.getElementById(prefix + "TaskVisibilityBtn");
      document.getElementById(prefix + "CalendarView").classList.toggle("task-trays-hidden", !memoSwitch && !visible);
      button.classList.toggle("active", visible);
      button.setAttribute("aria-pressed", String(visible));
      const subject = memoSwitch ? "メモ" : "タスク";
      button.setAttribute("aria-label", (key === "weekly" ? (multiDayViewKey === "threeDay" ? "3日" : "週") : "日") + "の" + subject + "表示");
      button.title = subject + "欄の表示切替";
      button.textContent = subject + (visible ? " ON" : " OFF");
    }
  }
  function refreshCalendarTrayLayout(prefix, refreshTrays) {
    if (refreshTrays) {
      renderThisWeekTray();
      renderSomedayList();
      applyCalendarPlanEditingVisibility();
    }
    const refitPlans = () => document.getElementById(prefix + "CalendarView")
      .querySelectorAll(".cal-plan-block").forEach(fitCalendarPlanContent);
    refitPlans();
    requestAnimationFrame(() => {
      updateDailyCalScrollbar();
      updateWeeklyCalScrollbar();
      refitPlans();
      repositionSomedayConnectors();
      repositionThisWeekDrilldowns();
    });
  }
  for (const [key, prefix] of [["weekly", "weekly"], ["daily", "calendar"]]) {
    document.getElementById(prefix + "TaskVisibilityBtn").addEventListener("click", () => {
      const memoSwitch = key === "daily" && dailyLayout.tasksRight;
      const trayKey = key === "weekly" ? multiDayViewKey : key;
      if (memoSwitch) {
        dailyLayout.memoVisible = !dailyLayout.memoVisible;
        saveDailyLayout();
      } else {
        calendarTaskTrays[trayKey] = !calendarTaskTrays[trayKey];
        try { localStorage.setItem(TASK_TRAY_VISIBILITY_KEY, JSON.stringify(calendarTaskTrays)); } catch {}
      }
      updateCalendarTaskTraysUI();
      refreshCalendarTrayLayout(prefix, !memoSwitch && calendarTaskTrays[trayKey]);
    });
  }
  dailyLayoutToggleBtn.addEventListener("click", () => {
    dailyLayout.tasksRight = !dailyLayout.tasksRight;
    saveDailyLayout();
    const scrollTop = dailyWeekBodyEl.scrollTop;
    updateCalendarTaskTraysUI();
    closeCalendarMenus();
    refreshCalendarTrayLayout("calendar", true);
    dailyWeekBodyEl.scrollTop = scrollTop;
    document.getElementById("calendarMoreBtn").focus({preventScroll: true});
  });
  updateCalendarTaskTraysUI();

  // A screen-only preference. Keep the logical calendar week (Monday–Sunday)
  // intact, including all data and seven-day navigation/printing.
  const WEEKEND_VISIBILITY_KEY = "todoStopwatch:weeklyWeekendVisible:v1";
  let weeklyWeekendVisible = true;
  // Today may reveal the weekend in the current week without changing the
  // device's saved five-day preference.
  let weeklyWeekendRevealAnchor = null;
  try { weeklyWeekendVisible = localStorage.getItem(WEEKEND_VISIBILITY_KEY) !== "0"; } catch {}
  const weeklyWeekendVisibilityBtn = document.getElementById("weeklyWeekendVisibilityBtn");
  function weeklyWeekendDisplayed() {
    return weeklyWeekendVisible || weeklyWeekendRevealAnchor !== null;
  }
  function updateWeeklyWeekendUI() {
    const displayed = weeklyWeekendDisplayed();
    weeklyWeekendVisibilityBtn.classList.toggle("active", displayed);
    weeklyWeekendVisibilityBtn.setAttribute("aria-pressed", String(displayed));
    weeklyWeekendVisibilityBtn.textContent = displayed ? "土日 ON" : "土日 OFF";
  }
  weeklyWeekendVisibilityBtn.addEventListener("click", () => {
    if (activePage !== WEEKLY_PAGE) return;
    weeklyWeekendVisible = !weeklyWeekendDisplayed();
    weeklyWeekendRevealAnchor = null;
    try { localStorage.setItem(WEEKEND_VISIBILITY_KEY, weeklyWeekendVisible ? "1" : "0"); } catch {}
    updateWeeklyWeekendUI();
    closeCalendarMenus();
    // Don't leave a hidden weekend's detail or plan selection active.
    selectedPlanId = null;
    selectedDayDetail = null;
    const scrollTop = weeklyWeekBodyEl.scrollTop;
    renderCalendar();
    weeklyWeekBodyEl.scrollTop = scrollTop;
    updateWeeklyCalScrollbar();
  });
  updateWeeklyWeekendUI();

  // Calendar controls are presentation-only, with no effect on cloud data.
  // A short press retains calendar navigation. Press and hold just the
  // date numeral (or right-click on desktop) to edit its own decoration.
  const dateMarkModal = document.getElementById("dateMarkModal");
  const dateMarkChoices = [...dateMarkModal.querySelectorAll("[data-mark-choice]")];
  let editingMarkDate = null;
  let dateMarkOpener = null;
  let ignoreDateMarkClickUntil = 0;
  // The iOS long-press may retarget to a newly displayed button. Prevent
  // selection/callouts only in these controls, never in editable memos.
  function isDateMarkControl(node) {
    const element = node?.nodeType === 1 ? node : node?.parentElement;
    return !!element?.closest("#dateMarkModal, .planner-date-mark, .daily-date-label");
  }
  function clearDateMarkSelection() {
    const selection = window.getSelection();
    if (selection?.rangeCount &&
        (isDateMarkControl(selection.anchorNode) || isDateMarkControl(selection.focusNode))) {
      selection.removeAllRanges();
    }
  }
  document.addEventListener("selectstart", e => {
    if (isDateMarkControl(e.target)) e.preventDefault();
  }, true);
  document.addEventListener("selectionchange", clearDateMarkSelection);
  dateMarkModal.addEventListener("contextmenu", e => e.preventDefault());
  function focusDateMarkChoice() {
    dateMarkChoices.find(btn => btn.getAttribute("aria-pressed") === "true")?.focus({preventScroll:true});
  }
  function openDateMarkEditor(dateStr, opener, duringHold = false) {
    closeCalendarMenus();
    editingMarkDate = dateStr;
    dateMarkOpener = opener;
    document.getElementById("dateMarkTitle").textContent = formatDateLabel(dateStr) + " の印";
    dateMarkChoices.forEach(btn => btn.setAttribute("aria-pressed",
      String(btn.dataset.markChoice === (dayMarks[dateStr] || ""))));
    // Visible immediately, but don't let Safari hit-test or focus option
    // text beneath the original finger until that gesture has ended.
    dateMarkModal.classList.toggle("date-mark-hold-active", duringHold);
    dateMarkModal.hidden = false;
    clearDateMarkSelection();
    if (!duringHold) focusDateMarkChoice();
  }
  function closeDateMarkEditor() {
    clearDateMarkSelection();
    dateMarkModal.classList.remove("date-mark-hold-active");
    dateMarkModal.hidden = true;
    editingMarkDate = null;
    if (dateMarkOpener?.isConnected) dateMarkOpener.focus({preventScroll:true});
    dateMarkOpener = null;
  }
  document.addEventListener("pointerdown", () => { ignoreDateMarkClickUntil = 0; }, true);
  document.addEventListener("click", e => {
    // A compatibility click from the press which opened the popup must
    // neither navigate to another page nor choose a mark.
    if (Date.now() < ignoreDateMarkClickUntil) {
      e.preventDefault();
      e.stopImmediatePropagation();
      ignoreDateMarkClickUntil = 0;
    }
  }, true);
  function applyDateMark(el, dateStr) {
    el.classList.add("planner-date-mark");
    el.classList.toggle("date-is-today", dateStr === todayStr());
    el.dataset.dayMark = dayMarks[dateStr] || "";
    el.title = (dayMarks[dateStr] === "holiday" ? "休日・" :
      dayMarks[dateStr] === "paidLeave" ? "有給・" : "") + "長押しで日付の印を設定";
  }
  function bindDateMarkPress(el, dateOrGetter) {
    const getDate = () => typeof dateOrGetter === "function" ? dateOrGetter() : dateOrGetter;
    let press = null;
    el.addEventListener("pointerdown", e => {
      if (e.button !== 0 || !e.isPrimary || press || !dateMarkModal.hidden) return;
      const ctx = { id: e.pointerId, x: e.clientX, y: e.clientY, date: getDate(),
        opened: false, timer: null };
      press = ctx;

      function finish() {
        clearTimeout(ctx.timer);
        document.removeEventListener("pointermove", onMove, true);
        document.removeEventListener("pointerup", onEnd, true);
        document.removeEventListener("pointercancel", onEnd, true);
        window.removeEventListener("blur", finish);
        if (press === ctx) press = null;
        // The finger may remain down far longer than the hold threshold.
        // Keep the compatibility click suppressed until after it is released.
        if (ctx.opened) {
          ignoreDateMarkClickUntil = Date.now() + 800;
          dateMarkModal.classList.remove("date-mark-hold-active");
          clearDateMarkSelection();
          if (!dateMarkModal.hidden) focusDateMarkChoice();
        }
      }
      function onMove(ev) {
        if (ev.pointerId !== ctx.id) return;
        if (ctx.opened) {
          // Do not turn a drag after opening into a background calendar swipe.
          ev.preventDefault();
          ev.stopPropagation();
        } else if (Math.hypot(ev.clientX - ctx.x, ev.clientY - ctx.y) > 8) {
          finish();
        }
      }
      function onEnd(ev) {
        if (ev.pointerId !== ctx.id) return;
        if (ctx.opened) ev.preventDefault();
        finish();
      }
      document.addEventListener("pointermove", onMove, {capture:true, passive:false});
      document.addEventListener("pointerup", onEnd, true);
      document.addEventListener("pointercancel", onEnd, true);
      window.addEventListener("blur", finish);
      ctx.timer = setTimeout(() => {
        if (press !== ctx || !el.isConnected || el.closest(".page")?.inert ||
            getDate() !== ctx.date || !dateMarkModal.hidden) {
          finish();
          return;
        }
        ctx.opened = true;
        ignoreDateMarkClickUntil = Infinity;
        vibrate(20);
        openDateMarkEditor(ctx.date, el, true);
      }, 450);
    });
    el.addEventListener("contextmenu", e => {
      e.preventDefault();
      e.stopPropagation();
      // Context menus on touch are handled by the hold timer. Right-click
      // remains a direct way to edit a date with a mouse.
      if (!press && dateMarkModal.hidden && e.button === 2 && e.pointerType !== "touch") {
        openDateMarkEditor(getDate(), el);
      }
    });
  }
  dateMarkChoices.forEach(btn => btn.addEventListener("click", () => {
    if (!editingMarkDate) return;
    const date = editingMarkDate;
    const mark = btn.dataset.markChoice;
    if ((dayMarks[date] || "") === mark) { closeDateMarkEditor(); return; }
    captureUndoSnapshot("dayMark:" + date);
    if (mark) dayMarks[date] = mark;
    else delete dayMarks[date];
    saveDayMarks();
    closeDateMarkEditor();
    renderCalendar();
  }));
  document.getElementById("dateMarkCancel").addEventListener("click", closeDateMarkEditor);
  dateMarkModal.addEventListener("click", e => { if (e.target === dateMarkModal) closeDateMarkEditor(); });
  dateMarkModal.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.preventDefault(); closeDateMarkEditor(); }
    if (e.key === "Tab") {
      const buttons = [...dateMarkModal.querySelectorAll("button")];
      if (e.shiftKey && document.activeElement === buttons[0]) { e.preventDefault(); buttons.at(-1).focus(); }
      else if (!e.shiftKey && document.activeElement === buttons.at(-1)) { e.preventDefault(); buttons[0].focus(); }
    }
  });
  bindDateMarkPress(dailyWeekLabelEl, () => dailyWeekAnchor);
  dailyWeekLabelEl.addEventListener("click", () =>
    openDateMarkEditor(dailyWeekAnchor, dailyWeekLabelEl));
  document.getElementById("calendarDateMarkBtn").addEventListener("click", () =>
    openDateMarkEditor(dailyWeekAnchor, document.getElementById("calendarMoreBtn")));

  function closeCalendarMenus() {
    for (const prefix of ["weekly", "calendar"]) {
      document.getElementById(prefix + "MorePanel").hidden = true;
      document.getElementById(prefix + "MoreBtn").setAttribute("aria-expanded", "false");
    }
  }
  for (const prefix of ["weekly", "calendar"]) {
    const button = document.getElementById(prefix + "MoreBtn");
    const panel = document.getElementById(prefix + "MorePanel");
    button.addEventListener("click", () => {
      const opening = panel.hidden;
      closeCalendarMenus();
      panel.hidden = !opening;
      button.setAttribute("aria-expanded", String(opening));
    });
    document.addEventListener("pointerdown", e => {
      if (!panel.hidden && !panel.contains(e.target) && !button.contains(e.target)) closeCalendarMenus();
    });
    panel.querySelector(".print-toggle-btn").addEventListener("click", closeCalendarMenus);
  }
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape") return;
    const openButton = document.querySelector(".calendar-more-btn[aria-expanded='true']");
    if (openButton) {
      closeCalendarMenus();
      openButton.focus();
    }
  });

  const CALENDAR_HINT_KEY = "todoStopwatch:calendarHintDismissed:v1";
  let calendarHintDismissed = false;
  try { calendarHintDismissed = localStorage.getItem(CALENDAR_HINT_KEY) === "1"; } catch {}
  function dismissCalendarHint() {
    calendarHintDismissed = true;
    try { localStorage.setItem(CALENDAR_HINT_KEY, "1"); } catch {}
    for (const id of ["dailyEmptyHint", "weeklyEmptyHint"]) document.getElementById(id).hidden = true;
  }
  document.querySelectorAll(".calendar-hint-close").forEach(button => button.addEventListener("click", dismissCalendarHint));

  const PLANNER_COLORS_KEY = "todoStopwatch:plannerColors:v1";
  let paperColors = true;
  try { paperColors = localStorage.getItem(PLANNER_COLORS_KEY) !== "classic"; } catch {}
  const plannerColorsToggle = document.getElementById("plannerColorsToggle");
  function applyPlannerColors() {
    document.documentElement.dataset.plannerColors = paperColors ? "paper" : "classic";
    plannerColorsToggle.checked = paperColors;
  }
  applyPlannerColors();
  plannerColorsToggle.addEventListener("change", () => {
    paperColors = plannerColorsToggle.checked;
    try { localStorage.setItem(PLANNER_COLORS_KEY, paperColors ? "paper" : "classic"); } catch {}
    applyPlannerColors();
  });

  // The calendar surface and ink colors are independent device preferences.
  // Neither preference changes plans, task data, time ranges or sync.
  const PLANNER_TIMELINE_KEY = "todoStopwatch:plannerTimeline:v1";
  let paperTimeline = true;
  try { paperTimeline = localStorage.getItem(PLANNER_TIMELINE_KEY) !== "classic"; } catch {}
  const plannerTimelineToggle = document.getElementById("plannerTimelineToggle");
  function applyPlannerTimeline() {
    document.documentElement.dataset.plannerTimeline = paperTimeline ? "paper" : "classic";
    plannerTimelineToggle.checked = paperTimeline;
  }
  applyPlannerTimeline();
  plannerTimelineToggle.addEventListener("change", () => {
    paperTimeline = plannerTimelineToggle.checked;
    try { localStorage.setItem(PLANNER_TIMELINE_KEY, paperTimeline ? "paper" : "classic"); } catch {}
    applyPlannerTimeline();
  });

  // Experimental, device-local typography; never rewrite or sync plan labels.
  const SMART_PLAN_TITLES_KEY = "todoStopwatch:smartPlanTitles:v1";
  let smartPlanTitles = false;
  try { smartPlanTitles = localStorage.getItem(SMART_PLAN_TITLES_KEY) === "1"; } catch {}
  const smartPlanTitlesToggle = document.getElementById("smartPlanTitlesToggle");
  function applySmartPlanTitlesSetting() {
    if (smartPlanTitlesToggle) smartPlanTitlesToggle.checked = smartPlanTitles;
  }
  applySmartPlanTitlesSetting();
  smartPlanTitlesToggle?.addEventListener("change", () => {
    smartPlanTitles = smartPlanTitlesToggle.checked;
    try { localStorage.setItem(SMART_PLAN_TITLES_KEY, smartPlanTitles ? "1" : "0"); } catch {}
    renderCalendar();
  });

  const WEEKLY_ARROW_PLANS_KEY = "todoStopwatch:weeklyArrowPlans:v1";
  let weeklyArrowPlans = false;
  try { weeklyArrowPlans = localStorage.getItem(WEEKLY_ARROW_PLANS_KEY) === "1"; } catch {}
  const weeklyArrowPlansToggle = document.getElementById("weeklyArrowPlansToggle");
  if (weeklyArrowPlansToggle) {
    weeklyArrowPlansToggle.checked = weeklyArrowPlans;
    weeklyArrowPlansToggle.addEventListener("change", () => {
      weeklyArrowPlans = weeklyArrowPlansToggle.checked;
      try { localStorage.setItem(WEEKLY_ARROW_PLANS_KEY, weeklyArrowPlans ? "1" : "0"); } catch {}
      renderCalendar();
    });
  }

  const DAILY_SMART_PLAN_TITLES_KEY = "todoStopwatch:dailySmartPlanTitles:v1";
  let dailySmartPlanTitles = false;
  try { dailySmartPlanTitles = localStorage.getItem(DAILY_SMART_PLAN_TITLES_KEY) === "1"; } catch {}
  const dailySmartPlanTitlesToggle = document.getElementById("dailySmartPlanTitlesToggle");
  dailySmartPlanTitlesToggle.checked = dailySmartPlanTitles;
  dailySmartPlanTitlesToggle.addEventListener("change", () => {
    dailySmartPlanTitles = dailySmartPlanTitlesToggle.checked;
    try { localStorage.setItem(DAILY_SMART_PLAN_TITLES_KEY, dailySmartPlanTitles ? "1" : "0"); } catch {}
    renderCalendar();
  });

  const DAILY_ARROW_PLANS_KEY = "todoStopwatch:dailyArrowPlans:v1";
  let dailyArrowPlans = false;
  try { dailyArrowPlans = localStorage.getItem(DAILY_ARROW_PLANS_KEY) === "1"; } catch {}
  const dailyArrowPlansToggle = document.getElementById("dailyArrowPlansToggle");
  dailyArrowPlansToggle.checked = dailyArrowPlans;
  dailyArrowPlansToggle.addEventListener("change", () => {
    dailyArrowPlans = dailyArrowPlansToggle.checked;
    try { localStorage.setItem(DAILY_ARROW_PLANS_KEY, dailyArrowPlans ? "1" : "0"); } catch {}
    renderCalendar();
  });

  // Use conservative, transparent phrase boundaries, not an external AI or a
  // guessed summary. Preserve caution/status labels in reading order.
  function smartTitleParts(value) {
    const label = String(value ?? "").trim();
    const flat = { original: label, primary: label, secondary: "", tertiary: "", topic: "", difference: "" };
    if (!label || /中止|延期|取消|取り消|不要|未定|仮|キャンセル|保留|変更|禁止|必須|締切|〆切|期限|欠席|休止|休講|なし|しない|not\b|cancel|tentative|postpon/i.test(label)) return flat;
    const relation = label.match(/^(.+?)(?:に関する|についての|について|関連の)(.+)$/s);
    const separator = label.match(/^([^：:｜|\n]{2,36})[：:｜|\n]\s*(.+)$/s);
    const commonSpace = label.match(/^([^\s]{2,24})[ 　]+(.+)$/s);
    const split = relation || separator || commonSpace;
    if (split) {
      const topic = split[1].trim();
      const difference = split[2].trim();
      if (topic && difference && !/^[0-9０-９]+$/.test(topic)) {
        // Without a contrasting peer, a topic is more informative than a
        // generic "meeting", "confirmation", or "preparation" suffix.
        const generic = /^(?:打ち合わせ|打合せ|打合わせ|会議|ミーティング|確認|準備|連絡|作業|対応|面談|相談|受取|提出|meeting|review|call)(?:する)?$/i.test(difference);
        // Explicit year/edition prefixes are a third level, not discarded.
        // Keep the whole topic as the contrast key so different years are
        // not accidentally treated as a shared topic.
        const edition = topic.match(/^((?:令和|平成|昭和)[0-9０-９元]+年度?|[0-9０-９]{4}年度?|第[0-9０-９]+回)\s*(.+)$/u);
        const topicMain = edition ? edition[2].trim() : topic;
        const tertiary = edition ? edition[1] : "";
        return { original: label, primary: topicMain, secondary: difference, tertiary, topic, topicMain, difference,
          canEmphasizeDifference: !generic && !!relation };
      }
    }
    const recipient = label.match(/^(.{1,24}?(?:さん|様|先生|氏)(?:へ|に))(.+)$/s);
    // A small, explicit grammar joins an existing object and action. Only
    // grammatical "を" / "する" are omitted; qualifiers remain in context.
    const action = (recipient ? recipient[2].trim() : label).match(/^(.{0,60}?)(議事録|報告書|申請書|見積書|資料|書類|メール|原稿)を?(送付|提出|送信|作成|確認|共有|更新|修正|印刷|整理)(?:する)?$/u);
    if (action) {
      const qualifier = action[1].trim();
      const secondary = recipient ? recipient[1].trim() : qualifier;
      const tertiary = recipient ? qualifier : "";
      return { ...flat, primary: action[2] + action[3], secondary, tertiary };
    }
    if (recipient) return { ...flat, primary: recipient[2].trim(), secondary: recipient[1].trim() };
    return flat;
  }

  function sharedSmartAction(text) {
    const match = text.match(/^(.+?)(打ち合わせ|打合わせ|打合せ|ミーティング|会議|面談|相談|確認|準備|連絡|作業|対応|提出|送付)$/u);
    return match ? { distinguishing: match[1].trim(), action: match[2] } : null;
  }

  function smartTitlesForWeek(dayDates) {
    const planList = dayDates.flatMap(date => plansForDate(date));
    const entries = planList.map(plan => [plan, smartTitleParts(plan.label)]);
    const differences = new Map();
    const actionGroups = new Map();
    for (const [, parts] of entries) {
      if (!parts.topic) continue;
      if (!differences.has(parts.topic)) differences.set(parts.topic, new Set());
      differences.get(parts.topic).add(parts.difference);
      const action = sharedSmartAction(parts.difference);
      if (action?.distinguishing) {
        const key = JSON.stringify([parts.topic, action.action]);
        if (!actionGroups.has(key)) actionGroups.set(key, new Set());
        actionGroups.get(key).add(action.distinguishing);
      }
    }
    return new Map(entries.map(([plan, parts]) => {
      const contrast = parts.topic && differences.get(parts.topic)?.size > 1;
      const action = sharedSmartAction(parts.difference);
      const sharedAction = action?.distinguishing &&
        actionGroups.get(JSON.stringify([parts.topic, action.action]))?.size > 1;
      if (sharedAction) {
        // Distinguish the two meetings at a glance: the unique term is large,
        // their shared action is medium, and their shared topic is micro-type.
        return [plan, { ...parts, primary: action.distinguishing,
          secondary: action.action,
          tertiary: [parts.topicMain || parts.topic, parts.tertiary].filter(Boolean).join(" ") }];
      }
      if (contrast || parts.canEmphasizeDifference) {
        return [plan, { ...parts, primary: parts.difference, secondary: parts.topicMain || parts.topic }];
      }
      return [plan, parts];
    }));
  }

  const smartTitleRuns = new WeakMap();

  function appendSmartPlanTitle(titleRow, parts) {
    titleRow.classList.add("smart-plan-title");
    const runs = [];
    for (const [key, cls] of [
      ["primary", "smart-plan-primary"],
      ["secondary", "smart-plan-context"],
      ["tertiary", "smart-plan-detail"]
    ]) {
      const value = parts[key];
      if (!value) continue;
      const span = document.createElement("span");
      span.className = cls;
      span.textContent = value;
      titleRow.appendChild(span);
      runs.push({ el: span, chars: Array.from(value) });
    }
    const ellipsis = document.createElement("span");
    ellipsis.className = "smart-plan-ellipsis";
    ellipsis.textContent = "…";
    ellipsis.hidden = true;
    titleRow.appendChild(ellipsis);
    smartTitleRuns.set(titleRow, { runs, ellipsis });
  }

  // Allow different font sizes on the same line. Measure actual rendered text
  // instead of guessing how many characters fit. Keep prioritized runs in
  // order, remove only their visible suffix when necessary, and mark truncation.
  // This changes DOM presentation only; the original plan label is untouched.
  function fitSmartPlanTitle(block) {
    const row = block.querySelector(".smart-plan-title");
    const model = row && smartTitleRuns.get(row);
    if (!model || row.clientWidth < 1 || block.clientHeight < 1) return;
    // Reevaluate density when a resize grants the title more space.
    delete row.dataset.smartDensity;
    const weekly = !!block.closest("#weeklyWeekGrid");
    // Measure against the real space allocated to this label, not the
    // intrinsic line box. Some Japanese fonts paint a glyph one or two pixels
    // outside its nominal line height; comparing scrollHeight with the latter
    // could incorrectly reject every character, even with enough spare room.
    const host = row.parentElement;
    row.style.height = "";
    const hostStyle = getComputedStyle(host);
    const above = row.getBoundingClientRect().top - host.getBoundingClientRect().top - host.clientTop;
    const available = Math.max(0, host.clientHeight - above - (parseFloat(hostStyle.paddingBottom) || 0));
    if (available < 1) return;
    row.style.height = `${available}px`;
    const { runs, ellipsis } = model;
    const time = row.querySelector(".cal-plan-time");
    const total = runs.reduce((n, run) => n + run.chars.length, 0);
    function showPrefix(count, clipped) {
      let remaining = count;
      for (const run of runs) {
        const n = Math.min(remaining, run.chars.length);
        run.el.textContent = run.chars.slice(0, n).join("");
        run.el.hidden = n === 0;
        remaining -= n;
      }
      ellipsis.hidden = !clipped;
    }
    function fits() {
      return row.scrollHeight <= row.clientHeight && row.scrollWidth <= row.clientWidth;
    }
    function finishFit() {
      // Give any optional memo/child-task rows the unused label space back.
      // Keep the glyphs' actual painted height so they are not clipped.
      row.style.height = "";
      if (row.scrollHeight > row.clientHeight) {
        row.style.height = `${Math.min(available, row.scrollHeight)}px`;
      }
    }
    if (time) time.hidden = false;
    showPrefix(total, false);
    if (fits()) { finishFit(); return; }
    // Other text is more important than the optional start-time label.
    if (time) time.hidden = true;
    if (fits()) { finishFit(); return; }
    // A weekly cell is only a few Japanese glyphs wide. Before discarding
    // any characters, progressively reduce the three existing font levels.
    // Daily arrow labels also compact when their allocated horizontal
    // lane is narrow. Otherwise keep the usual large daily lettering.
    if (weekly || (block.matches("#calendarWeekGrid .arrow-plan-block") && host.clientWidth < block.clientWidth * 0.85)) {
      for (const density of ["compact", "dense"]) {
        row.dataset.smartDensity = density;
        if (fits()) { finishFit(); return; }
      }
    }
    let low = 0, high = total - 1, best = 0;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      showPrefix(mid, true);
      if (fits()) { best = mid; low = mid + 1; }
      else high = mid - 1;
    }
    showPrefix(best, true);
    finishFit();
  }

  function fitCalendarPlanContent(block) {
    if (block.matches(".armed, .dragging") || !block.getClientRects().length) return;
    if (block.classList.contains("smart-plan-block")) fitSmartPlanTitle(block);
    const host = block.querySelector(".plan-arrow-label");
    if (!host || host.clientWidth < 1 || host.clientHeight < 1) return;
    const title = host.querySelector(".cal-plan-block-title");
    if (title && !title.classList.contains("smart-plan-title") && block.closest("#calendarWeekGrid")) {
      delete title.dataset.arrowDensity;
      for (const density of ["compact", "dense"]) {
        if (title.scrollWidth <= title.clientWidth + 1) break;
        title.dataset.arrowDensity = density;
      }
    }
    const extra = host.querySelector(".cal-plan-block-extra");
    if (!extra) return;
    extra.hidden = false;
    delete extra.dataset.arrowDensity;
    extra.style.webkitLineClamp = "";
    extra.style.maxHeight = "";
    if (!extra.getClientRects().length) return; // Task OFF, not a data change.
    const remaining = host.getBoundingClientRect().bottom - extra.getBoundingClientRect().top;
    for (const density of ["compact", "dense"]) {
      if (extra.scrollHeight <= remaining + 0.5) break;
      extra.dataset.arrowDensity = density;
    }
    const line = parseFloat(getComputedStyle(extra).lineHeight);
    const lines = Number.isFinite(line) && line > 0 ? Math.floor((remaining + 0.3) / line) : 0;
    if (lines < 1) {
      // No half-painted glyphs. The child-count badge still indicates
      // linked tasks, and opening the plan reveals the complete content.
      extra.hidden = true;
    } else {
      extra.style.webkitLineClamp = String(lines);
      extra.style.maxHeight = `${lines * line}px`;
    }
  }

  const smartTitleLayoutObserver = typeof ResizeObserver === "function"
    ? new ResizeObserver(entries => {
      for (const entry of entries) {
        if (entry.target.isConnected) fitCalendarPlanContent(entry.target);
      }
    }) : null;

  const PLANNER_INKS = { pencil: "シャーペン", green: "緑", red: "赤", blue: "青", black: "黒" };
  // Task origin is independent of the chosen ink. Older someday plans
  // retain their origin field even when scheduled before plannerKind existed.
  function isTaskOriginPlan(plan) {
    return plan.plannerKind === "task" || Object.hasOwn(plan, "somedayParentId");
  }

  function calendarPlanTitleText(plan, name = plan.label) {
    return isTaskOriginPlan(plan) ? `◦${name}` : name;
  }

  function plannerInkForPlan(plan) {
    if (Object.hasOwn(PLANNER_INKS, plan.plannerInk)) return plan.plannerInk;
    return isTaskOriginPlan(plan) ? "green" : "pencil";
  }

  // An elapsed appointment is a visual state only. Do not mark it completed
  // or touch task history/timers/sync data. Use the event's local end time,
  // not its trailing travel buffer; green tasks always require completion.
  function appointmentEndTimestamp(dateStr, plan) {
    if (!plan || plannerInkForPlan(plan) === "green" ||
        !Number.isFinite(plan.endMin) || plan.endMin < 0 || plan.endMin > 1440) return null;
    const end = parseDateStr(dateStr);
    end.setHours(0, plan.endMin, 0, 0);
    const timestamp = end.getTime();
    return Number.isFinite(timestamp) ? timestamp : null;
  }

  function setElapsedAppointmentElement(el, endTimestamp, now = Date.now()) {
    if (endTimestamp === null) {
      delete el.dataset.plannerEndsAt;
      el.classList.remove("planner-elapsed");
      return;
    }
    el.dataset.plannerEndsAt = String(endTimestamp);
    el.classList.toggle("planner-elapsed", now >= endTimestamp);
  }

  function tickElapsedAppointments(now = Date.now()) {
    // The clock tick updates existing nodes, not the calendar layout. This
    // preserves edge handles, active drags, scrolling and the memo caret.
    for (const el of document.querySelectorAll("[data-planner-ends-at]")) {
      el.classList.toggle("planner-elapsed", now >= Number(el.dataset.plannerEndsAt));
    }
  }

  function toggleDisplaySetting(key) {
    displaySettings[key] = !displaySettings[key];
    saveDisplaySettings();
    updateBoxDisplayToggleUI();
    renderCalendar();
  }

  showThisWeekBoxWeeklyToggle.addEventListener("change", () => {
    displaySettings.showThisWeekBoxWeekly = showThisWeekBoxWeeklyToggle.checked;
    saveDisplaySettings();
    updateBoxDisplayToggleUI();
    renderCalendar();
  });

  showThisWeekBoxDailyToggle.addEventListener("change", () => {
    displaySettings.showThisWeekBoxDaily = showThisWeekBoxDailyToggle.checked;
    saveDisplaySettings();
    updateBoxDisplayToggleUI();
    renderCalendar();
  });

  showSomedayBoxWeeklyToggle.addEventListener("change", () => {
    displaySettings.showSomedayBoxWeekly = showSomedayBoxWeeklyToggle.checked;
    saveDisplaySettings();
    updateBoxDisplayToggleUI();
    renderCalendar();
  });

  showSomedayBoxDailyToggle.addEventListener("change", () => {
    displaySettings.showSomedayBoxDaily = showSomedayBoxDailyToggle.checked;
    saveDisplaySettings();
    updateBoxDisplayToggleUI();
    renderCalendar();
  });

  showUnscheduledBoxWeeklyToggle.addEventListener("change", () => {
    displaySettings.showUnscheduledBoxWeekly = showUnscheduledBoxWeeklyToggle.checked;
    saveDisplaySettings();
    updateBoxDisplayToggleUI();
    renderCalendar();
  });

  weeklyThisWeekToggleBtn.addEventListener("click", () => toggleDisplaySetting("showThisWeekBoxWeekly"));
  calendarThisWeekToggleBtn.addEventListener("click", () => toggleDisplaySetting("showThisWeekBoxDaily"));
  weeklySomedayToggleBtn.addEventListener("click", () => toggleDisplaySetting("showSomedayBoxWeekly"));
  calendarSomedayToggleBtn.addEventListener("click", () => toggleDisplaySetting("showSomedayBoxDaily"));
  weeklyUnscheduledToggleBtn.addEventListener("click", () => toggleDisplaySetting("showUnscheduledBoxWeekly"));

  periodAddBtn.addEventListener("click", () => {
    const last = periodSettings.periods[periodSettings.periods.length - 1];
    // 新しい時限は、直前の時限の「終了」時刻から続けて始まる(以前は
    // 開始+60分固定だったが、終了時刻を明示的に持つようになったので、
    // 昼休みのような空白の後もそのまま続けられる)。
    const lastEnd = last ? last.endHour * 60 + last.endMinute : 7 * 60;
    const startMin = Math.min(23 * 60 + 55, lastEnd);
    let endMin = Math.min(23 * 60 + 55, startMin + 60);
    if (endMin <= startMin) endMin = Math.min(23 * 60 + 55, startMin + 5);
    periodSettings.periods.push({
      id: `period_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      hour: Math.floor(startMin / 60),
      minute: startMin % 60,
      endHour: Math.floor(endMin / 60),
      endMinute: endMin % 60,
      symbol: String(periodSettings.periods.length),
      enabled: true,
      placement: "middle",
    });
    savePeriodSettings();
    renderPeriodSettingsUI();
    refreshCalendarHours();
    renderTimetableSettingsUI();
    renderCalendar();
  });

  renderPeriodSettingsUI();

  // --- 設定ページ: 表示時間帯 ---
  // ウィークリー/デイリーの時間軸に表示する時間帯(例: 7:00〜21:00のみ)。
  // 終了は24時(終日)まで選べるようにするため、時セレクトだけ1〜24時の
  // 範囲にし、24時を選んだ時は分を00固定・編集不可にする(24:05等は
  // 意味を持たないため)。
  function renderCalendarHourRangeUI() {
    calendarHourRangeStartHour.innerHTML = "";
    for (let h = 0; h < 24; h++) {
      const opt = document.createElement("option");
      opt.value = String(h);
      opt.textContent = `${h}時`;
      if (h === Math.floor(calendarHourRange.startMin / 60)) opt.selected = true;
      calendarHourRangeStartHour.appendChild(opt);
    }
    calendarHourRangeStartMinute.innerHTML = "";
    for (let m = 0; m < 60; m += 5) {
      const opt = document.createElement("option");
      opt.value = String(m);
      opt.textContent = String(m).padStart(2, "0");
      if (m === calendarHourRange.startMin % 60) opt.selected = true;
      calendarHourRangeStartMinute.appendChild(opt);
    }
    calendarHourRangeEndHour.innerHTML = "";
    for (let h = 1; h <= 24; h++) {
      const opt = document.createElement("option");
      opt.value = String(h);
      opt.textContent = h === 24 ? "24時(終日)" : `${h}時`;
      if (h === Math.floor(calendarHourRange.endMin / 60)) opt.selected = true;
      calendarHourRangeEndHour.appendChild(opt);
    }
    calendarHourRangeEndMinute.innerHTML = "";
    for (let m = 0; m < 60; m += 5) {
      const opt = document.createElement("option");
      opt.value = String(m);
      opt.textContent = String(m).padStart(2, "0");
      if (m === calendarHourRange.endMin % 60) opt.selected = true;
      calendarHourRangeEndMinute.appendChild(opt);
    }
    calendarHourRangeEndMinute.disabled = calendarHourRange.endMin >= 1440;
  }

  function onCalendarHourRangeChange() {
    const startHour = Number(calendarHourRangeStartHour.value);
    const startMinute = Number(calendarHourRangeStartMinute.value);
    const endHour = Number(calendarHourRangeEndHour.value);
    const endMinute = endHour === 24 ? 0 : Number(calendarHourRangeEndMinute.value);
    const startMin = startHour * 60 + startMinute;
    let endMin = endHour * 60 + endMinute;
    // 開始と終了の間隔が短すぎる(60分未満)場合は、終了を開始+60分へ
    // 押し出して不正な範囲にならないようにする。
    if (endMin - startMin < 60) endMin = Math.min(1440, startMin + 60);
    calendarHourRange = { startMin, endMin };
    saveCalendarHourRange();
    renderCalendarHourRangeUI();
    refreshCalendarHours();
    renderCalendar();
  }

  calendarHourRangeStartHour.addEventListener("change", onCalendarHourRangeChange);
  calendarHourRangeStartMinute.addEventListener("change", onCalendarHourRangeChange);
  calendarHourRangeEndHour.addEventListener("change", onCalendarHourRangeChange);
  calendarHourRangeEndMinute.addEventListener("change", onCalendarHourRangeChange);

  renderCalendarHourRangeUI();

  // --- 設定ページ: 勤務時間（表示時間帯とは別設定・端末間同期） ---
  const workHoursEnabled = document.getElementById("workHoursEnabled");
  const workHoursFields = document.getElementById("workHoursFields");
  const workHoursStartHour = document.getElementById("workHoursStartHour");
  const workHoursStartMinute = document.getElementById("workHoursStartMinute");
  const workHoursEndHour = document.getElementById("workHoursEndHour");
  const workHoursEndMinute = document.getElementById("workHoursEndMinute");
  const workHoursError = document.getElementById("workHoursError");
  for (let h = 0; h <= 24; h++) {
    if (h < 24) workHoursStartHour.add(new Option(String(h).padStart(2, "0"), String(h)));
    workHoursEndHour.add(new Option(String(h).padStart(2, "0"), String(h)));
  }
  for (let m = 0; m < 60; m += 5) {
    workHoursStartMinute.add(new Option(String(m).padStart(2, "0"), String(m)));
    workHoursEndMinute.add(new Option(String(m).padStart(2, "0"), String(m)));
  }
  function renderWorkHoursSettings() {
    workHoursEnabled.checked = workHours.enabled;
    workHoursFields.hidden = !workHours.enabled;
    workHoursStartHour.value = String(Math.floor(workHours.startMin / 60));
    workHoursStartMinute.value = String(workHours.startMin % 60);
    workHoursEndHour.value = String(Math.floor(workHours.endMin / 60));
    workHoursEndMinute.value = String(workHours.endMin % 60);
    workHoursEndMinute.disabled = workHours.endMin === 1440;
    workHoursError.hidden = true;
  }
  function updateWorkHoursSettings() {
    if (!workHoursEnabled.checked) {
      workHours = { ...workHours, enabled: false };
    } else {
      const endHour = Number(workHoursEndHour.value);
      workHoursEndMinute.disabled = endHour === 24;
      if (endHour === 24) workHoursEndMinute.value = "0";
      const next = {
        enabled: true,
        startMin: Number(workHoursStartHour.value) * 60 + Number(workHoursStartMinute.value),
        endMin: endHour * 60 + Number(workHoursEndMinute.value),
      };
      if (!validWorkHours(next)) {
        // Retain the draft controls so the opposite endpoint can be fixed.
        // The stored, synchronized range remains valid throughout.
        workHoursError.hidden = false;
        return;
      }
      workHours = next;
    }
    saveWorkHours();
    renderWorkHoursSettings();
    renderCalendar();
  }
  workHoursEnabled.addEventListener("change", updateWorkHoursSettings);
  for (const select of [workHoursStartHour, workHoursStartMinute, workHoursEndHour, workHoursEndMinute]) {
    select.addEventListener("change", updateWorkHoursSettings);
  }
  renderWorkHoursSettings();

  // --- 設定ページ: 表示設定 ---
  updateBoxDisplayToggleUI();

  // --- 設定ページ: お知らせ ---
  // アップデートのたびにここへ1件追記していく、簡易な更新履歴。新しい
  // ものが上に来るよう配列の先頭に足す。ユーザー側で編集する仕組みでは
  // なく、開発側が更新を伝えるための一方向の掲示板。
  const ANNOUNCEMENTS = [
    { date: "2027-01-02", text: "タスクページの親子関係の線を見やすくし、最後の子タスクで止まるようにしました。" },
    { date: "2027-01-02", text: "タスクページの行の高さ・文字・余白をさらに縮小し、より多くのタスクを一度に確認できるようにしました。" },
    { date: "2027-01-02", text: "子タスクの階層制限をなくし、未完了の子孫がある親タスクは完了できないようにしました。タスクページもよりコンパクトに表示します。" },
    { date: "2027-01-01", text: "タスクに「待」の印と次タスクを設定できます。次タスクは完了時に発生し、予定化したタスクは同じ日時を引き継ぎます。" },
    { date: "2027-01-01", text: "予定の詳細を開いたり高さを調整したりしても、選択中の予定が時間軸から見切れないよう自動調整します。閉じると元のスクロール位置に戻ります。" },
    { date: "2027-01-01", text: "デイリー・3日・ウィークリーの過ぎた日の青い斜線を日付ヘッダーだけに表示し、時間帯のスケジュール欄を見やすくしました。" },
    { date: "2027-01-01", text: "マンスリーの予定名・日付タイトルをコンパクトな1行表示に統一し、予定が多い日でもより多くの項目を一覧できるようになりました。" },
    { date: "2027-01-01", text: "日付の数字を長押しすると、休日（赤丸）・有給（赤四角）を設定できます。今日の印を下線に変更し、過ぎた日には青い斜線を自動表示します。" },
    { date: "2027-01-01", text: "タスクをスケジュールに配置した予定は、日・3日・週の予定名の先頭に小さな丸（◦）を表示します。通常の予定には付きません。" },
    { date: "2026-12-31", text: "複数日の日付タイトルをマンスリー・週・3日の画面で日付をまたぐ1本の帯にまとめました。表示範囲をまたぐ端には継続マークを表示します。" },
    { date: "2026-12-31", text: "3日画面を追加しました。今日から連続3日間をメモ欄なしで表示し、左右で1日ずつ移動できます。今週中の欄は表示初日を含む週のタスクです。" },
    { date: "2026-12-27", text: "タスクページでカテゴリーをまたいで長押し移動できるようにしました。移動先のすき間にタスクを落とすとその位置に入り、スケジュール内へのドロップはできません。" },
    { date: "2026-12-27", text: "タスクページの長押し並べ替えを滑らかにしました。指にタスクが追従し、上下端で自動スクロールします。同じ区分の中で並べ替えられます。" },
    { date: "2026-12-27", text: "タスク群に小見出しを追加し、設定を歯車に変更しました。時間割は設定から有効にでき、カレンダーの子タスクは親をタップして個別に確認できます。" },
    { date: "2026-12-27", text: "緑色の各タスクから直接、右端の▶／■で時間を計測できるようになりました。計測は同時に1タスクだけです。以前の計測記録は内訳・履歴に残ります。" },
    { date: "2026-10-05", text: "しばらく間を置いて開いた際に、設定タブから一切操作できなくなってしまう不具合を修正しました。原因は、クラウド同期(Google同期)のセッション確認がネットワークや内部処理の都合で止まってしまうと、アプリ本体の描画自体がそれを待ち続けて固まってしまう作りだったことでした。今後は一定時間で諦めて描画を進めるため、同期側に問題が起きても画面が固まったままになることはありません。" },
    { date: "2026-09-26", text: "印刷レイアウトの「予定」欄を、縦軸+時間帯を面積で示す箱の見た目から、他の欄(最優先/今日中など)と同じ時刻順のテキスト一覧に変更しました(例: 「09:00〜09:30 朝会」)。子タスクがある場合はその下に箇条書きで続けて表示します。" },
    { date: "2026-09-17", text: "印刷(マンスリー/ウィークリー)で、印刷画面内で用紙の向きを手動で横向きに切り替えると、内容が真っ白になってしまう不具合を修正しました。原因は、印刷表示の切り替えをJSが付けるクラスに頼っていたため、向きの切り替えでプレビューが再計算された際にそのクラスが失われることがあった点でした。今後はどちらの向きを選んでも正しく表示されます(用紙の向きの初期選択が「横」に自動でならない場合があるのは、端末側の仕様のためこちらでは制御できません。お手数ですが手動で切り替えてください)。" },
    { date: "2026-09-16", text: "マンスリー/ウィークリー/デイリーに「印刷」ボタンを追加しました。画面の表示をそのまま印刷するのではなく、読みやすいリスト形式(マンスリーはカレンダー形式)に組み直したA4サイズの印刷用レイアウトを作ります(デイリーは縦向き、マンスリー/ウィークリーは横向き)。予定(時間にはまったスケジュール)だけは、画面のウィークリー/デイリーと同じ「縦軸+時間帯を面積で示す箱」の見た目をそのまま残しています。紙のプランナーとして使う、バックアップ代わりに保管する、どちらの用途にもお使いください。" },
    { date: "2026-09-16", text: "設定ページに「バックアップ履歴」を追加しました。サインインしていると、Supabase側が日本時間0:05頃に自動で全データの控えを取り(直近90日分保持)、過去のある日の内容をここで確認できます。アプリ自体からは一切書き込まない読み取り専用の控えなので、万一の不具合でデータが消えた/変わったように見えた時の確認用にお使いください。" },
    { date: "2026-09-16", text: "複数端末でほぼ同時にデイリー右側のメモ欄(2つとも)へ書き込むと、わずかな差で後からpushした方が丸ごと勝ってしまい、先に書いた方の内容が跡形もなく消えてしまうことがある不具合を修正しました。今後は食い違いに気づいたら、どちらか一方を消さず、区切り線(----- 他端末の内容 -----)付きで両方その日欄に残すようにしました。" },
    { date: "2026-09-16", text: "他端末の更新を取り込むための自動リロード(約45秒おき)のたびにデイリーへ戻ってしまっていた不具合を修正し、直近開いていたタブ(設定/タスク/月/週/日/ログのいずれでも)をそのまま維持するようにしました。" },
    { date: "2026-09-16", text: "ウィークリー/デイリーで「今週中」または「いつか」のタスクを展開(ドリルダウン表示)している時に、別のタスク(最優先/今日中/今週中/いつかのいずれでも)をタップしたら、まず展開していたものが自動的にたたまれるようにしました。以前は展開したまま無関係な編集画面が開いてしまうことがありました。" },
    { date: "2026-09-15", text: "タスクページの最優先/今日中欄から＋ボタンを削除しました(追加はウィークリー/デイリーの＋から引き続き行えます)。" },
    { date: "2026-09-15", text: "「今週中」タスクも、未完了のまま週をまたいだら(日曜日から月曜日になるタイミングで)直前の週の分だけ自動的に今週の欄へ引き継がれるようにしました(「最優先」「今日中」の日またぎ引き継ぎと同じ考え方です)。これまでは引き継ぎが無く、週が変わると前の週に残ったまま画面に出てこなくなっていました。" },
    { date: "2026-09-14", text: "端末がスリープ/バックグラウンドから復帰した際、その間に他端末が日付をまたいで正しく進めていた内容(いつかタスクの復元、最優先/今日中タスクの引き継ぎなど)を、スリープ前の古い内容で誤って上書きしてしまうことがある不具合を修正しました。これが原因で、いつかタスクが重複したり、最優先/今日中タスクが日をまたいで引き継がれていないように見えることがありました。" },
    { date: "2026-09-12", text: "他の端末で追加・変更した内容を、タブを開いたままにしていても数十秒ごと・タブに戻ってきたタイミングで自動的に取り込むようにしました(入力中の場合は邪魔しないよう見送ります)。以前は同じタブを開きっぱなしのままだと、再読み込みするまで他端末の更新が反映されませんでした。" },
    { date: "2026-09-11", text: "複数端末でのGoogle同期で、しばらく開いたままにした端末の「最優先」「今日中」タスクが、他の端末で追加した内容を取り込めず古いままになってしまう不具合を修正しました。" },
    { date: "2026-09-10", text: "ログページから「いつか」欄を排除しました。「いつか」タスクの確認・追加・編集は、タスクページ・ウィークリー・デイリー・マンスリーから引き続き行えます。" },
    { date: "2026-09-10", text: "ウィークリー/デイリーの時間軸の右端に、スクロール位置が常に分かる縦スクロールバーを追加しました(タスクページと同じ方式です)。つまみを直接ドラッグしてスクロールすることもできます。" },
    { date: "2026-09-10", text: "設定ページに「表示時間帯」を追加しました。ウィークリー/デイリーの時間軸に表示する時間帯を、例えば朝7:00〜夜21:00のように絞れます。範囲外の時間は完全に非表示になり、スクロールしても出てきません(既定は0:00〜24:00でこれまで通りです)。" },
    { date: "2026-09-10", text: "ウィークリーページ右上の表示切替ボタン(今週中/いつか)に「当日中」を追加しました。当日中欄の表示/非表示をここから切り替えられます(設定ページの表示設定とも連動します)。デイリーの今日中トレイは常設のままです。" },
    { date: "2026-09-10", text: "タスクページの樹形図で、予定・今週中の子/孫/ひ孫タスクをタップしても何も起きない不具合を修正しました。タップすると変更修正・子タスク追加・完了・削除の選択肢が開き、その場で編集できます。" },
    { date: "2026-09-10", text: "タスクページの右端に、スクロール位置が常に分かる縦スクロールバーを追加しました(スマホでのスクロールの反応が分かりづらいという声を受けての対応です)。つまみを直接ドラッグしてスクロールすることもできます。" },
    { date: "2026-09-10", text: "タスクページで、チップの上から素早く指を動かしてスクロールした時の反応が鈍かった不具合を修正しました。並べ替え(長押し)の意図が無いと判断した最初の一手からすぐ画面が追従するようになり、タップやドラッグ並べ替えとの区別はこれまで通り保たれます。" },
    { date: "2026-09-10", text: "タスクページで「予定(子タスクあり)」をタップすると、これまではデイリーページへ移動して詳細パネルを開いていましたが、タスクページから離れずその場でモーダルとして編集できるようにしました。名前の変更や子タスクの追加・編集もタスクページに留まったまま行えます。" },
    { date: "2026-09-10", text: "タスクページの最優先/今日中タスクも、予定/今週中/いつかと同じ親/子/孫/ひ孫の4列樹形図の「親」列に収まるようにしました(子タスクを持たない親タスクとして統一的に表示されます)。スケジュール内に組み込み済みで子タスクを持たない予定は、これまで通りタスクページには表示されません。" },
    { date: "2026-09-10", text: "タスクページの樹形図(予定/今週中/いつか)に、「親」「子」「孫」「ひ孫」の列見出しと、列同士を区切る縦線を追加しました。子孫を持たない単独のタスクでも4列すべての見出しを表示し、どの家族でも同じ位置関係で深さが分かるようにしています。" },
    { date: "2026-09-10", text: "過去の日付にも予定を設定できるようにしました。過去日でも、空きスペースの長押しで新規予定を作成、最優先/今日中/今週中/いつかのタスクをスケジュールへドラッグ、既存の予定を別の日へ移動、といった操作がすべて行えます(以前は今日以降の日付でしかできませんでした)。" },
    { date: "2026-09-10", text: "タスクページの樹形図(親/子/孫/ひ孫)が、ラベルが長いと画面の横幅からはみ出してしまう不具合を修正しました。4列は維持したまま、それぞれの列の幅を画面に収まるよう均等割りにし、長い名前は列の中で折り返すようにしています。" },
    { date: "2026-09-09", text: "タスクページの子タスクを持つ予定/今週中/いつかを、親が1番左・子・孫・ひ孫と進むごとに1列ずつ右へ進む樹形図(連結線つき)で表示するようにしました(以前は親の直後に字下げして縦に並べる表示でした)。" },
    { date: "2026-09-09", text: "タスクページで、チップの上から指を素早く動かしてもページ自体をスクロールできない不具合を修正しました(チップは長押しでの並べ替えに対応させるため、ブラウザ標準のスクロール動作を切っているのが原因でした)。長押しせずに動かした場合は、これまで通りページがスクロールします。" },
    { date: "2026-09-09", text: "タスクページを全面的に作り直しました。「最優先」「スケジュール内」「今日中」「今週中」「いつか」というカテゴリの見出しをやめ、1本の縦並びリストに統合。今日の最優先→スケジュール内(子タスクを持つ予定)→今日中→明日の最優先→…と、その週の残り曜日を同じ順で並べたあと今週分の今週中タスク、続けて来週も同じ形で(内容がある週だけ)繰り返し、最後にいつかタスクを配置します。どのタスクもカテゴリ名は表示されず、並んでいる順番そのものが時系列を表します。子/孫/ひ孫タスクは親の直後にインデントして表示し、長押しドラッグでの並べ替えは子孫ごとまとめて動きます。" },
    { date: "2026-09-09", text: "タスクページで、なるべく多くのタスクが一覧できるようにしました。「最優先」「今日中」は今日分だけでなく、明日以降にタスクがある日も日付ごとに並べて表示されるようになりました。また、スケジュールに組み込み済みの予定が子タスクを持っている場合も、日付ごとに子/孫/ひ孫タスクまで一覧でき、タップするとデイリーページのその予定の詳細を開けます。" },
    { date: "2026-09-09", text: "スケジュール内の予定をタップしてメモを登録する際、メモ欄が小さい文字サイズだったためiPhoneで自動的にズームされてしまう不具合を修正しました。" },
    { date: "2026-09-09", text: "ウィークリー/デイリー右上の「今週中」「いつか」の表示/非表示ボタンを、両ページで連動しないよう独立させました。設定ページの「表示設定」もウィークリー用・デイリー用それぞれ個別のチェックボックスに分けています。また、マンスリー/ログの「いつか」欄はこの設定と無関係に常に表示されるようにしました。" },
    { date: "2026-09-09", text: "ウィークリー/デイリーの日付ヘッダーに表示される日付タイトル(「旅行」のようなラベル)を、長押ししてスケジュールの時間軸へドラッグ&ドロップできるようにしました。他のドラッグと違い、日付タイトルからのドラッグは移動ではなくコピーになります(元の日付タイトルはそのまま残ります)。" },
    { date: "2026-09-09", text: "ウィークリー/デイリーで「今週中」のタスクをドラッグして持ち上げた後、どこにも落とさず今週中欄自体へ戻すと、タップしたことになって展開されたり編集モーダルが開いたりしてしまう不具合を修正しました。" },
    { date: "2026-09-09", text: "設定ページの各項目を、デフォルトで折りたたんだ状態に変更しました。開閉の矢印も、項目名のすぐ右隣に表示するようにしました(以前は欄の右端に離れていました)。" },
    { date: "2026-09-09", text: "タスクページで、いつかのタスクに子タスクを追加すると、孫/ひ孫タスクの欄が消えて表示が崩れる不具合を修正しました。また、タスクページのどの欄からもタスクの並べ替え(長押しで上下にドラッグ)・タップでの編集・＋ボタンでの追加ができるようになりました(いつかの子/孫/ひ孫欄は複数の親をまとめて表示しているため、並べ替えの対象外です)。" },
    { date: "2026-09-09", text: "タスクページで「今週中」の最後の欄と「いつか」欄の間が、区切り線が無く白く抜けて見えていた不具合を修正しました。" },
    { date: "2026-09-09", text: "タスクページを全面的に見直しました。子孫を抱えるタスクは常に全展開になり、たたむ操作は不要になりました。「いつか」欄は子/孫/ひ孫タスクの見出し付き3列で、どの親についてもまとめて子孫が見えます(ひ孫欄は誰にも無くても常に表示)。「今週中」も同じ形式で、タスクがある週ごとに「今週中(M/D〜)」として並びます。最優先/今日中/今週中/いつか、どの欄も件数が多い時に高さを切り詰めなくなり、ページ全体が縦にスクロールします。また「タスク」の表記を「いつか」に変更しました。" },
    { date: "2026-09-09", text: "ウィークリー/デイリーで「いつか」を全展開した際、ツリーが縦に伸びるほど「たたむ」「＋」ボタンが中央寄りにズレていく不具合を修正し、今週中と同じく常に欄の上端付近に固定されるようにしました。" },
    { date: "2026-09-09", text: "スケジュール内の予定ブロックで子タスクを表示している場合、メモ表示と見分けやすいよう、各項目名の頭に「◻︎」を付けるようにしました。" },
    { date: "2026-09-09", text: "予定詳細パネルの左側を並べ直しました。バッファ設定→マンスリーに表示/完了/削除(予定そのものに関わる項目)を上に、ブロック表示(OFF/メモ/子タスク)をその下にまとめました。バッファの前後は1行に収め、数字は自由入力ではなく10分刻みのプルダウン選択に変更しています。右側のメモ欄・子タスク欄は、左側と同じ高さまで目一杯広げました。" },
    { date: "2026-09-09", text: "予定詳細のブロック表示(OFF/メモ/子タスク)の切り替えを整理しました。OFFの時は右側に何も表示せず、メモを選ぶとメモ欄、子タスクを選ぶとその場所に子タスクの追加欄が表示されます(バーを引き上げて高さを広げなくても、子タスクの追加ボタンが最初から見えます)。" },
    { date: "2026-09-09", text: "予定をタップした際のメモ欄を、右揃えのまま幅・高さを縮めました(以前は欄いっぱいに広く、予定を開くたびに画面のほとんどを占めていました)。" },
    { date: "2026-09-09", text: "今週中でタスクを展開したまま、他の予定を開くなど今週中とは無関係な場所をタップしても展開が閉じないままだった不具合を修正しました。他のタスクをタップした場合に限らず、他をタップすれば自動的に展開がたたまれるようになりました。" },
    { date: "2026-09-09", text: "今週中で、既に展開中のタスクをもう一度タップした時の動きを、いつかと同じ仕様に変更しました。展開をたたむのではなく、名前などの編集モーダルが開きます(展開は維持されたままです)。" },
    { date: "2026-09-09", text: "今週中で、子タスクを持たない別のタスクをタップした時に、展開中の子孫欄を閉じるようにしました(いつかと同じ仕様)。以前は展開中に無関係なタスクをタップしても何も起きませんでした。" },
    { date: "2026-09-09", text: "今週中で、1つのタスクを展開したまま別のタスクをタップしても、前のタスクの展開が閉じないことがある不具合を修正しました。指の揺れの大きさに関係なく、確実に切り替わるようにしています。" },
    { date: "2026-09-08", text: "ウィークリー/デイリーの「いつか」欄を全展開した時の「たたむ」「＋」ボタンの位置を、今週中の全展開時と同じ並び(欄の内容の右どなり)に揃えました。" },
    { date: "2026-09-08", text: "今週中の「全展開」を、いつかの全展開ツリーと同じ「タスクごとに列を分けて横に並べ、それぞれの子孫を列の下に表示する」見た目に変更しました。" },
    { date: "2026-09-08", text: "今週中の子タスクを抱えたタスクをタップした時の挙動を、いつかと同じ仕様に変更しました。他のタスクは横並びのまま動かず、タップしたタスクの子孫だけが専用の欄に展開されます。" },
    { date: "2026-09-08", text: "今週中で一度展開したタスクが、再タップしても折りたたまれなくなる不具合を修正しました。また、いつかと同じように親子関係を示す連結線を表示するようにしました。" },
    { date: "2026-09-08", text: "今週中の色付きチップ(子タスクを抱えたタスク)をタップすると、子・孫までまとめてその場に展開して確認できるようにしました。また「全展開」ボタンを押した際に展開内容が画面に表示されず見えなくなっていた不具合も修正しました。" },
    { date: "2026-09-08", text: "「今週中」欄にも、いつかと同じ「全展開」ボタンを追加しました。子タスクをその場で並べて確認でき、展開中はいつか欄を自動的に隠してスペースを譲ります。また、子タスクを抱えた今週中タスクは、いつかの親タスクと同じ色付き・四角寄りのチップで表示されるようにしました。" },
    { date: "2026-09-08", text: "「今週中」のタスクを、ウィークリーの「当日中」欄(曜日ごとの列)やデイリーの「今日中」欄へドラッグして、その日のタスクへ直接移せるようにしました(子タスクを抱えたタスクは対象外です)。" },
    { date: "2026-09-08", text: "デイリーページの「今日中」「今週中」「いつか」欄の見出し右側にも、ウィークリーと同じ縦線を追加しました。また、ウィークリーの「当日中」欄がタスクの無い日ばかりだと極端に狭くなり、そのせいでタスクをドロップできなくなっていた不具合を修正しました。" },
    { date: "2026-09-08", text: "ウィークリーページの「今週中」「いつか」欄の見出し右側に、上の今日中欄と同じ縦線を追加しました。また、今日中欄の1番左に「当日中」の見出しを表示し、タスクが無い日の「今日中のタスクなし」という表示は消して空欄にしました。" },
    { date: "2026-09-08", text: "ウィークリー/デイリーの「今週中」「いつか」表示切替ボタンを、ページ右上(デイリーは「時間割」ボタンの隣)へ移動し、スケジュール欄を広く使えるようにしました。ボタンの色も少し薄めの緑に変更しています。ウィークリーの各曜日の「時間割」ボタンも高さを詰めました。" },
    { date: "2026-09-08", text: "今週中・いつか欄の上下の余白とタスクチップの大きさを、最優先・今日中と同じ詰めたコンパクトなサイズに揃えました。" },
    { date: "2026-09-08", text: "最優先・今日中・今週中・いつか、それぞれの欄の背景を薄緑にしました(子タスク/孫タスク/ひ孫タスクの欄は対象外です)。" },
    { date: "2026-09-08", text: "マンスリーへの「今週中」欄の組み込みは見送りました。代わりに、ウィークリー/デイリーそれぞれのページ上部から直接、「今週中」「いつか」欄の表示・非表示を切り替えられるようにしました(設定ページの同じ項目とも連動します)。" },
    { date: "2026-09-08", text: "タスクページに「最優先」「今日中」「今週中」欄を追加しました。スケジュールに時間をはめ込んでいない全てのタスクを、いつかと合わせて一箇所で確認できます。" },
    { date: "2026-09-08", text: "設定ページに「表示設定」を追加し、「今週中」「いつか」欄をカレンダー系ページで非表示にできるようにしました(非表示にしてもタスクページからは引き続き確認・移動できます)。" },
    { date: "2026-09-08", text: "予定の詳細パネルに「ブロック表示」を追加しました。スケジュール上の予定ブロックに、メモまたは子タスクの一覧を追加表示できます(既定はOFF)。" },
    { date: "2026-09-08", text: "「今週中」からいつかへタスクをドラッグして戻せるようにしました。今日中・最優先から今週中へタスクを移すこともできます。" },
    { date: "2026-09-08", text: "「今週中」のタスクを、今日中・最優先と同じ操作でスケジュール(予定)へドラッグして登録できるようにしました。子タスクを抱えたタスクもそのまま予定の子タスクとして運ばれます。" },
    { date: "2026-09-08", text: "「今週中」欄へ、いつかのタスクやスケジュール済みの予定をドラッグして直接落とせるようにしました。子タスクを抱えたタスク/予定もそのまま(子数バッジ付きの1チップとして)まとめて運べます。" },
    { date: "2026-09-07", text: "ウィークリーページを月曜始まり(月〜日)の表示に変更しました。" },
    { date: "2026-09-07", text: "ウィークリーページとデイリーページに、今日中といつかの間に「今週中」欄を追加しました。今週やりたいタスクを横スクロールの一覧で管理できます(スケジュールへのドラッグ登録はまだ未対応です)。" },
    { date: "2026-09-07", text: "マンスリー/ウィークリー/デイリー/ログのページ下部にある欄の表記を「タスク」から「いつか」に戻しました(タスク一覧ページ自体の表記は変更していません)。" },
    { date: "2026-09-07", text: "予定詳細パネルを整理しました。名前欄は直接入力で変更でき、メモ欄は常時表示・バッファ横いっぱいに広く使えるようになり、ボタンは左側にまとめました。" },
    { date: "2026-09-07", text: "予定・タスクをタップした際の編集メニューから、それぞれに自由記述の「メモ」を追加・編集できるようにしました。" },
    { date: "2026-09-07", text: "予定詳細の「子タスク」欄で、見出しと＋ボタンの間が離れすぎていたのを詰めました。" },
    { date: "2026-09-07", text: "バッファ(移動時間)の設定に「クリア」ボタンを追加しました。前後どちらも一度で未設定に戻せます。" },
    { date: "2026-09-07", text: "設定ページに「お知らせ」と「よくある質問」を追加しました。" },
    { date: "2026-09-07", text: "いつか・今日中・最優先の並べ替え中、指をトレイの端に置き続けると自動でスクロールするようにしました。可視範囲外にあった項目も、そのまま1回のドラッグで並べ替えられます。" },
    { date: "2026-09-07", text: "予定とバッファ(前後の移動時間)の見た目を、継ぎ目の無い1つの輪郭にまとめました。" },
    { date: "2026-09-07", text: "予定の前後に確保する「バッファ」(移動時間)を、本体の外に細い帯として表示できるようにしました。" },
    { date: "2026-09-07", text: "予定の子タスクを、タスク一覧と同じ横並び表示(常時全展開)で確認できるようにしました。" },
    { date: "2026-09-07", text: "子タスクを持つタスクや予定も、家系ごとスケジュールへドラッグできるようにしました。" },
  ];

  function renderSettingsAnnouncements() {
    settingsAnnouncementsList.innerHTML = "";
    ANNOUNCEMENTS.forEach(({ date, text }) => {
      const item = document.createElement("div");
      item.className = "settings-announcement-item";
      const dateEl = document.createElement("span");
      dateEl.className = "settings-announcement-date";
      dateEl.textContent = date;
      const textEl = document.createElement("p");
      textEl.className = "settings-announcement-text";
      textEl.textContent = text;
      item.append(dateEl, textEl);
      settingsAnnouncementsList.appendChild(item);
    });
  }
  renderSettingsAnnouncements();

  // --- 設定ページ: よくある質問 ---
  const FAQ_ITEMS = [
    { q: "繰越・今日中・今週中・いつか・スケジュールは何が違いますか?", a: "「繰越」は日付をまたいだ未完了タスクの置き場です。時間付きの緑のタスクも時間指定を解除して繰り越します。以前の緑のタスクが取り残された場合は、過去の予定の詳細から「今日の繰越へ追加」を選べます。「今日中」「今週中」「いつか」は期限ごとのタスクの置き場です。「週」「日」のタスク表示をONにすると、タスクを時間軸にドラッグして取り組む時間を決められます。" },
    { q: "子タスクはどうやって追加しますか?", a: "いつか欄や予定詳細のタスクを長押しせずに軽くタップすると、変更・削除に加えて「子タスクを追加」の選択肢が出ます。子タスクは何階層でも追加できます。未完了の子孫タスクがある親は完了できません。" },
    { q: "タスクの並び順はどうやって変えますか?", a: "チップを長押しして保持してから、横方向にドラッグすると並べ替えられます。保持後は指が多少上下にぶれても並べ替えのまま続けられ、トレイの端まで持っていくと自動でスクロールして見えていなかった項目も並べ替え対象にできます。" },
    { q: "バッファ(移動時間)とは何ですか?どう設定しますか?", a: "予定の前後に確保しておきたい移動時間などの余白です。予定をタップして詳細を開くと「バッファ」欄があり、前後それぞれ何分か入力できます。不要になったら「クリア」で一括で外せます。" },
    { q: "時限・時間割の設定はどこでしますか?", a: "歯車の設定から「時間割」を開き、「時間割を利用する」をオンにします。時限表示で各コマの時刻・記号を設定し、曜日ごとに科目名を入力できます。週の日付欄・日の「…」内で、その日の時間割を切り替えられます。" },
    { q: "他の端末でも同じデータを見られますか?", a: "「設定」の「アカウント」からGoogleでログインすると、同じアカウントのデータを他の端末でも確認できます。ログイン前のゲスト領域のデータは別に保存され、自動でアカウントに移行しません。複数端末で使うなら、大切な予定を登録する前にログインしましょう。" },
    { q: "Googleカレンダーの予定を読み込めますか?", a: "現在はGoogleログインを本人確認と端末間の同期にのみ使用します。GoogleカレンダーやGmailの内容は読み込みません。" },
    { q: "ログインしないと使えませんか?", a: "ログインなしでも使えます。データはこのブラウザ内に保存されます。ブラウザのデータを削除すると失われる場合があります。ゲストとログイン後のデータは別々で、自動移行しません。" },
    { q: "同期できない場合やデータが見つからない場合は?", a: "同じGoogleアカウントでログインしているか、通信状態や設定の同期表示を確認し、「今すぐ同期」を試してください。慌ててブラウザのデータを消さず、「バックアップ履歴」から今の端末データの保存や履歴の確認を行ってください。" },
    { q: "うっかり操作を間違えたら元に戻せますか?", a: "直前の操作は「元に戻す」で取り消せます(対応する操作の直後に表示されるボタン、または該当ページのUndo操作から)。誤って削除・移動してしまった場合はすぐに試してみてください。" },
  ];

  function renderSettingsFaq() {
    settingsFaqList.innerHTML = "";
    FAQ_ITEMS.forEach(({ q, a }) => {
      const item = document.createElement("details");
      item.className = "settings-faq-item";
      const summary = document.createElement("summary");
      summary.className = "settings-faq-question";
      summary.textContent = q;
      const answer = document.createElement("p");
      answer.className = "settings-faq-answer";
      answer.textContent = a;
      item.append(summary, answer);
      settingsFaqList.appendChild(item);
    });
  }
  renderSettingsFaq();

  // The server authorizes the aggregate read. Never expose raw rows or a
  // client-side password. The admin section is hidden until that read succeeds.
  async function refreshUsageAdmin() {
    if (!usageAdminSection || !usageSummary || !window.AppSync?.getUsageSummary) return;
    usageAdminSection.hidden = true;
    usageSummary.replaceChildren();
    const result = await window.AppSync.getUsageSummary();
    if (!result || !window.AppSync.isSignedIn()) return;
    const labels = [["today", "今日"], ["last7", "過去7日間"], ["last30", "過去30日間"], ["editedToday", "今日 編集操作あり"]];
    for (const [key, label] of labels) {
      const stat = document.createElement("div");
      stat.className = "usage-stat";
      const value = document.createElement("div");
      value.className = "usage-stat-value";
      value.textContent = `${result[key]}人`;
      const note = document.createElement("div");
      note.className = "usage-stat-label";
      note.textContent = label;
      stat.append(value, note);
      usageSummary.appendChild(stat);
    }
    usageAdminSection.hidden = false;
  }
  if (usageConsentSection && usageConsentToggle && window.AppSync?.usageAvailable?.()) {
    usageConsentSection.hidden = false;
    usageConsentToggle.checked = window.AppSync.hasUsageConsent();
    usageConsentToggle.addEventListener("change", () => {
      window.AppSync.setUsageConsent(usageConsentToggle.checked);
      usageConsentToggle.checked = window.AppSync.hasUsageConsent();
    });
  }
  usageRefreshBtn?.addEventListener("click", refreshUsageAdmin);
  refreshUsageAdmin();

  // --- 設定ページ: バックアップ履歴 ---
  // Supabase側でpg_cronが日本時間0:05頃に自動保存する、直近90日分の
  // app_data_snapshots(schema.sql参照)を読み取り専用で確認できる欄。
  // 個人開発ゆえの「同期バグ等で気づかないうちにデータが消える/変わる」
  // 不安への保険として、アプリ本体の不具合とは独立した経路(このアプリ
  // からは一切書き込まない)で日々の控えを残しておく。

  const SNAPSHOT_KEY_LABELS = {
    "v6": "タスクと計測記録",
    "history:v1": "履歴",
    "drafts:v1": "下書き",
    "plans:v1": "予定",
    "someday:v1": "いつか",
    "dayTitles:v1": "日付タイトル",
    "dayMarks:v1": "日付の印",
    "briefingMemo:v1": "日次メモ・固定メモ（小）",
    "dailyNotes:v1": "メモ・固定メモ",
    "priorityTasks:v1": "最優先タスク(旧形式)",
    "timetable:v1": "時間割",
    "periodSettings:v1": "時限設定",
    "calendarHourRange:v1": "表示時間帯設定",
    "workHours:v1": "勤務時間設定",
    "thisWeekTasks:v1": "今週中",
    "displaySettings:v1": "表示設定",
  };

  function formatSnapshotDateLabel(dateStr) {
    const d = parseDateStr(dateStr);
    return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS[d.getDay()]})`;
  }

  let activeSnapshotDate = null;
  let snapshotRenderVersion = 0;

  function snapshotKeyLabel(key) {
    return Object.prototype.hasOwnProperty.call(SNAPSHOT_KEY_LABELS, key) ? SNAPSHOT_KEY_LABELS[key] : key;
  }

  function snapshotNote(parent, message) {
    const note = document.createElement("p");
    note.className = "settings-section-note";
    note.textContent = message;
    parent.appendChild(note);
    return note;
  }

  function downloadRecoveryFile(json, filename) {
    if (!json) return false;
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    try { link.click(); } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    return true;
  }

  document.getElementById("deviceBackupBtn")?.addEventListener("click", () => {
    const message = document.getElementById("deviceBackupMessage");
    try {
      const file = window.AppSync?.deviceArchive?.();
      message.textContent = downloadRecoveryFile(file, `singletask-device-${todayStr()}.json`)
        ? "ファイルの保存を開始しました。個人情報を含むため、安全な場所に保管してください。"
        : "このブラウザに保存されたデータがありません。";
    } catch {
      message.textContent = "ファイルを保存できませんでした。もう一度お試しください。";
    }
  });

  function recoveryDownloadButton(label, getJson, filename, message) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn snapshot-download-btn";
    button.textContent = label;
    button.addEventListener("click", () => {
      try {
        message.textContent = downloadRecoveryFile(getJson(), filename)
          ? "ファイルの保存を開始しました。保存先をご確認ください。"
          : "データを取得できません。バックアップ履歴を開き直してください。";
      } catch (err) {
        message.textContent = "ファイルを保存できませんでした。もう一度お試しください。";
      }
    });
    return button;
  }

  function renderConflictPanel() {
    snapshotConflictPanel.innerHTML = "";
    snapshotConflictPanel.hidden = true;
    const conflict = window.AppSync?.conflictArchive?.();
    let prior = null;
    try { prior = window.AppSync?.previousGenerationArchive?.(); } catch {}
    const restoreEnabled = window.AppSync?.restorationEnabled?.();
    if (!conflict && !prior && !restoreEnabled) return;
    snapshotConflictPanel.hidden = false;
    const message = document.createElement("p");
    message.className = "settings-section-note";
    message.setAttribute("role", "status");
    if (conflict) {
      snapshotNote(snapshotConflictPanel, "別端末との競合で反映できなかった編集が、この端末に退避されています。必要に応じてファイルとして保存してください。");
      snapshotConflictPanel.appendChild(recoveryDownloadButton("この端末の退避データを保存", () => window.AppSync.conflictArchive(), "singletask-device-conflicts.json", message));
    }
    if (prior) {
      snapshotNote(snapshotConflictPanel, "同期方式の更新や復元前の端末データが残っています。新しいクラウドに自動送信されることはありません。");
      snapshotConflictPanel.appendChild(recoveryDownloadButton("以前の端末データを保存", () => window.AppSync.previousGenerationArchive(), "singletask-previous-device-data.json", message));
    }
    if (restoreEnabled) {
      let pendingRequests = [];
      try { pendingRequests = window.AppSync.pendingRestoreRequests(); }
      catch { snapshotNote(snapshotConflictPanel, "復元結果の確認情報を読み込めません。"); }
      for (const request of pendingRequests) {
        snapshotNote(snapshotConflictPanel, `復元結果が未確認です（${request.snapshotDate || "日付不明"}）。`);
        const resolve = document.createElement("button");
        resolve.type = "button";
        resolve.className = "btn snapshot-download-btn";
        resolve.textContent = "結果を確認（未実行なら中止）";
        resolve.addEventListener("click", async () => {
          if (resolve.disabled) return;
          resolve.disabled = true;
          message.textContent = "復元結果を確認しています…";
          try {
            const result = await window.AppSync.resolveRecovery(request.requestId);
            if (result.status === "restored") {
              resolve.hidden = true;
              message.textContent = "復元は完了しています。必要に応じて最新の画面へ切り替えます。";
            } else if (result.status === "cancelled") {
              resolve.hidden = true;
              message.textContent = "復元は実行されていません。遅れて処理されることもありません。";
            } else {
              message.textContent = "まだ確認できません。通信状態を確認し、再度結果を確認してください。";
            }
          } catch { message.textContent = "復元結果を確認できませんでした。"; }
          finally { resolve.disabled = false; }
        });
        snapshotConflictPanel.appendChild(resolve);
      }
      const history = document.createElement("button");
      history.type = "button";
      history.className = "btn snapshot-download-btn";
      history.textContent = "復元直前のクラウド控えを確認";
      const historyList = document.createElement("div");
      history.addEventListener("click", async () => {
        if (history.disabled) return;
        history.disabled = true;
        historyList.innerHTML = "";
        message.textContent = "控えの一覧を取得しています…";
        try {
          const rows = await window.AppSync.listRestoreBackups();
          if (!window.AppSync.restorationEnabled()) return;
          if (!rows) { message.textContent = "控えを取得できませんでした。"; return; }
          message.textContent = rows.length ? "" : "保存されている復元直前の控えはありません。";
          for (const row of rows) {
            const download = document.createElement("button");
            download.type = "button";
            download.className = "btn snapshot-download-btn";
            const date = new Date(row.createdAt);
            const label = Number.isFinite(date.getTime()) ? date.toLocaleString("ja-JP",{timeZone:"Asia/Tokyo"}) : "日時不明";
            download.textContent = `${label} の控えを保存（復元先: ${row.snapshotDate}）`;
            download.addEventListener("click", async () => {
              if (download.disabled) return;
              download.disabled = true;
              try {
                const json = await window.AppSync.restoreBackupArchive(row.requestId);
                if (!window.AppSync.restorationEnabled()) return;
                message.textContent = downloadRecoveryFile(json,`singletask-before-restore-${row.requestId}.json`)
                  ? "控えの保存を開始しました。保存先をご確認ください。" : "控えを取得できませんでした。";
              } catch { message.textContent = "控えの保存に失敗しました。"; }
              finally { download.disabled = false; }
            });
            historyList.appendChild(download);
          }
        } catch { message.textContent = "控えを取得できませんでした。"; }
        finally { history.disabled = false; }
      });
      snapshotConflictPanel.append(history,historyList);
    }
    snapshotConflictPanel.appendChild(message);
  }

  function renderSnapshotDetail(preview, notice = "") {
    const renderVersion = ++snapshotRenderVersion;
    snapshotDetail.innerHTML = "";
    if (notice) snapshotNote(snapshotDetail, notice);
    const rows = preview.rows;
    if (!rows || !rows.length) {
      const empty = document.createElement("p");
      empty.className = "settings-section-note";
      empty.textContent = "この日の控えは空でした。";
      snapshotDetail.appendChild(empty);
      return;
    }
    const captureValues = rows.map(row => new Date(row.captured_at).getTime()).filter(Number.isFinite);
    const capturedAt = captureValues.length ? new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
    }).format(Math.max(...captureValues)) : "不明";
    snapshotNote(snapshotDetail, `最終取得時刻: ${capturedAt}（日本時間）`);
    const comparison = new Map(preview.changes.map(row => [row.key, row.status]));
    const changes = preview.currentRows === null ? null : preview.changes.filter(row => row.status !== "same");
    snapshotNote(snapshotDetail, changes === null
      ? "現在のクラウドデータとの比較に失敗しました。バックアップ自体は保存できます。"
      : changes.length === 0 ? "現在のクラウドデータと一致しています。" : `現在のクラウドデータと異なるデータ項目: ${changes.length}種類`);
    const actions = document.createElement("div");
    actions.className = "snapshot-download-actions";
    const message = document.createElement("p");
    message.className = "settings-section-note";
    message.setAttribute("role", "status");
    actions.appendChild(recoveryDownloadButton("この日のバックアップを保存", () => window.AppSync.recoveryArchive(preview, "snapshot"), `singletask-backup-${preview.snapshotDate}.json`, message));
    if (preview.currentRows?.length) {
      actions.appendChild(recoveryDownloadButton("比較時のクラウドデータを保存", () => window.AppSync.recoveryArchive(preview, "current"), `singletask-current-${preview.comparedAt.slice(0, 10)}.json`, message));
    }
    snapshotDetail.appendChild(actions);
    snapshotNote(snapshotDetail, "保存ファイルには予定・メモなどの個人情報が含まれます。安全な場所に保管してください。ファイルの保存だけでデータが上書きされることはありません。");
    snapshotDetail.appendChild(message);
    const plan = window.AppSync.recoveryPlan?.(preview);
    if (plan) {
      const planBlock = document.createElement("div");
      planBlock.className = "snapshot-prepare-panel";
      const heading = document.createElement("h4");
      heading.textContent = "復元準備";
      planBlock.appendChild(heading);
      const restoreKeys = plan.actions.filter(row => row.action === "restore").map(row => row.key);
      const keepKeys = plan.actions.filter(row => ["keep", "keep-unknown"].includes(row.action)).map(row => row.key);
      const skippedKeys = plan.actions.filter(row => row.action === "skip-unknown").map(row => row.key);
      const labels = keys => keys.map(snapshotKeyLabel).join("、");
      snapshotNote(planBlock, restoreKeys.length ? `復元候補（${restoreKeys.length}種類）: ${labels(restoreKeys)}` : "復元候補となる変更はありません。");
      if (keepKeys.length) snapshotNote(planBlock, `現在のまま保持: ${labels(keepKeys)}`);
      if (skippedKeys.length) snapshotNote(planBlock, `非対応の履歴項目（復元対象外）: ${labels(skippedKeys)}`);
      if (plan.invalid.length) snapshotNote(planBlock, `形式の確認が必要: ${labels(plan.invalid)}`);
      if (plan.incomplete.length) snapshotNote(planBlock, `関連項目が履歴にないため、復元前に確認が必要: ${labels(plan.incomplete)}`);
      snapshotNote(planBlock, "この日の履歴と現在のクラウド・この端末のデータを再確認し、まとめて控えを保存できます。この操作でデータを上書きすることはありません。");
      const prepButton = document.createElement("button");
      prepButton.type = "button";
      prepButton.className = "btn snapshot-download-btn";
      prepButton.textContent = "再確認して復元準備の控えを保存";
      const executeButton = document.createElement("button");
      executeButton.type = "button";
      executeButton.className = "btn snapshot-download-btn";
      executeButton.textContent = "確認してこの日のデータを復元";
      executeButton.hidden = true;
      const executeMessage = document.createElement("p");
      executeMessage.className = "settings-section-note";
      executeMessage.setAttribute("role", "status");
      executeButton.addEventListener("click", async () => {
        if (executeButton.hidden || executeButton.disabled || renderVersion !== snapshotRenderVersion ||
            !window.AppSync.restorationEnabled?.()) return;
        const yes = window.confirm(`${preview.snapshotDate} のバックアップから ${restoreKeys.length} 種類の項目を復元します。現在のクラウドデータは直前の控えとして保存されます。履歴にない項目は保持します。過去のタイマーは停止した状態に戻ります。保存済みの控えを確認しましたか？`);
        if (!yes) return;
        executeButton.disabled = true;
        prepButton.disabled = true;
        executeMessage.textContent = "復元しています。通信が切れても再実行せず、結果を確認してください。";
        try {
          const result = await window.AppSync.executeRecovery(preview,true);
          if (renderVersion !== snapshotRenderVersion) return;
          if (result.status === "restored") {
            executeButton.hidden = true;
            executeMessage.textContent = "復元が完了しました。最新のデータを読み込みます。";
          } else if (result.status === "unknown") {
            executeButton.hidden = true;
            executeMessage.textContent = "復元結果が未確認です。再実行せず、バックアップ履歴の「結果を確認」を押してください。";
            renderConflictPanel();
          } else if (result.status === "changed" && result.preview) {
            renderSnapshotDetail(result.preview,"比較後にデータが変わりました。最新の比較内容をご確認ください。復元していません。");
          } else {
            executeButton.hidden = true;
            executeMessage.textContent = result.status === "active-timer" ? "計測中のタイマーを停止してから、再準備してください。復元していません。" :
              "データや同期状態が変わったか、復元できない状態です。再確認してください。復元していません。";
          }
        } catch {
          executeButton.hidden = true;
          executeMessage.textContent = "復元結果が未確認です。再実行せず、バックアップ履歴を開き直してください。";
        } finally { executeButton.disabled = false; prepButton.disabled = false; }
      });
      const prepMessage = document.createElement("p");
      prepMessage.className = "settings-section-note";
      prepMessage.setAttribute("role", "status");
      prepButton.addEventListener("click", async () => {
        if (prepButton.disabled) return;
        prepButton.disabled = true;
        executeButton.hidden = true;
        executeMessage.textContent = "";
        prepMessage.textContent = "最新のデータを確認しています…";
        try {
          const result = await window.AppSync.prepareRecovery(preview);
          // A different day, history refresh, or account switch invalidates
          // this async action. Do not download from a discarded screen.
          if (renderVersion !== snapshotRenderVersion || !window.AppSync.recoveryPlan(preview)) return;
          if (result.status === "changed") {
            renderSnapshotDetail(result.preview, "比較後にデータが変わりました。新しい比較内容をご確認ください。まだ控えの保存・復元は行っていません。");
            return;
          }
          if (result.status !== "prepared") {
            prepMessage.textContent = "最新データを取得できませんでした。通信状態を確認して再試行してください。";
            return;
          }
          const saved = downloadRecoveryFile(result.archive, `singletask-pre-restore-${preview.snapshotDate}.json`);
          const issues = [];
          if (result.unsent.length) issues.push(`未送信の変更: ${labels(result.unsent)}`);
          if (result.deviceDifferences.length) issues.push(`クラウドと端末で異なる項目: ${labels(result.deviceDifferences)}`);
          if (result.syncBusy) issues.push("同期が未確認です");
          if (result.plan.invalid.length || result.plan.incomplete.length) issues.push("履歴の形式・関連項目に確認が必要です");
          prepMessage.textContent = (saved ? "控えの保存を開始しました。保存先をご確認ください。"
            : "控えを保存できませんでした。") + (issues.length ? ` 復元前の注意: ${issues.join("。")}。` : "") +
            " 復元はまだ実行していません。";
          if (saved && !issues.length && restoreKeys.length && window.AppSync.restorationEnabled?.()) {
            executeButton.hidden = false;
            executeMessage.textContent = "過去のタイマーは停止し、記録済みの計測時間・区間のみを復元します。未確定の計測分は含みません。";
          }
        } catch {
          if (renderVersion === snapshotRenderVersion) prepMessage.textContent = "準備に失敗しました。もう一度お試しください。";
        } finally {
          prepButton.disabled = false;
        }
      });
      planBlock.append(prepButton, prepMessage);
      if (window.AppSync.restorationEnabled?.()) planBlock.append(executeButton,executeMessage);
      snapshotDetail.appendChild(planBlock);
    }
    const statusNames = { same: "一致", changed: "変更あり", "backup-only": "履歴のみ", "current-only": "現在のみ" };
    rows
      .slice()
      .sort((a, b) => snapshotKeyLabel(a.key).localeCompare(snapshotKeyLabel(b.key), "ja"))
      .forEach((row) => {
        const block = document.createElement("details");
        block.className = "snapshot-key-block";
        const title = document.createElement("summary");
        title.className = "snapshot-key-title";
        title.textContent = snapshotKeyLabel(row.key) + (comparison.has(row.key) ? `（${statusNames[comparison.get(row.key)]}）` : "");
        const pre = document.createElement("pre");
        pre.className = "snapshot-key-json";
        pre.textContent = JSON.stringify(row.value, null, 2);
        block.append(title, pre);
        snapshotDetail.appendChild(block);
      });
    for (const row of preview.changes.filter(row => row.status === "current-only")) {
      snapshotNote(snapshotDetail, `${snapshotKeyLabel(row.key)}（現在のみ。選択した履歴には含まれていません）`);
    }
  }

  async function loadSnapshotDetail(dateStr) {
    activeSnapshotDate = dateStr;
    const requestVersion = ++snapshotRenderVersion;
    Array.from(snapshotDateList.children).forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.date === dateStr);
    });
    snapshotDetail.hidden = false;
    snapshotDetail.innerHTML = "";
    const loading = document.createElement("p");
    loading.className = "settings-section-note";
    loading.textContent = "読み込み中…";
    snapshotDetail.appendChild(loading);
    let preview;
    try { preview = await window.AppSync.getRecoveryPreview(dateStr); } catch (err) { preview = null; }
    if (activeSnapshotDate !== dateStr || requestVersion !== snapshotRenderVersion) return; // 古い応答は破棄
    if (preview === null) {
      snapshotDetail.innerHTML = "";
      const err = document.createElement("p");
      err.className = "settings-section-note";
      err.textContent = "取得に失敗しました。";
      snapshotDetail.appendChild(err);
      return;
    }
    renderSnapshotDetail(preview);
  }

  function renderSnapshotDateList(dates) {
    snapshotDateList.innerHTML = "";
    dates.forEach((dateStr) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "snapshot-date-btn";
      btn.dataset.date = dateStr;
      btn.textContent = formatSnapshotDateLabel(dateStr);
      btn.addEventListener("click", () => loadSnapshotDetail(dateStr));
      snapshotDateList.appendChild(btn);
    });
  }

  let snapshotDatesLoading = false;
  async function loadSnapshotDates() {
    if (snapshotDatesLoading) return;
    // Refresh on each open so a failed request, a later sign-in, or the
    // next day's automatic backup can be seen without reloading the app.
    snapshotHistoryMessage.hidden = false;
    snapshotHistoryMessage.textContent = "読み込み中…";
    snapshotDateList.innerHTML = "";
    activeSnapshotDate = null;
    ++snapshotRenderVersion;
    snapshotDetail.hidden = true;
    snapshotDetail.innerHTML = "";
    renderConflictPanel();
    if (!window.AppSync || !window.AppSync.isConfigured()) {
      snapshotHistoryMessage.hidden = false;
      snapshotHistoryMessage.textContent = window.AppSync?.isLibraryMissing?.()
        ? "ログイン機能を読み込めませんでした。通信状態を確認して再読み込みしてください。"
        : "同期機能が設定されていません。";
      return;
    }
    if (!window.AppSync.isSignedIn()) {
      snapshotHistoryMessage.hidden = false;
      snapshotHistoryMessage.textContent = "サインインすると、ここでバックアップ履歴を確認できます。";
      return;
    }
    snapshotDatesLoading = true;
    let dates;
    try {
      dates = await window.AppSync.listSnapshotDates();
    } catch (err) {
      dates = null;
    } finally {
      snapshotDatesLoading = false;
    }
    if (dates === null) {
      snapshotHistoryMessage.hidden = false;
      snapshotHistoryMessage.textContent = "取得に失敗しました。通信状態を確認して、履歴を開き直してください。";
      return;
    }
    if (!dates.length) {
      snapshotHistoryMessage.hidden = false;
      snapshotHistoryMessage.textContent = "まだ控えがありません(サインイン後、日本時間0:05頃の初回実行をお待ちください)。";
      return;
    }
    snapshotHistoryMessage.hidden = true;
    renderSnapshotDateList(dates);
  }

  snapshotHistorySection.addEventListener("toggle", () => {
    if (snapshotHistorySection.open) loadSnapshotDates();
  });

  // --- 設定ページ: 時間割 ---

  // 表示は月火水木金土日の順(他の曜日UIと同じ)だが、キー自体はDate.
  // getDay()と同じ0=日..6=土で持つ(実際のカレンダー描画側と揃えるため)。
  const TIMETABLE_WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
  let activeTimetableDay = new Date().getDay();

  function renderTimetableSettingsUI() {
    timetableDayTabs.innerHTML = "";
    TIMETABLE_WEEKDAY_ORDER.forEach((day) => {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "timetable-day-tab";
      tab.classList.toggle("active", day === activeTimetableDay);
      tab.textContent = WEEKDAYS[day];
      tab.addEventListener("click", () => {
        activeTimetableDay = day;
        renderTimetableSettingsUI();
      });
      timetableDayTabs.appendChild(tab);
    });

    timetablePeriodList.innerHTML = "";
    const enabledPeriods = periodSettings.periods
      .filter((p) => p.enabled)
      .slice()
      .sort((a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute));
    if (!enabledPeriods.length) {
      const note = document.createElement("p");
      note.className = "timetable-empty-note";
      note.textContent = "上の「時限表示」に時限を登録すると、ここで曜日ごとの科目名を入力できるようになります。";
      timetablePeriodList.appendChild(note);
      return;
    }
    enabledPeriods.forEach((period) => {
      const row = document.createElement("div");
      row.className = "timetable-period-row";

      const symbol = document.createElement("span");
      symbol.className = "timetable-period-symbol";
      symbol.textContent = period.symbol;

      const input = document.createElement("input");
      input.type = "text";
      input.className = "timetable-subject-input";
      input.maxLength = 12;
      input.placeholder = "科目名";
      input.setAttribute("aria-label", `${WEEKDAYS[activeTimetableDay]}曜${period.symbol}限の科目名`);
      input.value = (timetable[activeTimetableDay] && timetable[activeTimetableDay][period.id]) || "";
      input.addEventListener("change", () => {
        const value = input.value.trim();
        if (!timetable[activeTimetableDay]) timetable[activeTimetableDay] = {};
        if (value) timetable[activeTimetableDay][period.id] = value;
        else delete timetable[activeTimetableDay][period.id];
        saveTimetable();
        renderCalendar();
      });

      row.append(symbol, input);
      timetablePeriodList.appendChild(row);
    });
  }

  renderTimetableSettingsUI();

  const timetableFeatureToggle = document.getElementById("timetableFeatureToggle");
  const timetableSettingsBody = document.getElementById("timetableSettingsBody");
  function updateTimetableFeatureUI() {
    timetableFeatureToggle.checked = timetableFeatureEnabled;
    timetableSettingsBody.hidden = !timetableFeatureEnabled;
    calendarTimetableToggleBtn.hidden = !timetableFeatureEnabled;
  }
  updateTimetableFeatureUI();
  timetableFeatureToggle.addEventListener("change", () => {
    timetableFeatureEnabled = timetableFeatureToggle.checked;
    localStorage.setItem(TIMETABLE_FEATURE_KEY, timetableFeatureEnabled ? "1" : "0");
    updateTimetableFeatureUI();
    refreshCalendarHours();
    renderCalendar();
  });

  // デイリーは常に1日だけを表示するので、ヘッダーのボタン1つでそのまま
  // 「今表示中の日付」を切り替えられる(weekAnchorがCAL_DAYS===1の間、
  // その1日を指す)。ボタン自体のアクティブ状態は、日付をまたぐたびに
  // renderCalendar()のCAL_DAYS===1側で更新する(ここではまだweekAnchorが
  // 未初期化なので、初期状態の反映もrenderCalendar側に任せる)。ウィーク
  // リー側は日ごとに複数の日付を同時に見るので、ページ全体で1つのボタン
  // ではなく各日付ヘッダーに個別のトグルを持たせている(renderCalendar
  // 内、CAL_DAYS!==1側のappendChild(timetableToggle)参照)。
  calendarTimetableToggleBtn.addEventListener("click", () => {
    toggleTimetableVisibleForDate(weekAnchor);
    renderCalendar();
  });

  // --- デイリー/ウィークリーの印刷 ---
  // 個人開発ゆえのデータ消失不安への保険(設定ページの「バックアップ
  // 履歴」)の続き。紙のプランナーとして実際に書き込みながら使いたい、
  // という要望にも応えられるよう、画面のピクセル位置合わせのグリッドを
  // そのまま印刷するのではなく、時刻順のリスト形式で組み直した専用の
  // 印刷用レイアウトを別途組み立てる(#printArea、通常は非表示)。

  function appendPrintTreeList(container, nodes, getChildren) {
    if (!nodes.length) return;
    const ul = document.createElement("ul");
    ul.className = "print-tree-list";
    nodes.forEach((node) => {
      const li = document.createElement("li");
      li.textContent = node.label;
      const kids = getChildren(node) || [];
      if (kids.length) appendPrintTreeList(li, kids, getChildren);
      ul.appendChild(li);
    });
    container.appendChild(ul);
  }

  function makePrintEmpty(text) {
    const p = document.createElement("p");
    p.className = "print-empty";
    p.textContent = text;
    return p;
  }

  function makePrintSectionShell(title) {
    const section = document.createElement("section");
    section.className = "print-section";
    const h2 = document.createElement("h2");
    h2.textContent = title;
    section.appendChild(h2);
    return section;
  }

  function makePrintListSection(title, labels) {
    const section = makePrintSectionShell(title);
    if (!labels.length) {
      section.appendChild(makePrintEmpty("なし"));
      return section;
    }
    const ul = document.createElement("ul");
    ul.className = "print-plain-list";
    labels.forEach((label) => {
      const li = document.createElement("li");
      li.textContent = label;
      ul.appendChild(li);
    });
    section.appendChild(ul);
    return section;
  }

  function makePrintTreeSection(title, nodes, getChildren) {
    const section = makePrintSectionShell(title);
    if (!nodes.length) {
      section.appendChild(makePrintEmpty("なし"));
      return section;
    }
    appendPrintTreeList(section, nodes, getChildren);
    return section;
  }

  function makePrintTextSection(title, text) {
    const section = makePrintSectionShell(title);
    const p = document.createElement("p");
    p.className = "print-text-block";
    p.textContent = text;
    section.appendChild(p);
    return section;
  }

  // 予定(時間にはまったスケジュール)も、他の項目と同じく時刻順のテキスト
  // 一覧に組み直す(縦軸+箱による時間帯の可視化は廃止)。
  function buildPrintScheduleList(dateStr, { compact } = {}) {
    const dayPlans = plansForDate(dateStr).slice().sort((a, b) => a.startMin - b.startMin);
    if (!dayPlans.length) return makePrintEmpty("予定なし");

    const ul = document.createElement("ul");
    ul.className = compact ? "print-plain-list print-plain-list-compact" : "print-plain-list";
    dayPlans.forEach((plan) => {
      const li = document.createElement("li");
      const time = document.createElement("span");
      time.className = "print-schedule-time";
      time.textContent = `${formatMinHM(plan.startMin)}〜${formatMinHM(plan.endMin)}`;
      li.appendChild(time);
      li.appendChild(document.createTextNode(plan.label || "(名称未設定)"));
      const rootChildren = planChildrenOf(plan, null);
      if (rootChildren.length) {
        appendPrintTreeList(li, rootChildren, (n) => planChildrenOf(plan, n.id));
      }
      ul.appendChild(li);
    });
    return ul;
  }

  function priorityAndTodayItems(dateStr) {
    const items = itemsArrayForDate(dateStr);
    return {
      priorityItems: items.filter((it) => it.priority && !it.completed),
      todayItems: items.filter((it) => !it.priority && !it.planId && !it.completed),
    };
  }

  function renderPrintDay(dateStr) {
    const d = parseDateStr(dateStr);
    const { priorityItems, todayItems } = priorityAndTodayItems(dateStr);
    const weekItems = itemsArrayForWeek(mondayOfWeek(dateStr));
    const briefing = (briefingMemos[dateStr] || "").trim();
    const notes = (dailyNotes[dateStr] || "").trim();

    printArea.innerHTML = "";
    const page = document.createElement("div");
    page.className = "print-page print-page-daily";

    const h1 = document.createElement("h1");
    h1.className = "print-title";
    h1.textContent = `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS[d.getDay()]})`;
    page.appendChild(h1);

    const scheduleSection = makePrintSectionShell("予定");
    scheduleSection.appendChild(buildPrintScheduleList(dateStr));
    page.appendChild(scheduleSection);

    if (priorityItems.length) {
      const section = makePrintSectionShell("繰越");
      const printNode = (root, parentId = null) => planChildrenOf(root, parentId)
        .filter(c => !c.done).map(c => ({label: c.label, children: printNode(root, c.id)}));
      appendPrintTreeList(section, priorityItems.map(item => ({label: item.label, children: printNode(item)})), n => n.children);
      page.appendChild(section);
    }
    page.appendChild(makePrintListSection("今日中", todayItems.map((it) => labelOf(it, "今日中タスク"))));
    page.appendChild(makePrintTreeSection("今週中", weekItems, (n) => n.children || []));
    page.appendChild(makePrintTreeSection("いつか", topLevelSomeday(), (n) => childrenOf(n.id)));
    if (briefing) page.appendChild(makePrintTextSection("日次メモ", briefing));
    if (notes) page.appendChild(makePrintTextSection("メモ", notes));

    printArea.appendChild(page);
  }

  function renderPrintWeek(weekStart, dayCount = 7) {
    printArea.innerHTML = "";
    const page = document.createElement("div");
    page.className = "print-page print-page-weekly";

    const h1 = document.createElement("h1");
    h1.className = "print-title";
    const s = parseDateStr(weekStart);
    const e = parseDateStr(addDaysStr(weekStart, dayCount - 1));
    h1.textContent = `${s.getFullYear()}/${s.getMonth() + 1}/${s.getDate()} 〜 ${e.getMonth() + 1}/${e.getDate()} ${dayCount === 3 ? "の3日間" : "の週"}`;
    page.appendChild(h1);

    const grid = document.createElement("div");
    grid.className = "print-week-grid";
    if (dayCount === 3) grid.style.gridTemplateColumns = "repeat(3, minmax(0, 1fr))";
    for (let i = 0; i < dayCount; i++) {
      const dateStr = addDaysStr(weekStart, i);
      const d = parseDateStr(dateStr);
      const col = document.createElement("div");
      col.className = "print-week-col";

      const dayTitle = document.createElement("h3");
      dayTitle.textContent = `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS[d.getDay()]})`;
      col.appendChild(dayTitle);

      const scheduleHeading = document.createElement("div");
      scheduleHeading.className = "print-week-sub-heading";
      scheduleHeading.textContent = "予定";
      col.appendChild(scheduleHeading);
      col.appendChild(buildPrintScheduleList(dateStr, { compact: true }));

      const { priorityItems, todayItems } = priorityAndTodayItems(dateStr);
      [
        ["繰越", priorityItems],
        ["今日中", todayItems],
      ].forEach(([label, list]) => {
        if (!list.length) return;
        const heading = document.createElement("div");
        heading.className = "print-week-sub-heading";
        heading.textContent = label;
        col.appendChild(heading);
        const ul = document.createElement("ul");
        ul.className = "print-plain-list print-plain-list-compact";
        list.forEach((it) => {
          const li = document.createElement("li");
          li.textContent = labelOf(it, `${label}タスク`);
          ul.appendChild(li);
        });
        col.appendChild(ul);
      });

      const notes = (dailyNotes[dateStr] || "").trim();
      if (dayCount !== 3 && notes) {
        const p = document.createElement("p");
        p.className = "print-text-block print-text-block-compact";
        p.textContent = notes;
        col.appendChild(p);
      }

      grid.appendChild(col);
    }
    page.appendChild(grid);

    page.appendChild(makePrintTreeSection("今週中", itemsArrayForWeek(mondayOfWeek(weekStart)), (n) => n.children || []));
    page.appendChild(makePrintTreeSection("いつか", topLevelSomeday(), (n) => childrenOf(n.id)));

    printArea.appendChild(page);
  }

  function renderPrintMonth(monthAnchorDate) {
    const first = firstOfMonthStr(monthAnchorDate);
    const d0 = parseDateStr(first);
    const gridStart = mondayOfWeek(first);
    const lastDayOfMonth = new Date(d0.getFullYear(), d0.getMonth() + 1, 0);
    const lastDayStr = `${lastDayOfMonth.getFullYear()}-${pad2(lastDayOfMonth.getMonth() + 1)}-${pad2(lastDayOfMonth.getDate())}`;

    printArea.innerHTML = "";
    const page = document.createElement("div");
    page.className = "print-page print-page-monthly";

    const h1 = document.createElement("h1");
    h1.className = "print-title";
    h1.textContent = `${d0.getFullYear()}年${d0.getMonth() + 1}月`;
    page.appendChild(h1);

    const weekdayRow = document.createElement("div");
    weekdayRow.className = "print-month-weekday-row";
    MONTH_WEEKDAYS.forEach((w, i) => {
      const span = document.createElement("span");
      span.textContent = w;
      if (i === 5) span.className = "print-month-saturday";
      if (i === 6) span.className = "print-month-sunday";
      weekdayRow.appendChild(span);
    });
    page.appendChild(weekdayRow);

    const grid = document.createElement("div");
    grid.className = "print-month-grid";
    for (let cursor = gridStart; cursor <= lastDayStr; cursor = addDaysStr(cursor, 7)) {
      const weekRow = document.createElement("div");
      weekRow.className = "print-month-week-row";
      for (let i = 0; i < 7; i++) {
        const dateStr = addDaysStr(cursor, i);
        const d = parseDateStr(dateStr);
        const cell = document.createElement("div");
        cell.className = "print-month-cell";
        if (dateStr.slice(0, 7) !== first.slice(0, 7)) cell.classList.add("other-month");
        if (d.getDay() === 6) cell.classList.add("saturday");
        if (d.getDay() === 0) cell.classList.add("sunday");

        const dateEl = document.createElement("div");
        dateEl.className = "print-month-date";
        dateEl.textContent = String(d.getDate());
        cell.appendChild(dateEl);

        dayTitleEntriesForDate(dateStr).forEach((entry) => {
          const t = document.createElement("div");
          t.className = "print-month-title";
          t.textContent = entry.label;
          cell.appendChild(t);
        });

        labelsForDate(dateStr).forEach((label) => {
          const ev = document.createElement("div");
          ev.className = "print-month-event";
          ev.textContent = label;
          cell.appendChild(ev);
        });

        weekRow.appendChild(cell);
      }
      grid.appendChild(weekRow);
    }
    page.appendChild(grid);

    page.appendChild(makePrintTreeSection("いつか", topLevelSomeday(), (n) => childrenOf(n.id)));

    printArea.appendChild(page);
  }

  // 用紙の向き(縦/横)をCSSの@pageで指定する。iOS Safariの印刷シートは
  // 既定で「縦向き」を選んだ状態になり、CSS側の指定だけでは自動的に
  // 「横向き」を選ばせられないことがある(プラットフォーム側の制約で、
  // ここは利用者に手動で切り替えてもらう必要がある)。せめてどちらの
  // 向きを選んでも中身が正しく表示されるよう、#printAreaの表示切り替え
  // はJSが付け外しするクラスに頼らず@media print自体で常に行う
  // (style.css参照) — 以前はbody.print-modeというクラスに依存して
  // いたが、iOSで印刷シート内の向きを手動で切り替えるとプレビューが
  // 再計算され、その時点でクラスが残っている保証がないため、真っ白な
  // ページになってしまう不具合があった。
  function triggerPrint(orientation) {
    const size = orientation === "landscape" ? "A4 landscape" : "A4 portrait";
    const margin = orientation === "landscape" ? "10mm" : "12mm";
    printPageStyle.textContent = `@page { size: ${size}; margin: ${margin}; }`;
    window.print();
  }

  dailyPrintBtn.addEventListener("click", () => {
    renderPrintDay(dailyWeekAnchor);
    triggerPrint("portrait");
  });

  weeklyPrintBtn.addEventListener("click", () => {
    renderPrintWeek(multiDayViewKey === "threeDay" ? threeDayAnchor : weeklyWeekAnchor, multiDayViewKey === "threeDay" ? 3 : 7);
    triggerPrint("landscape");
  });

  monthlyPrintBtn.addEventListener("click", () => {
    renderPrintMonth(monthAnchor);
    triggerPrint("landscape");
  });

  // --- breakdown page ---

  function renderBreakdown() {
    const rows = allTrackedEntries()
      .map(({ item, fallback }) => ({ label: labelOf(item, fallback), elapsed: currentElapsed(item), running: item.running }))
      .filter((r) => r.elapsed > 0)
      .sort((a, b) => b.elapsed - a.elapsed);

    breakdownEl.innerHTML = "";

    if (rows.length === 0) {
      const empty = document.createElement("div");
      empty.className = "breakdown-empty";
      empty.textContent = "まだ記録がありません。タスクを開始してみましょう。";
      breakdownEl.appendChild(empty);
      return;
    }

    const total = rows.reduce((s, r) => s + r.elapsed, 0);

    rows.forEach((r) => {
      const row = document.createElement("div");
      row.className = "breakdown-row" + (r.running ? " running" : "");

      const label = document.createElement("span");
      label.className = "b-label";
      label.textContent = r.label;

      const track = document.createElement("div");
      track.className = "bar-track";
      const fill = document.createElement("div");
      fill.className = "bar-fill";
      fill.style.width = `${Math.max(2, (r.elapsed / total) * 100)}%`;
      track.appendChild(fill);

      const pct = document.createElement("span");
      pct.className = "b-pct";
      pct.textContent = `${Math.round((r.elapsed / total) * 100)}%`;

      const time = document.createElement("span");
      time.className = "b-time";
      time.textContent = formatTime(r.elapsed);

      row.append(label, track, pct, time);
      breakdownEl.appendChild(row);
    });
  }

  // --- history page ---

  function renderHistory() {
    historyEl.innerHTML = "";

    if (history.length === 0) {
      const empty = document.createElement("div");
      empty.className = "history-empty";
      empty.textContent = "過去の記録はまだありません。日付が変わると自動的に記録されます。";
      historyEl.appendChild(empty);
      return;
    }

    history.forEach((rec) => {
      const row = document.createElement("div");
      row.className = "history-row";

      const top = document.createElement("div");
      top.className = "h-top";
      const date = document.createElement("span");
      date.className = "h-date";
      date.textContent = formatDateLabel(rec.date);
      const total = document.createElement("span");
      total.className = "h-total";
      total.textContent = formatTime(rec.totalMs);
      top.append(date, total);

      const stack = document.createElement("div");
      stack.className = "history-stack";
      rec.items.forEach((it, i) => {
        const seg = document.createElement("span");
        seg.style.width = `${(it.elapsedMs / rec.totalMs) * 100}%`;
        seg.style.opacity = String(Math.max(0.32, 1 - i * 0.16));
        seg.title = `${it.label} ${formatTime(it.elapsedMs)}`;
        stack.appendChild(seg);
      });

      const legend = document.createElement("div");
      legend.className = "history-legend";
      legend.textContent = rec.items
        .slice(0, 4)
        .map((it) => `${it.label} ${formatTime(it.elapsedMs)}`)
        .join(" ・ ");

      row.append(top, stack, legend);
      historyEl.appendChild(row);
    });
  }

  // --- calendar page (weekly, vertical) ---

  const CAL_HOUR_H = 40; // px per hour row; keep in sync with --hour-h in style.css
  // Logical navigation period — 1 on デイリー, 7 on ウィークリー. Swapped by
  // enterCalendarPage() alongside the calendarWeekGrid-etc. pointers above,
  // so renderCalendar()/shiftCalendarWeek() always operate on whichever
  // page is currently active without needing to know which one that is.
  let CAL_DAYS = 1;
  const CAL_PALETTE = ["#b8672a", "#3e8c4e", "#5b7596", "#a3651f", "#7a6ba8", "#3f7a75", "#ab3d3d", "#62744c"];

  // Grid block positions are pixel-based (not %) because the grid's total
  // height isn't always exactly 24h anymore — it grows to fit today's
  // unscheduled-item list below the 24:00 line, and % would rescale the
  // whole 0-24h timeline to match that taller box instead of staying put.
  function minToPx(min) {
    return (min / 60) * CAL_HOUR_H;
  }
  function pxToMin(px) {
    return (px / CAL_HOUR_H) * 60;
  }

  // minToPx/pxToMinは「長さ(分)⇔長さ(px)」の純粋な換算(予定の長さや、
  // ドラッグの移動量など)。一方、時間軸グリッド内の「絶対時刻(0時からの
  // 分)⇔グリッド上端からのpx位置」は、表示時間帯の設定(calendarHourRange、
  // 既定は0:00〜24:00で実質無効)の開始時刻ぶんだけ原点がずれる — 表示
  // 範囲を朝7:00開始にした場合、7:00がグリッドの上端(0px)になるため。
  // 絶対時刻を扱う箇所(ブロック/現在時刻線/リサイズハンドルの位置、
  // ポインタ位置から時刻を逆算する箇所)はこちらを使う。
  function dayMinToPx(minOfDay) {
    return minToPx(minOfDay - calendarHourRange.startMin);
  }
  function pxToDayMin(px) {
    return pxToMin(px) + calendarHourRange.startMin;
  }

  // any date string within the currently-displayed window — this always
  // tracks whichever of デイリー/ウィークリー is currently active (see
  // enterCalendarPage()); each page's own position is remembered
  // separately in dailyWeekAnchor/weeklyWeekAnchor while the other is active.
  let weekAnchor = state.day;
  let dailyWeekAnchor = state.day;
  let threeDayAnchor = state.day;
  let weeklyWeekAnchor = mondayOfWeek(state.day); // ウィークリーは月曜始まりの暦週固定(月〜日)で表示
  let monthAnchor = state.day; // any date string within the displayed month (マンスリーカレンダー)
  let selectedDayDetail = null; // date string whose textual summary is shown below the grid
  let selectedPlanId = null; // plan currently tapped; shows a resize handle on its block
  let planViewportSession = null; // device-only, scoped to one calendar/date range
  let planViewportObserver = null;
  let planViewportFrame = 0;
  let calendarAutoScrollPending = true;
  let viewMemoryReady = false;
  let viewMemoryDay = null;
  let viewScroll = { daily: null, weekly: null, threeDay: null, tasklist: null, log: null };
  let viewSaveTimer = null;
  const pendingViewScrolls = new Map();
  // live-updating pieces, refreshed every second without a full rebuild
  let calendarLiveBlocks = []; // { el, startMs, dayStart }
  let calendarNowLineEl = null;

  function closeRunningSegments(now = Date.now()) {
    allTrackedEntries().forEach(({ item, fallback }) => {
      if (item.running && item.startedAt) {
        state.segments.push({ label: labelOf(item, fallback), startMs: item.startedAt, endMs: now });
      }
    });
  }

  function colorForLabel(label) {
    let hash = 0;
    for (let i = 0; i < label.length; i++) hash = (hash * 31 + label.charCodeAt(i)) >>> 0;
    return CAL_PALETTE[hash % CAL_PALETTE.length];
  }

  function formatHM(ms) {
    const d = new Date(ms);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function formatMinHM(min) {
    const h = Math.floor(min / 60);
    const m = Math.round(min % 60);
    return `${pad2(h)}:${pad2(m)}`;
  }

  // Accept HH:mm or compact HMM/HHMM (including 24:00 for an end time).
  // The mobile numeric keyboard need not offer a colon.
  function parseManualPlanTime(value) {
    const match = String(value).trim().match(/^(\d{1,2}):?(\d{2})$/);
    if (!match) return null;
    const hour = Number(match[1]), minute = Number(match[2]);
    if (hour > 24 || minute > 59 || (hour === 24 && minute !== 0)) return null;
    return hour * 60 + minute;
  }

  function validPlanTimeRange(startMin, endMin) {
    return Number.isInteger(startMin) && Number.isInteger(endMin)
      && startMin >= 0 && endMin <= 1440 && endMin - startMin >= PLAN_MIN_DURATION;
  }

  function formatPlanDuration(minutes) {
    const h = Math.floor(minutes / 60), m = minutes % 60;
    return (h ? h + "時間" : "") + (m ? m + "分" : "");
  }

  // All time edits share the same persistence, undo, timetable and buffer
  // behavior, whether performed by dragging or in the detail panel.
  function applyPlanTimeRange(dateStr, plan, startMin, endMin) {
    if (!validPlanTimeRange(startMin, endMin)) return false;
    if (startMin === plan.startMin && endMin === plan.endMin) return true;
    captureUndoSnapshot();
    const startChanged = startMin !== plan.startMin;
    plan.startMin = startMin;
    plan.endMin = endMin;
    delete plan.fromTimetable;
    if (plan.beforeBufferMin > startMin) {
      if (startMin) plan.beforeBufferMin = startMin;
      else delete plan.beforeBufferMin;
    }
    if (plan.afterBufferMin > 1440 - endMin) {
      if (endMin < 1440) plan.afterBufferMin = 1440 - endMin;
      else delete plan.afterBufferMin;
    }
    savePlans();
    if (startChanged && itemsArrayForDate(dateStr).some(it => it.planId === plan.id)) {
      sortItemsByPlan(dateStr);
      persistItemsForDate(dateStr);
      refreshTimerIfShowing(dateStr);
    }
    return true;
  }

  function plansForDate(dateStr) {
    return plans[dateStr] || [];
  }

  function addPlan(dateStr, plan) {
    if (!plans[dateStr]) plans[dateStr] = [];
    plans[dateStr].push(plan);
    savePlans();
  }

  function removePlan(dateStr, id) {
    if (!plans[dateStr]) return;
    plans[dateStr] = plans[dateStr].filter((p) => p.id !== id);
    if (!plans[dateStr].length) delete plans[dateStr];
    savePlans();
  }

  // A past version of rolloverIfNeeded() carried an item's planId forward
  // into the new day untouched, even though the plan itself stayed filed
  // under the OLD date in `plans` — leaving the item pointing at a plan
  // that plansForDate(item's own date) can never find. Such an item is
  // invisible in the schedule entirely (not a block, and dayUnscheduled's
  // `!it.planId` check excludes it from 時間未定 too, since the field is
  // still truthy) while still showing up as a normal ログ row. Run once at
  // boot to unlink any item already stuck like this from past sessions.
  function unlinkOrphanedPlanIds() {
    let changed = false;
    function fix(items, dateStr) {
      const dayPlans = plansForDate(dateStr);
      items.forEach((item) => {
        if (item.planId && !dayPlans.some((p) => p.id === item.planId)) {
          item.planId = null;
          changed = true;
        }
      });
    }
    fix(state.items, state.day);
    Object.keys(drafts).forEach((d) => fix(drafts[d], d));
    if (changed) {
      saveState();
      saveDrafts();
    }
  }

  // --- keeping a date's timer list and that date's plans in sync ---

  // ログの並び順は常にこの3段構成で固定(手動での並べ替えは廃止): まず
  // 最優先(item.priority)を元の並び順のまま、続けてスケジュール済み
  // (planIdが実在するplanに解決するもの)を予定の開始時刻順、最後に
  // 今日中(それ以外、時間未定)を元の並び順のまま。各グループ内の相対
  // 順序は呼び出し時点のitems配列の並びをそのまま保つ。
  function sortItemsByPlan(dateStr) {
    const dayPlans = plansForDate(dateStr);
    const items = itemsArrayForDate(dateStr);
    const priorityItems = [];
    const scheduledItems = [];
    const restItems = [];
    const completedItems = [];
    items.forEach((item) => {
      if (item.completed) {
        completedItems.push(item);
        return;
      }
      if (item.priority) {
        priorityItems.push(item);
        return;
      }
      const plan = item.planId && dayPlans.find((p) => p.id === item.planId);
      if (plan) {
        scheduledItems.push({ item, startMin: plan.startMin });
      } else {
        restItems.push(item);
      }
    });
    scheduledItems.sort((a, b) => a.startMin - b.startMin);
    // 完了済みは、済んだ順ではなく常に一番下 — アクティブなタスクを探す
    // のに完了済みを読み飛ばさずに済むようにする。
    const newOrder = [...priorityItems, ...scheduledItems.map((s) => s.item), ...restItems, ...completedItems];
    items.length = 0;
    items.push(...newOrder);
  }

  function formatShort(ms) {
    if (ms <= 0) return "";
    const totalMinutes = Math.round(ms / 60000);
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    if (h > 0 && m > 0) return `${h}h${m}m`;
    if (h > 0) return `${h}h`;
    return `${m}m`;
  }

  function parseDateStr(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    return new Date(y, m - 1, d);
  }

  // ウィークリーは月曜始まりの暦週固定(月〜日)で表示するので、任意の
  // 日付からその週の月曜日を求める。Date.getDay()は0=日..6=土なので、
  // 月曜からの経過日数は(dow+6)%7。
  function mondayOfWeek(dateStr) {
    const d = parseDateStr(dateStr);
    const diff = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - diff);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function shiftCalendarWeek(delta) {
    selectedPlanId = null;
    selectedDayDetail = null;
    const start = parseDateStr(weekAnchor);
    start.setDate(start.getDate() + delta * (CAL_DAYS === 7 ? 7 : 1));
    weekAnchor = `${start.getFullYear()}-${pad2(start.getMonth() + 1)}-${pad2(start.getDate())}`;
    // Keep each tab's own anchor current even when switching through the
    // task/month/settings tabs (not just when entering another calendar).
    const key = CAL_DAYS === 7 ? "weekly" : CAL_DAYS === 3 ? "threeDay" : "daily";
    if (key === "weekly") weeklyWeekAnchor = weekAnchor;
    else if (key === "threeDay") threeDayAnchor = weekAnchor;
    else dailyWeekAnchor = weekAnchor;
    viewScroll[key] = null;
    calendarAutoScrollPending = true;
    renderCalendar();
    rememberViewNavigation();
  }

  function closedSegmentsForDate(dateStr) {
    if (dateStr === state.day) return state.segments;
    const rec = history.find((h) => h.date === dateStr);
    return rec && Array.isArray(rec.segments) ? rec.segments : [];
  }

  function goToDate(dateStr) {
    const changed = viewingDate !== dateStr;
    viewingDate = dateStr;
    dayPicker.value = viewingDate;
    applyModeUI();
    buildRows();
    render();
    if (changed) viewScroll.log = null;
    rememberViewNavigation();
  }

  function onCalendarHeaderClick(dateStr) {
    if (dateStr >= state.day) {
      jumpDailyToDate(dateStr);
      return;
    }
    selectedDayDetail = selectedDayDetail === dateStr ? null : dateStr;
    selectedPlanId = null;
    renderCalendar();
  }

  function onCalendarBlockClick(seg, e) {
    e.stopPropagation();
    if (selectedPlanId) {
      selectedPlanId = null;
      renderCalendar();
    }
    const endMs = seg.live ? Date.now() : seg.endMs;
    calendarDetail.hidden = false;
    calendarDetail.innerHTML = "";
    const line = document.createElement("div");
    line.className = "cal-block-detail";
    line.textContent = `${seg.label}: ${formatHM(seg.startMs)}〜${formatHM(endMs)} (${formatShort(endMs - seg.startMs) || "1分未満"})`;
    calendarDetail.appendChild(line);
  }

  function vibrate(ms) {
    if (navigator.vibrate) {
      try {
        navigator.vibrate(ms);
      } catch (err) {
        // vibration not permitted/supported here; ignore
      }
    }
  }

  // 指を離した後、勢いに応じてなめらかに減速しながらスクロールを続ける
  // ("時間軸グリッド"の縦スワイプ、タスクトレイの横スワイプで使用) —
  // これが無いと、指を離した瞬間にスクロールがピタッと止まってしまい、
  // ネイティブなスクロールに比べてぎこちなく感じられる。
  // velocity は px/ms。呼び出し側は戻り値を保持しておき、同じ要素に対して
  // 新しいドラッグが始まったら呼び出して前の慣性を止めること。
  function startMomentumScroll(getPos, setPos, velocity) {
    if (!Number.isFinite(velocity) || Math.abs(velocity) < 0.02) return null;
    let v = velocity;
    let lastT = null;
    let cancelled = false;
    function step(t) {
      if (cancelled) return;
      if (lastT === null) {
        lastT = t;
        requestAnimationFrame(step);
        return;
      }
      const dt = t - lastT;
      lastT = t;
      setPos(getPos() + v * dt);
      v *= Math.pow(0.994, dt); // frame-rate-independent decay
      if (Math.abs(v) > 0.01) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
    return () => {
      cancelled = true;
    };
  }

  // 予定詳細パネルの名前欄(常時編集可能なinput)から直接呼ばれる。
  // モーダルを介さず、その場で名前を変更する。
  function applyPlanRename(dateStr, plan, rawLabel) {
    const label = rawLabel.trim();
    if (!label || label === plan.label) return false;
    captureUndoSnapshot();
    plan.label = label;
    // 手を加えた時点で「時間割からそのまま」ではなくなる — 時間割トグルの
    // オフで一括削除される対象から外れ、以後は普通の予定として残る。
    delete plan.fromTimetable;
    savePlans();
    const items = itemsArrayForDate(dateStr);
    const item = items.find((it) => it.planId === plan.id);
    if (item) {
      item.label = label;
      updateTasklistCompletionLabel(item);
      persistItemsForDate(dateStr);
      if (item.tasklistCompletionId) saveState();
      refreshTimerIfShowing(dateStr);
    }
    return true;
  }

  // 予定にぶら下げる子タスク: 要素の形(id/parentId)はいつかツリーと揃えて
  // あり、任意の深さに対応しているので、将来「いつかの
  // 親タスクを子孫ごとスケジュールにはめ込む」機能が来た時に、そのツリーを
  // そのままコピーしてこられる下地になっている。
  const PLAN_CHILD_MAX_DEPTH = Infinity; // 階層に固定上限を設けない
  const PLAN_CHILD_LABELS = ["子タスク名を入力", "孫タスク名を入力", "ひ孫タスク名を入力"];

  function planLeafChildCount(plan) {
    const children = plan.children || [];
    if (!children.length) return 0;
    const parentIds = new Set(children.map((c) => c.parentId).filter(Boolean));
    return children.filter((c) => !parentIds.has(c.id)).length;
  }

  function planChildrenOf(plan, parentId) {
    return (plan.children || []).filter((c) => (c.parentId || null) === parentId);
  }

  // 対象とその子孫(孫・ひ孫...)をまとめて削除する — いつかツリーの
  // removeSomedayTaskAndDescendantsと同じ考え方。
  function removePlanChildAndDescendants(plan, id) {
    const idsToRemove = new Set([id]);
    let added = true;
    while (added) {
      added = false;
      (plan.children || []).forEach((c) => {
        if (c.parentId && idsToRemove.has(c.parentId) && !idsToRemove.has(c.id)) {
          idsToRemove.add(c.id);
          added = true;
        }
      });
    }
    plan.children = (plan.children || []).filter((c) => !idsToRemove.has(c.id));
  }

  function addPlanChildToTree(plan, parentId, label) {
    if (!plan.children) plan.children = [];
    plan.children.push({
      id: `planchild_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      label,
      parentId,
      done: false,
    });
  }

  // いつかツリーで血縁関係にある子孫を、その親タスクごとスケジュールへ
  // ドロップした時に使う: rootTaskの子孫全員を、いつか側のid/parentIdでは
  // なく新しいplanchild id/parentIdへ振り直しつつコピーする(いつか側の
  // idを再利用すると、後で片方だけ削除・編集した時に意図せずもう片方の
  // データへ影響してしまうため)。深さに関係なく階層構造をそのまま引き継ぐ。
  function buildPlanChildrenFromSomedayTask(rootTask) {
    const result = [];
    // several ids can be minted within the same millisecond here (a
    // synchronous recursive walk, unlike the one-click-at-a-time calls
    // elsewhere), so a counter is added to keep every id unique regardless
    // of timing.
    const stamp = Date.now();
    let counter = 0;
    function walk(task, parentPlanId) {
      childrenOf(task.id).forEach((child) => {
        const newId = `planchild_${stamp}_${counter++}_${Math.random().toString(36).slice(2, 7)}`;
        result.push({ id: newId, label: child.label, parentId: parentPlanId, done: false, ...taskTimerLink(child), ...(child.memo ? {memo: child.memo} : {}) });
        walk(child, newId);
      });
    }
    walk(rootTask, null);
    return result;
  }

  // 上のbuildPlanChildrenFromSomedayTaskの逆向き: 予定をいつかトレイへ
  // ドラッグで戻した時、その予定の子タスクツリーの階層構造を保ったまま
  // いつか側へ複製する。スケジュール中に完了扱いにした子タスクは戻さず除外する。
  function restorePlanChildrenToSomeday(plan, rootSomedayId) {
    const stamp = Date.now();
    let counter = 0;
    function walk(planParentId, somedayParentId) {
      planChildrenOf(plan, planParentId).forEach((child) => {
        if (child.done) { walk(child.id, somedayParentId); return; }
        const newId = `someday_${stamp}_${counter++}_${Math.random().toString(36).slice(2, 7)}`;
        someday.push({ id: newId, label: child.label, parentId: somedayParentId, ...taskTimerLink(child),
          ...(child.memo !== undefined ? {memo: child.memo} : {}) });
        walk(child.id, newId);
      });
    }
    walk(null, rootSomedayId);
  }

  // 予定と未完了の子孫を、元の親が残っている場合はその下に戻す。
  function restorePlanToSomeday(plan, parentId, linkedItem = plan) {
    const targetParentId = somedayRestoreParentId(parentId);
    const rootId = `someday_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    someday.push({ id: rootId, label: plan.label, parentId: targetParentId, ...taskTimerLink(linkedItem), ...taskWorkflowLink(plan), ...(plan.memo !== undefined ? {memo: plan.memo} : {}) });
    if (plan.children && plan.children.length) restorePlanChildrenToSomeday(plan, rootId);
  }

  // 予定を今週中トレイへ戻す際の子タスクツリー複製。いつか(family全体で
  // idの名前空間を共有)と違い、今週中の1タスクが持つchildren配列はその
  // タスク専用でほかと混ざらないので、idの振り直しは不要 — 元のplan側の
  // id/parentIdをそのまま引き継げる。スケジュール中に完了扱いにした子
  // タスク(葉のみ完了可)は戻さず除外する(restorePlanChildrenToSomedayと
  // 同じ方針)。
  function planChildrenSubtreeForThisWeek(plan) {
    const result = [];
    function walk(planParentId, activeParentId) {
      planChildrenOf(plan, planParentId).forEach((child) => {
        if (child.done) { walk(child.id, activeParentId); return; }
        result.push({ id: child.id, label: child.label, parentId: activeParentId, done: false, ...taskTimerLink(child), ...(child.memo !== undefined ? {memo: child.memo} : {}) });
        walk(child.id, child.id);
      });
    }
    walk(null, null);
    return result;
  }

  // 予定を今週中トレイへドロップした時の入口。最優先/今日中と違い今週中
  // はいつかと同じく階層を許容するので、子タスクを抱えた予定もそのまま
  // 1チップ(子数バッジ付き)としてまとめて運べる。
  function restorePlanToThisWeek(weekStart, plan, linkedItem = plan) {
    const item = { label: plan.label, ...taskTimerLink(linkedItem), ...taskWorkflowLink(plan), ...(plan.memo !== undefined ? {memo: plan.memo} : {}) };
    if (plan.children && plan.children.length) {
      const children = planChildrenSubtreeForThisWeek(plan);
      if (children.length) item.children = children;
    }
    ensureItemsArrayForWeek(weekStart).push(item);
    persistItemsForWeek(weekStart);
  }

  // depth番目の階層に属する全ノードを集める(1=子, 2=孫, 3=ひ孫) — 「今
  // 掘り下げ中の1本」だけでなく、木全体を常に全展開した状態で見せるため、
  // 一つ上の階層の全ノードそれぞれの子をまとめて返す。
  function planChildrenAtDepth(plan, depth) {
    let level = planChildrenOf(plan, null);
    const visited = new Set(level.map(c => c.id));
    for (let i = 1; i < depth && level.length; i++) {
      level = level.flatMap(p => planChildrenOf(plan, p.id)).filter(c => {
        if (visited.has(c.id)) return false;
        visited.add(c.id);
        return true;
      });
    }
    return level;
  }

  // 子を持つノード(=線を引く必要がある箇所)を、そのノードと直接の子の
  // 組として全て集める。木全体が常に全展開なので、いつかの
  // activeSomedayIdsのような「今どれを掘り下げているか」の状態は不要。
  function planConnectorPairs(plan) {
    const pairs = [];
    (plan.children || []).forEach((node) => {
      const kids = planChildrenOf(plan, node.id);
      if (kids.length) pairs.push({ parent: node, children: kids });
    });
    return pairs;
  }

  // タスクページ(いつか一覧)の縦一覧と同じ見た目/操作感: 子を持つノードは
  // 塗りつぶし角丸チップ+子数バッジで見分けられる。木は常に全展開なので、
  // タップすると(掘り下げではなく)直接、変更修正/子タスク追加/完了/削除
  // の選択肢パネルが開く — いつかのopenTaskChoiceModalをそのまま再利用。
  function createPlanChildChip(dateStr, plan, child, depth) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "cal-unplanned-chip";
    chip.dataset.planChildId = child.id;
    const kids = planChildrenOf(plan, child.id);
    if (kids.length) chip.classList.add("parent");
    chip.classList.toggle("cal-plan-child-chip-done", !!child.done);
    const labelEl = document.createElement("span");
    labelEl.className = "cal-unplanned-chip-label";
    labelEl.textContent = child.label;
    chip.appendChild(labelEl);
    if (kids.length) {
      const badge = document.createElement("span");
      badge.className = "cal-child-count-badge";
      badge.dataset.count = String(kids.length);
      chip.appendChild(badge);
    }
    chip.addEventListener("click", () => promptPlanChildEditOrAddChild(dateStr, plan, child, depth));
    decorateTaskWorkflow(chip, child);
    return chip;
  }

  function buildPlanChildColumn(dateStr, plan, title, depth) {
    const nodes = planChildrenAtDepth(plan, depth);
    if (!nodes.length && depth > 1) return null;

    const col = document.createElement("div");
    col.className = "cal-plan-child-col";
    const header = document.createElement("div");
    header.className = "cal-plan-child-col-header";
    const titleEl = document.createElement("span");
    titleEl.className = "calendar-unplanned-title";
    titleEl.textContent = title;
    header.appendChild(titleEl);
    if (depth === 1 && !itemsArrayForDate(dateStr).find(it => it.planId === plan.id)?.completed) {
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "calendar-someday-add";
      addBtn.setAttribute("aria-label", "子タスクを追加");
      addBtn.textContent = "＋";
      addBtn.addEventListener("click", () => {
        openNameModal("", PLAN_CHILD_LABELS[0]).then((name) => {
          if (name === null || !name.trim()) return;
          captureUndoSnapshot();
          addPlanChildToTree(plan, null, name.trim());
          savePlans();
          renderCalendar();
          showPlanDetail(dateStr, plan);
        });
      });
      header.appendChild(addBtn);
    }
    col.appendChild(header);

    const list = document.createElement("div");
    list.className = "cal-plan-child-col-list";
    nodes.forEach((child) => list.appendChild(createPlanChildChip(dateStr, plan, child, depth)));
    col.appendChild(list);
    return col;
  }

  // 木全体を横に並んだ「子タスク/孫タスク/ひ孫タスク」の列として常に
  // 全展開表示する(タスクページのMiller Columnsと同じ向き)。縦幅に収まら
  // ない分はこの予定詳細パネル自体(calendarDetail)のスクロールに任せる。
  function buildPlanChildrenSection(dateStr, plan) {
    const wrap = document.createElement("div");
    wrap.className = "cal-plan-children";

    const titles = ["子タスク", "孫タスク", "ひ孫タスク"];
    for (let depth = 1; depth <= PLAN_CHILD_MAX_DEPTH; depth++) {
      const col = buildPlanChildColumn(dateStr, plan, titles[depth - 1] || `第${depth}階層`, depth);
      if (!col) break;
      wrap.appendChild(col);
      if (depth > 3) wrap.classList.add("deep-tree");
    }

    requestAnimationFrame(() => drawPlanChildConnectorLines(wrap, plan));
    return wrap;
  }

  // 列をまたぐ親子の連結線を描く。幾何はpositionSomedayConnectorHorizontal
  // と同じ(親チップ右端から幹→縦の梁→各子チップへ横の枝)だが、木は常に
  // 全展開なので「今アクティブな1本」ではなく、子を持つノード全てについて
  // 描く(drawSomedayTreeConnectorLinesの複数ペア対応と同じ考え方)。
  function drawPlanChildConnectorLines(containerEl, plan) {
    containerEl.querySelectorAll(".someday-branch-line").forEach((el) => el.remove());
    const pairs = planConnectorPairs(plan);
    if (!pairs.length) return;
    const rootRect = containerEl.getBoundingClientRect();
    const half = SOMEDAY_BRANCH_LINE_W / 2;

    pairs.forEach(({ parent, children }) => {
      const parentChip = containerEl.querySelector(`[data-plan-child-id="${parent.id}"]`);
      const childChips = children.map((c) => containerEl.querySelector(`[data-plan-child-id="${c.id}"]`)).filter(Boolean);
      if (!parentChip || !childChips.length) return;
      const parentRect = parentChip.getBoundingClientRect();
      const childRects = childChips.map((el) => el.getBoundingClientRect());

      const parentY = parentRect.top + parentRect.height / 2 - rootRect.top + containerEl.scrollTop;
      const stemLeft = parentRect.right - rootRect.left + containerEl.scrollLeft;
      const childAnchors = childRects.map((r) => ({
        y: r.top + r.height / 2 - rootRect.top + containerEl.scrollTop,
        left: r.left - rootRect.left + containerEl.scrollLeft,
      }));
      const branchX = Math.max(stemLeft + 2, Math.min(...childAnchors.map((a) => a.left)) - SOMEDAY_BRANCH_GAP);
      const allY = [parentY, ...childAnchors.map((a) => a.y)];
      const minY = Math.min(...allY);
      const maxY = Math.max(...allY);

      addSomedayBranchLine(containerEl, stemLeft, parentY - half, branchX - stemLeft, SOMEDAY_BRANCH_LINE_W);
      addSomedayBranchLine(containerEl, branchX - half, minY, SOMEDAY_BRANCH_LINE_W, maxY - minY);
      childAnchors.forEach((a) => {
        addSomedayBranchLine(containerEl, branchX, a.y - half, a.left - branchX, SOMEDAY_BRANCH_LINE_W);
      });
    });
  }

  function promptPlanChildEditOrAddChild(dateStr, plan, child, depth) {
    // 親も完了できるが、未完了の子孫がある間は保存処理で拒否する。
    const rootCompleted = !!itemsArrayForDate(dateStr).find(it => it.planId === plan.id)?.completed;
    const showComplete = true;
    openTaskChoiceModal(child, {
      showAddChild: !child.done && !rootCompleted && !hasFinishedPlanAncestor(plan, child),
      showComplete,
      completeLabel: child.done ? "完了を取り消す" : "完了",
      showMemo: true,
    }).then((choice) => {
      if (choice === "workflow" || choice === "waiting") {
        applyWorkflowChoice(child, choice, savePlans, () => showPlanDetail(dateStr, plan));
      } else if (choice === "edit") {
        openNameModal(child.label).then((name) => {
          if (name === null) return;
          const label = name.trim();
          if (!label) return;
          captureUndoSnapshot();
          child.label = label;
          updateTasklistCompletionLabel(child);
          if (child.tasklistCompletionId) saveState();
          savePlans();
          renderCalendar();
          showPlanDetail(dateStr, plan);
        });
      } else if (choice === "memo") {
        openMemoModal(child.memo).then((text) => {
          if (text === null) return;
          captureUndoSnapshot();
          const trimmed = text.trim();
          if (trimmed) child.memo = trimmed;
          else delete child.memo;
          savePlans();
          renderCalendar();
          showPlanDetail(dateStr, plan);
        });
      } else if (choice === "addChild") {
        openNameModal("", (PLAN_CHILD_LABELS[depth] || "子タスク名を入力")).then((name) => {
          if (name === null || !name.trim()) return;
          const label = name.trim();
          if (!label) return;
          captureUndoSnapshot();
          addPlanChildToTree(plan, child.id, label);
          savePlans();
          renderCalendar();
          showPlanDetail(dateStr, plan);
        });
      } else if (choice === "complete") {
        if (!toggleWorkflowChild(plan, child, rootCompleted)) return;
        if (child.done) recordTasklistCompletion(child, todayStr(), plan.label);
        else forgetTasklistCompletion(child);
        saveState();
        savePlans();
        renderCalendar();
        showPlanDetail(dateStr, plan);
      } else if (choice === "delete") {
        captureUndoSnapshot();
        removePlanChildAndDescendants(plan, child.id);
        savePlans();
        renderCalendar();
        showPlanDetail(dateStr, plan);
      }
    });
  }

  // 通常はnull(=weekly/dailyの既存パネルcalendarDetailへ描画する)。
  // タスクページから予定をタップした時だけ、一時的にモーダル内の入れ物
  // (tasklistPlanDetailContent)へ差し替える — showPlanDetail自身も、
  // その中から呼ばれる子タスク編集系の関数(buildPlanChildrenSection以下、
  // いずれもshowPlanDetail(dateStr, plan)を再帰的に呼んで作り直すだけ)も、
  // 個別に引数を引き回さずこの共有変数を見るので、呼び出し側の変更なしに
  // 描画先を切り替えられる。closeOverrideは削除時などパネル自体を閉じる
  // 操作の差し替え先(モーダルなら閉じるボタンと同じ後始末を行う)。
  let planDetailTargetOverride = null;
  let planDetailCloseOverride = null;

  function buildPlanTimeEditor(dateStr, plan) {
    const form = document.createElement("form");
    form.className = "cal-plan-time-editor";
    form.setAttribute("aria-label", "時間帯の編集");

    function timeField(caption, minute) {
      const label = document.createElement("label");
      label.className = "cal-plan-time-field";
      const text = document.createElement("span");
      text.textContent = caption;
      const input = document.createElement("input");
      input.type = "text";
      input.inputMode = "numeric";
      input.autocomplete = "off";
      input.maxLength = 5;
      input.placeholder = "HH:MM";
      input.value = formatMinHM(minute);
      input.setAttribute("aria-label", caption);
      input.setAttribute("enterkeyhint", "done");
      input.addEventListener("focus", () => input.select());
      label.append(text, input);
      return { label, input };
    }

    const start = timeField("開始時刻", plan.startMin);
    const end = timeField("終了時刻", plan.endMin);
    const durationLabel = document.createElement("label");
    durationLabel.className = "cal-plan-time-field";
    const durationCaption = document.createElement("span");
    durationCaption.textContent = "所要時間";
    const duration = document.createElement("select");
    duration.setAttribute("aria-label", "所要時間");
    durationLabel.append(durationCaption, duration);

    const apply = document.createElement("button");
    apply.type = "submit";
    apply.className = "btn btn-modal-cancel cal-plan-time-apply";
    apply.textContent = "時刻を反映";
    const error = document.createElement("div");
    error.className = "cal-plan-time-error";
    error.setAttribute("role", "alert");
    error.hidden = true;

    function populateDurations() {
      const first = parseManualPlanTime(start.input.value);
      const last = parseManualPlanTime(end.input.value);
      const current = validPlanTimeRange(first, last) ? last - first : null;
      duration.replaceChildren();
      duration.disabled = first === null || first > 1440 - PLAN_MIN_DURATION;
      const placeholder = new Option("選択", "");
      placeholder.disabled = true;
      duration.append(placeholder);
      if (!duration.disabled) {
        const lengths = [];
        for (let min = PLAN_MIN_DURATION; min <= 1440 - first; min += 5) lengths.push(min);
        // A directly entered non-multiple of five remains exact; never round it
        // away merely by opening the editor.
        if (current !== null && !lengths.includes(current)) lengths.push(current);
        lengths.sort((a, b) => a - b);
        for (const min of lengths) duration.append(new Option(formatPlanDuration(min), String(min)));
      }
      duration.value = current === null ? "" : String(current);
    }

    function commit(startMin, endMin) {
      if (!applyPlanTimeRange(dateStr, plan, startMin, endMin)) {
        error.textContent = "終了は開始の5分以上後、24:00までにしてください。";
        error.hidden = false;
        return;
      }
      renderCalendar();
      showPlanDetail(dateStr, plan);
    }

    for (const field of [start.input, end.input]) {
      field.addEventListener("input", () => {
        error.hidden = true;
        populateDurations();
      });
      field.addEventListener("change", () => {
        const minute = parseManualPlanTime(field.value);
        if (minute !== null) field.value = formatMinHM(minute);
      });
    }
    form.addEventListener("submit", e => {
      e.preventDefault();
      commit(parseManualPlanTime(start.input.value), parseManualPlanTime(end.input.value));
    });
    duration.addEventListener("change", () => {
      const first = parseManualPlanTime(start.input.value);
      const length = Number(duration.value);
      if (first !== null && length >= PLAN_MIN_DURATION) commit(first, first + length);
    });
    populateDurations();
    form.append(start.label, end.label, durationLabel, apply, error);
    return form;
  }

  // Keep an editor's scroll position separate from the ordinary calendar
  // position: rendering the hidden task trays / empty grid can temporarily
  // clamp scrollTop well before the detail panel reaches its final height.
  function currentPlanViewport(session) {
    return !!session && session.body === calendarWeekBody && session.grid === calendarWeekGrid &&
      session.anchor === weekAnchor && session.days === CAL_DAYS;
  }

  function releasePlanViewport() {
    const session = planViewportSession;
    planViewportSession = null;
    planViewportObserver?.disconnect();
    planViewportObserver = null;
    if (planViewportFrame) cancelAnimationFrame(planViewportFrame);
    planViewportFrame = 0;
    session?.body.classList.remove("plan-detail-open");
    return session;
  }

  function beginPlanViewport(dateStr, plan) {
    if (!currentPlanViewport(planViewportSession)) releasePlanViewport();
    if (!planViewportSession) {
      const body = calendarWeekBody;
      const top = Math.max(0, body.scrollTop);
      planViewportSession = {
        body, grid: calendarWeekGrid, detail: calendarDetail, anchor: weekAnchor, days: CAL_DAYS,
        originalMinute: pxToDayMin(top), top, viewH: body.clientHeight, contentH: body.scrollHeight,
        restore: true
      };
      body.classList.add("plan-detail-open");
      if (typeof ResizeObserver === "function") {
        planViewportObserver = new ResizeObserver(schedulePlanViewport);
        planViewportObserver.observe(body);
        planViewportObserver.observe(calendarDetail);
      }
    }
    const session = planViewportSession;
    session.plan = plan;
    session.date = dateStr;
    session.id = plan.id;
    // An old tab-entry scroll request must not override this explicit tap.
    pendingViewScrolls.delete(CAL_DAYS === 7 ? "weekly" : CAL_DAYS === 3 ? "threeDay" : "daily");
    return session;
  }

  function keepSelectedPlanInView() {
    const session = planViewportSession;
    if (!currentPlanViewport(session) || selectedPlanId !== session.id ||
        session.detail.hidden || planDragCtx || planResizeCtx || planDrawCtx || activeDayPress) return;
    const body = session.body;
    const height = body.clientHeight;
    if (height <= 0) return;
    const block = session.grid.querySelector(".cal-plan-block.selected");
    if (!block || block.parentElement?.dataset.date !== session.date) return;
    // Include displaced arrow labels as well as the actual time slot.
    // Convert client rects to stable scroll-content coordinates, clipped
    // to the configured calendar hours (no change to hour-range settings).
    const rect = block.getBoundingClientRect();
    const origin = body.getBoundingClientRect().top + body.clientTop - body.scrollTop;
    const total = body.scrollHeight;
    const labelEl = block.querySelector(".plan-arrow-label");
    // A short arrow at the last visible hour may have a label taller than
    // its actual duration. Move only the selected label inside the grid,
    // not its time arrow or handles.
    if (labelEl) {
      labelEl.style.transform = "";
      const natural = labelEl.getBoundingClientRect();
      if (rect.bottom > origin && rect.top < origin + total) {
        const correction = Math.max(origin - natural.top,
          Math.min(0, origin + total - natural.bottom));
        if (correction) labelEl.style.transform = `translateY(${correction}px)`;
      }
    }
    const label = labelEl?.getBoundingClientRect() || rect;
    const limit = Math.max(0, total - height);
    let first = Math.max(0, Math.min(rect.top, label.top) - origin - 6);
    let last = Math.min(total, Math.max(rect.bottom, label.bottom) - origin + 6);
    if (last <= first) return;
    // Long plans cannot fit in a short viewport; prioritize the name/time.
    if (last - first > height) {
      first = Math.max(0, Math.min(total, label.top - origin - 6));
      last = Math.min(total, first + Math.min(height, Math.max(20, label.height + 12)));
    }
    let top = Math.max(0, Math.min(session.top, limit));
    if (first < top) top = first;
    else if (last > top + height) top = last - height;
    top = Math.max(0, Math.min(top, limit));
    if (Math.abs(body.scrollTop - top) > .5) body.scrollTop = top;
    session.top = body.scrollTop;
    session.viewH = body.clientHeight;
    session.contentH = body.scrollHeight;
  }

  function schedulePlanViewport() {
    if (!planViewportSession || planViewportFrame) return;
    planViewportFrame = requestAnimationFrame(() => {
      planViewportFrame = 0;
      keepSelectedPlanInView();
    });
  }

  // Deliberate scrolling is still allowed. Do not treat an intermediate
  // layout clamp as an intentional change of the viewing position.
  for (const body of [dailyWeekBodyEl, weeklyWeekBodyEl]) {
    body.addEventListener("scroll", () => {
      const session = planViewportSession;
      if (session?.body === body && body.clientHeight === session.viewH &&
          body.scrollHeight === session.contentH && !session.detail.hidden) {
        session.top = body.scrollTop;
      }
    }, { passive: true });
  }
  window.addEventListener("resize", schedulePlanViewport);

  function restorePlanViewport(session) {
    if (!session?.restore || !currentPlanViewport(session) || planViewportSession ||
        calendarAutoScrollPending) return;
    const body = session.body;
    const limit = Math.max(0, body.scrollHeight - body.clientHeight);
    body.scrollTop = Math.max(0, Math.min(dayMinToPx(session.originalMinute), limit));
    const key = CAL_DAYS === 7 ? "weekly" : CAL_DAYS === 3 ? "threeDay" : "daily";
    rememberScroll(key, body, session.anchor);
  }

  function showPlanDetail(dateStr, plan) {
    const targetEl = planDetailTargetOverride || calendarDetail;
    const followPlan = targetEl === calendarDetail && selectedPlanId === plan.id &&
      isCalendarPage(activePage);
    if (followPlan) beginPlanViewport(dateStr, plan);
    // タスクページのモーダルへ描画する時は、ここで実際に中身ができた
    // タイミングでモーダル自体(外枠)も開く — 呼び出し元(openTasklistPlan
    // DetailやopenTasklistPlanChildEdit)で先に開いてしまうと、選択肢
    // モーダル(openTaskChoiceModal)の返事を待つ間、中身が空のままこちら
    // が一瞬見えてしまうため。
    if (targetEl === tasklistPlanDetailContent) tasklistPlanDetailModal.hidden = false;
    targetEl.hidden = false;
    targetEl.innerHTML = "";

    // 名前欄: 別途「編集」ボタンを押さなくても、ここへ直接入力して
    // (フォーカスを外すと)そのまま予定名を変更できる。
    const nameRow = document.createElement("div");
    nameRow.className = "cal-plan-name-row";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "cal-plan-name-input";
    nameInput.maxLength = 40;
    nameInput.setAttribute("aria-label", "予定名");
    nameInput.setAttribute("enterkeyhint", "done");
    nameInput.value = plan.label;
    nameInput.addEventListener("keydown", (e) => {
      // IME conversion Enter must not finish the Japanese text edit.
      if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      nameInput.blur();
    });
    nameInput.addEventListener("change", () => {
      if (!applyPlanRename(dateStr, plan, nameInput.value)) {
        nameInput.value = plan.label; // 空欄などは元の名前へ戻す
        return;
      }
      renderCalendar();
      showPlanDetail(dateStr, plan);
    });
    const timeLabel = document.createElement("span");
    timeLabel.className = "cal-plan-time-label";
    timeLabel.textContent = `${formatMinHM(plan.startMin)}〜${formatMinHM(plan.endMin)}`;
    nameRow.append(nameInput, timeLabel);

    const actions = document.createElement("div");
    actions.className = "cal-plan-actions";

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-modal-cancel cal-plan-delete";
    delBtn.textContent = "削除";
    delBtn.addEventListener("click", () => {
      captureUndoSnapshot();
      removePlan(dateStr, plan.id);
      selectedPlanId = null;
      const items = itemsArrayForDate(dateStr);
      const idx = items.findIndex((it) => it.planId === plan.id);
      if (idx >= 0) {
        if (items[idx].elapsedMs > 0 || items[idx].running) {
          // real recorded time exists: keep the item, just unlink it
          items[idx].planId = null;
          Object.assign(items[idx], taskWorkflowLink(plan));
        } else {
          items.splice(idx, 1);
        }
        persistItemsForDate(dateStr);
        refreshTimerIfShowing(dateStr);
      }
      if (planDetailCloseOverride) {
        planDetailCloseOverride();
      } else {
        calendarDetail.hidden = true;
        calendarDetail.innerHTML = "";
      }
      renderCalendar();
    });

    // タスクは原則マンスリーに表示しないので、このブロックに紐づく項目
    // (時間が決まっているタスク)だけ、マンスリー表示のオン/オフをここから
    // 切り替えられるようにする。項目自体が見つからない(データ不整合)場合
    // は表示しない。
    const item = itemsArrayForDate(dateStr).find((it) => it.planId === plan.id);
    let monthlyBtn = null;
    let completeBtn = null;
    if (item) {
      monthlyBtn = document.createElement("button");
      monthlyBtn.type = "button";
      monthlyBtn.className = "btn btn-modal-cancel cal-plan-monthly-toggle";
      monthlyBtn.textContent = item.showOnMonthly ? "マンスリーでは非表示" : "マンスリーに表示";
      monthlyBtn.addEventListener("click", () => {
        // toggleShowOnMonthly -> refreshTimerIfShowing は render() 経由で
        // renderCalendar() まで届き、selectedDayDetail が無い間はこの
        // パネル自体を空にしてしまう(renderCalendarDetail参照)ので、
        // トグル後にパネルを丸ごと作り直して復元する。
        toggleShowOnMonthly(dateStr, item);
        showPlanDetail(dateStr, plan);
      });

      completeBtn = document.createElement("button");
      completeBtn.type = "button";
      completeBtn.className = "btn btn-modal-cancel cal-plan-complete";
      completeBtn.textContent = item.completed ? "完了を取り消す" : "完了";
      completeBtn.addEventListener("click", () => {
        // 完了にしてもplan自体はグリッドに残るので、monthlyBtnと同じく
        // パネルを作り直して
        // ボタンのラベル切り替えを反映する。
        if (toggleItemCompleted(dateStr, item) === false) return;
        // A successor takes the exact slot; the predecessor survives in history.
        const successor = item.flowAdvance?.originalPlan && plansForDate(dateStr).find(p => p.flow?.id === item.flowAdvance.id);
        if (successor) {
          if (targetEl === calendarDetail) {
            beginPlanViewport(dateStr, successor);
            selectedPlanId = successor.id;
          }
          renderCalendar();
          showPlanDetail(dateStr, successor);
        } else if (plansForDate(dateStr).includes(plan)) {
          showPlanDetail(dateStr, plan);
        } else if (planDetailCloseOverride) planDetailCloseOverride();
      });
    }

    const recoveryStatus = historicalPlanRecoveryStatus(dateStr, plan, item);
    let recoveryBtn = null;
    if (recoveryStatus !== "unavailable") {
      recoveryBtn = document.createElement("button");
      recoveryBtn.type = "button";
      recoveryBtn.className = "btn btn-modal-cancel cal-plan-carryover-recover";
      recoveryBtn.disabled = recoveryStatus !== "ready";
      recoveryBtn.textContent = recoveryStatus === "ready" ? "今日の繰越へ追加" :
        recoveryStatus === "handled" ? "繰越へ追加済み" : "同じタスクが登録済み";
      recoveryBtn.addEventListener("click", async () => {
        const warning = historicalPlanPossibleDuplicate(dateStr, plan) ? " 同名のタスク・記録があります。" : "";
        const confirmed = await openConfirmModal(
          `${formatDateLabel(dateStr)}「${plan.label}」を今日の繰越へ追加しますか？ 元の予定は残ります。${warning} すでに完了・移動済みの場合はキャンセルしてください。`
        );
        if (!confirmed) return;
        // Midnight, undo, or another edit can change the source while the
        // confirmation is open. Re-resolve and validate it before copying.
        if (rolloverIfNeeded()) {
          dayPicker.value = viewingDate;
          applyModeUI();
          buildRows();
          renderHistory();
          render();
        }
        const currentPlan = plansForDate(dateStr).find(p => p.id === plan.id);
        const currentItem = itemsArrayForDate(dateStr).find(it => it.planId === plan.id);
        if (!currentPlan || historicalPlanRecoveryStatus(dateStr, currentPlan, currentItem) !== "ready") {
          if (currentPlan) showPlanDetail(dateStr, currentPlan);
          return;
        }
        captureUndoSnapshot();
        if (!recoverHistoricalPlan(dateStr, currentPlan, currentItem)) return;
        sortItemsByPlan(state.day);
        saveState();
        refreshTimerIfShowing(state.day);
        renderCalendar();
        showPlanDetail(dateStr, currentPlan);
        vibrate(20);
      });
    }

    // ボタン類(マンスリーに表示/完了/削除)は左側にまとめて縦に並べる
    // (右側にメモ欄が広く表示されるため)。
    actions.append(...(recoveryBtn ? [recoveryBtn] : []), ...(monthlyBtn ? [monthlyBtn] : []), ...(completeBtn ? [completeBtn] : []), delBtn);
    if (item && !item.completed && (isTaskOriginPlan(plan) || plannerInkForPlan(plan) === "green" || plan.flow)) {
      // Keep the existing editor's three action rows: adding two full-width
      // buttons makes the time grid unnecessarily small on mobile.
      actions.classList.add("cal-plan-actions-flow");
      const workflowBtn = document.createElement("button");
      workflowBtn.type = "button";
      workflowBtn.className = "btn btn-modal-cancel cal-plan-workflow";
      const nextCount = workflowNextTasks(plan).length;
      workflowBtn.textContent = nextCount ? "次タスク " + nextCount : "次タスク";
      workflowBtn.setAttribute("aria-label", nextCount ? "次タスクを編集" : "次タスクを追加");
      workflowBtn.addEventListener("click", () => applyWorkflowChoice(plan, "workflow", savePlans, () => showPlanDetail(dateStr, plan)));
      const waitingBtn = document.createElement("button");
      waitingBtn.type = "button";
      waitingBtn.className = "btn btn-modal-cancel cal-plan-waiting";
      waitingBtn.textContent = plan.flow?.waiting ? "待機解除" : "待機";
      waitingBtn.setAttribute("aria-label", plan.flow?.waiting ? "待機を解除" : "待機中にする");
      waitingBtn.addEventListener("click", () => applyWorkflowChoice(plan, "waiting", savePlans, () => showPlanDetail(dateStr, plan)));
      actions.append(workflowBtn, waitingBtn);
    }

    // 移動時間バッファ(前後)の設定 — 1行に収まるよう、数字は自由入力
    // ではなく10分刻みのプルダウンにし、欄の横幅も詰めている。
    const bufferRow = document.createElement("div");
    bufferRow.className = "cal-plan-buffer-row";
    const bufferCaption = document.createElement("span");
    bufferCaption.className = "cal-plan-buffer-caption";
    bufferCaption.textContent = "バッファ";
    bufferRow.appendChild(bufferCaption);

    const BUFFER_MINUTE_STEP = 10;
    const BUFFER_MINUTE_MAX = 120;
    function buildBufferField(labelText, currentValue, onCommit) {
      const field = document.createElement("label");
      field.className = "cal-plan-buffer-field";
      const labelEl = document.createElement("span");
      labelEl.textContent = labelText;
      const select = document.createElement("select");
      select.className = "cal-plan-buffer-select";
      const cur = currentValue || 0;
      const options = [];
      for (let m = 0; m <= BUFFER_MINUTE_MAX; m += BUFFER_MINUTE_STEP) options.push(m);
      if (!options.includes(cur)) options.push(cur); // 既存の10分刻みでない値も消さずに残す
      options.sort((a, b) => a - b);
      options.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = String(m);
        opt.textContent = String(m);
        opt.selected = m === cur;
        select.appendChild(opt);
      });
      select.addEventListener("change", () => onCommit(parseInt(select.value, 10) || 0));
      field.append(labelEl, select);
      return field;
    }

    bufferRow.appendChild(
      buildBufferField("前", plan.beforeBufferMin, (val) => {
        captureUndoSnapshot();
        // 開始時刻より前(=0時より前)にはみ出さないよう抑える
        const clamped = Math.min(val, plan.startMin);
        if (clamped > 0) plan.beforeBufferMin = clamped;
        else delete plan.beforeBufferMin;
        savePlans();
        renderCalendar();
        showPlanDetail(dateStr, plan);
      })
    );
    bufferRow.appendChild(
      buildBufferField("後", plan.afterBufferMin, (val) => {
        captureUndoSnapshot();
        // 終了時刻より後(=24時より後)にはみ出さないよう抑える
        const clamped = Math.min(val, 1440 - plan.endMin);
        if (clamped > 0) plan.afterBufferMin = clamped;
        else delete plan.afterBufferMin;
        savePlans();
        renderCalendar();
        showPlanDetail(dateStr, plan);
      })
    );

    let bufferClearBtn = null;
    if (plan.beforeBufferMin || plan.afterBufferMin) {
      bufferClearBtn = document.createElement("button");
      bufferClearBtn.type = "button";
      bufferClearBtn.className = "btn btn-modal-cancel cal-plan-buffer-clear";
      bufferClearBtn.textContent = "バッファをクリア";
      bufferClearBtn.addEventListener("click", () => {
        captureUndoSnapshot();
        delete plan.beforeBufferMin;
        delete plan.afterBufferMin;
        savePlans();
        renderCalendar();
        showPlanDetail(dateStr, plan);
      });
    }

    // ブロック表示: カレンダーグリッド上の小さなブロックに、予定名+開始
    // 時刻の次の行から、メモか子タスクの一覧を追加表示するかどうかの
    // 選択(既定はOFF)。予定ごとに個別に選べる。
    const blockDisplayRow = document.createElement("div");
    blockDisplayRow.className = "cal-plan-buffer-row cal-plan-blockdisplay-row";
    const blockDisplayCaption = document.createElement("span");
    blockDisplayCaption.className = "cal-plan-buffer-caption";
    blockDisplayCaption.textContent = "ブロック表示";
    blockDisplayRow.appendChild(blockDisplayCaption);
    function buildBlockDisplayBtn(value, label) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-modal-cancel cal-plan-blockdisplay-btn";
      btn.textContent = label;
      btn.classList.toggle("active", (plan.blockDisplay || "off") === value);
      btn.addEventListener("click", () => {
        if ((plan.blockDisplay || "off") === value) return;
        captureUndoSnapshot();
        if (value === "off") delete plan.blockDisplay;
        else plan.blockDisplay = value;
        savePlans();
        renderCalendar();
        showPlanDetail(dateStr, plan);
      });
      return btn;
    }
    blockDisplayRow.append(
      buildBlockDisplayBtn("off", "OFF"),
      buildBlockDisplayBtn("memo", "メモ"),
      buildBlockDisplayBtn("children", "子タスク")
    );

    // パネル(calendarDetail)自体の高さをドラッグで調整できるつまみ。
    // sticky化したヘッダーの中に置くので、ツリーをスクロールしていても
    // 常に掴める位置に残る。
    const resizeHandle = document.createElement("div");
    resizeHandle.className = "cal-plan-detail-resize-handle";
    resizeHandle.addEventListener("pointerdown", startCalendarDetailResize);

    // 右側の内容欄: ブロック表示(OFF/メモ/子タスク)の選択に応じて、
    // 同じ場所にメモ欄か子タスク編集欄を出す。OFFのときだけ、空いて
    // いた右側に時刻の直接入力と所要時間の選択欄を出す。バーを
    // 引き上げて高さを広げなくても、子タスクを押せばその場で子タスクの
    // 追加欄が見えるようにするのが狙い。
    const blockDisplay = plan.blockDisplay || "off";
    let contentBox = null;
    if (blockDisplay === "memo") {
      // メモ欄: モーダルを介さず常時表示し、フォーカスを外すとそのまま
      // 保存する。バッファ+操作ボタンの右側から、パネルの下端まで広く
      // 使えるようにする(cal-plan-detail-body参照)。
      const memoTextarea = document.createElement("textarea");
      memoTextarea.className = "cal-plan-memo-textarea";
      memoTextarea.placeholder = "メモ";
      memoTextarea.value = plan.memo || "";
      memoTextarea.addEventListener("change", () => {
        captureUndoSnapshot();
        const trimmed = memoTextarea.value.trim();
        if (trimmed) plan.memo = trimmed;
        else delete plan.memo;
        savePlans();
        renderCalendar();
        showPlanDetail(dateStr, plan);
      });
      contentBox = memoTextarea;
    } else if (blockDisplay === "children") {
      contentBox = buildPlanChildrenSection(dateStr, plan);
    } else {
      contentBox = buildPlanTimeEditor(dateStr, plan);
    }

    // 左側: 縦一列にまとめる。まず大元の予定そのものに関わる項目
    // (バッファ設定→マンスリーに表示/完了/削除)、その下にブロック表示
    // (OFF/メモ/子タスク、こちらは表示切替の設定)という並びにする。
    const leftCol = document.createElement("div");
    leftCol.className = "cal-plan-detail-left-col";
    const inkRow = document.createElement("label");
    inkRow.className = "cal-plan-buffer-row planner-ink-row";
    const inkCaption = document.createElement("span");
    inkCaption.textContent = "インク色";
    const inkSelect = document.createElement("select");
    inkSelect.setAttribute("aria-label", "予定のインク色");
    const autoInk = isTaskOriginPlan(plan) ? "green" : "pencil";
    for (const [value, label] of [["auto", "自動（" + PLANNER_INKS[autoInk] + "）"], ...Object.entries(PLANNER_INKS)]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      inkSelect.appendChild(option);
    }
    inkSelect.value = Object.hasOwn(PLANNER_INKS, plan.plannerInk) ? plan.plannerInk : "auto";
    inkSelect.addEventListener("change", () => {
      captureUndoSnapshot();
      if (inkSelect.value === "auto") delete plan.plannerInk;
      else plan.plannerInk = inkSelect.value;
      const completedItem = itemsArrayForDate(dateStr).find(it => it.planId === plan.id && it.completed);
      if (completedItem && !completionArchived(completedItem)) {
        if (plannerInkForPlan(plan) === "green") recordTasklistCompletion(completedItem);
        else forgetTasklistCompletion(completedItem);
        saveState();
        persistItemsForDate(dateStr);
        refreshTimerIfShowing(dateStr);
      }
      savePlans();
      renderCalendar();
      showPlanDetail(dateStr, plan);
    });
    inkRow.append(inkCaption, inkSelect);
    leftCol.append(bufferRow, ...(bufferClearBtn ? [bufferClearBtn] : []), actions, blockDisplayRow, inkRow);

    const body = document.createElement("div");
    body.className = "cal-plan-detail-body";
    body.append(leftCol);
    if (contentBox) body.append(contentBox);

    // 情報行+操作ボタンを、子タスクツリーの真上に貼り付けたまま常時表示
    // する — ツリーが縦に伸びてcalendarDetail自体がスクロールしても、
    // 名前欄/マンスリー表示/完了などへその都度スクロールし直さずに済む。
    const header = document.createElement("div");
    header.className = "cal-plan-detail-header";
    header.append(resizeHandle, nameRow, body);
    targetEl.append(header);
    if (followPlan) {
      keepSelectedPlanInView();
      schedulePlanViewport();
    }
    return nameInput;
  }

  // A pointerup opens or resizes the editor before some browsers dispatch
  // their compatibility click. Its new controls may be under the same finger;
  // never let that single gesture also delete, complete, or edit a plan.
  let ignorePlanCompatibilityClickUntil = 0;
  function suppressPlanCompatibilityClick() {
    ignorePlanCompatibilityClickUntil = performance.now() + 1000;
  }
  document.addEventListener("pointerdown", () => { ignorePlanCompatibilityClickUntil = 0; }, true);
  document.addEventListener("click", e => {
    if (e.detail !== 0 && performance.now() < ignorePlanCompatibilityClickUntil) {
      e.preventDefault();
      e.stopImmediatePropagation();
      ignorePlanCompatibilityClickUntil = 0;
    }
  }, true);

  // calendarDetailの上端のつまみをドラッグして、パネルの高さ(CSSの
  // max-height:28%の代わりに使うインラインmax-height)を調整する。上へ
  // ドラッグするほど広がる(つまみがパネルの上端にあり、下端は画面下に
  // 固定されているため)。一度調整した高さはページを離れるまで維持する
  // (毎回デフォルトへ戻さない)。
  function startCalendarDetailResize(e) {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const detailEl = calendarDetail;
    const container = detailEl.closest(".calendar");
    if (!container) return;
    const startY = e.clientY;
    const startHeight = detailEl.getBoundingClientRect().height;

    function onMove(ev) {
      const dy = startY - ev.clientY;
      const containerHeight = container.getBoundingClientRect().height;
      // グリッドや上部のボックスが完全に潰れてしまわないよう、パネルの
      // 高さには常に余白を残す上限を設ける。
      const maxHeight = Math.max(120, containerHeight - 160);
      const newHeight = Math.min(maxHeight, Math.max(80, startHeight + dy));
      detailEl.style.maxHeight = `${newHeight}px`;
      keepSelectedPlanInView();
      schedulePlanViewport();
    }
    function onUp() {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      suppressPlanCompatibilityClick();
      keepSelectedPlanInView();
      schedulePlanViewport();
    }
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
  }

  // タップ(=ドラッグせずに指を離した)は、他のタスク種別(最優先/今日中/
  // いつか)と同じく編集/完了/削除の選択肢を出す(showPlanDetail)。以前は
  // ここで直接名前編集を開いていたが、それだと選択肢パネル(特に完了)へ
  // 辿り着く前に毎回リネームダイアログを閉じる一手間が挟まり、完了が
  // 実質見つけにくくなっていた — 名前を変えたい時はパネルの「編集」から。
  // 時間帯の移動は長押しの後にドラッグして行う(startPlanDrag/onPlanDragMove
  // 側の処理)ので、こちらはタップの場合にしか呼ばれない。
  function onPlanBlockClick(e, dateStr, plan) {
    if (e) {
      if (e.type === "pointerup") suppressPlanCompatibilityClick();
      e.stopPropagation();
      vibrate(10);
    }
    // pointerdown側でpreventDefault()しているため、ここは本物のclick
    // イベント経由ではない(=document側のclickリスナーには届かない)。
    // 今週中/いつかの展開を畳む処理はここで直接呼ぶ必要がある。
    beginPlanViewport(dateStr, plan);
    collapseAllDrilldowns();
    selectedDayDetail = null;
    selectedPlanId = plan.id;
    renderCalendar();
    showPlanDetail(dateStr, plan);
  }

  // --- plan creation (long-press on empty grid space) ---

  const PLAN_DEFAULT_MIN = 30;
  const PLAN_MIN_DURATION = 5; // minimum length when resizing a selected plan
  const PLAN_LONGPRESS_MS = 500;
  const PLAN_MOVE_TOLERANCE = 8;
  // 今週中の子タスクを抱えたチップの、実質タップ判定用の緩めの許容値
  // (PLAN_MOVE_TOLERANCEの3倍) — 詳細はonTrayItemDragEndのコメント参照。
  const TAP_LIKE_RELEASE_TOLERANCE = 24;
  // 今週中のタスクを持ち上げて(scheduleフェーズへ入って)から、どこにも
  // 落とさず指を離した場合の許容値。実機の相当ぞんざいなタップは60px
  // 程度まで一時的にぶれることがある(thisweek-big-jitter-switch-test.js
  // 参照)ため、TAP_LIKE_RELEASE_TOLERANCEより大きく取る。一方、実際に
  // いつか欄やスケジュールへ届くほど大きく動かしてから今週中欄へ戻した
  // 場合(=意図的な持ち上げの取りやめ)は、これより明確に大きい移動量に
  // なるため、タップ扱いにしない。
  const THISWEEK_SCHEDULE_ABANDON_TOLERANCE = 100;
  // 移動時間バッファ(前後30分など)を示す細い「幹」の幅
  const PLAN_BUFFER_SPINE_W = 7;
  // 幹の中に入れる横縞の間隔(分)
  const PLAN_BUFFER_STRIPE_MIN = 10;

  // shared with the swipe-navigation block further down: how much a drag
  // must favor the horizontal axis before it's read as a swipe rather than a
  // vertical scroll, and how far (in px) it must travel to actually fire.
  const SWIPE_NAV_AXIS_RATIO = 1.5;
  const SWIPE_NAV_MIN_DX = 60;

  // .calendar-day-col uses touch-action: none (see style.css) so this handler
  // gets full control of the gesture instead of the browser racing it against
  // native scroll — on touch, letting the browser's own pan-detection compete
  // tends to cancel the long-press on the tiniest finger tremor. Because native
  // scrolling is disabled there, a drag that turns out not to be a long-press
  // is scrolled manually (calendarWeekBody.scrollTop) to keep the same feel.
  let activeDayPress = null; // { cleanup } for the in-progress gesture, if any

  function clearLongPress() {
    if (activeDayPress) {
      activeDayPress.cleanup();
      activeDayPress = null;
    }
  }

  function onDayColPointerDown(e, dayCol, dateStr) {
    if (e.target !== dayCol) return; // an existing block handles its own gesture
    if (e.button !== undefined && e.button !== 0) return;
    clearLongPress();

    if (calendarMomentumCancel) {
      calendarMomentumCancel();
      calendarMomentumCancel = null;
    }
    // captured once so a momentum scroll kicked off on pointerup keeps
    // targeting the right page's grid even if the user switches tabs while
    // it's still coasting (calendarWeekBody itself is a swapped pointer)
    const scrollBody = calendarWeekBody;
    const startX = e.clientX;
    const startY = e.clientY;
    const startScrollTop = scrollBody.scrollTop;
    let scrolling = false;
    // decided once, on the first movement past PLAN_MOVE_TOLERANCE: 'v' keeps
    // the pre-existing manual vertical-scroll behavior, 'h' means the finger
    // is clearly swiping sideways instead — see SWIPE_NAV_AXIS_RATIO below,
    // biased toward 'v' so ordinary scrolling is never misread as a swipe.
    let gestureAxis = null;
    let lastDx = 0;
    let timer = null;
    // velocity tracking for the momentum scroll kicked off on release
    let lastMoveTime = null;
    let lastScrollTopSample = startScrollTop;
    let velocity = 0;

    function cleanup() {
      if (timer) clearTimeout(timer);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
    }
    function onMove(ev) {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!scrolling && Math.hypot(dx, dy) > PLAN_MOVE_TOLERANCE) {
        scrolling = true;
        gestureAxis = Math.abs(dx) > Math.abs(dy) * SWIPE_NAV_AXIS_RATIO ? "h" : "v";
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      }
      if (gestureAxis === "v") {
        scrollBody.scrollTop = startScrollTop - dy;
        const now = performance.now();
        if (lastMoveTime !== null) {
          const dt = now - lastMoveTime;
          if (dt > 0) velocity = (scrollBody.scrollTop - lastScrollTopSample) / dt;
        }
        lastMoveTime = now;
        lastScrollTopSample = scrollBody.scrollTop;
      } else if (gestureAxis === "h") lastDx = dx;
    }
    function onUp(ev) {
      cleanup();
      activeDayPress = null;
      if (gestureAxis === "h" && Math.abs(lastDx) > SWIPE_NAV_MIN_DX) {
        selectedPlanId = null;
        shiftCalendarWeek(lastDx < 0 ? 1 : -1);
        return;
      }
      if (gestureAxis === "v") {
        calendarMomentumCancel = startMomentumScroll(
          () => scrollBody.scrollTop,
          (v) => {
            scrollBody.scrollTop = v;
          },
          velocity
        );
      }
      // A blank-cell tap may never produce a usable click on touch
      // browsers. Dismiss only a short, stationary release, not a swipe,
      // a scroll, long-press scheduling or pointer cancellation.
      if (ev.type === "pointerup" && !scrolling &&
          Math.hypot(ev.clientX - startX, ev.clientY - startY) <= PLAN_MOVE_TOLERANCE) {
        collapseAllDrilldowns();
      }
      if (selectedPlanId) {
        // A deliberate grid scroll should not be undone when it dismisses
        // the editor. A stationary tap restores the pre-edit position.
        if (scrolling && planViewportSession) planViewportSession.restore = false;
        selectedPlanId = null;
        renderCalendar();
      }
    }

    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
    activeDayPress = { cleanup };

    timer = setTimeout(() => {
      timer = null;
      cleanup();
      activeDayPress = null;
      startPlanRangeDraw(dayCol, dateStr, startX, startY);
    }, PLAN_LONGPRESS_MS);
  }

  // --- New plans: place a fixed 30-minute frame first, then resize either
  // edge after release. This lets a user correct the initial touch position
  // without accidentally changing the duration. ---

  let planDrawCtx = null;

  function planMinuteAtPointer(dayCol, clientY) {
    return Math.round(pxToDayMin(clientY - dayCol.getBoundingClientRect().top) / 5) * 5;
  }

  function planStartAtPointer(dayCol, clientY, duration = PLAN_DEFAULT_MIN) {
    // Keep the original duration even if a long plan is larger than the
    // displayed time window, and never move its real end past midnight.
    const earliest = Math.max(0, Math.min(calendarHourRange.startMin, 1440 - duration));
    const latest = Math.max(earliest, Math.min(calendarHourRange.endMin - duration, 1440 - duration));
    return Math.max(earliest, Math.min(latest, planMinuteAtPointer(dayCol, clientY)));
  }

  // Weekly placement follows the actual column under the finger. Clamp at
  // the two outer days, never trigger navigation to another week mid-drag.
  function planDrawColumnAtX(columns, clientX) {
    for (const col of columns) {
      if (clientX < col.getBoundingClientRect().right) return col;
    }
    return columns[columns.length - 1];
  }

  // A separate, full-size readout stays above the finger even when the
  // 30-minute block is entirely hidden by it. It lives outside the
  // transformed page track, so neither the grid nor its scroller clips it.
  function showPlanDrawReadout(ctx, clientX, clientY) {
    const readout = document.getElementById("planDrawReadout");
    const date = document.getElementById("planDrawReadoutDate");
    const time = document.getElementById("planDrawReadoutTime");
    const dateText = formatDateLabel(ctx.dateStr);
    const timeText = ctx.edge === "end" ? `終了 ${formatMinHM(ctx.endMin)}`
      : ctx.edge === "start" ? `開始 ${formatMinHM(ctx.startMin)}`
      : `${formatMinHM(ctx.startMin)}〜${formatMinHM(ctx.endMin)}`;
    if (date.textContent !== dateText) date.textContent = dateText;
    if (time.textContent !== timeText) time.textContent = timeText;
    readout.hidden = false;
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    const width = viewport?.width || window.innerWidth;
    const height = viewport?.height || window.innerHeight;
    const margin = 8;
    const fingerGap = 48;
    const rect = readout.getBoundingClientRect();
    readout.style.left = `${Math.max(left + margin, Math.min(left + width - rect.width - margin, clientX - rect.width / 2))}px`;
    const above = clientY - fingerGap - rect.height;
    const below = clientY + fingerGap;
    // Near the upper edge there isn't enough room above the finger; flip
    // underneath rather than clipping the date or time off the screen.
    const preferredTop = above >= top + margin ? above : below;
    readout.style.top = `${Math.max(top + margin, Math.min(top + height - rect.height - margin, preferredTop))}px`;
  }

  function clearPlanDrawReadout() {
    document.getElementById("planDrawReadout").hidden = true;
  }

  // Creation and moving an existing plan use exactly the same destination
  // tint and viewport-clamped date/time readout in both calendar views.
  function showPlanPlacementFeedback(dayCol, dateStr, startMin, endMin, clientX, clientY) {
    for (const col of dayCol.parentElement.querySelectorAll(".calendar-day-col")) {
      col.classList.toggle("plan-draw-target", col === dayCol);
    }
    showPlanDrawReadout({ dateStr, startMin, endMin }, clientX, clientY);
  }

  function clearPlanPlacementFeedback(grid) {
    grid?.querySelectorAll(".plan-draw-target").forEach(col => col.classList.remove("plan-draw-target"));
    clearPlanDrawReadout();
  }

  function startPlanRangeDraw(dayCol, dateStr, startClientX, startClientY) {
    vibrate(20);
    const startMin = planStartAtPointer(dayCol, startClientY);
    planDrawCtx = {
      dayCol,
      dateStr,
      // Weekly can move freely across all visible columns once armed.
      // Daily uses the same readout but cannot change the displayed date.
      columns: CAL_DAYS > 1 ? Array.from(dayCol.parentElement.querySelectorAll(".calendar-day-col")) : null,
      startClientX,
      startClientY,
      startMin,
      endMin: startMin + PLAN_DEFAULT_MIN,
      moved: false,
      lastVibrateMin: startMin,
    };
    showDragPreview(dayCol, `${formatMinHM(startMin)}〜${formatMinHM(planDrawCtx.endMin)}`, startMin, PLAN_DEFAULT_MIN);
    showPlanPlacementFeedback(dayCol, dateStr, startMin, planDrawCtx.endMin, startClientX, startClientY);

    document.addEventListener("pointermove", onPlanRangeDrawMove);
    document.addEventListener("pointerup", onPlanRangeDrawEnd);
    document.addEventListener("pointercancel", onPlanRangeDrawEnd);
  }

  function onPlanRangeDrawMove(e) {
    if (!planDrawCtx) return;
    e.preventDefault();
    const ctx = planDrawCtx;
    // A background refresh can rebuild the grid during an active gesture.
    // Never save a frame whose originating view is no longer connected.
    if (ctx.dayCol.isConnected === false) {
      onPlanRangeDrawEnd({ type: "pointercancel" });
      return;
    }
    // A 5-minute step is roughly 3 px in the compact timeline. In weekly
    // view, a purely horizontal movement must also activate placement.
    const dy = e.clientY - ctx.startClientY;
    const dx = e.clientX - ctx.startClientX;
    if (!ctx.moved && (ctx.columns ? Math.hypot(dx, dy) : Math.abs(dy)) < 3) return;
    ctx.moved = true;
    let dayChanged = false;
    if (ctx.columns) {
      const col = planDrawColumnAtX(ctx.columns, e.clientX);
      dayChanged = col !== ctx.dayCol;
      ctx.dayCol = col;
      ctx.dateStr = col.dataset.date;
    }
    const startMin = planStartAtPointer(ctx.dayCol, e.clientY);
    ctx.startMin = startMin;
    ctx.endMin = startMin + PLAN_DEFAULT_MIN;
    if (dayChanged || startMin !== ctx.lastVibrateMin) {
      vibrate(dayChanged ? 16 : 8);
      ctx.lastVibrateMin = startMin;
    }
    showDragPreview(ctx.dayCol, `${formatMinHM(startMin)}〜${formatMinHM(ctx.endMin)}`, startMin, PLAN_DEFAULT_MIN);
    showPlanPlacementFeedback(ctx.dayCol, ctx.dateStr, startMin, ctx.endMin, e.clientX, e.clientY);
  }

  function onPlanRangeDrawEnd(e) {
    if (!planDrawCtx) return;
    const { dateStr, startMin, endMin, dayCol } = planDrawCtx;
    document.removeEventListener("pointermove", onPlanRangeDrawMove);
    document.removeEventListener("pointerup", onPlanRangeDrawEnd);
    document.removeEventListener("pointercancel", onPlanRangeDrawEnd);
    clearDragPreview();
    clearPlanPlacementFeedback(dayCol.parentElement);
    dayCol.classList.remove("plan-draw-target");
    planDrawCtx = null;
    // A cancelled system gesture must not register an unintended plan.
    if (e.type === "pointercancel" || dayCol.isConnected === false) return;
    vibrate(20);
    finalizePlanRangeDraw(dateStr, startMin, endMin);
  }

  function finalizePlanRangeDraw(dateStr, startMin, endMin) {
    // Keep the provisional name so the user can reserve a slot without
    // typing. Select it immediately for quick, optional inline renaming.
    captureUndoSnapshot();
    const label = "予定";
    const id = `plan_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const plan = { id, label, startMin, endMin };
    addPlan(dateStr, plan);
    dismissCalendarHint();

    const item = freshItem(label);
    item.planId = id;
    ensureItemsArrayForDate(dateStr).push(item);
    sortItemsByPlan(dateStr);
    persistItemsForDate(dateStr);
    refreshTimerIfShowing(dateStr);

    selectedDayDetail = null;
    selectedPlanId = id;
    renderCalendar();
    openQuickPlanName(dateStr, plan);
  }

  // The composer is independent of the calendar's transformed page track and
  // its detail panel. On iOS the layout viewport can stay full size while
  // the keyboard obscures its bottom; only visualViewport describes the area
  // actually visible to the user.
  const quickPlanName = document.getElementById("quickPlanName");
  const quickPlanNameInput = document.getElementById("quickPlanNameInput");
  const quickPlanNameDone = document.getElementById("quickPlanNameDone");
  const quickPlanNameDismiss = document.getElementById("quickPlanNameDismiss");
  const quickPlanNameTime = document.getElementById("quickPlanNameTime");
  let quickPlanNameSession = null;
  let quickPlanNameComposing = false;
  let quickPlanNameFrame = 0;

  function positionQuickPlanName(initial = false) {
    if (!quickPlanNameSession) return;
    const viewport = window.visualViewport;
    const width = viewport?.width || window.innerWidth;
    const height = viewport?.height || window.innerHeight;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    const margin = Math.min(10, width * 0.03);
    const boxWidth = Math.max(0, Math.min(540, width - margin * 2));
    quickPlanName.style.width = `${boxWidth}px`;
    quickPlanName.style.left = `${left + (width - boxWidth) / 2}px`;
    const boxHeight = quickPlanName.getBoundingClientRect().height;
    const bottom = Math.max(top, top + height - boxHeight - 10);
    // Focus in an initially safe part of a touch screen, rather than below
    // where the keyboard will appear. Once the visible viewport resizes,
    // move the compact field to its actual lower edge.
    const safeTop = initial && window.matchMedia("(pointer: coarse)").matches
      ? Math.min(bottom, top + height * 0.30) : bottom;
    quickPlanName.style.top = `${safeTop}px`;
  }

  function scheduleQuickPlanNamePosition() {
    if (!quickPlanNameSession || quickPlanNameFrame) return;
    quickPlanNameFrame = requestAnimationFrame(() => {
      quickPlanNameFrame = 0;
      positionQuickPlanName();
    });
  }
  window.visualViewport?.addEventListener("resize", scheduleQuickPlanNamePosition);
  window.visualViewport?.addEventListener("scroll", scheduleQuickPlanNamePosition);
  window.addEventListener("resize", scheduleQuickPlanNamePosition);

  function finishQuickPlanName(save = true) {
    const session = quickPlanNameSession;
    if (!session) return;
    const title = quickPlanNameInput.value;
    quickPlanNameSession = null;
    quickPlanNameComposing = false;
    if (quickPlanNameFrame) cancelAnimationFrame(quickPlanNameFrame);
    quickPlanNameFrame = 0;
    quickPlanNameInput.blur();
    quickPlanName.hidden = true;
    quickPlanNameDismiss.hidden = true;
    // Resolve the current plan by ID in case background sync refreshed it.
    // An empty name keeps the already saved, provisional slot.
    const plan = plansForDate(session.dateStr).find(p => p.id === session.planId);
    if (save && plan && applyPlanRename(session.dateStr, plan, title)) {
      renderCalendar();
    }
  }

  function openQuickPlanName(dateStr, plan) {
    finishQuickPlanName();
    quickPlanNameSession = { dateStr, planId: plan.id };
    quickPlanNameInput.value = "";
    const datePrefix = CAL_DAYS > 1 ? `${formatDateLabel(dateStr)}　` : "";
    quickPlanNameTime.textContent = `${datePrefix}${formatMinHM(plan.startMin)}〜${formatMinHM(plan.endMin)}`;
    quickPlanNameDismiss.hidden = false;
    quickPlanName.hidden = false;
    positionQuickPlanName(true);
    // Focus synchronously on the user's release; delaying to the next
    // animation frame can lose the user gesture needed by mobile Safari.
    quickPlanNameInput.focus({ preventScroll: true });
  }

  quickPlanNameInput.addEventListener("compositionstart", () => { quickPlanNameComposing = true; });
  quickPlanNameInput.addEventListener("compositionend", () => { quickPlanNameComposing = false; });
  quickPlanNameInput.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      e.preventDefault();
      finishQuickPlanName(false);
    } else if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229 && !quickPlanNameComposing) {
      e.preventDefault();
      finishQuickPlanName();
    }
  });
  quickPlanName.addEventListener("submit", e => {
    e.preventDefault();
    if (!quickPlanNameComposing) finishQuickPlanName();
  });
  // Don't blur before the explicit button receives its click; on iOS the
  // keyboard accessory's Done button may instead blur the field directly.
  quickPlanNameDone.addEventListener("pointerdown", e => e.preventDefault());
  quickPlanNameInput.addEventListener("blur", () => {
    const session = quickPlanNameSession;
    if (!session) return;
    setTimeout(() => {
      if (session === quickPlanNameSession && !quickPlanName.contains(document.activeElement)) {
        finishQuickPlanName();
      }
    }, 0);
  });
  // A tap outside confirms the typed name (or keeps the blank reservation).
  // The transparent surface also prevents accidentally registering a second
  // slot or navigating away while the keyboard is being dismissed.
  quickPlanNameDismiss.addEventListener("pointerdown", e => e.preventDefault());
  quickPlanNameDismiss.addEventListener("click", () => finishQuickPlanName());

  function rectContains(rect, x, y) {
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  // A scrolled side tray can have rows geometrically below its viewport.
  // Never accept a drop on a clipped row or a hidden category.
  function trayDropRect(el) {
    const rect = el.getBoundingClientRect();
    const stack = el.closest(".daily-task-stack");
    if (!stack) return rect;
    const bounds = stack.getBoundingClientRect();
    return {left: Math.max(rect.left, bounds.left), right: Math.min(rect.right, bounds.right),
      top: Math.max(rect.top, bounds.top), bottom: Math.min(rect.bottom, bounds.bottom)};
  }

  // ウィークリーは日付ごとの列(.cal-unscheduled-day)を、列を持たない
  // デイリーの「今日中」トレイ(calendarUnscheduledRow自身、
  // dataset.dateが表示中の唯一の日付)は空配列を返す — 呼び出し側は、
  // これが空なら calendarUnscheduledRow 自身を1つのゾーンとして扱う。
  function unscheduledZoneCols() {
    return Array.from(calendarUnscheduledRow.children).filter((c) => c.classList.contains("cal-unscheduled-day"));
  }

  // --- plan drag-to-move ---

  let planDragCtx = null;
  // 進行中の慣性スクロールをキャンセルする関数(無ければnull) — 同じ
  // スクロール対象に対して新しいドラッグが始まったら、まずこれを呼んで
  // 前の慣性を止めてから新しい操作を始める。
  let calendarMomentumCancel = null;
  let chipTrayMomentumCancel = null;

  function startPlanDrag(e, block, dateStr, plan) {
    if (e.button !== undefined && e.button !== 0) return;
    e.stopPropagation();
    if (planDragCtx) return;
    if (calendarMomentumCancel) {
      calendarMomentumCancel();
      calendarMomentumCancel = null;
    }
    planDragCtx = {
      block,
      dateStr,
      plan,
      duration: plan.endMin - plan.startMin,
      sourceCol: block.parentElement,
      grid: block.parentElement.parentElement,
      originalStyle: block.getAttribute("style"),
      startClientX: e.clientX,
      startClientY: e.clientY,
      startScrollTop: calendarWeekBody.scrollTop,
      // only a genuine long-press arms the block for moving — a quick move
      // before then is read as "scroll past this block", not "drag it",
      // since without this a scroll attempt that happens to start on a
      // block would immediately move it instead
      armed: false,
      scrolling: false,
      moved: false,
      hoverDate: dateStr,
      previewStartMin: plan.startMin,
      lastVibrateMin: plan.startMin,
      timer: null,
    };
    planDragCtx.timer = setTimeout(() => {
      if (!planDragCtx || planDragCtx.scrolling) return;
      planDragCtx.timer = null;
      planDragCtx.armed = true;
      const ctx = planDragCtx;
      if (!ctx.block.isConnected || ctx.grid !== calendarWeekGrid) {
        onPlanDragEnd({ type: "pointercancel" });
        return;
      }
      ctx.block.classList.add("armed", "plan-move-preview");
      ctx.block.style.left = "1px";
      ctx.block.style.width = "calc(100% - 2px)";
      showPlanPlacementFeedback(ctx.sourceCol, ctx.dateStr, ctx.plan.startMin, ctx.plan.endMin, ctx.startClientX, ctx.startClientY);
      vibrate(15);
    }, PLAN_LONGPRESS_MS);
    document.addEventListener("pointermove", onPlanDragMove);
    document.addEventListener("pointerup", onPlanDragEnd);
    document.addEventListener("pointercancel", onPlanDragEnd);
    e.preventDefault();
  }

  function onPlanDragMove(e) {
    if (!planDragCtx) return;
    if (!planDragCtx.block.isConnected || planDragCtx.grid !== calendarWeekGrid) {
      onPlanDragEnd({ type: "pointercancel" });
      return;
    }
    const dx = e.clientX - planDragCtx.startClientX;
    const dy = e.clientY - planDragCtx.startClientY;

    if (!planDragCtx.armed && !planDragCtx.scrolling) {
      if (Math.hypot(dx, dy) < PLAN_MOVE_TOLERANCE) return;
      planDragCtx.scrolling = true;
      if (planDragCtx.timer) {
        clearTimeout(planDragCtx.timer);
        planDragCtx.timer = null;
      }
    }

    if (planDragCtx.scrolling) {
      e.preventDefault();
      calendarWeekBody.scrollTop = planDragCtx.startScrollTop - dy;
      return;
    }

    e.preventDefault();
    if (!planDragCtx.moved) {
      if (Math.hypot(dx, dy) < 3) return;
      planDragCtx.moved = true;
      planDragCtx.block.classList.remove("armed");
      planDragCtx.block.classList.add("dragging");
      vibrate(15);
    }

    // dragging a plan into the いつか tray sends it back to the backlog instead of moving it
    const boxRect = trayDropRect(calendarUnplannedBox);
    const overBox =
      e.clientX >= boxRect.left &&
      e.clientX <= boxRect.right &&
      e.clientY >= boxRect.top &&
      e.clientY <= boxRect.bottom;
    calendarUnplannedBox.classList.toggle("drop-target", overBox);
    planDragCtx.overUnplannedBox = overBox;
    if (overBox) {
      planDragCtx.overDayUnscheduled = false;
      planDragCtx.overPriorityBox = false;
      planDragCtx.overThisWeekBox = false;
      clearPlanPlacementFeedback(planDragCtx.grid);
      Array.from(calendarUnscheduledRow.children).forEach((c) => c.classList.remove("drop-target"));
      calendarUnscheduledRow.classList.remove("drop-target");
      calendarPriorityBox.classList.remove("drop-target");
      calendarThisWeekBox.classList.remove("drop-target");
      return;
    }

    // 今週中トレイへドロップした場合: いつか同様、子タスクを抱えた予定も
    // そのまま対象にする(最優先/今日中と違い、ここは階層を許容するため)。
    const overThisWeekBox = rectContains(trayDropRect(calendarThisWeekBox), e.clientX, e.clientY);
    calendarThisWeekBox.classList.toggle("drop-target", overThisWeekBox);
    planDragCtx.overThisWeekBox = overThisWeekBox;
    if (overThisWeekBox) {
      planDragCtx.overDayUnscheduled = false;
      planDragCtx.overPriorityBox = false;
      clearPlanPlacementFeedback(planDragCtx.grid);
      Array.from(calendarUnscheduledRow.children).forEach((c) => c.classList.remove("drop-target"));
      calendarUnscheduledRow.classList.remove("drop-target");
      calendarPriorityBox.classList.remove("drop-target");
      return;
    }

    // 繰越は自動処理のみ。予定からの手動ドロップ先にはしない。
    planDragCtx.overPriorityBox = false;

    // 「時間未定」への割り当て判定: 時間軸グリッドとは別の、常時表示の
    // 専用行(calendarUnscheduledRow)の、この予定と同じ日付の列だけを見る。
    // 列を持たないデイリーの「今日中」トレイでは、列の代わりにトレイ自身
    // (dataset.dateが表示中の唯一の日付)を対象にする。
    let overDayUnscheduled = false;
    const unschedCols = unscheduledZoneCols();
    if (unschedCols.length) {
      {
        for (const col of unschedCols) {
          if (col.dataset.date !== planDragCtx.dateStr) continue;
          if (rectContains(col.getBoundingClientRect(), e.clientX, e.clientY)) {
            overDayUnscheduled = true;
            break;
          }
        }
      }
      unschedCols.forEach((c) => c.classList.toggle("drop-target", overDayUnscheduled && c.dataset.date === planDragCtx.dateStr));
    } else {
      overDayUnscheduled =
        calendarUnscheduledRow.dataset.date === planDragCtx.dateStr &&
        rectContains(calendarUnscheduledRow.getBoundingClientRect(), e.clientX, e.clientY);
      calendarUnscheduledRow.classList.toggle("drop-target", overDayUnscheduled);
    }
    planDragCtx.overDayUnscheduled = overDayUnscheduled;
    if (overDayUnscheduled) {
      clearPlanPlacementFeedback(planDragCtx.grid);
      return;
    }

    const cols = Array.from(calendarWeekGrid.querySelectorAll(".calendar-day-col"));
    const bodyRect = calendarWeekBody.getBoundingClientRect();
    // Once lifted, the readout makes the actual pointer safe to use:
    // there is no sideways dead zone or relative grip offset anymore.
    const targetCol = rectContains(bodyRect, e.clientX, e.clientY)
      ? cols.find(col => rectContains(col.getBoundingClientRect(), e.clientX, e.clientY))
      : null;
    if (!targetCol) {
      clearPlanPlacementFeedback(planDragCtx.grid);
      planDragCtx.hoverDate = null;
      return;
    }

    // Use the same absolute, five-minute-snapped time as creating a plan.
    const startMin = planStartAtPointer(targetCol, e.clientY, planDragCtx.duration);

    planDragCtx.hoverDate = targetCol.dataset.date;
    planDragCtx.previewStartMin = startMin;
    if (startMin !== planDragCtx.lastVibrateMin) {
      vibrate(8);
      planDragCtx.lastVibrateMin = startMin;
    }

    if (planDragCtx.block.parentElement !== targetCol) targetCol.appendChild(planDragCtx.block);
    planDragCtx.block.style.top = `${dayMinToPx(startMin)}px`;
    planDragCtx.block.style.height = `${minToPx(planDragCtx.duration)}px`;
    planDragCtx.block.style.left = "1px";
    planDragCtx.block.style.width = "calc(100% - 2px)";
    // keep the block's own time label live during the move so the current
    // would-be start time is visible without waiting for the drop
    const timeEl = planDragCtx.block.querySelector(".cal-plan-time");
    if (timeEl) timeEl.textContent = formatMinHM(startMin);
    showPlanPlacementFeedback(targetCol, planDragCtx.hoverDate, startMin, startMin + planDragCtx.duration, e.clientX, e.clientY);
  }

  function onPlanDragEnd(e) {
    if (!planDragCtx) return;
    const ctx = planDragCtx;
    const { block, dateStr, plan, duration, moved, scrolling, timer, hoverDate, previewStartMin, overUnplannedBox, overDayUnscheduled, overPriorityBox, overThisWeekBox } = ctx;
    planDragCtx = null;
    if (timer) clearTimeout(timer);
    document.removeEventListener("pointermove", onPlanDragMove);
    document.removeEventListener("pointerup", onPlanDragEnd);
    document.removeEventListener("pointercancel", onPlanDragEnd);
    block.classList.remove("dragging", "armed", "plan-move-preview");
    calendarUnplannedBox.classList.remove("drop-target");
    calendarPriorityBox.classList.remove("drop-target");
    calendarThisWeekBox.classList.remove("drop-target");
    Array.from(ctx.grid.children).forEach((c) => c.classList.remove("drop-target"));
    Array.from(calendarUnscheduledRow.children).forEach((c) => c.classList.remove("drop-target"));
    calendarUnscheduledRow.classList.remove("drop-target");
    clearPlanPlacementFeedback(ctx.grid);

    const cancelled = e.type === "pointercancel" || !block.isConnected || ctx.grid !== calendarWeekGrid;
    if (cancelled || !moved) {
      // Arming expands the block to the full column. Revert that temporary
      // geometry whenever the gesture did not actually commit a move.
      if (block.isConnected && ctx.sourceCol.isConnected) {
        if (block.parentElement !== ctx.sourceCol) ctx.sourceCol.appendChild(block);
        if (ctx.originalStyle !== null) block.setAttribute("style", ctx.originalStyle);
        else block.removeAttribute("style");
        const timeEl = block.querySelector(".cal-plan-time");
        if (timeEl) timeEl.textContent = formatMinHM(plan.startMin);
        fitCalendarPlanContent(block);
      }
      if (cancelled || scrolling) return;
      onPlanBlockClick(e, dateStr, plan);
      return;
    }

    if (!hoverDate && !overPriorityBox && !overDayUnscheduled && !overUnplannedBox && !overThisWeekBox) {
      renderCalendar();
      return;
    }

    captureUndoSnapshot();

    if (overDayUnscheduled) {
      // send it back to this same day's own "time undetermined" list — the
      // item stays right where it is, just loses its scheduled time
      vibrate(20);
      removePlan(dateStr, plan.id);
      const items = itemsArrayForDate(dateStr);
      const idx = items.findIndex((it) => it.planId === plan.id);
      if (idx >= 0) {
        items[idx].planId = null;
        if (plan.children?.length) items[idx].children = plan.children;
        if (plan.memo) items[idx].memo = plan.memo;
        Object.assign(items[idx], taskWorkflowLink(plan));
        sortItemsByPlan(dateStr);
        persistItemsForDate(dateStr);
        refreshTimerIfShowing(dateStr);
      } else if (plan.children?.length || plan.flow) {
        const item = Object.assign(freshItem(plan.label), taskTimerLink(plan), {children: plan.children});
        if (plan.memo) item.memo = plan.memo;
        ensureItemsArrayForDate(dateStr).push(item);
        sortItemsByPlan(dateStr);
        persistItemsForDate(dateStr);
      }
      renderCalendar();
      return;
    }

    if (overUnplannedBox) {
      removePlan(dateStr, plan.id);
      const items = itemsArrayForDate(dateStr);
      const idx = items.findIndex((it) => it.planId === plan.id);
      if (idx >= 0) {
        const linked = items[idx];
        if (dateStr !== state.day && (linked.elapsedMs > 0 || linked.running)) {
          linked.planId = null;
          Object.assign(linked, taskWorkflowLink(plan));
          sortItemsByPlan(dateStr);
        } else {
          adoptLegacyTaskTimer(linked);
          const restoreParentId = somedayRestoreParentId(linked.somedayParentId);
          items.splice(idx, 1);
          restorePlanToSomeday(plan, restoreParentId, linked);
          saveSomeday();
        }
        persistItemsForDate(dateStr);
        refreshTimerIfShowing(dateStr);
      } else {
        // a plan with no linked item goes straight to いつか
        restorePlanToSomeday(plan, somedayRestoreParentId(plan.somedayParentId));
        saveSomeday();
      }
      vibrate(20);
      renderCalendar();
      return;
    }

    if (overThisWeekBox) {
      // いつかへ戻す時と同じ方針(子タスクがあればそのまま一緒に運ぶ)だが、
      // 行き先は今週中トレイ(その週の1タスクとして、子は1チップの中に
      // まとめて収まる)。
      removePlan(dateStr, plan.id);
      const items = itemsArrayForDate(dateStr);
      const idx = items.findIndex((it) => it.planId === plan.id);
      if (idx >= 0) {
        const linked = items[idx];
        if (dateStr !== state.day && (linked.elapsedMs > 0 || linked.running)) {
          linked.planId = null;
          Object.assign(linked, taskWorkflowLink(plan));
          sortItemsByPlan(dateStr);
        } else {
          adoptLegacyTaskTimer(linked);
          items.splice(idx, 1);
          restorePlanToThisWeek(currentWeekStartKey(), plan, linked);
        }
        persistItemsForDate(dateStr);
        refreshTimerIfShowing(dateStr);
      } else {
        // a plan with no linked item goes straight to 今週中
        restorePlanToThisWeek(currentWeekStartKey(), plan);
      }
      vibrate(20);
      renderCalendar();
      return;
    }

    if (!hoverDate) {
      renderCalendar();
      return;
    }

    vibrate(20);
    removePlan(dateStr, plan.id);
    const movedPlan = { ...plan, startMin: previewStartMin, endMin: previewStartMin + duration };
    // 移動した時点で「時間割からそのまま」ではなくなる — 時間割トグルの
    // オフで一括削除される対象から外れ、以後は普通の予定として残る。
    delete movedPlan.fromTimetable;
    addPlan(hoverDate, movedPlan);

    if (dateStr === hoverDate) {
      // same-date move: the linked item's time slot changed, keep the list ordered to match
      if (itemsArrayForDate(dateStr).some((it) => it.planId === movedPlan.id)) {
        sortItemsByPlan(dateStr);
        persistItemsForDate(dateStr);
        refreshTimerIfShowing(dateStr);
      }
    } else {
      // moved to a different date: migrate the linked item across the two date lists
      const sourceItems = itemsArrayForDate(dateStr);
      const idx = sourceItems.findIndex((it) => it.planId === movedPlan.id);
      const item = idx >= 0 ? sourceItems[idx] : freshItem(movedPlan.label);
      if (dateStr !== state.day && (item.elapsedMs > 0 || item.running)) {
        item.planId = null;
      } else {
        adoptLegacyTaskTimer(item);
        if (idx >= 0) sourceItems.splice(idx, 1);
        item.planId = movedPlan.id;
        ensureItemsArrayForDate(hoverDate).push(item);
        sortItemsByPlan(hoverDate);
        persistItemsForDate(hoverDate);
        refreshTimerIfShowing(hoverDate);
      }
      persistItemsForDate(dateStr);
      refreshTimerIfShowing(dateStr);
    }

    renderCalendar();
  }

  // --- 日付タイトルをスケジュールへドラッグ&ドロップ(コピー) ---
  // 予定/タスクの各ドラッグ(いつか・今週中・最優先・今日中)はどれも
  // スケジュールへ落とすと元の置き場から「移動」するが、日付タイトルは
  // 複数日にまたがる注釈ラベル(1つの予定というより期間そのものの見出し)
  // なので、落としても元のタイトル自体は変えず、その時間帯に新しい予定を
  // 1件「コピー」して作るだけにする。長押し(PLAN_LONGPRESS_MS)で持ち上げ
  // てからグリッドへドラッグする操作感は既存の予定ブロックの移動ドラッグ
  // と揃え、長押し前に動いた場合や、どこにも落とさなかった場合は何も
  // しない。長押しせずすぐ指を離した場合は、従来通りタップとして編集
  // モーダルを開く。
  let dayTitleDragCtx = null;

  function startDayTitleDrag(e, titleEl, entry) {
    if (e.button !== undefined && e.button !== 0) return;
    // Suppress compatibility mouse events: a touch opens the editor on
    // pointerup, so a synthesized mousedown must not dismiss its backdrop.
    e.preventDefault();
    e.stopPropagation();
    dayTitleDragCtx = {
      titleEl,
      entry,
      armed: false,
      moved: false,
      startClientX: e.clientX,
      startClientY: e.clientY,
      targetCol: null,
      clientY: e.clientY,
      lastVibrateMin: null,
      timer: null,
    };
    dayTitleDragCtx.timer = setTimeout(() => {
      if (!dayTitleDragCtx) return;
      dayTitleDragCtx.timer = null;
      dayTitleDragCtx.armed = true;
      dayTitleDragCtx.titleEl.classList.add("armed");
      vibrate(15);
    }, PLAN_LONGPRESS_MS);
    document.addEventListener("pointermove", onDayTitleDragMove);
    document.addEventListener("pointerup", onDayTitleDragEnd);
    document.addEventListener("pointercancel", onDayTitleDragEnd);
  }

  function onDayTitleDragMove(e) {
    if (!dayTitleDragCtx) return;
    const ctx = dayTitleDragCtx;
    const dx = e.clientX - ctx.startClientX;
    const dy = e.clientY - ctx.startClientY;

    if (!ctx.armed) {
      if (Math.hypot(dx, dy) < PLAN_MOVE_TOLERANCE) return;
      // 長押しが成立する前に動いた == ドラッグの意図ではない、予定ブロック
      // の移動ドラッグと同じくここで打ち切る(タップも発火させない)。
      if (ctx.timer) clearTimeout(ctx.timer);
      document.removeEventListener("pointermove", onDayTitleDragMove);
      document.removeEventListener("pointerup", onDayTitleDragEnd);
      document.removeEventListener("pointercancel", onDayTitleDragEnd);
      dayTitleDragCtx = null;
      return;
    }

    e.preventDefault();
    if (!ctx.moved) {
      if (Math.hypot(dx, dy) < PLAN_MOVE_TOLERANCE) return;
      ctx.moved = true;
      ctx.titleEl.classList.remove("armed");
      ctx.titleEl.classList.add("dragging");
      vibrate(15);
    }

    const bodyRect = calendarWeekBody.getBoundingClientRect();
    const cols = Array.from(calendarWeekGrid.children);
    let targetCol = null;
    if (e.clientY >= bodyRect.top && e.clientY <= bodyRect.bottom) {
      for (const col of cols) {
        const rect = col.getBoundingClientRect();
        if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
          targetCol = col;
          break;
        }
      }
    }
    cols.forEach((c) => c.classList.toggle("drop-target", c === targetCol));
    ctx.targetCol = targetCol;
    ctx.clientY = e.clientY;

    if (targetCol) {
      const colRect = targetCol.getBoundingClientRect();
      const relY = e.clientY - colRect.top;
      const rawMin = pxToDayMin(relY);
      let startMin = Math.round(rawMin / 15) * 15;
      startMin = Math.max(calendarHourRange.startMin, Math.min(calendarHourRange.endMin - PLAN_DEFAULT_MIN, startMin));
      if (startMin !== ctx.lastVibrateMin) {
        vibrate(8);
        ctx.lastVibrateMin = startMin;
      }
      showDragPreview(targetCol, ctx.entry.label, startMin, PLAN_DEFAULT_MIN);
    } else {
      clearDragPreview();
    }
  }

  function onDayTitleDragEnd() {
    if (!dayTitleDragCtx) return;
    const ctx = dayTitleDragCtx;
    document.removeEventListener("pointermove", onDayTitleDragMove);
    document.removeEventListener("pointerup", onDayTitleDragEnd);
    document.removeEventListener("pointercancel", onDayTitleDragEnd);
    if (ctx.timer) clearTimeout(ctx.timer);
    ctx.titleEl.classList.remove("armed", "dragging");
    Array.from(calendarWeekGrid.children).forEach((c) => c.classList.remove("drop-target"));
    clearDragPreview();
    dayTitleDragCtx = null;

    if (!ctx.moved) {
      // ドラッグしなかった(長押しだけ、または即座に離した)場合は、
      // 従来通りタップとして編集モーダルを開く。
      editDayTitleEntry(ctx.entry);
      return;
    }

    if (!ctx.targetCol) return;

    vibrate(20);
    const dateStr = ctx.targetCol.dataset.date;
    const colRect = ctx.targetCol.getBoundingClientRect();
    const relY = ctx.clientY - colRect.top;
    const rawMin = pxToDayMin(relY);
    let startMin = Math.round(rawMin / 15) * 15;
    startMin = Math.max(calendarHourRange.startMin, Math.min(calendarHourRange.endMin - PLAN_DEFAULT_MIN, startMin));
    const endMin = startMin + PLAN_DEFAULT_MIN;
    const id = `plan_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    captureUndoSnapshot();
    // コピーなので日付タイトル自体(dayTitles)には一切触れない。
    addPlan(dateStr, { id, label: ctx.entry.label, startMin, endMin });
    const item = freshItem(ctx.entry.label);
    item.planId = id;
    ensureItemsArrayForDate(dateStr).push(item);
    sortItemsByPlan(dateStr);
    persistItemsForDate(dateStr);
    refreshTimerIfShowing(dateStr);
    renderCalendar();
  }

  // --- plan resize (independent start and end handles) ---

  let planResizeCtx = null;

  function startPlanResize(e, block, handle, dayCol, dateStr, plan, edge) {
    if (e.button !== undefined && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    planResizeCtx = {
      block,
      handle,
      dayCol,
      dateStr,
      plan,
      edge,
      grid: dayCol.parentElement,
      previewStartMin: plan.startMin,
      previewEndMin: plan.endMin,
      lastVibrateMin: edge === "start" ? plan.startMin : plan.endMin,
    };
    document.addEventListener("pointermove", onPlanResizeMove);
    document.addEventListener("pointerup", onPlanResizeEnd);
    document.addEventListener("pointercancel", onPlanResizeEnd);
    showPlanResizeFeedback(planResizeCtx, e.clientX, e.clientY);
  }

  function showPlanResizeFeedback(ctx, clientX, clientY) {
    const blockTime = ctx.block.querySelector(".cal-plan-time");
    if (blockTime) blockTime.textContent = formatMinHM(ctx.edge === "end" ? ctx.previewEndMin : ctx.previewStartMin);
    showPlanDrawReadout({ dateStr: ctx.dateStr, startMin: ctx.previewStartMin,
      endMin: ctx.previewEndMin, edge: ctx.edge }, clientX, clientY);
  }

  function onPlanResizeMove(e) {
    if (!planResizeCtx) return;
    e.preventDefault();
    const ctx = planResizeCtx;
    if (!ctx.block.isConnected || ctx.grid !== calendarWeekGrid) {
      cancelPlanResizePreview();
      return;
    }
    const { plan, edge } = ctx;
    const target = planMinuteAtPointer(ctx.dayCol, e.clientY);
    if (edge === "start") {
      // Preserve the opposite edge, including when a plan partly extends
      // outside the configured display range.
      ctx.previewStartMin = Math.max(Math.min(calendarHourRange.startMin, plan.startMin),
        Math.min(plan.endMin - PLAN_MIN_DURATION, target));
    } else {
      ctx.previewEndMin = Math.max(plan.startMin + PLAN_MIN_DURATION,
        Math.min(Math.max(calendarHourRange.endMin, plan.endMin), target));
    }
    const movedMin = edge === "start" ? ctx.previewStartMin : ctx.previewEndMin;
    if (movedMin !== ctx.lastVibrateMin) {
      vibrate(8);
      ctx.lastVibrateMin = movedMin;
    }
    ctx.block.style.top = `${dayMinToPx(ctx.previewStartMin)}px`;
    ctx.block.style.height = `${minToPx(ctx.previewEndMin - ctx.previewStartMin)}px`;
    updatePlanBufferArrow(ctx.block, plan, ctx.previewStartMin, ctx.previewEndMin);
    showPlanResizeFeedback(ctx, e.clientX, e.clientY);
    ctx.handle.style.top = `${dayMinToPx(movedMin)}px`;
    const timeLabel = calendarDetail.querySelector(".cal-plan-time-label");
    if (timeLabel) timeLabel.textContent = `${formatMinHM(ctx.previewStartMin)}〜${formatMinHM(ctx.previewEndMin)}`;
  }

  function cancelPlanResizePreview() {
    if (!planResizeCtx) return;
    document.removeEventListener("pointermove", onPlanResizeMove);
    document.removeEventListener("pointerup", onPlanResizeEnd);
    document.removeEventListener("pointercancel", onPlanResizeEnd);
    planResizeCtx = null;
    clearPlanDrawReadout();
  }

  function onPlanResizeEnd(e) {
    if (!planResizeCtx) return;
    const { dateStr, plan, previewStartMin, previewEndMin, block, grid } = planResizeCtx;
    // Pointerdown on a handle prevents default focus changes. Preserve an
    // uncommitted title before the selected block and editor are rebuilt.
    const pendingTitle = calendarDetail.querySelector(".cal-plan-name-input")?.value;
    cancelPlanResizePreview();
    if (!block.isConnected || grid !== calendarWeekGrid) return;

    if (e.type !== "pointercancel" && (previewStartMin !== plan.startMin || previewEndMin !== plan.endMin)) {
      vibrate(20);
      applyPlanTimeRange(dateStr, plan, previewStartMin, previewEndMin);
    }
    if (typeof pendingTitle === "string") applyPlanRename(dateStr, plan, pendingTitle);
    renderCalendar();
    showPlanDetail(dateStr, plan);
  }

  // --- a "ghost" preview block shown while dragging a いつか chip or a
  // day's own unscheduled row over the grid, so the task's name visibly
  // tracks the time slot it would land on instead of the drag being
  // invisible until drop (mirrors the real .cal-plan-block styling) ---

  let dragPreviewEl = null;

  function showDragPreview(dayCol, label, startMin, duration) {
    if (!dragPreviewEl) {
      dragPreviewEl = document.createElement("div");
      dragPreviewEl.className = "cal-plan-block cal-plan-preview";
      dragPreviewEl.style.pointerEvents = "none";
    }
    if (dragPreviewEl.parentElement !== dayCol) dayCol.appendChild(dragPreviewEl);
    dragPreviewEl.style.top = `${dayMinToPx(startMin)}px`;
    dragPreviewEl.style.height = `${minToPx(Math.max(1, duration))}px`;
    dragPreviewEl.style.left = "1px";
    dragPreviewEl.style.width = "calc(100% - 2px)";
    dragPreviewEl.textContent = label;
  }

  function clearDragPreview() {
    if (dragPreviewEl && dragPreviewEl.parentElement) dragPreviewEl.parentElement.removeChild(dragPreviewEl);
  }

  // Unscheduled task chips keep their existing 15-minute snap. Use the
  // same preview value for the floating readout and the final drop, so the
  // time shown to the user is exactly the time that will be saved.
  function showTaskPlacementPreview(ctx, dayCol, label, clientX, clientY) {
    const rawMin = pxToDayMin(clientY - dayCol.getBoundingClientRect().top);
    const startMin = Math.max(calendarHourRange.startMin,
      Math.min(calendarHourRange.endMin - PLAN_DEFAULT_MIN, Math.round(rawMin / 15) * 15));
    ctx.previewStartMin = startMin;
    showDragPreview(dayCol, label, startMin, PLAN_DEFAULT_MIN);
    showPlanDrawReadout({ dateStr: dayCol.dataset.date, startMin, endMin: startMin + PLAN_DEFAULT_MIN }, clientX, clientY);
  }

  function clearTaskPlacementPreview() {
    clearDragPreview();
    clearPlanDrawReadout();
  }

  // --- a small floating chip that tracks the pointer 1:1 for the whole
  // drag, so the item visibly "sticks" to the finger/cursor even before
  // (or without ever) landing on a valid drop target — showDragPreview
  // above only appears once hovering a specific droppable time slot. ---

  let dragGhostEl = null;

  function showDragGhost(clientX, clientY, label) {
    if (!dragGhostEl) {
      dragGhostEl = document.createElement("div");
      dragGhostEl.className = "drag-ghost";
      dragGhostEl.style.pointerEvents = "none";
      document.body.appendChild(dragGhostEl);
    }
    dragGhostEl.textContent = label;
    dragGhostEl.style.left = `${clientX}px`;
    dragGhostEl.style.top = `${clientY}px`;
  }

  function clearDragGhost() {
    if (dragGhostEl && dragGhostEl.parentElement) dragGhostEl.parentElement.removeChild(dragGhostEl);
    dragGhostEl = null;
  }

  // 「時間未定のタスク」(items内のplanId/priorityなしのitem)は、デイリー
  // ページの今日中トレイ/ウィークリーの各曜日の列、どちらもstartTrayItemDrag
  // (最優先チップと共通の横スクロール/並べ替え/スケジュールへドラッグの
  // 仕組み)で扱う — 詳細は各呼び出し箇所(renderPriorityBox付近の
  // startTrayItemDrag定義)を参照。

  // --- いつか tray: tasks with no day or time yet, draggable onto any visible
  // day's grid to schedule them (or add new ones directly here). A chip's
  // gesture is one of three things, disambiguated in onSomedayChipDragMove:
  //   - a quick mostly-horizontal swipe: scroll the tray (native, we bail)
  //   - a quick mostly-vertical drag up: schedule it onto the grid
  //   - a still, held press (CHIP_REORDER_LONGPRESS_MS) then a drag:
  //     reorder the chip within the tray
  // ---

  const CHIP_REORDER_LONGPRESS_MS = 400;

  // Let displaced neighbours glide into their new positions independently
  // of the grabbed chip, which must always track the finger immediately.
  const CHIP_REORDER_NEIGHBOR_MS = 340;
  const CHIP_REORDER_NEIGHBOR_EASING = "cubic-bezier(.25,.45,.35,1)";
  const trayReorderAnimations = new WeakMap();

  function chipReorderLayoutRect(chip) {
    const rect = chip.getBoundingClientRect();
    if (!trayReorderAnimations.has(chip)) return rect;
    const transform = getComputedStyle(chip).transform;
    if (transform === "none") return rect;
    const matrix = new DOMMatrixReadOnly(transform);
    return {left: rect.left - matrix.m41, right: rect.right - matrix.m41,
      top: rect.top - matrix.m42, bottom: rect.bottom - matrix.m42,
      width: rect.width, height: rect.height};
  }

  function trayAxis(chip, listEl, e) {
    const stack = listEl.closest(".daily-task-stack");
    const vertical = !!stack;
    const scrollEl = stack || (listEl.classList.contains("cal-thisweek-children-grid") ? listEl.parentElement : listEl);
    return {vertical, scrollEl,
      startAxis: vertical ? chip.offsetTop : chip.offsetLeft,
      startScrollAxis: vertical ? scrollEl.scrollTop : scrollEl.scrollLeft,
      startPointerAxis: vertical ? e.clientY : e.clientX,
      lastPointerAxis: vertical ? e.clientY : e.clientX,
      lastScrollAxisSample: vertical ? scrollEl.scrollTop : scrollEl.scrollLeft};
  }
  function trayScroll(ctx) {
    return ctx.vertical ? ctx.scrollEl.scrollTop : ctx.scrollEl.scrollLeft;
  }
  function setTrayScroll(ctx, value) {
    if (ctx.vertical) ctx.scrollEl.scrollTop = value;
    else ctx.scrollEl.scrollLeft = value;
  }
  function updateTrayScroll(ctx) {
    setTrayScroll(ctx, ctx.startScrollAxis - (ctx.lastPointerAxis - ctx.startPointerAxis));
    const now = performance.now();
    if (ctx.lastMoveTime !== null) {
      const dt = now - ctx.lastMoveTime;
      if (dt > 0) ctx.scrollVelocity = (trayScroll(ctx) - ctx.lastScrollAxisSample) / dt;
    }
    ctx.lastMoveTime = now;
    ctx.lastScrollAxisSample = trayScroll(ctx);
  }
  function flushTrayScroll(ctx) {
    // A fast swipe can end before the animation frame runs (notably WebKit).
    // Apply the final pending pointer position before discarding its context.
    if (!ctx.scrollRafId) return;
    cancelAnimationFrame(ctx.scrollRafId);
    ctx.scrollRafId = null;
    updateTrayScroll(ctx);
  }
  function desiredTrayAxis(ctx) {
    return ctx.startAxis + ctx.lastPointerAxis - ctx.startPointerAxis + trayScroll(ctx) - ctx.startScrollAxis;
  }
  function positionTrayReorderChip(ctx, desired) {
    const offset = ctx.vertical ? ctx.chip.offsetTop : ctx.chip.offsetLeft;
    ctx.chip.style.transform = `translate${ctx.vertical ? "Y" : "X"}(${desired - offset}px)`;
  }

  function moveTrayReorderSlot(ctx, itemClass, desired) {
    const siblings = Array.from(ctx.listEl.children).filter(n => n.classList.contains(itemClass));
    const offset = n => ctx.vertical ? n.offsetTop : n.offsetLeft;
    const size = n => ctx.vertical ? n.offsetHeight : n.offsetWidth;
    const position = n => ctx.vertical ? n.getBoundingClientRect().top : n.getBoundingClientRect().left;
    const draggedIndex = siblings.indexOf(ctx.chip);
    const chipCenter = desired + size(ctx.chip) / 2;
    const targetIndex = siblings.findIndex((sib, i) => i !== draggedIndex &&
      chipCenter > offset(sib) && chipCenter < offset(sib) + size(sib));
    if (targetIndex < 0) return;
    const target = siblings[targetIndex];
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const before = reducedMotion ? [] : siblings.filter(n => n !== ctx.chip).map(node => [node, position(node)]);
    ctx.listEl.insertBefore(ctx.chip, targetIndex < draggedIndex ? target : target.nextSibling);
    positionTrayReorderChip(ctx, desired);
    for (const [node, oldPosition] of before) {
      if (typeof node.animate !== "function") continue;
      trayReorderAnimations.get(node)?.cancel();
      trayReorderAnimations.delete(node);
      const delta = oldPosition - position(node);
      if (Math.abs(delta) < 1) continue;
      const transform = ctx.vertical ? "translateY" : "translateX";
      const animation = node.animate([{ transform: `${transform}(${delta}px)` }, { transform: `${transform}(0)` }],
        { duration: CHIP_REORDER_NEIGHBOR_MS, easing: CHIP_REORDER_NEIGHBOR_EASING });
      trayReorderAnimations.set(node, animation);
      animation.onfinish = () => {
        if (trayReorderAnimations.get(node) !== animation) return;
        trayReorderAnimations.delete(node);
        if (node.isConnected && node.dataset.somedayId && !somedayDragCtx) repositionSomedayConnectors();
      };
    }
  }


  // 長押しで保持済み(heldLongEnough)の状態から動き出した際、縦方向の
  // 動きがこの倍率を超えて横方向より大きい場合だけ「スケジュールへの
  // 持ち上げ」とみなす。それ以下(=保持した指のちょっとしたぶれの範囲)
  // は並べ替えの継続として扱う — 保持後も明確に縦方向優位な大きな動き
  // (実際にスケジュール欄まで持ち上げようとする操作)は引き続き持ち上げ
  // として機能させつつ、指のわずかなぶれでは化けないようにするため。
  const CHIP_HOLD_LIFT_AXIS_RATIO = 2;

  // 並べ替えドラッグ中、指(ポインタ)は画面の可視範囲を超えて動かせない
  // ため、これが無いと可視範囲外にあるチップを超えて並べ替えることが
  // できない。トレイの可視範囲のきわ(左右CHIP_REORDER_EDGE_PXの帯)に
  // 居続けている間、フレームごとに自動でその方向へスクロールし、可視
  // 範囲外だったチップを手前へ流し込む — ドラッグ中のチップ自身は
  // (transformでポインタの総移動量ぶんだけ追従させているので)そのまま
  // きわの位置に留まり続ける。いつか/今日中/最優先など、並べ替え可能な
  // 横スクロールトレイすべてで共有する仕組み。
  const CHIP_REORDER_EDGE_PX = 48;
  const CHIP_REORDER_MAX_SCROLL_PX = 16 / 3;

  function chipReorderAutoScrollTick(ctx, runStep) {
    if (!ctx.autoScrollActive) return;
    const el = ctx.scrollEl;
    const rect = el.getBoundingClientRect();
    const axis = ctx.lastPointerAxis;
    const start = ctx.vertical ? rect.top : rect.left;
    const end = ctx.vertical ? rect.bottom : rect.right;
    let dir = 0, depth = 0;
    if (axis < start + CHIP_REORDER_EDGE_PX) {
      dir = -1;
      depth = (start + CHIP_REORDER_EDGE_PX - axis) / CHIP_REORDER_EDGE_PX;
    } else if (axis > end - CHIP_REORDER_EDGE_PX) {
      dir = 1;
      depth = (axis - (end - CHIP_REORDER_EDGE_PX)) / CHIP_REORDER_EDGE_PX;
    }
    if (dir !== 0) {
      depth = Math.max(0, Math.min(1, depth));
      const before = trayScroll(ctx);
      const maxScroll = ctx.vertical ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
      const next = Math.max(0, Math.min(maxScroll, before + dir * CHIP_REORDER_MAX_SCROLL_PX * depth));
      if (next !== before) {
        setTrayScroll(ctx, next);
        runStep();
      }
    }
    ctx.autoScrollRafId = requestAnimationFrame(() => chipReorderAutoScrollTick(ctx, runStep));
  }

  function startChipReorderAutoScroll(ctx, runStep) {
    ctx.autoScrollActive = true;
    chipReorderAutoScrollTick(ctx, runStep);
  }

  function stopChipReorderAutoScroll(ctx) {
    if (!ctx) return;
    ctx.autoScrollActive = false;
    if (ctx.autoScrollRafId) {
      cancelAnimationFrame(ctx.autoScrollRafId);
      ctx.autoScrollRafId = null;
    }
  }

  // いつか tasks can carry subtasks of their own: a task with parentId
  // set is a child, living in the SAME someday array as top-level tasks;
  // a top-level task with at least one child renders filled-in as a
  // "parent" and, once tapped, shows its children in a second tray
  // ("子タスク") instead of opening the rename/add-subtask choice.
  const SOMEDAY_MAX_DEPTH = Infinity; // 任意の深さまで追加可能
  const SOMEDAY_CHILD_LABELS = ["子タスク名を入力", "孫タスク名を入力", "ひ孫タスク名を入力"];
  // activeSomedayIds[i] = the task (at depth i) whose children populate the
  // depth-(i+1) tray; e.g. activeSomedayIds[0] drives 子タスク's contents.
  let activeSomedayIds = [null, null, null];

  // Calendar trays expand a single parent; the task page still shows all descendants.
  const somedayExpandAll = false;
  const thisWeekExpandAll = false;

  // Every tray level, across all three pages it's duplicated onto — used to
  // drive rendering/visibility generically instead of hand-listing every
  // list/box combination at each call site. Index 0 is いつか itself
  // (always visible, no box to show/hide).
  // タスクページ(縦一覧)・ログはここに含まない — Miller Columns形式の
  // 他の3ページ(calendar/weekly/monthly)とは別に、タスクページは常に
  // 全て縦一列・インデント表示の専用レンダラ(renderTasklistUnifiedList)
  // を持ち、ログにはそもそも「いつか」欄自体が無いため。
  const somedayLevelEls = [
    { lists: [calendarUnplannedList, weeklyUnplannedList, monthlyUnplannedList], boxes: null },
    {
      lists: [calendarSubtaskList, weeklySubtaskList, monthlySubtaskList],
      boxes: [calendarSubtaskBox, weeklySubtaskBox, monthlySubtaskBox],
    },
    {
      lists: [calendarGrandchildList, weeklyGrandchildList, monthlyGrandchildList],
      boxes: [calendarGrandchildBox, weeklyGrandchildBox, monthlyGrandchildBox],
    },
    {
      lists: [calendarGreatGrandchildList, weeklyGreatGrandchildList, monthlyGreatGrandchildList],
      boxes: [calendarGreatGrandchildBox, weeklyGreatGrandchildBox, monthlyGreatGrandchildBox],
    },
  ];

  // connectorEls[d][pageIdx] draws the line from the active parent at depth
  // d down to the tray holding its children (somedayLevelEls[d + 1]) — same
  // page order as somedayLevelEls (calendar/weekly/monthly)。
  const somedayConnectorEls = [
    [calendarSubtaskConnector, weeklySubtaskConnector, monthlySubtaskConnector],
    [calendarGrandchildConnector, weeklyGrandchildConnector, monthlyGrandchildConnector],
    [calendarGreatGrandchildConnector, weeklyGreatGrandchildConnector, monthlyGreatGrandchildConnector],
  ];

  // the containing block each page's connectors are positioned absolutely
  // against — .calendar/.monthly-calendar for those pages (どちらも専用
  // ラッパーを持たない)。
  const somedayConnectorRoots = somedayLevelEls[0].lists.map((listEl) => listEl.closest(".calendar, .monthly-calendar, .page"));

  function addSomedayBranchLine(containerEl, x, y, w, h) {
    const line = document.createElement("div");
    line.className = "someday-branch-line";
    line.style.left = `${x}px`;
    line.style.top = `${y}px`;
    line.style.width = `${Math.max(0, w)}px`;
    line.style.height = `${Math.max(0, h)}px`;
    containerEl.appendChild(line);
    return line;
  }

  const SOMEDAY_BRANCH_LINE_W = 2;
  const SOMEDAY_BRANCH_GAP = 6; // how far above the nearest child the branch point sits

  // Draws a small org-chart: a stem down from the active parent chip to a
  // shared branch point, then a horizontal spine across to every one of its
  // children, each with its own short drop to that child's chip — a real
  // fan-out instead of a single line implying just one connection.
  function positionSomedayConnector(containerEl, rootEl, chipEl, sourceListEl, destListEl) {
    containerEl.innerHTML = "";
    const childChips = destListEl ? Array.from(destListEl.querySelectorAll(".cal-unplanned-chip")) : [];
    if (!chipEl || !childChips.length) {
      containerEl.hidden = true;
      return;
    }

    const rootRect = rootEl.getBoundingClientRect();
    const chipRect = chipEl.getBoundingClientRect();
    const listRect = sourceListEl.getBoundingClientRect();
    const destListRect = destListEl.getBoundingClientRect();

    // clamp each anchor to its own tray's visible width so a chip scrolled
    // out of view doesn't drag its line off to some point outside the tray
    const parentX = Math.max(listRect.left, Math.min(listRect.right, chipRect.left + chipRect.width / 2)) - rootRect.left;
    const stemTop = chipRect.bottom - rootRect.top;

    const childAnchors = childChips.map((c) => {
      const r = c.getBoundingClientRect();
      const x = Math.max(destListRect.left, Math.min(destListRect.right, r.left + r.width / 2)) - rootRect.left;
      return { x, top: r.top - rootRect.top };
    });

    const branchY = Math.max(stemTop + 2, Math.min(...childAnchors.map((a) => a.top)) - SOMEDAY_BRANCH_GAP);
    const allX = [parentX, ...childAnchors.map((a) => a.x)];
    const minX = Math.min(...allX);
    const maxX = Math.max(...allX);
    const half = SOMEDAY_BRANCH_LINE_W / 2;

    addSomedayBranchLine(containerEl, parentX - half, stemTop, SOMEDAY_BRANCH_LINE_W, branchY - stemTop);
    addSomedayBranchLine(containerEl, minX, branchY - half, maxX - minX, SOMEDAY_BRANCH_LINE_W);
    childAnchors.forEach((a) => {
      addSomedayBranchLine(containerEl, a.x - half, branchY, SOMEDAY_BRANCH_LINE_W, a.top - branchY);
    });

    containerEl.hidden = false;
  }

  // Side-panel tree geometry. The root needs its own outside lane: other
  // top-level tasks can be listed between the root and its expansion.
  // Nested parents lead out of their bottom edge into the next indent lane.
  function sideTaskBranchSegments(parent, children, isRoot) {
    if (!children.length) return [];
    const firstChildLeft = Math.min(...children.map(c => c.left));
    const spineX = isRoot ? parent.left - 5 :
      firstChildLeft - Math.min(5, Math.max(2, (firstChildLeft - parent.left) / 2));
    const startY = isRoot ? (parent.top + parent.bottom) / 2 : parent.bottom;
    const endY = Math.max(...children.map(c => (c.top + c.bottom) / 2));
    const half = SOMEDAY_BRANCH_LINE_W / 2;
    const result = [{
      kind: "spine", x: spineX - half, y: startY,
      width: SOMEDAY_BRANCH_LINE_W, height: Math.max(0, endY - startY + half),
    }];
    if (isRoot) {
      result.push({kind: "parent", x: spineX - half, y: startY - half,
        width: parent.left - spineX + half, height: SOMEDAY_BRANCH_LINE_W});
    }
    children.forEach(c => {
      result.push({kind: "child", childId: c.id, x: spineX - half, y: (c.top + c.bottom) / 2 - half,
        width: Math.max(0, c.left - spineX + half), height: SOMEDAY_BRANCH_LINE_W});
    });
    return result;
  }

  // A zero-size, non-interactive overlay is positioned in the scroll
  // content of the side stack, not the viewport. It scrolls with all chips
  // automatically, including when the root itself is above the viewport.
  function drawSideTaskTreeLines(drilldown, rootList, grid, pairs, attr) {
    if (!rootList.getBoundingClientRect().width || !grid.getBoundingClientRect().width) return;
    const host = document.createElement("div");
    host.className = "daily-side-tree-lines";
    host.setAttribute("aria-hidden", "true");
    drilldown.appendChild(host);
    const origin = host.getBoundingClientRect();
    pairs.forEach(({ parentId, children }) => {
      const rootChip = rootList.querySelector(`[${attr}="${parentId}"]`);
      const parentChip = rootChip || grid.querySelector(`[${attr}="${parentId}"]`);
      if (!parentChip || !parentChip.getBoundingClientRect().width) return;
      const childRects = children.map(child => {
        const el = grid.querySelector(`[${attr}="${child.id}"]`);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width ? {id: child.id, left: r.left, top: r.top, bottom: r.bottom} : null;
      }).filter(Boolean);
      const segments = sideTaskBranchSegments(parentChip.getBoundingClientRect(), childRects, !!rootChip);
      segments.forEach(segment => {
        const line = addSomedayBranchLine(host, segment.x - origin.left, segment.y - origin.top, segment.width, segment.height);
        line.dataset.branchParent = parentId;
        line.dataset.branchSegment = segment.kind;
        if (segment.childId) line.dataset.branchChild = segment.childId;
      });
    });
  }

  // Redraws every currently-visible parent-to-children branch. Cheap enough
  // (a handful of getBoundingClientRect calls) to run on every someday
  // render, plus on scroll/resize since a chip's on-screen position shifts
  // independently of any data change.
  function repositionSomedayConnectors() {
    somedayConnectorEls.forEach(row => row.forEach(el => { el.innerHTML = ""; el.hidden = true; }));
    somedayLevelEls[1].boxes.forEach(box => box.querySelectorAll(".daily-side-tree-lines").forEach(el => el.remove()));
    const root = someday.find(t => t.id === activeSomedayIds[0]);
    if (!root || !isParentTask(root.id)) return;
    const pairs = [];
    function walk(task) {
      const kids = childrenOf(task.id);
      if (kids.length) pairs.push({ parentId: task.id, children: kids });
      kids.forEach(walk);
    }
    walk(root);
    somedayLevelEls[1].lists.forEach((list, i) => {
      const grid = list.querySelector(".cal-thisweek-children-grid");
      if (!grid || somedayLevelEls[1].boxes[i].hidden || !grid.getBoundingClientRect().width) return;
      grid.querySelectorAll(".someday-branch-line").forEach(el => el.remove());
      if (list.closest(".daily-task-stack")) {
        drawSideTaskTreeLines(somedayLevelEls[1].boxes[i], somedayLevelEls[0].lists[i], grid, pairs, "data-someday-id");
        return;
      }
      const rootEl = somedayConnectorRoots[i], connector = somedayConnectorEls[0][i];
      drawThisWeekConnectorLines(grid, grid, grid, pairs.filter(p => p.parentId !== root.id), null, "data-someday-id");
      connector.hidden = false;
      drawThisWeekConnectorLines(connector, rootEl, rootEl, pairs.filter(p => p.parentId === root.id), {
        parent: somedayLevelEls[0].lists[i].getBoundingClientRect(), children: list.getBoundingClientRect(),
      }, "data-someday-id");
    });
  }

  // A task's nesting depth: 0=top-level, 1=子タスク, 2=孫タスク, 3=ひ孫タスク.
  function somedayTaskDepth(task) {
    let depth = 0;
    let current = task;
    while (current && current.parentId) {
      depth++;
      current = someday.find((t) => t.id === current.parentId);
    }
    return depth;
  }

  function levelIndexForSomedayList(listEl) {
    return somedayLevelEls.findIndex((lvl) => lvl.lists.includes(listEl));
  }

  function topLevelSomeday() {
    return someday.filter((t) => !t.parentId);
  }

  function childrenOf(parentId) {
    return someday.filter((t) => t.parentId === parentId);
  }

  function isParentTask(id) {
    return someday.some((t) => t.parentId === id);
  }

  // Walks up to the top-level (いつか) ancestor of a task — the whole family
  // (子/孫/ひ孫 hanging off one いつか task) shares that ancestor's color, so
  // the lineage reads as one consistent hue no matter how deep a chip sits.
  function rootSomedayTask(task) {
    let current = task;
    while (current && current.parentId) {
      const parent = someday.find((t) => t.id === current.parentId);
      if (!parent) break;
      current = parent;
    }
    return current;
  }

  // Assigns a family's root (いつか) task its own solid color the first time
  // any member of that family becomes a parent (lazily, so families that
  // already existed before this feature did pick one up on first render
  // too), cycling through CAL_PALETTE in the order families first needed
  // one. Idempotent — a root keeps the same color for as long as its family
  // exists, even across reloads.
  function ensureParentColor(rootTask) {
    if (rootTask.colorIdx == null) {
      const maxIdx = someday.reduce((m, t) => (t.colorIdx != null && t.colorIdx > m ? t.colorIdx : m), -1);
      rootTask.colorIdx = maxIdx + 1;
      saveSomeday();
    }
    return CAL_PALETTE[rootTask.colorIdx % CAL_PALETTE.length];
  }

  // Fades a family's base color toward white as depth increases, so a
  // parent chip reads as progressively lighter the closer it sits to the
  // leaves — while the caller keeps using the family's plain base color for
  // borders, which never fades.
  const SOMEDAY_FILL_LIGHTEN = [0, 0.35, 0.6, 0.6]; // by depth (0=いつか..3=ひ孫, though ひ孫 is always a leaf and never filled)
  function lightenHex(hex, amount) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 0xff;
    const g = (n >> 8) & 0xff;
    const b = n & 0xff;
    const mix = (c) => Math.round(c + (255 - c) * amount);
    return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`;
  }

  // Removes a task from someday; if it had subtasks of its own, they're
  // promoted back to top-level instead of being orphaned under a parent
  // that no longer exists (e.g. when the parent itself gets scheduled).
  function removeSomedayTaskPromotingChildren(id) {
    someday.forEach((t) => {
      if (t.parentId === id) t.parentId = null;
    });
    someday = someday.filter((t) => t.id !== id);
  }

  // A 子/孫/ひ孫タスク dragged onto the schedule is removed from someday
  // (see above) and lives on as a plain item/plan; item.somedayParentId /
  // plan.somedayParentId remember where it came from so that dragging it
  // back off the schedule can restore it under that same parent instead of
  // always landing at the top level — unless that parent has itself since
  // been scheduled or deleted, in which case falling back to top-level
  // mirrors what removeSomedayTaskPromotingChildren already does for a
  // parent's own children when the parent disappears.
  function somedayRestoreParentId(sourceParentId) {
    return sourceParentId && someday.some((t) => t.id === sourceParentId) ? sourceParentId : null;
  }

  // --- ドラッグでの配置転換(子↔親の入れ替え) ---
  // 「子から親への配置転換」(トップレベルへの昇格)、「親の状態から他の
  // 親の子への配置転換」(既存の親付きタスクを、その子孫ごと別の親の下へ
  // 移動)の両方を、いつかチップの長押し→ドラッグ(reorderフェーズ)から
  // 続けて行えるようにする(onSomedayChipDragMove/End参照)。

  // ancestorId が taskId の祖先(親、親の親、…)かどうか — これが真の
  // 相手の下へ移動しようとするのは、自分の子孫の下へ潜り込むことになり
  // 循環が生まれるので禁止する。
  function isSomedayAncestor(ancestorId, taskId) {
    let current = someday.find((t) => t.id === taskId);
    while (current && current.parentId) {
      if (current.parentId === ancestorId) return true;
      current = someday.find((t) => t.id === current.parentId);
    }
    return false;
  }

  // taskをnewParentId(nullならトップレベル)の下へ配置転換してよいか —
  // 自分自身・自分の子孫の下(循環)、既に今の親と同じ場合は不可。
  function canReparentSomedayUnder(task, newParentId) {
    if (newParentId === task.id) return false;
    if ((task.parentId || null) === (newParentId || null)) return false;
    if (newParentId && isSomedayAncestor(task.id, newParentId)) return false;
    return !newParentId || someday.some(t => t.id === newParentId);
  }

  // 実際に配置転換を行う — 子孫はtask.parentIdの変更だけで自動的に一緒に
  // ついてくる(childrenOfは常にsomeday配列をその場でフィルタするので)。
  // 新しい兄弟の最後に来るよう、配列内の位置も末尾へ付け替える(元の配列
  // 位置に引きずられて意図しない場所に挟まるのを防ぐ)。
  function performSomedayReparent(task, newParentId) {
    captureUndoSnapshot();
    task.parentId = newParentId;
    someday = someday.filter((t) => t.id !== task.id);
    someday.push(task);
    saveSomeday();
    activeSomedayIds = activeSomedayIds.map(() => null);
    renderSomedayList();
    vibrate(20);
  }

  // いつか is shown in two places (デイリー's tray and マンスリー's), and
  // 子タスク likewise in two places — all four render from the same
  // someday array, just filtered to a different subset of it. The per-task
  // chip itself (createSomedayChip) is shared with the 全展開 grouped
  // rendering below (renderSomedayListGrouped), which needs the exact same
  // chip look/behavior, just interleaved with group-header dividers.
  function createSomedayChip(task, listEl) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "cal-unplanned-chip";
    const depth = somedayTaskDepth(task);
    chip.dataset.depth = String(depth);
    if (isParentTask(task.id)) {
      // a parent: filled with its family's color, so it visibly reads as
      // a container rather than something you can schedule directly. The
      // whole family (every 子/孫/ひ孫 hanging off the same いつか task)
      // shares one base color — the border always stays at that full
      // color regardless of depth, while the fill itself fades lighter
      // the closer this chip sits to the leaves.
      chip.classList.add("parent");
      if (activeSomedayIds.includes(task.id)) chip.classList.add("active-parent");
      const base = ensureParentColor(rootSomedayTask(task));
      chip.style.borderColor = base;
      chip.style.background = lightenHex(base, SOMEDAY_FILL_LIGHTEN[Math.min(depth, SOMEDAY_FILL_LIGHTEN.length - 1)] || 0);
      // the class's white text (for a full-strength fill) stops reading
      // well once the fill has faded most of the way toward white
      chip.style.color = depth >= 2 ? "var(--ink)" : "#fff";
    } else if (task.parentId) {
      // a leaf — never filled, just outlined in its family's base color
      // (no fill) so the family resemblance still reads at a glance,
      // while the white interior doubles as the "this one can be
      // scheduled" marker leaf tasks already have by default
      chip.style.borderColor = ensureParentColor(rootSomedayTask(task));
    }
    const labelEl = document.createElement("span");
    labelEl.className = "cal-unplanned-chip-label";
    labelEl.textContent = task.label;
    chip.appendChild(labelEl);

    // parent vs. leaf already reads from the chip's own shape (square vs.
    // pill), so the count badge only adds information for an actual
    // parent — showing it on every leaf too (always "0") would just be
    // clutter with nothing to see-at-a-glance.
    const childCount = childrenOf(task.id).length;
    if (depth < SOMEDAY_MAX_DEPTH && childCount > 0) {
      const badge = document.createElement("span");
      badge.className = "cal-child-count-badge";
      // rendered via CSS content: attr(), not textContent — so chip.textContent
      // stays just the label, which the rest of the someday code (and tests)
      // rely on for reading/comparing a chip's name
      badge.dataset.count = String(childCount);
      chip.appendChild(badge);
    }

    chip.dataset.somedayId = task.id;
    chip.addEventListener("pointerdown", (e) => startSomedayChipDrag(e, chip, task));
    decorateTaskWorkflow(chip, task);
    return chip;
  }

  function renderSomedayListInto(listEl, tasks) {
    listEl.innerHTML = "";
    if (!tasks.length) {
      const empty = document.createElement("span");
      empty.className = "calendar-unplanned-empty";
      empty.textContent = "なし";
      listEl.appendChild(empty);
      return;
    }
    tasks.forEach((task) => listEl.appendChild(createSomedayChip(task, listEl)));
  }

  // --- 全展開: 家族(いつかタスク1件+その子孫全員)ごとのミニ組織図 ---

  // 同じ兄弟グループの中では、子を持つタスクを先に並べる(安定ソートな
  // ので、それぞれのグループ内での元の相対順は保ったまま)。
  function sortSomedayChildrenForTree(tasks) {
    return [...tasks].sort((a, b) => (isParentTask(b.id) ? 1 : 0) - (isParentTask(a.id) ? 1 : 0));
  }

  // rootTaskを起点に、その家族を深さ別(0=自分..3=ひ孫)に集める。深さ
  // 優先(親を追加した直後にその子孫を辿ってから次の兄弟へ進む)なので、
  // 同じ親から生えた子たちが各深さの並びの中で自然に隣り合う。
  function collectSomedayFamilyLevels(rootTask) {
    const levels = [[rootTask], [], [], []];
    function walk(task, depth) {
      if (depth >= SOMEDAY_MAX_DEPTH) return;
      sortSomedayChildrenForTree(childrenOf(task.id)).forEach((child) => {
        (levels[depth + 1] ||= []).push(child);
        walk(child, depth + 1);
      });
    }
    walk(rootTask, 0);
    return levels;
  }

  // 全展開ツリー: 家族ごとに深さ0(自分自身)〜3(ひ孫)のセルをgrid-row/
  // grid-columnで並べる。横スクロールのページ(isVertical=false)は
  // 列=家族・行=深さ、タスク一覧ページ(isVertical=true)は行=家族・列=
  // 深さ(既存のMiller Columnsと同じ「深いほど右」の向き)。CSS側の
  // grid-auto-columns/rows: max-content(.someday-tree参照)が、家族(また
  // はタスク一覧の場合は各深さの列)の中で1番幅/高さを必要とする層に
  // 合わせて区画サイズを自動で決めるので、ここでは行列番号を割り振る
  // だけでよい。
  function renderSomedayTreeInto(containerEl, isVertical) {
    containerEl.innerHTML = "";
    const families = sortSomedayChildrenForTree(topLevelSomeday());
    if (!families.length) {
      const empty = document.createElement("span");
      empty.className = "calendar-unplanned-empty";
      empty.textContent = "なし";
      containerEl.appendChild(empty);
      return;
    }

    const connectorPairs = []; // { parentTask, childTasks } — 線はDOM配置が終わってから描く

    families.forEach((family, familyIndex) => {
      const levels = collectSomedayFamilyLevels(family);
      levels.forEach((tasks, depth) => {
        if (!tasks.length) return;
        const cell = document.createElement("div");
        cell.className = "someday-tree-cell";
        if (isVertical) {
          cell.style.gridRow = String(familyIndex + 1);
          cell.style.gridColumn = String(depth + 1);
        } else {
          cell.style.gridColumn = String(familyIndex + 1);
          cell.style.gridRow = String(depth + 1);
        }
        containerEl.appendChild(cell);
        tasks.forEach((task) => cell.appendChild(createSomedayChip(task, cell)));
      });
      levels.slice(0, SOMEDAY_MAX_DEPTH).forEach((tasksAtDepth) => {
        tasksAtDepth.forEach((parentTask) => {
          const childTasks = childrenOf(parentTask.id);
          if (childTasks.length) connectorPairs.push({ parentTask, childTasks });
        });
      });
    });

    requestAnimationFrame(() => drawSomedayTreeConnectorLines(containerEl, connectorPairs, isVertical));
  }

  // 家族の連結線を描く。線自体はcontainerEl(=.someday-tree、スクロールする
  // 当のコンテナ)の子として追加するので、スクロール位置ぶんのオフセット
  // (scrollLeft/scrollTop)をローカル座標に足し込めば、あとはネイティブの
  // スクロールでチップと線が一緒に動く(戻す/進む時に再計算し直す必要が
  // ない)。幾何自体は既存のpositionSomedayConnector系と同じ(横向き=幹
  // →横の梁→縦の枝、縦向き=幹→縦の梁→横の枝)。
  // getId: チップのdata-someday-id探索に使うid解決関数(既定はtask.id)。
  // タスクページの今週中/予定ルート(安定したidを持たない)向けに、
  // 呼び出し側が合成idを返すカスタム版を渡せるようにしてある。
  function drawSomedayTreeConnectorLines(containerEl, connectorPairs, isVertical, getId = (t) => t.id) {
    containerEl.querySelectorAll(".someday-branch-line").forEach((el) => el.remove());
    const rootRect = containerEl.getBoundingClientRect();
    const scrollLeft = containerEl.scrollLeft;
    const scrollTop = containerEl.scrollTop;
    const half = SOMEDAY_BRANCH_LINE_W / 2;

    connectorPairs.forEach(({ parentTask, childTasks }) => {
      const parentChip = containerEl.querySelector(`[data-someday-id="${getId(parentTask)}"]`);
      const childChips = childTasks.map((c) => containerEl.querySelector(`[data-someday-id="${getId(c)}"]`)).filter(Boolean);
      if (!parentChip || !childChips.length) return;
      const parentRect = parentChip.getBoundingClientRect();
      const childRects = childChips.map((el) => el.getBoundingClientRect());

      if (!isVertical) {
        const parentX = parentRect.left + parentRect.width / 2 - rootRect.left + scrollLeft;
        const stemTop = parentRect.bottom - rootRect.top + scrollTop;
        const childAnchors = childRects.map((r) => ({
          x: r.left + r.width / 2 - rootRect.left + scrollLeft,
          top: r.top - rootRect.top + scrollTop,
        }));
        const branchY = Math.max(stemTop + 2, Math.min(...childAnchors.map((a) => a.top)) - SOMEDAY_BRANCH_GAP);
        const allX = [parentX, ...childAnchors.map((a) => a.x)];
        addSomedayBranchLine(containerEl, parentX - half, stemTop, SOMEDAY_BRANCH_LINE_W, branchY - stemTop);
        addSomedayBranchLine(containerEl, Math.min(...allX), branchY - half, Math.max(...allX) - Math.min(...allX), SOMEDAY_BRANCH_LINE_W);
        childAnchors.forEach((a) => {
          addSomedayBranchLine(containerEl, a.x - half, branchY, SOMEDAY_BRANCH_LINE_W, a.top - branchY);
        });
      } else {
        const parentY = parentRect.top + parentRect.height / 2 - rootRect.top + scrollTop;
        const stemLeft = parentRect.right - rootRect.left + scrollLeft;
        const childAnchors = childRects.map((r) => ({
          y: r.top + r.height / 2 - rootRect.top + scrollTop,
          left: r.left - rootRect.left + scrollLeft,
        }));
        const branchX = Math.max(stemLeft + 2, Math.min(...childAnchors.map((a) => a.left)) - SOMEDAY_BRANCH_GAP);
        const allY = [parentY, ...childAnchors.map((a) => a.y)];
        addSomedayBranchLine(containerEl, stemLeft, parentY - half, branchX - stemLeft, SOMEDAY_BRANCH_LINE_W);
        addSomedayBranchLine(containerEl, branchX - half, Math.min(...allY), SOMEDAY_BRANCH_LINE_W, Math.max(...allY) - Math.min(...allY));
        childAnchors.forEach((a) => {
          addSomedayBranchLine(containerEl, branchX, a.y - half, a.left - branchX, SOMEDAY_BRANCH_LINE_W);
        });
      }
    });
  }

  function siblingSomedayLists(listEl) {
    const level = levelIndexForSomedayList(listEl);
    if (level < 0) return [];
    return somedayLevelEls[level].lists.filter((l) => l !== listEl);
  }

  function tasksForSomedayList(listEl) {
    const level = levelIndexForSomedayList(listEl);
    if (level <= 0) return topLevelSomeday();
    const parentId = activeSomedayIds[level - 1];
    return parentId ? childrenOf(parentId) : [];
  }

  // Walks the active-parent chain one level at a time, rendering (and
  // validating) each layer in turn; the moment a link turns out stale
  // (its parent was renamed away, scheduled, deleted, ...) that level and
  // everything deeper is cleared and hidden.
  function renderSubtaskTrays() {
    const root = someday.find(t => t.id === activeSomedayIds[0] && !t.parentId);
    const show = !!root && isParentTask(root.id);
    if (!show) activeSomedayIds = [null, null, null];
    somedayLevelEls.slice(1).forEach((cfg, index) => {
      cfg.boxes.forEach(b => { b.hidden = !show || index !== 0; });
      cfg.lists.forEach(list => {
        list.innerHTML = "";
        if (show && index === 0) {
          list.appendChild(buildTaskChildrenGrid(childrenOf(root.id), child => childrenOf(child.id),
            child => createSomedayChip(child, list), SOMEDAY_MAX_DEPTH));
        }
      });
    });
  }

  // Count top-level tasks (including standalone leaves), not descendants.
  // The count remains accurate when the horizontal chip list is scrolled.
  function updateCalendarTrayCount(box, count) {
    const title = box.querySelector(".calendar-unplanned-title, .cal-unsched-gutter-label");
    if (!title) return;
    let label = title.querySelector(".calendar-tray-count-label");
    if (!label) {
      label = document.createElement("span");
      label.className = "calendar-tray-count-label";
      label.textContent = title.textContent;
      title.replaceChildren(label);
    }
    label.dataset.count = String(count);
    label.setAttribute("aria-label", label.textContent + " " + count + "件");
  }

  function renderSomedayList() {
    const rootCount = topLevelSomeday().length;
    [dailyUnplannedBoxEl, weeklyUnplannedBoxEl].forEach(box => updateCalendarTrayCount(box, rootCount));

    // ウィークリー/デイリーだけ、全展開ツリー(.someday-tree)が欄本体
    // (.calendar-unplanned)の中に直接入っている(今週中と同じ配置)ため、
    // 今週中と同じくボックス自体にもgroupedを付けて align-items を
    // flex-start に切り替える — 付けないと「たたむ」「＋」ボタンが
    // ツリーの高さ全体の中央に来てしまい、ツリーが縦に伸びるほど
    // 今週中の配置(常に上端)とズレていく。
    [dailyUnplannedBoxEl, weeklyUnplannedBoxEl].forEach((box) => box.classList.toggle("grouped", somedayExpandAll));
    if (somedayExpandAll) {
      // ツリー表示中は、通常モードの「いつかの平らな一覧」「1つの親だけ
      // 選んで掘り下げる子/孫/ひ孫」は全部隠し、家族ごとのミニ組織図
      // (renderSomedayTreeInto)に置き換える。タイトル/追加/全展開ボタンは
      // いつかボックス側にそのまま残る(リスト部分だけ隠す)ので操作は
      // 引き続きできる。
      somedayLevelEls[0].lists.forEach((listEl) => (listEl.hidden = true));
      somedayLevelEls.slice(1).forEach((cfg) => cfg.boxes.forEach((b) => (b.hidden = true)));
      somedayTreeEls.forEach((treeEl) => {
        treeEl.hidden = false;
        renderSomedayTreeInto(treeEl, false);
      });
    } else {
      somedayTreeEls.forEach((treeEl) => (treeEl.hidden = true));
      somedayLevelEls[0].lists.forEach((listEl) => {
        listEl.hidden = false;
        renderSomedayListInto(listEl, topLevelSomeday());
      });
      renderSubtaskTrays();
    }
    repositionSomedayConnectors();
    // A box that just went from hidden to visible in this same pass (e.g. a
    // task's first-ever child, or first-ever grandchild) can still report a
    // stale chip position on THIS synchronous measurement, even though
    // getBoundingClientRect is normally accurate immediately — re-measuring
    // one frame later reliably corrects it, which is what actually chases
    // down the "branch line drifts into a chip's own label" reports.
    requestAnimationFrame(repositionSomedayConnectors);
    // タスクページ全体(最優先/スケジュール内/今日中/今週中/いつかを
    // カテゴリ見出し無しで時系列順に1本の縦並びにしたもの)は、他ページの
    // 全展開トグルの状態にもactiveSomedayIds(1つの経路だけ掘り下げる通常
    // モードの状態)にも関知しない。renderSomedayList()はrenderCalendar()
    // を経由せず単独で呼ばれる箇所が多い(子タスク追加直後など)ため、
    // renderCalendar()側の別呼び出しに頼るとその経路だけタスクページが
    // 古いまま(または一部の欄がactiveSomedayIdsに引きずられて隠れたまま)
    // になる。ここで毎回呼んで確実に同期させる。
    renderTasklistUnifiedList();
  }

  // 予定をタップして編集モード(詳細パネル表示中)になっている間は、その
  // ページの「今日中」「タスク」欄(いつかの平ら一覧・全展開ツリー・
  // 子/孫/ひ孫の掘り下げ欄すべて含む)を隠して、予定の編集に画面を譲る。
  // renderSomedayList()がタスク欄の中身の表示/非表示を毎回決め直した
  // 直後に呼ぶこと — 編集中でない場合はそちらが決めた状態をそのまま
  // 尊重し、ここでは何もしない。
  function applyCalendarPlanEditingVisibility() {
    const editing = !!selectedPlanId;
    // 編集中は問答無用で隠すが、編集中でなくても設定で非表示にした欄は
    // 引き続き隠したまま(移動などの機能自体はhidden中でも裏で動くので、
    // ここではDOM上の表示/非表示だけを決める)。ウィークリー/デイリーは
    // 互いに独立した設定を持つので、今どちらのページを見ているかで参照
    // する設定を切り替える。
    const prefix = calendarUnplannedBox.id === "weeklyUnplannedBox" ? "weekly" : "calendar";
    const isWeekly = prefix === "weekly";
    // 「当日中」はウィークリーだけの表示切替設定(デイリーの今日中トレイ
    // はこの設定と無関係に常設のまま)。
    calendarUnscheduledRow.hidden = editing || (isWeekly && !displaySettings.showUnscheduledBoxWeekly);
    if (calendarUnscheduledRow.hidden) collapseTodayDrilldown();
    if (!isWeekly) calendarPriorityBox.hidden = editing || !calendarPriorityList.children.length;
    const showSomeday = isWeekly ? displaySettings.showSomedayBoxWeekly : displaySettings.showSomedayBoxDaily;
    const showThisWeek = isWeekly ? displaySettings.showThisWeekBoxWeekly : displaySettings.showThisWeekBoxDaily;
    calendarUnplannedBox.hidden = editing || !showSomeday;
    const thisWeekBox = document.getElementById(`${prefix}ThisWeekBox`);
    if (thisWeekBox) thisWeekBox.hidden = editing || !showThisWeek;
    // マンスリーのいつか欄は、ウィークリー/デイリーの表示設定とは無関係
    // に常時表示する(ログには「いつか」欄自体が無い)。
    monthlyUnplannedBoxEl.hidden = false;
    if (!editing) return;
    ["SomedayTree", "SubtaskConnector", "SubtaskBox", "GrandchildConnector", "GrandchildBox", "GreatGrandchildConnector", "GreatGrandchildBox"].forEach(
      (suffix) => {
        const el = document.getElementById(`${prefix}${suffix}`);
        if (el) el.hidden = true;
      }
    );
  }

  // Hides every 子/孫/ひ孫タスク layer, leaving just いつか — used whenever
  // the user taps somewhere else (the grid, a day header, a plan block...)
  // instead of continuing to drill into the いつか hierarchy.
  function collapseSomedaySubtaskLayers() {
    if (activeSomedayIds.every((id) => !id)) return;
    activeSomedayIds = activeSomedayIds.map(() => null);
    renderSomedayList();
  }

  // Activates taskId at the given depth (revealing its children in the next
  // layer down), then keeps drilling deeper on its own: at each level, if
  // one of the newly-shown children is itself a parent, that child becomes
  // the next level's active task too — so a task whose descendants go all
  // the way down to ひ孫タスク reveals every populated layer in one tap,
  // instead of requiring a separate tap at each level. A branch with no
  // further descendants simply stops here, leaving deeper layers closed.
  function activateSomedayChain(depth, taskId) {
    const task = someday.find(t => t.id === taskId);
    activeSomedayIds = [task ? rootSomedayTask(task).id : null, null, null];
  }

  async function addSomedayTask() {
    const name = await openNameModal("");
    if (name === null) return;
    const label = name.trim();
    if (!label) return;
    captureUndoSnapshot();
    someday.push({ id: `someday_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, label, parentId: null });
    saveSomeday();
    renderSomedayList();
  }

  // --- choice modal: tapping any task (いつか/子/孫/ひ孫タスク, a regular
  // ログ行, or a 時間未定のタスク) opens this to decide between renaming it,
  // deleting it, or (いつか系のみ、まだ最下層でなければ) turning it into a
  // parent by adding its first subtask ---

  // Workflow metadata is embedded in the existing task/plan documents. A
  // dormant step is not a task row and never participates in counts or time.
  function workflowNextTasks(task) {
    return Array.isArray(task?.flow?.next) ? task.flow.next : [];
  }

  function workflowNewId() {
    return "flow_" + Date.now() + "_" + Math.random().toString(36).slice(2, 14);
  }

  function nextWorkflowTask(task) {
    const steps = workflowNextTasks(task);
    if (!steps.length) return null;
    const [first, ...remaining] = steps;
    return {
      label: first.label,
      ...(first.memo ? {memo: first.memo} : {}),
      flow: { id: first.id, waiting: !!first.waiting, next: JSON.parse(JSON.stringify(remaining)) },
    };
  }

  // Every active descendant must finish, including intermediate parents.
  // Plan children are a flat array; a nested child itself has no children property.
  function unfinishedPlanDescendantCount(root, parentId = null) {
    const nodes = root.children || [];
    if (parentId === null) return nodes.filter(c => !c.done).length;
    const reached = new Set([parentId]);
    const pending = [parentId];
    let count = 0;
    while (pending.length) {
      const id = pending.pop();
      for (const child of nodes) {
        if (child.parentId !== id || reached.has(child.id)) continue;
        reached.add(child.id);
        pending.push(child.id);
        if (!child.done) count++;
      }
    }
    return count;
  }

  function requireFinishedDescendants(count) {
    if (!count) return true;
    openModal({ title: `未完了の子タスクが${count}件あるため、完了できません。すべての子タスクを完了してください。`, notice: true });
    return false;
  }

  function hasFinishedPlanAncestor(root, child) {
    const visited = new Set([child.id]);
    let parentId = child.parentId;
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      const parent = (root.children || []).find(c => c.id === parentId);
      if (!parent) break;
      if (parent.done) return true;
      parentId = parent.parentId;
    }
    return false;
  }

  function workflowCanAdvance(task) {
    if (!requireFinishedDescendants(unfinishedPlanDescendantCount(task))) return false;
    const next = workflowNextTasks(task)[0];
    if (!next) return true;
    // IDs are unique, independent of labels. Refuse to overwrite or duplicate
    // an active successor if it already exists (e.g. a partially synced edit).
    const contains = tasks => tasks.some(t => !t.completed && !t.done && t.flow?.id === next.id ||
      contains(t.children || []));
    if (contains(someday) || Object.values(thisWeekTasks).some(contains) ||
        contains(state.items) || Object.values(drafts).some(contains) ||
        Object.entries(plans).some(([date, rows]) => date >= state.day && contains(rows))) {
      openConfirmModal("次タスクがすでに登録されています。重複を防ぐため完了を中止しました。");
      return false;
    }
    return true;
  }

  function workflowSignature(task, linkedItem = null) {
    return JSON.stringify([
      task.label, task.flow, task.memo || "", task.children || [],
      task.parentId || null, task.startMin ?? null, task.endMin ?? null,
      !!task.priority, !!(linkedItem || task).showOnMonthly,
      task.plannerInk || null, task.beforeBufferMin || 0, task.afterBufferMin || 0,
      task.blockDisplay || null,
    ]);
  }

  function workflowAdvanceRecord(task, scope, linkedItem = null) {
    return { id: task.flow.id, scope, signature: workflowSignature(task, linkedItem) };
  }

  function workflowUntouched(task, advance, linkedItem = null) {
    const timers = [task, linkedItem, taskTimerFor(task), linkedItem && taskTimerFor(linkedItem)].filter(Boolean);
    return !task.completed && !task.done && !linkedItem?.completed &&
      !timers.some(t => t.running || t.elapsedMs > 0) &&
      workflowSignature(task, linkedItem) === advance.signature;
  }

  function advanceDayWorkflow(dateStr, item) {
    const plan = item.planId && plansForDate(dateStr).find(p => p.id === item.planId);
    const source = plan || item;
    const next = nextWorkflowTask(source);
    if (!next) return;
    const items = ensureItemsArrayForDate(dateStr);
    const successor = { ...freshItem(next.label), ...next, priority: !!item.wasPriorityBeforeCompleted,
      showOnMonthly: !!item.showOnMonthly };
    if (item.somedayParentId) successor.somedayParentId = item.somedayParentId;
    if (plan) {
      // The old slot disappears, but the actual completed item, elapsed
      // work and exact previous plan are retained for completion history/undo.
      const successorPlan = {
        ...next, id: next.flow.id, plannerKind: "task", startMin: plan.startMin, endMin: plan.endMin,
        ...(plan.somedayParentId ? {somedayParentId: plan.somedayParentId} : {}),
      };
      const previous = JSON.parse(JSON.stringify(plan));
      successor.planId = successorPlan.id;
      successor.priority = false;
      delete successor.flow;
      item.flowAdvance = { ...workflowAdvanceRecord(successorPlan, "plan:" + dateStr, successor),
        originalPlan: previous, originalMonthly: !!item.showOnMonthly, dateStr };
      item.planId = null;
      item.showOnMonthly = false;
      // Do not leave a second historical plan in the time grid.
      const dated = plansForDate(dateStr);
      dated.splice(dated.indexOf(plan), 1, successorPlan);
      savePlans();
    } else {
      item.flowAdvance = workflowAdvanceRecord(successor, "day:" + dateStr);
      // Keep the completed card in the task page, not the monthly list.
      item.flowAdvance.originalMonthly = !!item.showOnMonthly;
      item.showOnMonthly = false;
    }
    items.splice(Math.max(0, items.indexOf(item) + 1), 0, successor);
  }

  // A completion may be reversed only while its generated successor is still
  // untouched in the same location. Never erase a moved, edited or worked-on
  // task (or a later completion) to make an old undo appear successful.
  function workflowUndoBlocked() {
    openConfirmModal("次タスクが変更・移動・完了されているため、この完了は取り消せません。次タスクの内容を保護しました。");
    return false;
  }

  function undoWorkflowSuccessor(item) {
    const advance = item.flowAdvance;
    if (!advance) return true;
    const [kind, key] = advance.scope.split(":");
    let array, task, linkedItem, persist;
    if (kind === "someday") {
      array = someday; persist = saveSomeday;
    } else if (kind === "weekly") {
      array = itemsArrayForWeek(key); persist = () => persistItemsForWeek(key);
    } else if (kind === "day") {
      array = itemsArrayForDate(key); persist = () => persistItemsForDate(key);
    } else if (kind === "plan") {
      array = plansForDate(key); persist = savePlans;
    }
    task = array?.find(t => t.flow?.id === advance.id);
    if (task && kind === "plan") linkedItem = itemsArrayForDate(key).find(t => t.planId === task.id);
    if (!task || (kind === "plan" && !linkedItem) || !workflowUntouched(task, advance, linkedItem) ||
        (kind === "someday" && childrenOf(task.id).length)) return workflowUndoBlocked();
    if (kind === "plan") {
      const previous = advance.originalPlan;
      if (!previous || array.some(p => p.id === previous.id)) return workflowUndoBlocked();
      array.splice(array.indexOf(task), 1, JSON.parse(JSON.stringify(previous)));
      const items = itemsArrayForDate(key);
      items.splice(items.indexOf(linkedItem), 1);
      item.planId = previous.id;
      // Both changes are persisted together through the normal completion path.
    } else {
      array.splice(array.indexOf(task), 1);
    }
    if (advance.originalMonthly !== undefined) item.showOnMonthly = advance.originalMonthly;
    delete item.flowAdvance;
    persist();
    return true;
  }

  function toggleWorkflowChild(root, child, rootCompleted = false) {
    if (child.done && (rootCompleted || hasFinishedPlanAncestor(root, child))) {
      openModal({ title: "親タスクが完了済みです。先に親タスクの完了を取り消してください。", notice: true });
      return false;
    }
    if (!child.done && (!requireFinishedDescendants(unfinishedPlanDescendantCount(root, child.id)) || !workflowCanAdvance(child))) return false;
    if (child.done && child.flowAdvance) {
      const next = root.children?.find(t => t.flow?.id === child.flowAdvance.id);
      if (!next || !workflowUntouched(next, child.flowAdvance) || planChildrenOf(root, next.id).length) return workflowUndoBlocked();
      captureUndoSnapshot();
      root.children.splice(root.children.indexOf(next), 1);
      delete child.flowAdvance;
    } else if (!child.done) {
      captureUndoSnapshot();
      const next = nextWorkflowTask(child);
      if (next) {
        const successor = { ...next, id: next.flow.id, parentId: child.parentId || null, done: false };
        root.children.splice(root.children.indexOf(child) + 1, 0, successor);
        child.flowAdvance = workflowAdvanceRecord(successor, "child");
      }
    }
    else captureUndoSnapshot();
    child.done = !child.done;
    return true;
  }

  function decorateTaskWorkflow(el, task) {
    if (!task?.flow || task.completed || task.done) return el;
    if (task.flow.waiting) el.classList.add("task-flow-waiting");
    const count = workflowNextTasks(task).length;
    if (count) {
      el.classList.add("task-flow-next");
      // Group the two counters on the right, child first and successor second.
      // Never add a surrounding frame: the original time rectangle is unchanged.
      let group = el.querySelector(":scope > .task-flow-counts");
      if (!group) {
        group = document.createElement("span");
        group.className = "task-flow-counts";
        group.setAttribute("aria-hidden", "true");
        if (el.matches(".cal-plan-block, .plan-arrow-label")) {
          el.prepend(group);
        } else {
          if (el.matches(".mc-event")) {
            const label = document.createElement("span");
            label.className = "mc-flow-label";
            label.textContent = el.textContent;
            el.replaceChildren(label);
          }
          el.appendChild(group);
        }
      }
      let badge = group.querySelector(".task-flow-count-badge");
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "task-flow-count-badge";
        badge.setAttribute("aria-hidden", "true");
        group.appendChild(badge);
      }
      const childBadge = el.querySelector(":scope > .cal-child-count-badge");
      if (childBadge) group.prepend(childBadge);
      badge.dataset.count = String(count);
      badge.title = `次タスク${count}件`;
      const accessible = el.closest(".cal-plan-block") || el;
      const description = (accessible.getAttribute("aria-description") || "").split("、").filter(s => s && !s.startsWith("次タスク"));
      accessible.setAttribute("aria-description", [...description, badge.title].join("、"));
    }
    // CSS-generated content leaves textContent, sorting, drag, export and
    // original plan names unchanged.
    return el;
  }

  function applyWorkflowChoice(task, choice, persist, after) {
    const commit = flow => {
      captureUndoSnapshot();
      task.flow = flow;
      persist();
      renderCalendar();
      if (after) after();
    };
    const current = task.flow ? JSON.parse(JSON.stringify(task.flow)) : { id: workflowNewId(), waiting: false, next: [] };
    if (choice === "waiting") {
      current.waiting = !current.waiting;
      commit(current);
    } else {
      openWorkflowEditor(task.label, current, commit);
    }
  }

  function openWorkflowEditor(label, draft, commit) {
    const modal = document.getElementById("taskWorkflowModal");
    const title = modal.querySelector("h2");
    const rootLabel = document.getElementById("taskWorkflowRoot");
    const waiting = document.getElementById("taskWorkflowWaiting");
    const list = document.getElementById("taskWorkflowSteps");
    const add = document.getElementById("taskWorkflowAdd");
    const save = document.getElementById("taskWorkflowSave");
    const cancel = document.getElementById("taskWorkflowCancel");
    const error = document.getElementById("taskWorkflowError");
    title.textContent = "次タスク・待機";
    rootLabel.textContent = label;
    waiting.checked = !!draft.waiting;
    error.hidden = true;
    modal.hidden = false;
    // Make a local draft; cancel never mutates synced task data.
    draft.next = Array.isArray(draft.next) ? draft.next : [];
    if (!draft.next.length) draft.next.push({id: workflowNewId(), label: "", waiting: false});
    function renderSteps(focusLast = false) {
      list.replaceChildren();
      draft.next.forEach((step, i) => {
        const row = document.createElement("div");
        row.className = "task-workflow-step";
        const input = document.createElement("input");
        input.type = "text";
        input.maxLength = 40;
        input.placeholder = "次タスク名";
        input.setAttribute("aria-label", "次タスク " + (i + 1));
        input.value = step.label;
        input.addEventListener("input", () => { step.label = input.value; error.hidden = true; });
        const controls = document.createElement("div");
        controls.className = "task-workflow-step-controls";
        const waitLabel = document.createElement("label");
        const waitInput = document.createElement("input");
        waitInput.type = "checkbox";
        waitInput.checked = !!step.waiting;
        waitInput.addEventListener("change", () => { step.waiting = waitInput.checked; });
        waitLabel.append(waitInput, document.createTextNode("待機"));
        const del = document.createElement("button");
        del.type = "button";
        del.className = "btn btn-modal-cancel";
        del.textContent = "削除";
        del.setAttribute("aria-label", "次タスク " + (i + 1) + " を削除");
        del.addEventListener("click", () => { draft.next.splice(i, 1); renderSteps(); });
        controls.append(waitLabel, del);
        row.append(input, controls);
        list.appendChild(row);
      });
      if (focusLast) list.lastElementChild?.querySelector("input")?.focus();
    }
    function close() {
      modal.hidden = true;
      add.onclick = save.onclick = cancel.onclick = null;
      modal.removeEventListener("click", backdrop);
      document.removeEventListener("keydown", keydown);
    }
    function backdrop(e) { if (e.target === modal) close(); }
    function keydown(e) { if (e.key === "Escape") { e.preventDefault(); close(); } }
    add.onclick = () => { draft.next.push({id: workflowNewId(), label: "", waiting: false}); renderSteps(true); };
    save.onclick = () => {
      if (draft.next.some(step => !step.label.trim())) { error.hidden = false; return; }
      draft.waiting = waiting.checked;
      draft.next.forEach(step => { step.label = step.label.trim(); });
      close();
      commit(draft);
    };
    cancel.onclick = close;
    modal.addEventListener("click", backdrop);
    document.addEventListener("keydown", keydown);
    renderSteps();
  }

  const somedayChoiceModal = document.getElementById("somedayChoiceModal");
  const somedayChoiceTitle = document.getElementById("somedayChoiceTitle");
  const somedayChoiceEditBtn = document.getElementById("somedayChoiceEditBtn");
  const somedayChoiceAddChildBtn = document.getElementById("somedayChoiceAddChildBtn");
  const somedayChoiceMonthlyBtn = document.getElementById("somedayChoiceMonthlyBtn");
  const somedayChoiceCompleteBtn = document.getElementById("somedayChoiceCompleteBtn");
  const somedayChoiceMemoBtn = document.getElementById("somedayChoiceMemoBtn");
  const somedayChoiceWorkflowBtn = document.getElementById("somedayChoiceWorkflowBtn");
  const somedayChoiceWaitingBtn = document.getElementById("somedayChoiceWaitingBtn");
  const somedayChoiceDeleteBtn = document.getElementById("somedayChoiceDeleteBtn");
  const somedayChoiceCancelBtn = document.getElementById("somedayChoiceCancelBtn");

  function openTaskChoiceModal(task, opts) {
    const showAddChild = !!(opts && opts.showAddChild);
    const showMonthlyToggle = !!(opts && opts.showMonthlyToggle);
    const showComplete = !!(opts && opts.showComplete);
    const showMemo = !!(opts && opts.showMemo);
    const showWorkflow = !task.completed && !task.done;
    return new Promise((resolve) => {
      somedayChoiceTitle.textContent = `「${task.label}」を編集`;
      somedayChoiceAddChildBtn.hidden = !showAddChild;
      somedayChoiceMonthlyBtn.hidden = !showMonthlyToggle;
      somedayChoiceCompleteBtn.hidden = !showComplete;
      somedayChoiceMemoBtn.hidden = !showMemo;
      somedayChoiceWorkflowBtn.hidden = !showWorkflow;
      somedayChoiceWorkflowBtn.textContent = workflowNextTasks(task).length ? "次タスクを編集 (" + workflowNextTasks(task).length + ")" : "次タスクを追加";
      somedayChoiceWaitingBtn.hidden = !showWorkflow;
      somedayChoiceWaitingBtn.textContent = task.flow?.waiting ? "待機を解除" : "待機中にする";
      if (showMonthlyToggle) {
        somedayChoiceMonthlyBtn.textContent = opts.monthlyVisible ? "マンスリーでは非表示" : "マンスリーにもタスクとして表示";
      }
      if (showComplete) {
        somedayChoiceCompleteBtn.textContent = opts.completeLabel || "完了";
      }
      if (showMemo) {
        somedayChoiceMemoBtn.textContent = task.memo ? "メモを編集" : "メモ追加";
      }
      somedayChoiceModal.hidden = false;

      function cleanup(result) {
        somedayChoiceModal.hidden = true;
        somedayChoiceEditBtn.removeEventListener("click", onEdit);
        somedayChoiceAddChildBtn.removeEventListener("click", onAddChild);
        somedayChoiceMonthlyBtn.removeEventListener("click", onMonthlyToggle);
        somedayChoiceCompleteBtn.removeEventListener("click", onComplete);
        somedayChoiceMemoBtn.removeEventListener("click", onMemo);
        somedayChoiceWorkflowBtn.removeEventListener("click", onWorkflow);
        somedayChoiceWaitingBtn.removeEventListener("click", onWaiting);
        somedayChoiceDeleteBtn.removeEventListener("click", onDelete);
        somedayChoiceCancelBtn.removeEventListener("click", onCancel);
        somedayChoiceModal.removeEventListener("pointerdown", onBackdrop);
        resolve(result);
      }
      // A task drag-handle opens this dialog from pointerup. Some mobile
      // browsers still dispatch the compatibility click at the same screen
      // position, which can now be over a dialog action (even "完了" or
      // "削除"). Require a new pointerdown within this dialog before accepting
      // a pointer click. Keyboard/accessibility-generated clicks remain valid.
      let dialogPointerPressed = false;
      function choose(event, result) {
        if (event.detail !== 0 && !dialogPointerPressed) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        cleanup(result);
      }
      function onEdit(event) {
        choose(event, "edit");
      }
      function onAddChild(event) {
        choose(event, "addChild");
      }
      function onMonthlyToggle(event) {
        choose(event, "toggleMonthly");
      }
      function onComplete(event) {
        choose(event, "complete");
      }
      function onMemo(event) {
        choose(event, "memo");
      }
      function onWorkflow(event) { choose(event, "workflow"); }
      function onWaiting(event) { choose(event, "waiting"); }
      function onDelete(event) {
        choose(event, "delete");
      }
      function onCancel(event) {
        choose(event, null);
      }
      function onBackdrop(e) {
        if (e.target === somedayChoiceModal) cleanup(null);
        else dialogPointerPressed = true;
      }

      somedayChoiceEditBtn.addEventListener("click", onEdit);
      somedayChoiceAddChildBtn.addEventListener("click", onAddChild);
      somedayChoiceMonthlyBtn.addEventListener("click", onMonthlyToggle);
      somedayChoiceCompleteBtn.addEventListener("click", onComplete);
      somedayChoiceMemoBtn.addEventListener("click", onMemo);
      somedayChoiceWorkflowBtn.addEventListener("click", onWorkflow);
      somedayChoiceWaitingBtn.addEventListener("click", onWaiting);
      somedayChoiceDeleteBtn.addEventListener("click", onDelete);
      somedayChoiceCancelBtn.addEventListener("click", onCancel);
      // Use a new physical press, not the compatibility mousedown generated
      // by the same touch release which opened this modal.
      somedayChoiceModal.addEventListener("pointerdown", onBackdrop);
    });
  }

  function renameSomedayTask(task) {
    openNameModal(task.label).then((name) => {
      if (name === null) return;
      const label = name.trim();
      if (!label) return;
      captureUndoSnapshot();
      task.label = label;
      saveSomeday();
      renderSomedayList();
    });
  }

  // Removes a task and every descendant beneath it (子/孫/ひ孫), unlike
  // removeSomedayTaskPromotingChildren which detaches them to survive as
  // new top-level tasks instead.
  function removeSomedayTaskAndDescendants(id) {
    const idsToRemove = new Set([id]);
    let added = true;
    while (added) {
      added = false;
      someday.forEach((t) => {
        if (t.parentId && idsToRemove.has(t.parentId) && !idsToRemove.has(t.id)) {
          idsToRemove.add(t.id);
          added = true;
        }
      });
    }
    someday = someday.filter((t) => !idsToRemove.has(t.id));
  }

  const somedayDeleteChildrenModal = document.getElementById("somedayDeleteChildrenModal");
  const somedayDeleteKeepChildrenBtn = document.getElementById("somedayDeleteKeepChildrenBtn");
  const somedayDeleteAllBtn = document.getElementById("somedayDeleteAllBtn");
  const somedayDeleteChildrenCancelBtn = document.getElementById("somedayDeleteChildrenCancelBtn");

  function openSomedayDeleteChildrenModal() {
    return new Promise((resolve) => {
      somedayDeleteChildrenModal.hidden = false;

      function cleanup(result) {
        somedayDeleteChildrenModal.hidden = true;
        somedayDeleteKeepChildrenBtn.removeEventListener("click", onKeep);
        somedayDeleteAllBtn.removeEventListener("click", onAll);
        somedayDeleteChildrenCancelBtn.removeEventListener("click", onCancel);
        somedayDeleteChildrenModal.removeEventListener("mousedown", onBackdrop);
        resolve(result);
      }
      function onKeep() {
        cleanup("keep");
      }
      function onAll() {
        cleanup("all");
      }
      function onCancel() {
        cleanup(null);
      }
      function onBackdrop(e) {
        if (e.target === somedayDeleteChildrenModal) onCancel();
      }

      somedayDeleteKeepChildrenBtn.addEventListener("click", onKeep);
      somedayDeleteAllBtn.addEventListener("click", onAll);
      somedayDeleteChildrenCancelBtn.addEventListener("click", onCancel);
      somedayDeleteChildrenModal.addEventListener("mousedown", onBackdrop);
    });
  }

  // A leaf task deletes outright. A parent task (has its own subtasks) asks
  // first whether to keep the subtree (detached to top-level) or drop the
  // whole branch.
  function confirmDeleteSomedayTask(task) {
    if (!isParentTask(task.id)) {
      captureUndoSnapshot();
      removeSomedayTaskPromotingChildren(task.id);
      saveSomeday();
      renderSomedayList();
      return;
    }
    openSomedayDeleteChildrenModal().then((choice) => {
      if (choice === "keep") {
        captureUndoSnapshot();
        removeSomedayTaskPromotingChildren(task.id);
      } else if (choice === "all") {
        captureUndoSnapshot();
        removeSomedayTaskAndDescendants(task.id);
      } else {
        return;
      }
      saveSomeday();
      renderSomedayList();
    });
  }

  // Shared by a leaf task's tap and an already-expanded parent's tap alike,
  // so either one offers the same 変更修正/子タスク追加/削除 choice instead
  // of a parent tap ever forcing straight into rename.
  function promptSomedayEditOrAddChild(task, depth) {
    // 子を持つ親の完了は、子孫がすべて完了した後だけ許可する。
    const showComplete = true;
    openTaskChoiceModal(task, { showAddChild: depth < SOMEDAY_MAX_DEPTH, showComplete, showMemo: true }).then((choice) => {
      if (choice === "workflow" || choice === "waiting") {
        applyWorkflowChoice(task, choice, saveSomeday, null);
      } else if (choice === "edit") {
        renameSomedayTask(task);
      } else if (choice === "addChild") {
        openNameModal("", (SOMEDAY_CHILD_LABELS[depth] || "子タスク名を入力")).then((name) => {
          if (name === null) return;
          const label = name.trim();
          if (!label) return;
          captureUndoSnapshot();
          someday.push({ id: `someday_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, label, parentId: task.id });
          saveSomeday();
          collapseAllDrilldowns();
          activateSomedayChain(depth, task.id);
          renderSomedayList();
        });
      } else if (choice === "memo") {
        openMemoModal(task.memo).then((text) => {
          if (text === null) return;
          captureUndoSnapshot();
          const trimmed = text.trim();
          if (trimmed) task.memo = trimmed;
          else delete task.memo;
          saveSomeday();
          renderSomedayList();
        });
      } else if (choice === "complete") {
        completeSomedayTask(task);
      } else if (choice === "delete") {
        confirmDeleteSomedayTask(task);
      }
    });
  }

  // いつか系タスクの完了は、スケジュールへドラッグした時と同じ「階層から
  // 外れて今日のitemになる」変換 — ただしplanIdは持たず、completed:trueで
  // 今日のログにだけ実績として残る(今日のロールオーバーで消える)。
  function completeSomedayTask(task) {
    if (!requireFinishedDescendants(tasklistSomedayFamily(task).length - 1) || !workflowCanAdvance(task)) return;
    captureUndoSnapshot();
    const sourceIndex = someday.indexOf(task);
    const sourceTask = JSON.parse(JSON.stringify(task));
    const parent = task.parentId && someday.find(t => t.id === task.parentId);
    someday = someday.filter((t) => t.id !== task.id);
    const item = Object.assign(freshItem(task.label), taskTimerLink(task));
    const next = nextWorkflowTask(task);
    if (next) {
      const successor = { ...next, id: next.flow.id, parentId: task.parentId || null };
      someday.splice(Math.max(0, sourceIndex), 0, successor);
      item.flowAdvance = workflowAdvanceRecord(successor, "someday");
    }
    saveSomeday();
    item.completed = true;
    item.tasklistSource = { kind: "someday", index: sourceIndex, task: sourceTask };
    recordTasklistCompletion(item, todayStr(), parent?.label || "");
    ensureItemsArrayForDate(state.day).push(item);
    sortItemsByPlan(state.day);
    persistItemsForDate(state.day);
    refreshTimerIfShowing(state.day);
    vibrate(20);
    renderCalendar();
  }

  // Regular tasks (ログ行/時間未定のタスク) never have subtasks of their
  // own, so this is always 変更修正/マンスリー表示切替/完了/削除 — no
  // addChild, no keep-vs-delete-all follow-up.
  function promptRegularTaskEdit(dateStr, item) {
    openTaskChoiceModal(item, {
      showAddChild: !item.completed && (!item.priority || !!item.children?.length),
      showMonthlyToggle: true,
      monthlyVisible: !!item.showOnMonthly,
      showComplete: true,
      completeLabel: item.completed ? "完了を取り消す" : "完了",
      showMemo: true,
    }).then((choice) => {
      if (choice === "workflow" || choice === "waiting") {
        applyWorkflowChoice(item, choice, () => persistItemsForDate(dateStr), null);
      } else if (choice === "edit") {
        openNameModal(item.label).then((name) => {
          if (name === null) return;
          const label = name.trim();
          if (!label) return;
          captureUndoSnapshot();
          item.label = label;
          updateTasklistCompletionLabel(item);
          if (item.tasklistCompletionId) saveState();
          if (item.planId) {
            const plan = plansForDate(dateStr).find((p) => p.id === item.planId);
            if (plan) {
              plan.label = label;
              savePlans();
            }
          }
          persistItemsForDate(dateStr);
          refreshTimerIfShowing(dateStr);
          renderCalendar();
        });
      } else if (choice === "memo") {
        openMemoModal(item.memo).then((text) => {
          if (text === null) return;
          captureUndoSnapshot();
          const trimmed = text.trim();
          if (trimmed) item.memo = trimmed;
          else delete item.memo;
          persistItemsForDate(dateStr);
          renderCalendar();
        });
      } else if (choice === "addChild") {
        openNameModal("", PLAN_CHILD_LABELS[0]).then(name => {
          if (!name?.trim()) return;
          captureUndoSnapshot();
          addPlanChildToTree(item, null, name.trim());
          persistItemsForDate(dateStr);
          collapseAllDrilldowns();
          activeTodayTask = { dateStr, item };
          renderCalendar();
        });
      } else if (choice === "toggleMonthly") {
        toggleShowOnMonthly(dateStr, item);
      } else if (choice === "complete") {
        toggleItemCompleted(dateStr, item);
      } else if (choice === "delete") {
        deleteTaskItem(dateStr, item);
      }
    });
  }

  // 完了は削除と違い、記録として残す(その日のうちはログにチェック済みで
  // 表示され続け、次のロールオーバーで消える — rolloverIfNeeded参照)。
  // 最優先からは外れるが、スケジュール済み(planId)はそのまま — グリッド
  // のブロックは残り、インクに応じた完了表示になる。既に完了済み
  // なら逆に取り消して現役へ戻す。
  function toggleItemCompleted(dateStr, item) {
    const sourcePlan = item.planId && plansForDate(dateStr).find(p => p.id === item.planId);
    if (!item.completed && !workflowCanAdvance(sourcePlan || item)) return false;
    if (item.completed && item.tasklistSource?.kind === "someday") {
      const parentId = item.tasklistSource.task.parentId;
      if (parentId && !someday.some(t => t.id === parentId) &&
          completedSourceItems("someday").some(t => t.tasklistSource.task.id === parentId)) {
        openModal({ title: "親タスクが完了済みです。先に親タスクの完了を取り消してください。", notice: true });
        return false;
      }
    }
    captureUndoSnapshot();
    if (item.completed) {
      if (item.flowAdvance && !undoWorkflowSuccessor(item)) return false;
      if (item.tasklistSource) {
        const source = item.tasklistSource;
        const restored = { ...source.task, label: item.label };
        if (source.kind === "someday") {
          if (restored.parentId && !someday.some(t => t.id === restored.parentId)) restored.parentId = null;
          if (!someday.some(t => t.id === restored.id)) someday.splice(Math.max(0, source.index), 0, restored);
          saveSomeday();
        } else if (source.kind === "weekly") {
          const week = source.weekStart < mondayOfWeek(state.day) ? mondayOfWeek(state.day) : source.weekStart;
          ensureItemsArrayForWeek(week).splice(Math.max(0, source.index), 0, restored);
          persistItemsForWeek(week);
        }
        forgetTasklistCompletion(item);
        const items = itemsArrayForDate(dateStr);
        const index = items.indexOf(item);
        if (index >= 0) items.splice(index, 1);
        persistItemsForDate(dateStr);
        saveState();
        refreshTimerIfShowing(dateStr);
        vibrate(20);
        renderCalendar();
        return;
      }
      forgetTasklistCompletion(item);
      // 完了にした時点でpriorityを一旦手放していたので、取り消す際は
      // その時の状態を読み戻す — でないと元々最優先だったタスクが、
      // 完了取り消し後は最優先から抜け落ちてただの今日中になってしまう
      // (スケジュール済みはplanId/planをそもそも手放していないので、
      // ここで特に何もしなくてもグリッドの元の場所へ戻る)。
      item.priority = !!item.wasPriorityBeforeCompleted;
      delete item.wasPriorityBeforeCompleted;
      item.completed = false;
    } else {
      stopIfRunning(item);
      // スケジュール済みのplanId/planはそのまま残す — グリッドのブロック
      // 自体は消さず、インクに応じた完了表示に切り替える
      // (renderCalendarのブロック描画側でcompletedを見て切り替える)。
      if (!item.planId) item.tasklistCompletedIndex = itemsArrayForDate(dateStr)
        .filter(it => !it.completed && !it.planId && !!it.priority === !!item.priority).indexOf(item);
      item.wasPriorityBeforeCompleted = item.priority;
      item.priority = false;
      item.completed = true;
      if (greenTaskItem(dateStr, item)) recordTasklistCompletion(item);
      advanceDayWorkflow(dateStr, item);
    }
    sortItemsByPlan(dateStr);
    persistItemsForDate(dateStr);
    saveState();
    refreshTimerIfShowing(dateStr);
    vibrate(20);
    renderCalendar();
  }

  // タスク自身が原則マンスリーに出ない方針の例外を、ウィークリー/デイリー
  // 側からタスクをタップして手動でオン/オフする経路。
  function toggleShowOnMonthly(dateStr, item) {
    captureUndoSnapshot();
    item.showOnMonthly = !item.showOnMonthly;
    persistItemsForDate(dateStr);
    refreshTimerIfShowing(dateStr);
    refreshAllMonthlyContent();
  }

  // Deletes a regular task outright: drops its plan block (if any) along
  // with the item itself, rather than the more conservative "unschedule"
  // flow elsewhere that keeps the item when it already has recorded time.
  function deleteTaskItem(dateStr, item) {
    captureUndoSnapshot();
    if (item.completed) { forgetTasklistCompletion(item); saveState(); }
    if (item.planId) removePlan(dateStr, item.planId);
    const items = itemsArrayForDate(dateStr);
    const idx = items.indexOf(item);
    if (idx >= 0) items.splice(idx, 1);
    persistItemsForDate(dateStr);
    refreshTimerIfShowing(dateStr);
    renderCalendar();
  }

  // --- 最優先タスク欄(デイリーページ限定): いつか/子/孫/ひ孫の末端タスク
  // をここへドロップすると、階層から外れてフラットな1件として移ってくる。
  // 通常のitem(priority:trueのフラグ付き、planIdなし)として保存される
  // ので、ログでの並び順(最優先→スケジュール済み→今日中)の対象になる。
  // 子タスク追加のような掘り下げは無いが、チップの操作自体はいつかと同じ
  // (タップ=変更修正/マンスリー切替/削除の三択、長押し→ドラッグ=このトレイ
  // 内での並べ替え、縦ドラッグ=グリッドへドロップしてスケジュール、または
  // いつかトレイへ落として一段フラットな最優先タスクをいつかタスクへ戻す)
  // — 詳細はstartTrayItemDrag以下を参照。 ---

  function renderPriorityBox() {
    const dateStr = weekAnchor;
    const tasks = itemsArrayForDate(dateStr).filter(it => it.priority && !it.completed);
    calendarPriorityBox.hidden = !tasks.length || !!selectedPlanId;
    calendarPriorityList.innerHTML = "";
    tasks.forEach(item => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "cal-unplanned-chip";
      chip.trayItem = item;
      const label = document.createElement("span");
      label.className = "cal-unplanned-chip-label";
      label.textContent = labelOf(item, "繰越タスク");
      chip.appendChild(label);
      const children = planChildrenOf(item, null).filter(child => !child.done);
      if (children.length) appendTasklistChildCountBadge(chip, children.length);
      chip.addEventListener("pointerdown", e => startTrayItemDrag(e, chip, item, dateStr, "cal-unplanned-chip", "繰越タスク"));
      decorateTaskWorkflow(chip, item);
      calendarPriorityList.appendChild(chip);
    });
  }

  // デイリーの「今日中」トレイに直接タスクを追加する — これまでは他の
  // 経路(ログの＋タスクの追加など)で作ったplanId/priorityなしのitemが
  // 結果的にここへ並ぶだけで、専用の追加ボタンが無かった。
  async function addUnscheduledTask(dateStr) {
    const name = await openNameModal("");
    if (name === null) return;
    const label = name.trim();
    if (!label) return;
    captureUndoSnapshot();
    const item = freshItem(label);
    ensureItemsArrayForDate(dateStr).push(item);
    sortItemsByPlan(dateStr);
    persistItemsForDate(dateStr);
    refreshTimerIfShowing(dateStr);
    renderCalendar();
  }

  // 「今週中」欄: いつか(無期限・階層あり)と今日中(その日限定・フラット)
  // の中間の置き場として、その週限定・フラットなタスク一覧を持つ。
  // 現在表示中の週(ウィークリーはweekAnchor自身が既に月曜日、デイリーは
  // 表示中の日を含む週の月曜日)をキーに使う。
  function currentWeekStartKey() {
    return mondayOfWeek(weekAnchor);
  }

  // 今週中で個別にタップしてドリルダウン中(子孫を専用行に表示中)の
  // アイテム。いつかのactiveSomedayIds同様、常に高々1件だけがアクティブ
  // (別のタスクをタップすると差し替わる)。thisWeekTasks[weekStart]の
  // 各アイテムはオブジェクトの参照が再レンダーをまたいで保たれる
  // (persistItemsForWeekはJSONへ書き出すだけで、メモリ上のオブジェクト
  // 自体は差し替えない)ので、idを新設せずオブジェクト参照そのものを
  // キーにできる。ページ間・週の切り替えをまたいでも保持する必要は無い
  // セッション限りの表示状態。
  let activeThisWeekItem = null;
  let activeTodayTask = null;

  // 今日中/今週中トレイを実際に横スワイプでスクロールした直後、指を
  // 離した座標がスクロールでチップごと動いてしまいトレイの外(何も無い
  // 背景)に来ることがある。その場合ブラウザは本物のclickイベントを
  // そこへ発火してしまい、下のdocumentクリックリスナーから見ると「よそを
  // タップした」ように見えて、ただスクロールしただけなのに展開が
  // 畳まれてしまう。onTrayItemDragEnd側でスクロールと確定した直後に
  // このフラグを立てて、直後の1回だけそのクリックを無視する。
  let suppressNextOutsideTapCollapse = false;

  // 今週中のドリルダウン展開(と、いつかの子孫展開)を閉じる共通処理。
  // 通常はdocument全体のclickリスナー(下記)から呼ばれるが、予定ブロック
  // のタップのように、ネイティブなclickイベントを経由せず独自の
  // pointerdown/upで「タップ」を判定している(かつpointerdown側で
  // preventDefault()しているため、その後ブラウザが本来出すはずの
  // click自体が発火しない)箇所は、document側のリスナーでは検知できない
  // ので、そこから直接この関数を呼ぶ必要がある。
  function collapseAllDrilldowns() {
    collapseTodayDrilldown();
    collapseSomedaySubtaskLayers();
    if (activeThisWeekItem) {
      activeThisWeekItem = null;
      renderThisWeekTray();
    }
  }

  // 子タスクを抱えたチップをタップした時の処理。いつかの
  // handleSomedayChipTap(isParentTaskの分岐)と同じ仕様: まだ展開して
  // いない別のタスクなら展開し、既に展開中の(今アクティブな)タスク
  // 自身を再タップした場合は折りたたむのではなく、名前などの編集
  // モーダルを開く(子タスク追加もここから)。全展開中は「今どれか1件
  // だけ展開中」という状態自体が無いので、常に編集モーダルへ直接進む
  // (いつかのsomedayExpandAllガードと同じ)。
  function handleThisWeekParentTap(weekStart, item) {
    if (!thisWeekExpandAll && activeThisWeekItem !== item) {
      // 新しく別の今週中タスクを展開する時は、いつか側で開いている
      // ドリルダウンがあれば一緒に畳む(同時に2箇所が展開されたままに
      // ならないようにする)
      collapseTodayDrilldown();
      collapseSomedaySubtaskLayers();
      activeThisWeekItem = item;
      renderThisWeekTray();
      return;
    }
    promptWeeklyTaskEdit(weekStart, item);
  }

  // 子タスクを持たないチップをタップした時の処理。いつかの
  // handleSomedayChipTap(depth===0の無関係な葉タスクをタップした場合の
  // 分岐)と同じ考え方: 他のタスクの子孫をドリルダウン表示中なら、この
  // タスク自身の編集モーダルは開かず、まずその展開を閉じるだけにする
  // (タップ1回で「よそ見していた展開を閉じつつ、意図と違う編集画面が
  // 開いてしまう」のを防ぐ)。今週中自身だけでなく、いつか側が展開中の
  // 場合も同様に畳む。何も展開していない時だけ、通常通り編集モーダルを
  // 開く。全展開中は「今どれか1件だけ展開中」という状態自体が無いので
  // 対象外(いつかの!somedayExpandAllガードと同じ)。
  function handleThisWeekLeafTap(weekStart, item) {
    if (!thisWeekExpandAll && (activeTodayTask || activeThisWeekItem || activeSomedayIds.some((id) => id))) {
      collapseAllDrilldowns();
      return;
    }
    promptWeeklyTaskEdit(weekStart, item);
  }

  // 今週中チップの「実質タップ」を一元的に処理する — 子タスクを抱えた
  // チップなら展開/折りたたみの切り替え、そうでなければ
  // handleThisWeekLeafTap。指の揺れでpendingのまま最後まで留まらず
  // schedule/scroll等へ倒れてしまった場合の各フォールバックからも、
  // 素直なタップ(pendingフェーズ)からも、ここへ集約する。
  function handleThisWeekTapLikeRelease(weekStart, item) {
    if (item.children && item.children.length) handleThisWeekParentTap(weekStart, item);
    else handleThisWeekLeafTap(weekStart, item);
  }

  // 今週中の1アイテム分のチップ本体(通常表示/全展開どちらでも使う)。
  // 子タスクを抱えている場合は、いつかの親チップと同じ「色付き・四角
  // 寄りの枠」にして、コンテナであることが一目で分かるようにする
  // (今週中はいつかと違い家系が複数無いので、家系ごとの色分けは不要 —
  // 常に共通のaccent色で塗る)。
  // 連結線描画(drawThisWeekConnectorLines)がルートチップを探すための
  // 固定id。今週中アイテム自身はsomeday/plan.childrenのようなidを
  // 持たないため、子タスク側のidと衝突しないこの文字列で代用する。
  const THISWEEK_ROOT_NODE_ID = "__thisweek_root__";

  // tagAsRoot: このチップにTHISWEEK_ROOT_NODE_IDを付けて連結線の起点に
  // するかどうか。全展開中は各アイテムがそれぞれ専用のfamilyラッパー内で
  // 完結しているので常にtrue(同じidが複数あってもラッパーごとに探すため
  // 衝突しない)。通常のドリルダウン中は、今週中の行全体を1つの範囲として
  // 探すため、今アクティブな1件だけに付ける(でないと最初に見つかった
  // 無関係なチップに繋がってしまう)。
  function createThisWeekChip(item, weekStart, tagAsRoot) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "cal-unplanned-chip";
    chip.trayItem = item;
    if (tagAsRoot) chip.dataset.thisweekNodeId = THISWEEK_ROOT_NODE_ID;
    const directChildCount = item.children ? item.children.filter((c) => !c.parentId).length : 0;
    if (directChildCount > 0) chip.classList.add("parent");
    if (item === activeThisWeekItem) chip.classList.add("active-parent");
    const label = document.createElement("span");
    label.className = "cal-unplanned-chip-label";
    label.textContent = labelOf(item, "今週中タスク");
    chip.appendChild(label);
    if (directChildCount > 0) {
      const badge = document.createElement("span");
      badge.className = "cal-child-count-badge";
      badge.dataset.count = String(directChildCount);
      chip.appendChild(badge);
    }
    // 子タスクを抱えたチップは、タップ(=移動を伴わない指離し)すると
    // 編集モーダルではなく子孫の展開/折りたたみを切り替える(いつかの
    // 親チップをタップすると掘り下げるのと同じ考え方) — 実際の切り替え
    // 自体はonTrayItemDragEndの"pending"フェーズで行う。
    chip.addEventListener("pointerdown", (e) => startTrayItemDrag(e, chip, item, weekStart, "cal-unplanned-chip", "今週中タスク", "week"));
    decorateTaskWorkflow(chip, item);
    return chip;
  }

  // 子/孫/ひ孫の共通チップ。利用する画面側で編集操作を結び付ける。
  function createThisWeekChildChip(child, rootItem) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "cal-unplanned-chip";
    chip.style.cursor = "default";
    chip.dataset.thisweekNodeId = child.id;
    chip.classList.toggle("cal-plan-child-chip-done", !!child.done);
    const kids = planChildrenOf(rootItem, child.id);
    if (kids.length) chip.classList.add("parent");
    const label = document.createElement("span");
    label.className = "cal-unplanned-chip-label";
    label.textContent = child.label || "子タスク";
    chip.appendChild(label);
    if (kids.length) {
      const badge = document.createElement("span");
      badge.className = "cal-child-count-badge";
      badge.dataset.count = String(kids.length);
      chip.appendChild(badge);
    }
    decorateTaskWorkflow(chip, child);
    return chip;
  }

  // タスクページの予定の樹形図: タップで予定詳細と同じ編集選択肢を開く。
  function createTasklistPlanDescendantChip(dateStr, plan, child, depth) {
    const chip = createThisWeekChildChip(child, plan);
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      vibrate(10);
      openTasklistPlanChildEdit(dateStr, plan, child, depth);
    });
    return attachTasklistStopwatch(chip, child, savePlans, !!child.done);
  }

  // タスクページの今週中の樹形図専用(上のcreateTasklistPlanDescendantChip
  // と同じ考え方)。
  function createTasklistThisWeekDescendantChip(weekStart, item, child, depth) {
    const chip = createThisWeekChildChip(child, item);
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      vibrate(10);
      promptTasklistThisWeekChildEdit(weekStart, item, child, depth);
    });
    return attachTasklistStopwatch(chip, child, () => persistItemsForWeek(weekStart), !!child.done);
  }

  // デイリー(両配置)・ウィークリーでも子孫を直接編集できる。
  // 子孫は独立したドラッグ対象にせず、親と一緒に予定へ運ぶ。
  // タップ専用なので右側のタスク枠では通常の縦スクロールも許可する。
  function createCalendarThisWeekDescendantChip(weekStart, item, child, depth) {
    return createCalendarUnscheduledDescendantChip(item, child, depth, () => promptTasklistThisWeekChildEdit(weekStart, item, child, depth));
  }

  function createCalendarUnscheduledDescendantChip(item, child, depth, edit) {
    const chip = createThisWeekChildChip(child, item);
    chip.style.cursor = "pointer";
    chip.style.touchAction = "pan-x pan-y";
    // A parent opens the drilldown on pointerup, before the browser's
    // compatibility click. That trailing click can land on a newly
    // rendered descendant. Require a real new press on this exact chip.
    let press = null;
    chip.addEventListener("pointerdown", (e) => {
      if (e.isPrimary !== false && e.button === 0) {
        press = { id: e.pointerId, x: e.clientX, y: e.clientY };
      }
    });
    const checkMove = (e) => {
      if (press?.id === e.pointerId &&
          Math.hypot(e.clientX - press.x, e.clientY - press.y) > PLAN_MOVE_TOLERANCE) press = null;
    };
    chip.addEventListener("pointermove", checkMove);
    chip.addEventListener("pointerup", checkMove);
    chip.addEventListener("pointercancel", () => { press = null; });
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      if (e.detail !== 0 && !press) return;
      press = null;
      vibrate(10);
      edit();
    });
    return chip;
  }

  // Reserve a non-overlapping interval of leaf columns for each subtree.
  // Flat depth rows can otherwise place one parent's centre over another
  // parent's children, making their horizontal connector spines merge.
  function buildThisWeekChildrenTree(item, weekStart) {
    return buildTaskChildrenGrid(planChildrenOf(item, null), child => planChildrenOf(item, child.id),
      (child, depth) => createCalendarThisWeekDescendantChip(weekStart, item, child, depth), PLAN_CHILD_MAX_DEPTH);
  }

  function buildTaskChildrenGrid(roots, children, createChip, maxDepth) {
    const wrap = document.createElement("div");
    wrap.className = "cal-thisweek-children-grid";
    let nextColumn = 1;
    function appendSubtree(child, depth) {
      const first = nextColumn;
      const chip = createChip(child, depth);
      wrap.appendChild(chip);
      const kids = depth < maxDepth ? children(child) : [];
      if (kids.length) kids.forEach(kid => appendSubtree(kid, depth + 1));
      else nextColumn++;
      chip.style.gridRow = String(depth);
      chip.style.gridColumn = first + " / " + nextColumn;
      chip.style.setProperty("--thisweek-depth", String(depth - 1));
      if (depth > 3) wrap.classList.add("deep-tree");
      if (depth >= 5) {
        const label = chip.querySelector?.(".cal-unplanned-chip-label");
        if (label) label.dataset.treeDepth = String(depth);
      }
    }
    roots.forEach(child => appendSubtree(child, 1));
    return wrap;
  }

  // ルート(アイテム自身、id=THISWEEK_ROOT_NODE_ID)→直接の子、および
  // 子を持つ子孫それぞれ→その子、という親子ペアを全て集める
  // (planConnectorPairsに「ルート→直接の子」のペアを1つ足しただけ)。
  function thisWeekConnectorPairs(item) {
    const pairs = [];
    const directChildren = planChildrenOf(item, null);
    if (directChildren.length) pairs.push({ parentId: THISWEEK_ROOT_NODE_ID, children: directChildren });
    (item.children || []).forEach((node) => {
      const kids = planChildrenOf(item, node.id);
      if (kids.length) pairs.push({ parentId: node.id, children: kids });
    });
    return pairs;
  }

  // 今週中の展開表示専用の連結線描画。親が上・子がすぐ下という縦積みの
  // レイアウトなので、幾何はdrawSomedayTreeConnectorLinesのisVertical=
  // false相当(幹を下に伸ばし、横の梁から各子へ短く下ろす)と同じ形。
  // lineHostElは実際に線(.someday-branch-line)を追加する場所・座標の
  // 基準(position:relativeであること)、scopeElはチップ検索の範囲
  // (THISWEEK_ROOT_NODE_IDは複数の家族で使い回すため、家族ごとに範囲を
  // 絞らないと最初に見つかった無関係なチップに繋がってしまう)。通常の
  // ドリルダウン中は専用行(親チップは別の行にあるので両方を含む
  // .calendar/.pageまるごと)がその両方を兼ね、全展開のツリー表示中は
  // 家族ごとのdisplay:contentsラッパー(位置は持たないのでscopeElのみに
  // 使う)と、実際に箱を持つツリー全体(lineHostEl/rootEl)とで役割を
  // 分ける。
  // 呼び出し側で(複数回呼ばれる場合は最初の1回だけ)lineHostElの既存の
  // 線を消してから呼ぶこと — ここでは消さない(全展開ツリーは家族ごとに
  // 別々に呼ばれるため、ここで毎回消すと前の家族の線を消してしまう)。
  function drawThisWeekConnectorLines(lineHostEl, rootEl, scopeEl, pairs, clip = null, attr = "data-thisweek-node-id") {
    if (!pairs.length) return;
    const rootRect = rootEl.getBoundingClientRect();
    const half = SOMEDAY_BRANCH_LINE_W / 2;
    pairs.forEach(({ parentId, children }) => {
      const parentChip = scopeEl.querySelector(`[${attr}="${parentId}"]`);
      const childChips = children.map((c) => scopeEl.querySelector(`[${attr}="${c.id}"]`)).filter(Boolean);
      if (!parentChip || !childChips.length) return;
      const parentRect = parentChip.getBoundingClientRect();
      const childRects = childChips.map((el) => el.getBoundingClientRect());

      // Only the root fan-out crosses two independent scroll containers.
      // Clip its anchors to those viewports; all other branches are inside
      // the same scrollable grid and move with their own chips.
      const anchorX = (rect, bounds) => {
        const x = rect.left + rect.width / 2;
        return (bounds ? Math.max(bounds.left, Math.min(bounds.right, x)) : x) - rootRect.left;
      };
      const parentX = anchorX(parentRect, clip?.parent);
      const stemTop = parentRect.bottom - rootRect.top;
      const childAnchors = childRects.map((r) => ({
        x: anchorX(r, clip?.children),
        top: r.top - rootRect.top,
      }));
      const branchY = Math.max(stemTop + 2, Math.min(...childAnchors.map((a) => a.top)) - SOMEDAY_BRANCH_GAP);
      const allX = [parentX, ...childAnchors.map((a) => a.x)];

      addSomedayBranchLine(lineHostEl, parentX - half, stemTop, SOMEDAY_BRANCH_LINE_W, branchY - stemTop);
      addSomedayBranchLine(lineHostEl, Math.min(...allX), branchY - half, Math.max(...allX) - Math.min(...allX), SOMEDAY_BRANCH_LINE_W);
      childAnchors.forEach((a) => {
        addSomedayBranchLine(lineHostEl, a.x - half, branchY, SOMEDAY_BRANCH_LINE_W, a.top - branchY);
      });
    });
  }

  // 全展開表示: いつかの全展開ツリー(renderSomedayTreeInto/isVertical=
  // false)と同じ、CSS Gridで「列=アイテム・行=深さ」に並べる方式。
  // 各アイテムは深さ0(自分自身)のセルを必ず持ち、子孫がいる分だけ
  // 深さ1〜3のセルを追加する。家族(1アイテム分のセル一式)は
  // display:contentsのラッパーで束ね、グリッドのレイアウトには影響
  // させずに連結線描画の検索範囲としてだけ使う(THISWEEK_ROOT_NODE_ID
  // は全家族で使い回す値なので、範囲を絞らないと最初に見つかった
  // 無関係なチップに繋がってしまうため)。
  function buildThisWeekTreeInto(listEl, items, weekStart) {
    listEl.innerHTML = "";
    if (!items.length) {
      const empty = document.createElement("span");
      empty.className = "calendar-unplanned-empty";
      empty.textContent = "なし";
      listEl.appendChild(empty);
      return;
    }
    // 子を持つタスクを先に並べる(いつかのsortSomedayChildrenForTreeと
    // 同じ考え方) — 元の相対順は保つ安定ソート。
    const ordered = [...items].sort((a, b) => {
      const bHas = b.children && b.children.length ? 1 : 0;
      const aHas = a.children && a.children.length ? 1 : 0;
      return bHas - aHas;
    });
    const families = [];
    ordered.forEach((item, familyIndex) => {
      const familyWrap = document.createElement("div");
      familyWrap.className = "cal-thisweek-tree-family";
      listEl.appendChild(familyWrap);

      const rootCell = document.createElement("div");
      rootCell.className = "cal-thisweek-tree-cell";
      rootCell.style.gridColumn = String(familyIndex + 1);
      rootCell.style.gridRow = "1";
      familyWrap.appendChild(rootCell);
      rootCell.appendChild(createThisWeekChip(item, weekStart, true));

      for (let depth = 1; depth <= PLAN_CHILD_MAX_DEPTH; depth++) {
        const nodes = planChildrenAtDepth(item, depth);
        if (!nodes.length) break;
        const cell = document.createElement("div");
        cell.className = "cal-thisweek-tree-cell";
        cell.style.gridColumn = String(familyIndex + 1);
        cell.style.gridRow = String(depth + 1);
        familyWrap.appendChild(cell);
        nodes.forEach((child) => cell.appendChild(createCalendarThisWeekDescendantChip(weekStart, item, child, depth)));
      }
      families.push({ familyWrap, item });
    });
    // レイアウト確定後(チップの実際の位置が定まった1フレーム後)に
    // 連結線を引く — buildPlanChildrenSectionと同じ考え方。
    requestAnimationFrame(() => {
      listEl.querySelectorAll(".someday-branch-line").forEach((el) => el.remove());
      families.forEach(({ familyWrap, item }) => {
        drawThisWeekConnectorLines(listEl, listEl, familyWrap, thisWeekConnectorPairs(item));
      });
    });
  }

  function renderThisWeekTray() {
    const weekStart = currentWeekStartKey();
    const items = itemsArrayForWeek(weekStart);
    [dailyThisWeekBoxEl, weeklyThisWeekBoxEl].forEach(box => updateCalendarTrayCount(box, items.length));
    // ドリルダウン中のアイテムが週の切り替え等で今の一覧に無くなったら
    // 状態を捨てる(いつかのstale activeSomedayId処理と同じ考え方)。
    if (activeThisWeekItem && (!items.includes(activeThisWeekItem) || !activeThisWeekItem.children?.length)) activeThisWeekItem = null;


    // 全展開中だけ、今週中の行自体を「1行だけの横スクロール」から
    // いつかの全展開ツリーと同じ「列=アイテム・行=深さ」のグリッド
    // 表示へ切り替える。通常のドリルダウン(1件だけタップして展開)
    // では、いつか同様、上の行は常に横並びの一覧のまま変えず、子孫は
    // 専用の別行に表示する。
    [weeklyThisWeekBoxEl, dailyThisWeekBoxEl].forEach((box) => box.classList.toggle("grouped", thisWeekExpandAll));
    [weeklyThisWeekList, dailyThisWeekList].forEach((list) => {
      list.classList.toggle("grouped", thisWeekExpandAll);
      if (thisWeekExpandAll) {
        buildThisWeekTreeInto(list, items, weekStart);
        return;
      }
      list.innerHTML = "";
      if (!items.length) {
        const empty = document.createElement("span");
        empty.className = "calendar-unplanned-empty";
        empty.textContent = "なし";
        list.appendChild(empty);
        return;
      }
      items.forEach((item) => {
        list.appendChild(createThisWeekChip(item, weekStart, item === activeThisWeekItem));
      });
    });

    // ドリルダウン欄(いつかの子タスク欄と同じ位置づけ): 全展開中でなく、
    // かつ1件アクティブな時だけ表示する。
    const showDrilldown = !thisWeekExpandAll && !!activeThisWeekItem;
    [weeklyThisWeekDrilldownEl, dailyThisWeekDrilldownEl].forEach(box => {
      box.hidden = !showDrilldown;
      box.querySelectorAll(".daily-side-tree-lines").forEach(el => el.remove());
    });
    if (!showDrilldown) return;
    [weeklyThisWeekDrilldownListEl, dailyThisWeekDrilldownListEl].forEach((listEl) => {
      listEl.innerHTML = "";
      listEl.appendChild(buildThisWeekChildrenTree(activeThisWeekItem, weekStart));
    });
    requestAnimationFrame(repositionThisWeekDrilldowns);
  }

  // Root connectors are positioned in the calendar; the descendants'
  // connectors live inside the grid so they stay clipped to the scroll
  // area and automatically move with the correct family.
  function repositionThisWeekDrilldowns() {
    if (thisWeekExpandAll || !activeThisWeekItem) return;
    const pairs = thisWeekConnectorPairs(activeThisWeekItem);
    [[weeklyThisWeekDrilldownEl, weeklyThisWeekList, weeklyThisWeekDrilldownListEl],
     [dailyThisWeekDrilldownEl, dailyThisWeekList, dailyThisWeekDrilldownListEl]].forEach(([drilldown, rootList, childList]) => {
      if (drilldown.hidden || !drilldown.getBoundingClientRect().width) return;
      const grid = childList.querySelector(".cal-thisweek-children-grid");
      if (!grid) return;
      drilldown.querySelectorAll(".someday-branch-line").forEach(el => el.remove());
      drilldown.querySelectorAll(".daily-side-tree-lines").forEach(el => el.remove());
      if (drilldown.closest(".daily-task-stack")) {
        drawSideTaskTreeLines(drilldown, rootList, grid, pairs, "data-thisweek-node-id");
        return;
      }
      const rootEl = drilldown.closest(".calendar, .page");
      if (!rootEl) return;
      drawThisWeekConnectorLines(grid, grid, grid, pairs.filter(p => p.parentId !== THISWEEK_ROOT_NODE_ID));
      drawThisWeekConnectorLines(drilldown, rootEl, rootEl, pairs.filter(p => p.parentId === THISWEEK_ROOT_NODE_ID), {
        parent: rootList.getBoundingClientRect(),
        children: childList.getBoundingClientRect(),
      });
    });
  }

  function todayPanel(row) {
    return document.getElementById(row === weeklyUnscheduledRowEl ? "weeklyTodayDrilldown" : "calendarTodayDrilldown");
  }

  function collapseTodayDrilldown() {
    activeTodayTask = null;
    [dailyUnscheduledRowEl, weeklyUnscheduledRowEl].forEach(row => {
      row.querySelectorAll("[data-today-node-id]").forEach(el => {
        el.removeAttribute("data-today-node-id");
        el.classList.remove("active-parent");
      });
      const panel = todayPanel(row);
      panel.hidden = true;
      panel.querySelector(".cal-thisweek-children").innerHTML = "";
      panel.querySelectorAll(".someday-branch-line").forEach(el => el.remove());
    });
  }

  function createTodayTaskChip(item, dateStr, idx) {
    const chip = document.createElement("div");
    chip.className = "cal-unscheduled-row";
    chip.trayItem = item;
    chip.setAttribute("role", "button");
    if (item.priority) chip.title = "繰越";
    const label = document.createElement("span");
    label.className = "cal-unplanned-chip-label";
    label.textContent = labelOf(item, `タスク${idx + 1}`);
    chip.appendChild(label);
    const count = planChildrenOf(item, null).length;
    if (count) {
      chip.classList.add("parent");
      const badge = document.createElement("span");
      badge.className = "cal-child-count-badge";
      badge.dataset.count = String(count);
      chip.appendChild(badge);
    }
    chip.addEventListener("pointerdown", e => startTrayItemDrag(e, chip, item, dateStr, "cal-unscheduled-row", "予定"));
    decorateTaskWorkflow(chip, item);
    return chip;
  }

  function handleTodayTaskTap(dateStr, item) {
    if (item.children?.length && !item.completed) {
      if (activeTodayTask?.item === item) {
        promptRegularTaskEdit(dateStr, item);
      } else {
        collapseAllDrilldowns();
        activeTodayTask = { dateStr, item };
        renderTodayDrilldown();
      }
    } else if (activeTodayTask || activeThisWeekItem || activeSomedayIds.some(Boolean)) {
      collapseAllDrilldowns();
    } else {
      promptRegularTaskEdit(dateStr, item);
    }
  }

  function renderTodayDrilldown() {
    const active = activeTodayTask;
    collapseTodayDrilldown();
    if (!active?.item.children?.length || active.item.completed || selectedPlanId) return;
    const row = calendarUnscheduledRow;
    const root = Array.from(row.querySelectorAll(".cal-unscheduled-row")).find(el => el.trayItem === active.item);
    if (!root || (row === weeklyUnscheduledRowEl && !displaySettings.showUnscheduledBoxWeekly)) return;
    activeTodayTask = active;
    root.dataset.todayNodeId = THISWEEK_ROOT_NODE_ID;
    root.classList.add("active-parent");
    const panel = todayPanel(row), list = panel.querySelector(".cal-thisweek-children");
    panel.hidden = false;
    list.appendChild(buildTaskChildrenGrid(planChildrenOf(active.item, null), child => planChildrenOf(active.item, child.id),
      (child, depth) => {
        const chip = createCalendarUnscheduledDescendantChip(active.item, child, depth,
          () => promptUnscheduledChildEdit(active.item, child, depth, () => persistItemsForDate(active.dateStr)));
        delete chip.dataset.thisweekNodeId;
        chip.dataset.todayNodeId = child.id;
        return chip;
      }, PLAN_CHILD_MAX_DEPTH));
    requestAnimationFrame(repositionTodayDrilldown);
  }

  function repositionTodayDrilldown() {
    if (!activeTodayTask) return;
    const row = calendarUnscheduledRow, panel = todayPanel(row);
    const list = panel.querySelector(".cal-thisweek-children"), grid = list.querySelector(".cal-thisweek-children-grid");
    if (panel.hidden || !grid || !grid.getBoundingClientRect().width) return;
    const rootEl = panel.closest(".calendar");
    panel.querySelectorAll(".someday-branch-line").forEach(el => el.remove());
    const pairs = thisWeekConnectorPairs(activeTodayTask.item);
    drawThisWeekConnectorLines(grid, grid, grid, pairs.filter(p => p.parentId !== THISWEEK_ROOT_NODE_ID), null, "data-today-node-id");
    drawThisWeekConnectorLines(panel, rootEl, rootEl, pairs.filter(p => p.parentId === THISWEEK_ROOT_NODE_ID),
      { parent: row.getBoundingClientRect(), children: list.getBoundingClientRect() }, "data-today-node-id");
  }

  // タスクページ専用: a floating root follows the pointer. Same-list moves
  // use the original family slot; other task categories use a provisional
  // insertion slot. Nothing is persisted until a valid release.
  let tasklistReorderCtx = null;
  let tasklistScrollMomentumCancel = null;
  let tasklistLayoutRefreshPending = false;
  const TASKLIST_REORDER_EDGE_PX = 68;
  const TASKLIST_REORDER_MAX_PX_PER_MS = 0.85;

  function tasklistReorderRows(listEl) {
    return Array.from(listEl.children).filter(node => node.classList.contains("cal-unplanned-chip"));
  }

  // Return the appropriate neighbouring row to cross. Use the pointer,
  // not the centre of the dragged family (which may be several screens tall).
  function tasklistReorderTarget(rows, dragged, pointerY) {
    const index = rows.indexOf(dragged);
    if (index < 0) return null;
    for (let i = 0; i < index; i++) {
      const rect = rows[i].getBoundingClientRect();
      if (pointerY < rect.top + rect.height / 2) return { node: rows[i], after: false };
    }
    for (let i = rows.length - 1; i > index; i--) {
      const rect = rows[i].getBoundingClientRect();
      if (pointerY > rect.top + rect.height / 2) return { node: rows[i], after: true };
    }
    return null;
  }

  function tasklistReorderScrollVelocity(y, top, bottom) {
    const band = Math.min(TASKLIST_REORDER_EDGE_PX, Math.max(1, (bottom - top) / 3));
    const strength = y < top + band ? -Math.min(1, (top + band - y) / band)
      : y > bottom - band ? Math.min(1, (y - bottom + band) / band) : 0;
    return strength * Math.abs(strength) * TASKLIST_REORDER_MAX_PX_PER_MS;
  }

  function startTasklistChipDrag(e, chip, listEl, onTapLikeRelease, onReorderCommit) {
    if (tasklistReorderCtx || e.isPrimary === false || (e.button !== undefined && e.button !== 0)) return;
    e.stopPropagation();
    // Prevent a touch-release compatibility click from hitting a new modal.
    if (e.pointerType === "touch") e.preventDefault();
    if (tasklistScrollMomentumCancel) {
      tasklistScrollMomentumCancel();
      tasklistScrollMomentumCancel = null;
    }
    const scrollEl = chip.closest(".tasklist-scroll-area") || listEl;
    const root = e.currentTarget;
    const ctx = tasklistReorderCtx = {
      chip, root, listEl, scrollEl, onTapLikeRelease, onReorderCommit,
      pointerId: e.pointerId,
      phase: "pending",
      startClientX: e.clientX,
      startClientY: e.clientY,
      startScrollTop: scrollEl.scrollTop,
      lastClientY: e.clientY,
      lastClientX: e.clientX,
      lastMoveTime: null,
      lastScrollTopSample: scrollEl.scrollTop,
      scrollVelocity: 0,
      scrollRafId: null,
      reorderRafId: null,
      lastFrameTime: null,
      longPressTimer: null,
      preview: null,
      originalNextSibling: chip.nextSibling,
      originalOrder: tasklistReorderRows(listEl),
      animations: new Map(),
      dropList: listEl,
      crossSlot: null,
      crossList: null,
      blockedGroup: null,
    };
    ctx.longPressTimer = setTimeout(() => {
      if (tasklistReorderCtx !== ctx || ctx.phase !== "pending" || !ctx.chip.isConnected) return;
      ctx.longPressTimer = null;
      liftTasklistReorder(ctx);
    }, CHIP_REORDER_LONGPRESS_MS);
    document.addEventListener("pointermove", onTasklistChipDragMove, { passive: false });
    document.addEventListener("pointerup", onTasklistChipDragEnd);
    document.addEventListener("pointercancel", onTasklistChipDragEnd);
    window.addEventListener("blur", cancelTasklistReorder);
  }

  function liftTasklistReorder(ctx) {
    const row = ctx.root.closest(".tasklist-timed-chip") || ctx.root;
    const rect = row.getBoundingClientRect();
    ctx.phase = "reorder";
    ctx.grabOffsetX = ctx.lastClientX - rect.left;
    ctx.grabOffsetY = ctx.lastClientY - rect.top;
    const preview = document.createElement("div");
    preview.className = "tasklist-unified-list tasklist-drag-preview";
    preview.setAttribute("aria-hidden", "true");
    preview.inert = true;
    preview.style.width = rect.width + "px";
    const copy = row.cloneNode(true);
    preview.appendChild(copy);
    document.body.appendChild(preview);
    ctx.preview = preview;
    ctx.chip.classList.add("tasklist-reorder-slot");
    ctx.scrollEl.classList.add("tasklist-reorder-active");
    ctx.listEl.classList.add("tasklist-reorder-list-active");
    // Empty categories are only exposed during a drag. Preserve the
    // original card's viewport position when revealing an empty group above.
    const beforeReveal = ctx.root.getBoundingClientRect().top;
    tasklistUnifiedList.classList.add("tasklist-cross-dragging");
    ctx.scrollEl.scrollTop += ctx.root.getBoundingClientRect().top - beforeReveal;
    positionTasklistReorderPreview(ctx);
    ctx.reorderRafId = requestAnimationFrame(now => tickTasklistReorder(ctx, now));
    vibrate(10);
  }

  function positionTasklistReorderPreview(ctx) {
    if (!ctx.preview) return;
    const bounds = ctx.scrollEl.getBoundingClientRect();
    const maxX = Math.max(bounds.left, bounds.right - ctx.preview.offsetWidth);
    const x = Math.max(bounds.left, Math.min(maxX, ctx.lastClientX - ctx.grabOffsetX));
    const y = ctx.lastClientY - ctx.grabOffsetY;
    ctx.preview.style.transform = "translate3d(" + x + "px," + y + "px,0)";
  }

  // FLIP: animate the contents rather than the wrapper so hit-testing and
  // slot geometry stay stable even while neighbouring rows are in flight.
  function animateTasklistSlotMutation(ctx, list, mutation) {
    const siblings = Array.from(list.children).filter(node => node !== ctx.chip && node.classList.contains("tasklist-family-block"));
    const before = new Map(siblings.map(node => {
      const inner = node.firstElementChild;
      return [inner, inner?.getBoundingClientRect().top];
    }));
    mutation();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const [inner, oldTop] of before) {
      if (!inner || typeof inner.animate !== "function") continue;
      ctx.animations.get(inner)?.cancel();
      ctx.animations.delete(inner);
      const dy = oldTop - inner.getBoundingClientRect().top;
      if (Math.abs(dy) < 1) continue;
      const animation = inner.animate([{ transform: "translateY(" + dy + "px)" }, { transform: "translateY(0)" }],
        { duration: CHIP_REORDER_NEIGHBOR_MS, easing: CHIP_REORDER_NEIGHBOR_EASING });
      ctx.animations.set(inner, animation);
      animation.onfinish = () => {
        if (ctx.animations.get(inner) === animation) ctx.animations.delete(inner);
      };
    }
  }

  function moveTasklistReorderSlot(ctx, target) {
    animateTasklistSlotMutation(ctx, ctx.listEl, () =>
      ctx.listEl.insertBefore(ctx.chip, target.after ? target.node.nextSibling : target.node));
  }

  function restoreTasklistOrigin(ctx) {
    if (ctx.chip.isConnected && ctx.chip.nextSibling !== ctx.originalNextSibling) {
      animateTasklistSlotMutation(ctx, ctx.listEl, () =>
        ctx.listEl.insertBefore(ctx.chip, ctx.originalNextSibling));
    }
  }

  function clearTasklistCrossSlot(ctx) {
    if (ctx.crossList && ctx.crossSlot) {
      const list = ctx.crossList;
      animateTasklistSlotMutation(ctx, list, () => ctx.crossSlot.remove());
      list.closest(".tasklist-group")?.classList.remove("tasklist-drop-target");
    }
    ctx.crossList = null;
    ctx.crossSlot = null;
  }

  function setTasklistBlockedGroup(ctx, group) {
    ctx.blockedGroup?.classList.remove("tasklist-drop-blocked");
    ctx.blockedGroup = group;
    group?.classList.add("tasklist-drop-blocked");
    ctx.preview?.classList.toggle("tasklist-drag-disallowed", !!group);
  }

  function tasklistGroupAtPointer(ctx) {
    const bounds = ctx.scrollEl.getBoundingClientRect();
    const { lastClientX: x, lastClientY: y } = ctx;
    if (x < bounds.left - 12 || x > bounds.right + 12 || y < bounds.top || y > bounds.bottom) return null;
    return Array.from(tasklistUnifiedList.children).find(group => {
      const r = group.getBoundingClientRect();
      return !group.hidden && r.height > 0 && y >= r.top && y <= r.bottom;
    }) || null;
  }

  function updateTasklistCrossSlot(ctx, list) {
    if (ctx.crossList !== list) {
      clearTasklistCrossSlot(ctx);
      ctx.crossList = list;
      ctx.crossSlot = document.createElement("div");
      ctx.crossSlot.className = "tasklist-cross-slot";
      ctx.crossSlot.style.height = ctx.chip.getBoundingClientRect().height + "px";
      ctx.crossSlot.setAttribute("aria-hidden", "true");
      list.closest(".tasklist-group")?.classList.add("tasklist-drop-target");
    }
    const slot = ctx.crossSlot;
    const y = ctx.lastClientY;
    if (slot.isConnected) {
      const r = slot.getBoundingClientRect();
      // Keep the slot steady while the finger is over its own gap.
      if (y >= r.top && y <= r.bottom) return;
    }
    const rows = Array.from(list.children).filter(node => node.classList.contains("tasklist-family-block"));
    const next = rows.find(node => {
      const r = node.getBoundingClientRect();
      return y < r.top + r.height / 2;
    }) || list.querySelector(":scope > .calendar-someday-add") || null;
    if (!slot.isConnected || slot.nextSibling !== next) {
      animateTasklistSlotMutation(ctx, list, () => list.insertBefore(slot, next));
    }
  }

  function updateTasklistReorderSlot(ctx) {
    const group = tasklistGroupAtPointer(ctx);
    const list = group?.querySelector(":scope > .tasklist-list");
    if (list === ctx.listEl) {
      clearTasklistCrossSlot(ctx);
      setTasklistBlockedGroup(ctx, null);
      ctx.dropList = list;
      const target = tasklistReorderTarget(tasklistReorderRows(list), ctx.chip, ctx.lastClientY);
      if (target) moveTasklistReorderSlot(ctx, target);
    } else if (list && canMoveTasklistCategory(ctx.chip.trayItem, ctx.listEl.tasklistCategory, list.tasklistCategory)) {
      setTasklistBlockedGroup(ctx, null);
      restoreTasklistOrigin(ctx);
      ctx.dropList = list;
      updateTasklistCrossSlot(ctx, list);
    } else {
      clearTasklistCrossSlot(ctx);
      restoreTasklistOrigin(ctx);
      ctx.dropList = null;
      setTasklistBlockedGroup(ctx, group);
    }
  }

  function tickTasklistReorder(ctx, now) {
    if (tasklistReorderCtx !== ctx || ctx.phase !== "reorder") return;
    if (!ctx.chip.isConnected) { cancelTasklistReorder(); return; }
    const dt = ctx.lastFrameTime === null ? 16 : Math.min(40, now - ctx.lastFrameTime);
    ctx.lastFrameTime = now;
    const rect = ctx.scrollEl.getBoundingClientRect();
    const listRect = tasklistUnifiedList.getBoundingClientRect();
    const velocity = tasklistReorderScrollVelocity(ctx.lastClientY, rect.top, rect.bottom);
    if (velocity && ((velocity < 0 && listRect.top < rect.top + TASKLIST_REORDER_EDGE_PX) ||
        (velocity > 0 && listRect.bottom > rect.bottom - TASKLIST_REORDER_EDGE_PX))) {
      const before = ctx.scrollEl.scrollTop;
      ctx.scrollEl.scrollTop = Math.max(0, Math.min(ctx.scrollEl.scrollHeight - ctx.scrollEl.clientHeight, before + velocity * dt));
      if (before !== ctx.scrollEl.scrollTop) updateTasklistReorderSlot(ctx);
    }
    positionTasklistReorderPreview(ctx);
    ctx.reorderRafId = requestAnimationFrame(next => tickTasklistReorder(ctx, next));
  }

  function onTasklistChipDragMove(e) {
    const ctx = tasklistReorderCtx;
    if (!ctx || e.pointerId !== ctx.pointerId) return;
    ctx.lastClientX = e.clientX;
    ctx.lastClientY = e.clientY;
    if (ctx.phase === "pending") {
      if (Math.hypot(e.clientX - ctx.startClientX, e.clientY - ctx.startClientY) < PLAN_MOVE_TOLERANCE) return;
      clearTimeout(ctx.longPressTimer);
      ctx.longPressTimer = null;
      ctx.phase = "scroll";
    }
    if (ctx.phase === "scroll") {
      e.preventDefault();
      if (!ctx.scrollRafId) {
        ctx.scrollRafId = requestAnimationFrame(() => {
          ctx.scrollRafId = null;
          if (tasklistReorderCtx === ctx && ctx.phase === "scroll") applyTasklistDragScroll(ctx);
        });
      }
      return;
    }
    if (ctx.phase === "reorder") {
      e.preventDefault();
      positionTasklistReorderPreview(ctx);
      updateTasklistReorderSlot(ctx);
    }
  }

  function applyTasklistDragScroll(ctx) {
    ctx.scrollEl.scrollTop = ctx.startScrollTop - (ctx.lastClientY - ctx.startClientY);
    const now = performance.now();
    if (ctx.lastMoveTime !== null && now > ctx.lastMoveTime) {
      ctx.scrollVelocity = (ctx.scrollEl.scrollTop - ctx.lastScrollTopSample) / (now - ctx.lastMoveTime);
    }
    ctx.lastMoveTime = now;
    ctx.lastScrollTopSample = ctx.scrollEl.scrollTop;
  }

  function cancelTasklistReorder() {
    onTasklistChipDragEnd({type: "pointercancel", pointerId: tasklistReorderCtx?.pointerId});
  }

  function onTasklistChipDragEnd(event) {
    const ctx = tasklistReorderCtx;
    if (!ctx || event?.pointerId !== ctx.pointerId) return;
    const cancelled = event.type === "pointercancel";
    document.removeEventListener("pointermove", onTasklistChipDragMove);
    document.removeEventListener("pointerup", onTasklistChipDragEnd);
    document.removeEventListener("pointercancel", onTasklistChipDragEnd);
    window.removeEventListener("blur", cancelTasklistReorder);
    clearTimeout(ctx.longPressTimer);
    if (ctx.scrollRafId) {
      cancelAnimationFrame(ctx.scrollRafId);
      if (ctx.phase === "scroll" && !cancelled) applyTasklistDragScroll(ctx);
    }
    if (ctx.reorderRafId) cancelAnimationFrame(ctx.reorderRafId);
    tasklistReorderCtx = null;
    const refresh = tasklistLayoutRefreshPending;
    tasklistLayoutRefreshPending = false;
    const refreshIfNeeded = () => { if (refresh) requestAnimationFrame(renderTasklistUnifiedList); };

    if (ctx.phase === "pending") {
      refreshIfNeeded();
      if (!cancelled) ctx.onTapLikeRelease();
      return;
    }

    if (ctx.phase === "scroll") {
      refreshIfNeeded();
      if (!cancelled) tasklistScrollMomentumCancel = startMomentumScroll(
        () => ctx.scrollEl.scrollTop,
        v => { ctx.scrollEl.scrollTop = v; },
        ctx.scrollVelocity
      );
      return;
    }

    if (!cancelled) {
      if (Number.isFinite(event.clientY)) ctx.lastClientY = event.clientY;
      if (Number.isFinite(event.clientX)) ctx.lastClientX = event.clientX;
      updateTasklistReorderSlot(ctx);
    }
    // Read the destination's visible ordering before removing its slot.
    const destination = !cancelled && ctx.dropList !== ctx.listEl ? ctx.crossList : null;
    const destinationSlot = ctx.crossSlot;
    const destinationRows = destination && destinationSlot?.isConnected
      ? Array.from(destination.children).filter(n => n === destinationSlot || n.classList.contains("tasklist-family-block"))
      : null;
    const before = destinationRows?.slice(destinationRows.indexOf(ctx.crossSlot) + 1)
      .find(node => node.classList.contains("cal-unplanned-chip"))?.trayItem || null;
    const sameList = !cancelled && ctx.dropList === ctx.listEl;
    if (!sameList && ctx.chip.isConnected) ctx.listEl.insertBefore(ctx.chip, ctx.originalNextSibling);
    clearTasklistCrossSlot(ctx);
    setTasklistBlockedGroup(ctx, null);
    ctx.animations.forEach(animation => animation.cancel());
    ctx.animations.clear();
    ctx.preview?.remove();
    ctx.chip.classList.remove("tasklist-reorder-slot");
    ctx.scrollEl.classList.remove("tasklist-reorder-active");
    ctx.listEl.classList.remove("tasklist-reorder-list-active");
    tasklistUnifiedList.classList.remove("tasklist-cross-dragging");
    const order = tasklistReorderRows(ctx.listEl);
    const changed = sameList && ctx.chip.isConnected &&
      order.some((node, index) => node !== ctx.originalOrder[index]);
    if (destinationRows && commitTasklistCategoryMove(ctx.chip.trayItem, ctx.listEl.tasklistCategory,
        destination.tasklistCategory, before, destinationRows, destinationSlot)) {
      vibrate(15);
    } else if (changed) {
      vibrate(15);
      ctx.onReorderCommit();
    } else refreshIfNeeded();
  }

  // fullArrayのうち、表示されていた部分集合を新しい並び順(displayedNew、
  // 同じ要素の並べ替え)に差し替える。表示に含まれない他の要素はその場の
  // 位置を保ったまま(onTrayItemDragEndのreorderフェーズと同じ考え方)。
  function applyReorderedSubset(fullArray, displayedNew) {
    const reorderedSet = new Set(displayedNew);
    let ri = 0;
    const newOrder = fullArray.map((it) => (reorderedSet.has(it) ? displayedNew[ri++] : it));
    fullArray.length = 0;
    fullArray.push(...newOrder);
  }

  const tasklistDateCategory = category => category?.kind === "priority" || category?.kind === "today";

  function tasklistSomedayFamily(root) {
    const ids = new Set([root.id]);
    let added = true;
    while (added) {
      added = false;
      for (const task of someday) {
        if (ids.has(task.parentId) && !ids.has(task.id)) {
          ids.add(task.id);
          added = true;
        }
      }
    }
    return [root, ...someday.filter(task => task !== root && ids.has(task.id))];
  }

  function canMoveTasklistCategory(task, source, target) {
    if (!task || task.completed || !source || !target || task.planId || task.tasklistSource ||
        !["priority", "today", "weekly", "someday"].includes(target.kind)) return false;
    if (target.kind === "priority" && (source.kind !== "priority" || source.key !== target.key)) return false;
    if (source.kind === target.kind) return true;
    if (tasklistDateCategory(source) && target.kind === "someday" && task.children?.some(child => child.done)) return false;
    if (source.kind === "weekly") {
      if (tasklistDateCategory(target) && task.children?.length) return false;
      // Completed nested rows have a different representation in "someday".
      // Do not silently discard a completed child or reopen it as unfinished.
      if (target.kind === "someday" && task.children?.some(child => child.done)) return false;
    }
    if (source.kind === "someday") {
      const family = tasklistSomedayFamily(task);
      const familyIds = new Set(family.map(t => t.id));
      const hasCompletedChild = completedSourceItems("someday").some(item => familyIds.has(item.tasklistSource.task.parentId));
      if (hasCompletedChild || (tasklistDateCategory(target) && family.length > 1)) return false;
    }
    return true;
  }

  function tasklistCategoryArray(category, ensure = false) {
    if (tasklistDateCategory(category)) return ensure ? ensureItemsArrayForDate(category.key) : itemsArrayForDate(category.key);
    if (category.kind === "weekly") return ensure ? ensureItemsArrayForWeek(category.key) : itemsArrayForWeek(category.key);
    return someday;
  }

  function persistTasklistCategory(category) {
    if (tasklistDateCategory(category)) {
      sortItemsByPlan(category.key);
      persistItemsForDate(category.key);
      refreshTimerIfShowing(category.key);
    } else if (category.kind === "weekly") persistItemsForWeek(category.key);
    else saveSomeday();
  }

  function tasklistTransferFields(task) {
    return { label: task.label, ...adoptLegacyTaskTimer(task),
      ...(task.memo !== undefined ? { memo: task.memo } : {}) };
  }

  function tasklistNewNodeId(prefix) {
    return prefix + "_" + Date.now() + "_" + Math.random().toString(36).slice(2, 14);
  }

  // Re-derive completion insertion indexes from the exact preview order,
  // so a card dropped beside a crossed-out task lands in the shown gap.
  function tasklistAdjustCompletedSlots(target, rows, slot, moved) {
    if (!tasklistDateCategory(target) && target.kind !== "weekly") return;
    let completed;
    if (tasklistDateCategory(target)) {
      completed = itemsArrayForDate(target.key).filter(it => it.completed && !it.planId && !it.tasklistSource &&
        !completionArchived(it) && !!it.wasPriorityBeforeCompleted === (target.kind === "priority"));
      const sequence = new Map(state.completedTaskHistory.map((entry, index) => [entry.id, index]));
      completed.sort((a,b) => (sequence.get(a.tasklistCompletionId) ?? -1) - (sequence.get(b.tasklistCompletionId) ?? -1));
    } else completed = completedSourceItems("weekly").filter(it => it.tasklistSource.weekStart === target.key);
    const order = rows.map(node => node === slot ? moved : node.tasklistCompletedItem || node.trayItem);
    for (const item of completed) {
      const index = order.indexOf(item);
      if (index < 0) continue;
      if (target.kind === "weekly") item.tasklistSource.index = index;
      else item.tasklistCompletedIndex = index;
      order.splice(index, 1);
    }
  }

  function commitTasklistCategoryMove(task, source, target, before, previewRows, previewSlot) {
    if (!canMoveTasklistCategory(task, source, target)) return false;
    const origin = tasklistCategoryArray(source);
    if (!origin.includes(task)) return false;
    const existingDestination = tasklistCategoryArray(target);
    if (before && !existingDestination.includes(before)) return false;
    const family = source.kind === "someday" ? tasklistSomedayFamily(task) : [task];
    captureUndoSnapshot();

    let moved = task;
    let movedNodes = [task];
    if (tasklistDateCategory(target)) {
      if (!tasklistDateCategory(source)) moved = { ...freshItem(task.label), ...tasklistTransferFields(task) };
      else adoptLegacyTaskTimer(task);
      moved.priority = target.kind === "priority";
      if (!moved.priority) delete moved.carryoverFrom;
      movedNodes = [moved];
    } else if (target.kind === "weekly") {
      if (source.kind !== "weekly") {
        moved = tasklistTransferFields(task);
        if (tasklistDateCategory(source) && task.children?.length) moved.children = task.children.map(child => ({...child}));
        if (source.kind === "someday" && family.length > 1) {
          const ids = new Map(family.slice(1).map(t => [t.id, tasklistNewNodeId("planchild")]));
          moved.children = family.slice(1).map(t => ({
            id: ids.get(t.id), parentId: t.parentId === task.id ? null : ids.get(t.parentId),
            done: false, ...tasklistTransferFields(t)
          }));
        }
      }
      movedNodes = [moved];
    } else if (target.kind === "someday") {
      moved = { ...tasklistTransferFields(task), id: tasklistNewNodeId("someday"), parentId: null };
      movedNodes = [moved];
      if ((source.kind === "weekly" || tasklistDateCategory(source)) && task.children?.length) {
        const ids = new Map(task.children.map(t => [t.id, tasklistNewNodeId("someday")]));
        movedNodes.push(...task.children.map(t => ({
          id: ids.get(t.id), parentId: t.parentId ? ids.get(t.parentId) : moved.id,
          ...tasklistTransferFields(t)
        })));
      }
    }

    const removed = new Set(source.kind === "someday" ? family : [task]);
    for (let i = origin.length - 1; i >= 0; i--) if (removed.has(origin[i])) origin.splice(i, 1);
    const destination = tasklistCategoryArray(target, true);
    if (target.kind === "someday") {
      // Someday contains a flat tree, including non-root nodes. Insert at
      // the visible root gap without changing another family's child order.
      const completed = completedSourceItems("someday");
      const copies = completed.map(it => ({ ...it.tasklistSource.task, label: it.label }));
      const byId = new Map(completed.map(it => [it.tasklistSource.task.id, it]));
      const visible = insertCompletedAtOriginalSlots(destination, copies, t => byId.get(t.id).tasklistSource.index);
      const nextRoot = previewRows[previewRows.indexOf(previewSlot) + 1]?.trayItem;
      const index = nextRoot ? visible.findIndex(t => t.id === nextRoot.id) : visible.length;
      visible.splice(index < 0 ? visible.length : index, 0, ...movedNodes);
      for (const copy of copies) {
        const i = visible.indexOf(copy);
        if (i >= 0) {
          byId.get(copy.id).tasklistSource.index = i;
          visible.splice(i, 1);
        }
      }
      destination.splice(0, destination.length, ...visible);
    } else {
      destination.splice(before ? destination.indexOf(before) : destination.length, 0, ...movedNodes);
      tasklistAdjustCompletedSlots(target, previewRows, previewSlot, moved);
    }
    persistTasklistCategory(source);
    persistTasklistCategory(target);
    // Completion positions, durable timer IDs and elapsed/running state all
    // share the existing v6 ledger and the existing account sync path.
    saveState();
    renderCalendar();
    return true;
  }

  // ============================================================
  // タスクページ: カテゴリ(最優先/スケジュール内の予定/今日中/今週中/
  // いつか)の見出しを一切出さず、日時が決まっているものから時系列順に
  // 1列の縦並びで並べる。
  //   順序: 今日の最優先→今日のスケジュール内(子タスクを持つ予定、時刻
  //   順)→今日の今日中→明日の最優先→…(その週の残りの曜日を同じ順で)
  //   →その週の今週中タスク→翌週月曜の最優先→…(以下同様、内容がある週
  //   だけ繰り返す)→最後にいつかタスク。
  //   個々のタスクがどのカテゴリ由来かを示すラベルは出さない — 並び順
  //   だけで「上から時系列順に並んでいる」という共通認識を作る。
  // ============================================================

  // 今週中/いつかのように子孫を持ち得るタスクを、長押しドラッグでルートごと
  // (子孫を引き連れたまま)並べ替えられるようにするための入れ物。
  // startTasklistChipDrag自体は「1つの要素を動かす」ことしか知らないので、
  // ルート行+インデントした子孫行をまとめてこのwrapper(cal-unplanned-chip
  // クラスを持ち、listEl直下の並べ替え対象として認識される)に入れ、wrapper
  // ごと動かすことで子孫が置き去りにならないようにする。子孫行自身も
  // cal-unplanned-chipクラスを持つが、listElの直接の子ではなくwrapperの
  // 子なので、並べ替えの対象(listEl.children)には数えられない。
  function bindTasklistReorderChip(chip, wrapper, list, onTap, onReorder) {
    chip.addEventListener("pointerdown", (e) =>
      startTasklistChipDrag(e, wrapper, list, onTap, onReorder)
    );
    // キーボードや支援技術からのclickはpointerdownを通らない。
    chip.addEventListener("click", (e) => {
      if (e.detail === 0) onTap();
    });
    chip.classList.add("tasklist-reorder-handle");
  }

  function createTasklistFamilyWrapper() {
    const wrapper = document.createElement("div");
    wrapper.className = "cal-unplanned-chip tasklist-family-block";
    return wrapper;
  }

  function createTasklistRowChip(labelText, depth, { hasChildren } = {}) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "cal-unplanned-chip";
    chip.setAttribute("aria-label", String(labelText));
    chip.dataset.depth = String(depth);
    if (hasChildren) chip.classList.add("parent");
    const label = document.createElement("span");
    label.className = "cal-unplanned-chip-label";
    label.textContent = labelText;
    chip.appendChild(label);
    return chip;
  }

  function attachTasklistStopwatch(chip, task, persist, completed = false) {
    chip.stopwatchBinding = { task, persist, completed };
    if (!completed) decorateTaskWorkflow(chip, task);
    return chip;
  }

  function updateTasklistStopwatch(control) {
    const { task, completed } = control.stopwatchBinding;
    const timer = taskTimerFor(task) || task;
    const elapsed = Math.max(0, Number(currentElapsed(timer)) || 0);
    const running = !completed && !!timer.running;
    const time = formatTime(elapsed);
    control.querySelector(".tasklist-stopwatch-time").textContent = time.startsWith("00:") ? time.slice(3) : time;
    control.classList.toggle("running", running);
    const glyph = control.querySelector(".tasklist-stopwatch-icon");
    if (glyph) glyph.textContent = running ? "■" : "▶";
    if (!completed) {
      control.setAttribute("aria-label", labelOf(task, "タスク") + (running ? "の計測を停止" : "の計測を開始"));
      control.setAttribute("aria-pressed", String(running));
    }
  }

  function wrapTasklistStopwatch(chip) {
    const binding = chip.stopwatchBinding;
    if (!binding) return chip;
    const { task, persist, completed } = binding;
    const row = document.createElement("div");
    row.className = "tasklist-timed-chip";
    const control = document.createElement(completed ? "span" : "button");
    control.className = "tasklist-stopwatch";
    control.stopwatchBinding = binding;
    if (!completed) {
      control.type = "button";
      const glyph = document.createElement("span");
      glyph.className = "tasklist-stopwatch-icon";
      glyph.setAttribute("aria-hidden", "true");
      control.appendChild(glyph);
      control.addEventListener("click", e => {
        e.stopPropagation();
        if (task.completed || task.done || rolloverIfNeeded()) {
          buildRows();
          render();
          return;
        }
        const timer = ensureTaskTimer(task);
        if (timer.running) stopIfRunning(timer);
        else {
          for (const { item } of allTrackedEntries()) {
            if (item !== timer) stopIfRunning(item);
          }
          timer.running = true;
          timer.startedAt = Date.now();
        }
        persist();
        saveState();
        render();
      });
    } else {
      control.classList.add("completed");
      control.setAttribute("aria-label", "所要時間");
    }
    const time = document.createElement("span");
    time.className = "tasklist-stopwatch-time";
    control.appendChild(time);
    updateTasklistStopwatch(control);
    row.append(chip, control);
    return row;
  }

  function tickTasklistStopwatches() {
    tasklistUnifiedList.querySelectorAll(".tasklist-stopwatch").forEach(updateTasklistStopwatch);
  }

  function appendTasklistChildCountBadge(chip, count) {
    const badge = document.createElement("span");
    badge.className = "cal-child-count-badge";
    badge.dataset.count = String(count);
    badge.setAttribute("aria-hidden", "true");
    const description = (chip.getAttribute("aria-description") || "").split("、").filter(s => s && !s.startsWith("子タスク"));
    chip.setAttribute("aria-description", [...description, `子タスク${count}件`].join("、"));
    const group = chip.querySelector(":scope > .task-flow-counts");
    if (group) group.prepend(badge);
    else chip.appendChild(badge);
  }

  // 「タスクの一覧+末尾の＋ボタン」1本を作る(旧来のカテゴリ見出しは無い)。
  function appendTasklistGroup(container, label, dateLabel = "") {
    const group = document.createElement("section");
    group.className = "tasklist-group";
    const heading = document.createElement("h2");
    heading.className = "tasklist-group-heading";
    heading.textContent = label;
    if (dateLabel) {
      const date = document.createElement("span");
      date.className = "tasklist-group-date";
      date.textContent = dateLabel;
      heading.appendChild(date);
    }
    group.appendChild(heading);
    container.appendChild(group);
    return group;
  }

  function createTasklistList(kind, key = "") {
    const list = document.createElement("div");
    list.className = "calendar-unplanned-list tasklist-list";
    list.tasklistCategory = { kind, key };
    list.dataset.tasklistKind = kind;
    list.dataset.tasklistKey = key;
    return list;
  }

  function appendTasklistAddBtn(list, ariaLabel, onAdd) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "calendar-someday-add";
    btn.setAttribute("aria-label", ariaLabel);
    btn.textContent = "＋";
    const label = document.createElement("span");
    label.className = "tasklist-add-label";
    label.textContent = ariaLabel;
    btn.appendChild(label);
    btn.addEventListener("click", onAdd);
    list.appendChild(btn);
  }

  function insertCompletedAtOriginalSlots(active, completed, indexOf) {
    const result = [...active];
    // The most recently removed task is reinserted first: this reverses the
    // removal sequence even when several consecutive tasks shared one index.
    [...completed].reverse().forEach(task => {
      const index = indexOf(task);
      result.splice(Number.isInteger(index) && index >= 0 ? Math.min(index, result.length) : result.length, 0, task);
    });
    return result;
  }

  function tasklistDayFlatItems(dateStr, priority) {
    const items = itemsArrayForDate(dateStr).filter(it => !it.planId && !it.tasklistSource);
    const active = items.filter(it => !it.completed && !!it.priority === priority);
    const completed = items.filter(it => it.completed && !completionArchived(it) && !!it.wasPriorityBeforeCompleted === priority);
    // sortItemsByPlan moves a newly completed daily task ahead of older
    // completed rows in the log. Reconstruct removal order from the durable
    // completion ledger, not that unrelated log order.
    const sequence = new Map(state.completedTaskHistory.map((entry, index) => [entry.id, index]));
    completed.sort((a, b) => (sequence.get(a.tasklistCompletionId) ?? -1) - (sequence.get(b.tasklistCompletionId) ?? -1));
    return insertCompletedAtOriginalSlots(active, completed, it => it.tasklistCompletedIndex);
  }

  function completedSourceItems(kind) {
    return state.items.filter(it => it.completed && !completionArchived(it) && it.tasklistSource?.kind === kind);
  }

  function markTasklistCompleted(chip) {
    chip.dataset.plannerInk = "green";
    chip.classList.add("planner-completed");
    chip.setAttribute("aria-description", "完了済み");
    return chip;
  }

  function completedSourceChip(item, depth = 0, hasChildren = false) {
    const chip = markTasklistCompleted(createTasklistRowChip(labelOf(item, "タスク"), depth, { hasChildren }));
    chip.addEventListener("click", () => promptRegularTaskEdit(state.day, item));
    return attachTasklistStopwatch(chip, item, saveState, true);
  }

  // 繰越/今日中(繰越された子タスクの階層も維持する)。
  function appendTasklistFlatCluster(container, dateStr, items, { fallbackLabel, heading, kind, allowEmpty }) {
    if (!items.length && !allowEmpty) return;
    container = appendTasklistGroup(container, heading, dateStr === state.day ? "" : formatDateLabel(dateStr));
    if (!items.length && kind !== "today") container.classList.add("tasklist-empty-drop-group");
    const list = createTasklistList(kind, dateStr);
    items.forEach((item) => {
      // 繰越で時間指定を解除した予定の子孫も、元の階層のまま表示する。
      const wrapper = createTasklistFamilyWrapper();
      wrapper.trayItem = item;
      if (item.completed) wrapper.classList.remove("cal-unplanned-chip");
      const grid = buildTasklistTreeGrid(
        item,
        task => planChildrenOf(item, task === item ? null : task.id).filter(child => !child.done || !completionArchived(child)),
        PLAN_CHILD_MAX_DEPTH,
        (task, depth) => {
          if (depth > 0) {
            const chip = createThisWeekChildChip(task, item);
            chip.addEventListener("click", e => {
              e.stopPropagation();
              promptUnscheduledChildEdit(item, task, depth, () => persistItemsForDate(dateStr));
            });
            return attachTasklistStopwatch(chip, task, () => persistItemsForDate(dateStr), !!task.done);
          }
          const childCount = planChildrenOf(item, null).filter(child => !child.done || !completionArchived(child)).length;
          const chip = attachTasklistStopwatch(createTasklistRowChip(labelOf(item, fallbackLabel), 0, {hasChildren: childCount > 0}),
            item, () => persistItemsForDate(dateStr), !!item.completed);
          if (childCount) appendTasklistChildCountBadge(chip, childCount);
          if (item.completed) {
            markTasklistCompleted(chip);
            chip.addEventListener("click", () => promptRegularTaskEdit(dateStr, item));
            return chip;
          }
          bindTasklistReorderChip(chip, wrapper, list, () => promptRegularTaskEdit(dateStr, item), () => {
            captureUndoSnapshot();
            const newOrder = Array.from(list.children)
              .filter((c) => c.classList.contains("cal-unplanned-chip"))
              .map((c) => c.trayItem);
            applyReorderedSubset(itemsArrayForDate(dateStr), newOrder);
            persistItemsForDate(dateStr);
            renderCalendar();
          });
          return chip;
        },
        task => task === item ? TASKLIST_TREE_ROOT_ID : task.id
      );
      wrapper.appendChild(grid);
      list.appendChild(wrapper);
    });
    if (kind === "today") appendTasklistAddBtn(list, "今日中のタスクを追加", () => addUnscheduledTask(dateStr));
    container.appendChild(list);
  }

  // 子タスクを持つ予定(スケジュール内)1件ぶんの行(ルート+子/孫/ひ孫を
  // インデントして直後に並べる)。予定はタスクページ上で並べ替え/追加を
  // 行わない(スケジュール側で操作するもの)ので、並べ替え用wrapperは
  // 使わず直接containerへ積む。ルートをタップするとjumpDailyToPlanで
  // デイリーページのその予定の詳細を開く。
  // 子孫を持ち得るタスク1件ぶんの「樹形図」(親が1番左、子・孫・ひ孫と
  // 進むごとに1列ずつ右へ)を組み立てる汎用ヘルパー。既存の全展開ツリー
  // (renderSomedayTreeInto)のisVertical=true相当のgrid配置(列=深さ)と、
  // 同じ連結線描画(drawSomedayTreeConnectorLines)を、1家族だけ(行は
  // 常に1行)に限定して再利用する。
  //   rootTask: この家族の親タスク(予定/今週中アイテム/いつかタスク)
  //   getChildren(task): taskの直接の子タスク配列を返す
  //   maxDepth: 何段まで辿るか(PLAN_CHILD_MAX_DEPTH/SOMEDAY_MAX_DEPTH)
  //   createChipFn(task, depth): そのタスクのチップ要素を作る(ルート/
  //     子孫で見た目や挙動を分けたい場合はdepth===0で判定する)
  //   getId(task): 連結線描画用にチップを探すdata-someday-idの値を返す
  //     (既定はtask.id — 今週中/予定のルートのように安定したidを持たない
  //     場合だけ呼び出し側が合成idを返すカスタム版を渡す)
  // 親/子/孫/ひ孫の列見出し(deviceの深さと対応、常にこの4つの並び)。
  const TASKLIST_TREE_DEPTH_LABELS = ["親", "子", "孫", "ひ孫"];
  // スマホなど狭い画面では4分割せず、親→子孫の順に縦並びで表示する。
  // データ・タップ処理・並べ替え単位はPCの樹形図と共有する。
  const tasklistCompactLayout = window.matchMedia("(max-width: 600px)");

  function buildTasklistCompactTree(rootTask, getChildren, maxDepth, createChipFn, getId) {
    const tree = document.createElement("div");
    tree.className = "tasklist-family-tree tasklist-family-tree-compact";

    function appendBranch(list, task, depth) {
      const item = document.createElement("li");
      item.dataset.treeDepth = String(depth);
      const chip = createChipFn(task, depth);
      if (depth >= 5) {
        const label = chip.querySelector?.(".cal-unplanned-chip-label");
        if (label) label.dataset.treeDepth = String(depth);
      }
      chip.dataset.somedayId = getId(task);
      // A row-sized anchor keeps the last branch aligned to the card's
      // actual midpoint, even for wrapped titles and cards without timers.
      const node = document.createElement("div");
      node.className = "tasklist-compact-node";
      node.appendChild(wrapTasklistStopwatch(chip));
      item.appendChild(node);
      list.appendChild(item);

      const children = depth < maxDepth ? getChildren(task) : [];
      if (children.length) {
        const branch = document.createElement("ul");
        branch.setAttribute("role", "list");
        if (depth >= 4) branch.dataset.deep = "true";
        item.appendChild(branch);
        children.forEach((child) => appendBranch(branch, child, depth + 1));
      }
    }

    const root = document.createElement("ul");
    root.setAttribute("role", "list");
    tree.appendChild(root);
    appendBranch(root, rootTask, 0);
    return tree;
  }

  function buildTasklistTreeGrid(rootTask, getChildren, maxDepth, createChipFn, getId = (t) => t.id) {
    if (tasklistCompactLayout.matches) {
      return buildTasklistCompactTree(rootTask, getChildren, maxDepth, createChipFn, getId);
    }
    const levels = [[rootTask], [], [], []];
    function walk(task, depth) {
      if (depth >= maxDepth) return;
      getChildren(task).forEach((child) => {
        (levels[depth + 1] ||= []).push(child);
        walk(child, depth + 1);
      });
    }
    walk(rootTask, 0);

    const grid = document.createElement("div");
    grid.className = "tasklist-family-tree";
    if (levels.length > 4) {
      grid.classList.add("deep-tree");
      grid.style.gridTemplateColumns = `repeat(${levels.length}, minmax(115px, 1fr))`;
    }
    // 中身の有無に関わらず親/子/孫/ひ孫の4列を常に作る — 縦線と見出しで
    // 「どの列が何段目か」をどの家族(樹形図)でも同じ位置関係で示すため。
    levels.forEach((tasksAtDepth, depth) => {
      const col = document.createElement("div");
      col.className = "tasklist-family-tree-col";
      // 連結線(someday-branch-line)がこの後gridへ直接追加されるため、
      // CSSの:last-childでは(4列目の後にも兄弟要素が増えて)最後の列を
      // 正しく判定できない — depthで直接判定するクラスを付ける。
      if (depth === levels.length - 1) col.classList.add("tasklist-family-tree-col-last");
      col.style.gridColumn = String(depth + 1);
      col.style.gridRow = "1";

      const label = document.createElement("div");
      label.className = "tasklist-family-tree-col-label";
      label.textContent = TASKLIST_TREE_DEPTH_LABELS[depth] || `第${depth}階層`;
      col.appendChild(label);

      const cell = document.createElement("div");
      cell.className = "someday-tree-cell tasklist-family-tree-cell";
      tasksAtDepth.forEach((task) => {
        const chip = createChipFn(task, depth);
        chip.dataset.somedayId = getId(task);
        cell.appendChild(wrapTasklistStopwatch(chip));
      });
      col.appendChild(cell);

      grid.appendChild(col);
    });

    const connectorPairs = [];
    levels.slice(0, maxDepth).forEach((tasksAtDepth) => {
      tasksAtDepth.forEach((parentTask) => {
        const childTasks = getChildren(parentTask);
        if (childTasks.length) connectorPairs.push({ parentTask, childTasks });
      });
    });
    requestAnimationFrame(() => drawSomedayTreeConnectorLines(grid, connectorPairs, true, getId));
    return grid;
  }

  // 今週中タスク・予定はどちらもトップレベル自身に安定したidを持たない
  // ため、樹形図内だけで通用する合成idで代用する(drawSomedayTreeConnector
  // Linesはこの1つの樹形図(grid)の中だけをquerySelectorするので、他の
  // 家族の合成idと衝突する心配は無い)。
  const TASKLIST_TREE_ROOT_ID = "__tasklist_tree_root__";

  // 子タスクを持つ予定(スケジュール内)1件ぶんの樹形図。予定はタスク
  // ページ上で並べ替え/追加を行わない(スケジュール側で操作するもの)ので
  // wrapperは使わず、樹形図をそのままcontainerへ積む。ルートをタップ
  // するとopenTasklistPlanDetailでタスクページ上にモーダルを開き、
  // デイリーへ遷移せずその場で詳細を編集できるようにする。
  function buildTasklistPlanFamilyTree(plan, dateStr) {
    const getChildren = (task) => planChildrenOf(plan, task === plan ? null : task.id).filter(child => !child.done || !completionArchived(child));
    const directChildCount = getChildren(plan).length;
    const getId = (task) => (task === plan ? TASKLIST_TREE_ROOT_ID : task.id);

    return buildTasklistTreeGrid(plan, getChildren, PLAN_CHILD_MAX_DEPTH, (task, depth) => {
      if (depth === 0) {
        const rootChip = createTasklistRowChip(labelOf(plan, "予定"), 0, { hasChildren: directChildCount > 0 });
        rootChip.dataset.plannerInk = plannerInkForPlan(plan);
        const linkedItem = itemsArrayForDate(dateStr).find(it => it.planId === plan.id);
        rootChip.classList.toggle("planner-completed", !!linkedItem?.completed);
        if (!linkedItem?.completed) decorateTaskWorkflow(rootChip, plan);
        setElapsedAppointmentElement(rootChip, appointmentEndTimestamp(dateStr, plan));
        if (rootChip.dataset.plannerInk === "green") {
          attachTasklistStopwatch(rootChip, linkedItem || plan,
            linkedItem ? () => persistItemsForDate(dateStr) : savePlans, !!linkedItem?.completed);
        }
        if (directChildCount > 0) appendTasklistChildCountBadge(rootChip, directChildCount);
        rootChip.addEventListener("click", (e) => {
          e.stopPropagation();
          vibrate(10);
          openTasklistPlanDetail(dateStr, plan);
        });
        return rootChip;
      }
      return createTasklistPlanDescendantChip(dateStr, plan, task, depth);
    }, getId);
  }

  // その日1日ぶんの行(最優先→スケジュール内(子タスクを持つ予定、時刻順)
  // →今日中)を、渡されたcontainerへ直接積む。
  function appendTasklistDayRows(container, dateStr) {
    const priorityTasks = tasklistDayFlatItems(dateStr, true);
    const todayTasks = tasklistDayFlatItems(dateStr, false);
    const scheduled = plansForDate(dateStr)
      .filter(p => {
        const item = itemsArrayForDate(dateStr).find(it => it.planId === p.id);
        const hasVisibleChildren = planChildrenOf(p, null).some(child => !child.done || !completionArchived(child));
        const completedGreen = item?.completed && !completionArchived(item) && plannerInkForPlan(p) === "green";
        return hasVisibleChildren || completedGreen || (plannerInkForPlan(p) === "green" && !item?.completed);
      })
      .sort((a, b) => a.startMin - b.startMin);
    const allowEmpty = dateStr === state.day || !!(priorityTasks.length || scheduled.length || todayTasks.length);
    appendTasklistFlatCluster(container, dateStr, priorityTasks, {
      fallbackLabel: "繰越タスク", heading: "繰越", kind: "priority", allowEmpty: false
    });
    if (scheduled.length) {
      const group = appendTasklistGroup(container, "スケジュール内", dateStr === state.day ? "" : formatDateLabel(dateStr));
      scheduled.forEach(plan => group.appendChild(buildTasklistPlanFamilyTree(plan, dateStr)));
    }

    appendTasklistFlatCluster(container, dateStr, todayTasks, {
      fallbackLabel: "今日中タスク", heading: "今日中", kind: "today", allowEmpty
    });
  }

  // 今週中(その週限定・子を持ち得るタスク)1件ぶんの樹形図を、長押し
  // ドラッグでルートごと(子孫を引き連れたまま)並べ替え可能な1つの単位
  // として作る。
  function buildTasklistThisWeekFamilyBlock(item, weekStart, listEl) {
    const wrapper = createTasklistFamilyWrapper();
    wrapper.trayItem = item;
    const getChildren = (task) => planChildrenOf(item, task === item ? null : task.id).filter(child => !child.done || !completionArchived(child));
    const directChildCount = getChildren(item).length;
    const getId = (task) => (task === item ? TASKLIST_TREE_ROOT_ID : task.id);

    const grid = buildTasklistTreeGrid(item, getChildren, PLAN_CHILD_MAX_DEPTH, (task, depth) => {
      if (depth === 0) {
        const rootChip = attachTasklistStopwatch(createTasklistRowChip(labelOf(item, "今週中タスク"), 0, { hasChildren: directChildCount > 0 }), item, () => persistItemsForWeek(weekStart));
        if (directChildCount > 0) appendTasklistChildCountBadge(rootChip, directChildCount);
        bindTasklistReorderChip(rootChip, wrapper, listEl, () => promptWeeklyTaskEdit(weekStart, item), () => {
          captureUndoSnapshot();
          const newOrder = Array.from(listEl.children)
            .filter((c) => c.classList.contains("cal-unplanned-chip"))
            .map((c) => c.trayItem);
          applyReorderedSubset(itemsArrayForWeek(weekStart), newOrder);
          persistItemsForWeek(weekStart);
          renderCalendar();
        });
        return rootChip;
      }
      return createTasklistThisWeekDescendantChip(weekStart, item, task, depth);
    }, getId);

    wrapper.appendChild(grid);
    return wrapper;
  }

  // その週の今週中タスク一式(emptyOkの週(=今週)だけ、中身が空でもリスト
  // +＋ボタンを必ず出す)。
  function appendTasklistThisWeekCluster(container, weekStart, emptyOk) {
    const completed = completedSourceItems("weekly").filter(it => it.tasklistSource.weekStart === weekStart);
    const items = insertCompletedAtOriginalSlots(itemsArrayForWeek(weekStart), completed, it => it.tasklistSource.index);
    if (!items.length && !emptyOk) return;
    container = appendTasklistGroup(container, "今週中", emptyOk ? "" : formatDateLabel(weekStart) + "の週");
    const list = createTasklistList("weekly", weekStart);
    items.forEach(item => {
      if (completed.includes(item)) {
        const wrapper = createTasklistFamilyWrapper();
        wrapper.classList.remove("cal-unplanned-chip");
        wrapper.trayItem = item;
        wrapper.tasklistCompletedItem = item;
        wrapper.appendChild(buildTasklistTreeGrid(item, () => [], PLAN_CHILD_MAX_DEPTH,
          () => completedSourceChip(item), () => TASKLIST_TREE_ROOT_ID));
        list.appendChild(wrapper);
      } else list.appendChild(buildTasklistThisWeekFamilyBlock(item, weekStart, list));
    });
    appendTasklistAddBtn(list, "今週中のタスクを追加", () => addThisWeekTask(weekStart));
    container.appendChild(list);
  }

  // いつかタスクの子孫チップ(表示専用、タップで編集モーダルのみ)。色付け
  // は他ページのcreateSomedayChipと揃える(家族ごとにensureParentColorで
  // 色を割り当て、深さに応じてlightenHexでフェード)。
  function createTasklistSomedayDescendantChip(task, depth) {
    const chip = createTasklistRowChip(task.label, depth, { hasChildren: isParentTask(task.id) });
    if (isParentTask(task.id)) {
      const base = ensureParentColor(rootSomedayTask(task));
      chip.style.borderColor = base;
      chip.style.background = lightenHex(base, SOMEDAY_FILL_LIGHTEN[Math.min(depth, SOMEDAY_FILL_LIGHTEN.length - 1)] || 0);
      chip.style.color = depth >= 2 ? "var(--ink)" : "#fff";
    } else if (task.parentId) {
      chip.style.borderColor = ensureParentColor(rootSomedayTask(task));
    }
    chip.style.cursor = "default";
    const childCount = childrenOf(task.id).length;
    if (depth < SOMEDAY_MAX_DEPTH && childCount > 0) appendTasklistChildCountBadge(chip, childCount);
    chip.addEventListener("click", () => handleSomedayChipTap(task, true));
    return attachTasklistStopwatch(chip, task, saveSomeday);
  }

  // いつかタスク1件ぶんの樹形図を、長押しドラッグでルートごと(子孫を
  // 引き連れたまま)並べ替え可能な1つの単位として作る。
  function buildTasklistSomedayFamilyBlock(task, listEl, displayedTasks, completedById) {
    const wrapper = createTasklistFamilyWrapper();
    wrapper.trayItem = task;
    if (completedById.has(task.id)) wrapper.classList.remove("cal-unplanned-chip");
    const getChildren = t => displayedTasks.filter(child => child.parentId === t.id)
      .sort((a, b) => Number(displayedTasks.some(t => t.parentId === b.id)) - Number(displayedTasks.some(t => t.parentId === a.id)));
    const isParent = getChildren(task).length > 0;

    const grid = buildTasklistTreeGrid(task, getChildren, SOMEDAY_MAX_DEPTH, (t, depth) => {
      const completed = completedById.get(t.id);
      if (completed) return completedSourceChip(completed, depth, getChildren(t).length > 0);
      if (depth === 0) {
        const rootChip = attachTasklistStopwatch(createTasklistRowChip(t.label, 0, { hasChildren: isParent }), t, saveSomeday);
        if (isParent) {
          const base = ensureParentColor(rootSomedayTask(t));
          rootChip.style.borderColor = base;
          rootChip.style.background = lightenHex(base, SOMEDAY_FILL_LIGHTEN[0] || 0);
          rootChip.style.color = "#fff";
        }
        const childCount = getChildren(t).length;
        if (childCount > 0) appendTasklistChildCountBadge(rootChip, childCount);
        bindTasklistReorderChip(rootChip, wrapper, listEl, () => handleSomedayChipTap(t, true), () => {
          captureUndoSnapshot();
          const newOrder = Array.from(listEl.children)
            .filter((c) => c.classList.contains("cal-unplanned-chip"))
            .map((c) => c.trayItem);
          applyReorderedSubset(someday, newOrder);
          saveSomeday();
          renderCalendar();
        });
        return rootChip;
      }
      return createTasklistSomedayDescendantChip(t, depth);
    });

    wrapper.appendChild(grid);
    return wrapper;
  }

  // いつかタスク一式。並び順全体の一番最後、常に(空でも)リスト+＋を出す
  // (他ページ同様、いつかへ新規追加する入り口は常にあるべきため)。
  function appendTasklistSomedayCluster(container) {
    container = appendTasklistGroup(container, "いつか");
    const completed = completedSourceItems("someday");
    const completedById = new Map(completed.map(it => [it.tasklistSource.task.id, it]));
    const copies = completed.map(it => ({ ...it.tasklistSource.task, label: it.label }));
    const ids = new Set([...someday, ...copies].map(t => t.id));
    copies.forEach(t => { if (t.parentId && !ids.has(t.parentId)) t.parentId = null; });
    const displayedTasks = insertCompletedAtOriginalSlots(someday, copies, t => completedById.get(t.id).tasklistSource.index);
    const tasks = displayedTasks.filter(t => !t.parentId);
    const list = createTasklistList("someday");
    tasks.forEach(task => list.appendChild(buildTasklistSomedayFamilyBlock(task, list, displayedTasks, completedById)));
    appendTasklistAddBtn(list, "いつかを追加", addSomedayTask);
    container.appendChild(list);
  }

  // 内容がある(今日以降の)週の月曜日を全て集める — 今週(currentWeekStart)
  // は中身が無くても常に含める(今日の最優先/今日中の＋ボタンを出すため)。
  function tasklistRelevantWeekStarts() {
    const currentWeekStart = mondayOfWeek(state.day);
    const weekStarts = new Set([currentWeekStart]);
    Object.keys(drafts).forEach((d) => {
      if (d >= state.day) weekStarts.add(mondayOfWeek(d));
    });
    Object.keys(plans).forEach((d) => {
      if (d >= state.day) weekStarts.add(mondayOfWeek(d));
    });
    Object.keys(thisWeekTasks).forEach((ws) => {
      if (ws >= currentWeekStart && thisWeekTasks[ws] && thisWeekTasks[ws].length) weekStarts.add(ws);
    });
    completedSourceItems("weekly").forEach(it => {
      if (it.tasklistSource.weekStart >= currentWeekStart) weekStarts.add(it.tasklistSource.weekStart);
    });
    return Array.from(weekStarts).sort();
  }

  // Completion records and the existing timer history share one date group.
  // Join individual rows only by an explicit completion ID. Legacy history
  // has no such ID, so even matching labels are displayed as separate records.
  const tasklistArchiveOpenDates = new Map();
  const tasklistArchiveHost = document.getElementById("tasklistArchiveHost");
  const tasklistTimerDetails = document.getElementById("tasklistTimerDetails");
  tasklistTimerDetails.hidden = true;
  tasklistTimerDetails.inert = true;
  const tasklistLogSection = document.getElementById("tasklistLogSection");
  const tasklistTimerLabel = document.getElementById("tasklistTimerLabel");
  const tasklistTimerTotal = document.getElementById("tasklistTimerTotal");
  let tasklistArchiveSignature = null;

  function tasklistHistoryGroups(completions, workHistory, today) {
    const byDate = new Map();
    const get = date => {
      if (!byDate.has(date)) byDate.set(date, { date, completed: [], work: [], totalMs: 0 });
      return byDate.get(date);
    };
    completions.filter(entry => entry.date < today).forEach(entry => get(entry.date).completed.push(entry));
    workHistory.filter(rec => rec.date <= today).forEach(rec => {
      const group = get(rec.date);
      group.work = Array.isArray(rec.items) ? rec.items : [];
      group.totalMs = Number.isFinite(rec.totalMs) ? rec.totalMs : group.work.reduce((sum, item) => sum + (Number(item.elapsedMs) || 0), 0);
    });
    return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date)).map(group => {
      const remaining = group.work.slice();
      const completed = group.completed.map(entry => {
        const index = remaining.findIndex(item => item.completionId && item.completionId === entry.id);
        const work = index >= 0 ? remaining.splice(index, 1)[0] : null;
        return { ...entry, elapsedMs: work?.elapsedMs ?? null };
      });
      return { ...group, completed, work: remaining };
    });
  }

  function appendTasklistCompletedArchive(container) {
    const groups = tasklistHistoryGroups(state.completedTaskHistory, history, state.day);
    const signature = JSON.stringify([state.day, groups]);
    if (signature === tasklistArchiveSignature) return;
    tasklistArchiveSignature = signature;
    // Preserve the actual disclosure state even if a toggle event has not yet fired.
    container.querySelectorAll("details[data-completed-date]").forEach(group => {
      tasklistArchiveOpenDates.set(group.dataset.completedDate, group.open);
    });
    container.replaceChildren();
    if (!groups.length) return;
    const archive = document.createElement("section");
    archive.id = "tasklistCompletedArchive";
    archive.className = "tasklist-completed-archive";
    archive.setAttribute("aria-label", "日付別の完了済みタスクと時間記録");
    groups.forEach(({date, completed, work, totalMs}, index) => {
      const group = document.createElement("details");
      group.dataset.completedDate = date;
      group.open = tasklistArchiveOpenDates.has(date) ? tasklistArchiveOpenDates.get(date) : index === 0;
      group.addEventListener("toggle", () => {
        if (!group.isConnected) return;
        tasklistArchiveOpenDates.set(date, group.open);
        updateTasklistScrollbar();
      });
      const summary = document.createElement("summary");
      const dateLabel = document.createElement("span");
      dateLabel.textContent = (date.slice(0, 4) !== state.day.slice(0, 4) ? date.slice(0, 4) + "/" : "") + formatDateLabel(date) + (date === state.day ? " 保存済み" : "");
      const stats = document.createElement("span");
      stats.className = "tasklist-log-meta";
      if (completed.length) {
        const count = document.createElement("span");
        count.textContent = completed.length + "件完了";
        stats.appendChild(count);
      }
      if (totalMs > 0) {
        const total = document.createElement("span");
        total.className = "tasklist-log-duration";
        total.textContent = formatTime(totalMs);
        stats.appendChild(total);
      }
      summary.append(dateLabel, stats);
      group.appendChild(summary);
      completed.forEach(entry => {
        const row = document.createElement("div");
        row.className = "tasklist-archive-row planner-completed";
        row.dataset.plannerInk = "green";
        const main = document.createElement("div");
        main.className = "tasklist-log-row-main";
        const label = document.createElement("span");
        label.className = "tasklist-archive-label";
        label.textContent = entry.label;
        main.appendChild(label);
        if (entry.elapsedMs !== null) {
          const duration = document.createElement("span");
          duration.className = "tasklist-log-duration";
          duration.textContent = formatTime(entry.elapsedMs);
          main.appendChild(duration);
        }
        row.appendChild(main);
        if (entry.parentLabel) {
          const parent = document.createElement("small");
          parent.textContent = entry.parentLabel;
          row.appendChild(parent);
        }
        group.appendChild(row);
      });
      if (work.length) {
        const label = document.createElement("div");
        label.className = "tasklist-work-log-label";
        label.textContent = "作業記録";
        group.appendChild(label);
        work.forEach(entry => {
          const row = document.createElement("div");
          row.className = "tasklist-work-log-row";
          const name = document.createElement("span");
          name.textContent = entry.label;
          const duration = document.createElement("span");
          duration.className = "tasklist-log-duration";
          duration.textContent = formatTime(entry.elapsedMs);
          row.append(name, duration);
          group.appendChild(row);
        });
      }
      archive.appendChild(group);
    });
    container.appendChild(archive);
  }

  function scrollTasklistLogIntoView() {
    const offset = tasklistLogSection.getBoundingClientRect().top - tasklistScrollArea.getBoundingClientRect().top;
    tasklistScrollArea.scrollTop += offset;
  }

  function openTasklistLog() {
    if (activePage !== TASKLIST_PAGE) goToPage(TASKLIST_PAGE);
    if (!isLive()) goToDate(state.day);
    requestAnimationFrame(() => {
      if (activePage === TASKLIST_PAGE) scrollTasklistLogIntoView();
    });
  }
  document.getElementById("tasklistLogJumpBtn").addEventListener("click", openTasklistLog);
  tasklistTimerDetails.addEventListener("toggle", () => {
    updateTasklistScrollbar();
    if (activePage === TASKLIST_PAGE) rememberViewNavigation();
  });

  // タスクページ全体をこの順で組み立てる:
  //   [今週、今日から残りの曜日まで、曜日ごとに最優先→スケジュール内→
  //   今日中]→[今週の今週中]→[来週、月曜から日曜まで同じ順]→[来週の
  //   今週中]→…(内容がある週だけ繰り返す)→[いつか]
  // カテゴリごとに小見出しを付け、日時順の並びはそのままにする。
  function renderTasklistUnifiedList() {
    if (tasklistReorderCtx) {
      tasklistLayoutRefreshPending = true;
      return;
    }
    reconcileTaskTimers();
    tasklistUnifiedList.innerHTML = "";
    const currentWeekStart = mondayOfWeek(state.day);

    tasklistRelevantWeekStarts().forEach((weekStart) => {
      const isCurrentWeek = weekStart === currentWeekStart;
      const startDay = isCurrentWeek ? state.day : weekStart;
      const weekEnd = addDaysStr(weekStart, 6);
      for (let dateStr = startDay; dateStr <= weekEnd; dateStr = addDaysStr(dateStr, 1)) {
        appendTasklistDayRows(tasklistUnifiedList, dateStr);
      }
      appendTasklistThisWeekCluster(tasklistUnifiedList, weekStart, isCurrentWeek);
    });

    appendTasklistSomedayCluster(tasklistUnifiedList);
    appendTasklistCompletedArchive(tasklistArchiveHost);
    // Add controls alone are not tasks. The same family-tree DOM is used
    // for every actual entry (including future dates and nested tasks).
    document.getElementById("tasklistEmptyPanel").hidden =
      !!tasklistUnifiedList.querySelector(".tasklist-family-tree button.cal-unplanned-chip:not(.planner-completed):not(.cal-plan-child-chip-done)");
    document.getElementById("tasklistEmptyTitle").textContent = tasklistUnifiedList.querySelector(".planner-completed, .cal-plan-child-chip-done")
      ? "未完了のタスクがありません" : "表示するタスクがありません";
    updateTasklistScrollbar();
    // 追加/削除直後はまだレイアウトが確定しておらず、scrollHeightが1フレーム
    // 古い値のままのことがあるため、確定後にもう一度合わせ直す。
    requestAnimationFrame(updateTasklistScrollbar);
  }

  // Empty-list shortcuts use the same confirmed name-entry paths as the
  // daily trays. No sample records or automatic task creation.
  document.getElementById("emptyAddTodayBtn").addEventListener("click", () => addUnscheduledTask(state.day));

  // 右端に常時重ねる縦スクロールバーのつまみの高さ・位置を、実際の
  // スクロール量(#tasklistScrollAreaのscrollTop/scrollHeight)に合わせて
  // 描き直す。スクロール可能な分が無ければ(内容が画面に収まっていれば)
  // バーごと隠す。
  const TASKLIST_SCROLLBAR_INSET = 4; // CSSの.tasklist-scrollbarのtop/bottomと合わせる
  const TASKLIST_SCROLLBAR_MIN_THUMB = 24;
  function updateTasklistScrollbar() {
    const el = tasklistScrollArea;
    const viewH = el.clientHeight;
    const contentH = el.scrollHeight;
    if (contentH <= viewH + 1) {
      tasklistScrollbar.hidden = true;
      return;
    }
    tasklistScrollbar.hidden = false;
    const trackH = Math.max(0, viewH - TASKLIST_SCROLLBAR_INSET * 2);
    const thumbH = Math.min(trackH, Math.max(TASKLIST_SCROLLBAR_MIN_THUMB, (viewH / contentH) * trackH));
    const maxThumbTop = Math.max(0, trackH - thumbH);
    const maxScroll = contentH - viewH;
    const ratio = maxScroll > 0 ? el.scrollTop / maxScroll : 0;
    tasklistScrollbarThumb.style.height = `${thumbH}px`;
    tasklistScrollbarThumb.style.top = `${ratio * maxThumbTop}px`;
  }
  tasklistScrollArea.addEventListener("scroll", updateTasklistScrollbar, { passive: true });
  window.addEventListener("resize", updateTasklistScrollbar);
  tasklistCompactLayout.addEventListener("change", () => {
    // 幅の切り替え時にだけ再描画。ドラッグ中は指を離すまで待つ。
    if (tasklistReorderCtx) {
      tasklistLayoutRefreshPending = true;
    } else {
      renderTasklistUnifiedList();
    }
  });

  // つまみ自体を直接ドラッグしてスクロールする — チップの長押し判定
  // (タップ/並べ替え/スクロールの3択)を経由しない独立した操作なので、
  // 指の動きの向きや速さに関係なく、どんな時でも確実にスクロールできる。
  let tasklistScrollbarDragCtx = null;
  tasklistScrollbarThumb.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    if (tasklistScrollMomentumCancel) {
      tasklistScrollMomentumCancel();
      tasklistScrollMomentumCancel = null;
    }
    const el = tasklistScrollArea;
    const viewH = el.clientHeight;
    const trackH = Math.max(0, viewH - TASKLIST_SCROLLBAR_INSET * 2);
    const thumbH = tasklistScrollbarThumb.getBoundingClientRect().height;
    const maxThumbTop = Math.max(0, trackH - thumbH);
    const maxScroll = el.scrollHeight - viewH;
    tasklistScrollbarThumb.classList.add("dragging");
    tasklistScrollbarDragCtx = {
      startY: e.clientY,
      startTop: parseFloat(tasklistScrollbarThumb.style.top) || 0,
      maxThumbTop,
      maxScroll,
    };
    document.addEventListener("pointermove", onTasklistScrollbarThumbMove);
    document.addEventListener("pointerup", onTasklistScrollbarThumbEnd);
    document.addEventListener("pointercancel", onTasklistScrollbarThumbEnd);
  });

  function onTasklistScrollbarThumbMove(e) {
    if (!tasklistScrollbarDragCtx) return;
    e.preventDefault();
    const ctx = tasklistScrollbarDragCtx;
    const dy = e.clientY - ctx.startY;
    const newTop = Math.max(0, Math.min(ctx.maxThumbTop, ctx.startTop + dy));
    const ratio = ctx.maxThumbTop > 0 ? newTop / ctx.maxThumbTop : 0;
    tasklistScrollArea.scrollTop = ratio * ctx.maxScroll;
  }

  function onTasklistScrollbarThumbEnd() {
    document.removeEventListener("pointermove", onTasklistScrollbarThumbMove);
    document.removeEventListener("pointerup", onTasklistScrollbarThumbEnd);
    document.removeEventListener("pointercancel", onTasklistScrollbarThumbEnd);
    tasklistScrollbarThumb.classList.remove("dragging");
    tasklistScrollbarDragCtx = null;
  }

  // いつかタスクを今週中(weekStart週)へ移す共通処理。子タスクを抱えた
  // タスク(親)もそのまま家系ごと運ぶ(最優先/今日中と違い、今週中は
  // いつか同様に階層を許容するため) — スケジュールへ落とす時と同じ方針
  // (buildPlanChildrenFromSomedayTask)。呼び出し側でcaptureUndoSnapshot/
  // vibrate/renderCalendarを行うこと。
  function addSomedayTaskToThisWeek(weekStart, task) {
    const taskIsParent = isParentTask(task.id);
    const item = { label: task.label, ...taskTimerLink(task) };
    if (taskIsParent) {
      const children = buildPlanChildrenFromSomedayTask(task);
      if (children.length) item.children = children;
    }
    ensureItemsArrayForWeek(weekStart).push(item);
    persistItemsForWeek(weekStart);
    if (taskIsParent) {
      removeSomedayTaskAndDescendants(task.id);
    } else {
      removeSomedayTaskPromotingChildren(task.id);
    }
    saveSomeday();
  }

  async function addThisWeekTask(weekStart = currentWeekStartKey()) {
    const name = await openNameModal("");
    if (name === null) return;
    const label = name.trim();
    if (!label) return;
    captureUndoSnapshot();
    ensureItemsArrayForWeek(weekStart).push({ label });
    persistItemsForWeek(weekStart);
    renderCalendar();
  }
  // addEventListenerへ関数参照を直接渡すと、クリックのPointerEventが第一
  // 引数(weekStart)に化けてしまう(デフォルト引数は「未指定」の時しか
  // 効かず、addEventListenerは常にイベントを渡すため)ので、必ず引数なし
  // で呼ぶラッパーを挟む。
  weeklyThisWeekAddBtn.addEventListener("click", () => addThisWeekTask());
  dailyThisWeekAddBtn.addEventListener("click", () => addThisWeekTask());

  // いつかの完了(completeSomedayTask)と同じ扱い: 階層/置き場から外れて
  // 今日のログに完了実績として残る。
  function completeThisWeekTask(weekStart, item) {
    if (!workflowCanAdvance(item)) return;
    captureUndoSnapshot();
    const items = itemsArrayForWeek(weekStart);
    const idx = items.indexOf(item);
    if (idx >= 0) items.splice(idx, 1);
    const logItem = Object.assign(freshItem(item.label), taskTimerLink(item));
    const next = nextWorkflowTask(item);
    if (next) {
      items.splice(Math.max(0, idx), 0, next);
      logItem.flowAdvance = workflowAdvanceRecord(next, "weekly:" + weekStart);
    }
    persistItemsForWeek(weekStart);
    logItem.completed = true;
    logItem.tasklistSource = { kind: "weekly", weekStart, index: idx, task: JSON.parse(JSON.stringify(item)) };
    recordTasklistCompletion(logItem);
    ensureItemsArrayForDate(state.day).push(logItem);
    sortItemsByPlan(state.day);
    persistItemsForDate(state.day);
    refreshTimerIfShowing(state.day);
    vibrate(20);
    renderCalendar();
  }

  // 今週中の親タスクも子を直接追加できる。特定の日付を持たないため
  // マンスリー表示トグルは引き続き対象外。
  function promptWeeklyTaskEdit(weekStart, item) {
    openTaskChoiceModal(item, {
      showAddChild: true,
      showComplete: true,
      completeLabel: "完了",
      showMemo: true,
    }).then((choice) => {
      if (choice === "workflow" || choice === "waiting") {
        applyWorkflowChoice(item, choice, () => persistItemsForWeek(weekStart), null);
      } else if (choice === "edit") {
        openNameModal(item.label).then((name) => {
          if (name === null) return;
          const label = name.trim();
          if (!label) return;
          captureUndoSnapshot();
          item.label = label;
          persistItemsForWeek(weekStart);
          renderCalendar();
        });
      } else if (choice === "memo") {
        openMemoModal(item.memo).then((text) => {
          if (text === null) return;
          captureUndoSnapshot();
          const trimmed = text.trim();
          if (trimmed) item.memo = trimmed;
          else delete item.memo;
          persistItemsForWeek(weekStart);
          renderCalendar();
        });
      } else if (choice === "addChild") {
        openNameModal("", PLAN_CHILD_LABELS[0]).then((name) => {
          if (name === null || !name.trim()) return;
          captureUndoSnapshot();
          addPlanChildToTree(item, null, name.trim());
          persistItemsForWeek(weekStart);
          if (currentWeekStartKey() === weekStart) {
            collapseTodayDrilldown();
            collapseSomedaySubtaskLayers();
            activeThisWeekItem = item;
          }
          renderCalendar();
        });
      } else if (choice === "complete") {
        completeThisWeekTask(weekStart, item);
      } else if (choice === "delete") {
        captureUndoSnapshot();
        const items = itemsArrayForWeek(weekStart);
        const idx = items.indexOf(item);
        if (idx >= 0) items.splice(idx, 1);
        persistItemsForWeek(weekStart);
        renderCalendar();
      }
    });
  }

  // 今週中の樹形図で、子/孫/ひ孫チップ(ルート自身ではない)を
  // タップした時。データ形(id/parentId/done)は予定の子タスクと同じ
  // (planChildrenOf/addPlanChildToTree/removePlanChildAndDescendantsは
  // どちらもそのまま使い回せる)ので、promptPlanChildEditOrAddChildと
  // ほぼ同じ選択肢・処理を、保存先だけ今週中用(persistItemsForWeek)に
  // 差し替えて提供する。
  function promptTasklistThisWeekChildEdit(weekStart, item, child, depth) {
    return promptUnscheduledChildEdit(item, child, depth, () => persistItemsForWeek(weekStart));
  }

  function promptUnscheduledChildEdit(item, child, depth, persist) {
    const rootCompleted = !!item.completed;
    const showComplete = true;
    openTaskChoiceModal(child, {
      showAddChild: !child.done && !rootCompleted && !hasFinishedPlanAncestor(item, child),
      showComplete,
      completeLabel: child.done ? "完了を取り消す" : "完了",
      showMemo: true,
    }).then((choice) => {
      if (choice === "workflow" || choice === "waiting") {
        applyWorkflowChoice(child, choice, persist, null);
      } else if (choice === "edit") {
        openNameModal(child.label).then((name) => {
          if (name === null) return;
          const label = name.trim();
          if (!label) return;
          captureUndoSnapshot();
          child.label = label;
          updateTasklistCompletionLabel(child);
          if (child.tasklistCompletionId) saveState();
          persist();
          renderCalendar();
        });
      } else if (choice === "memo") {
        openMemoModal(child.memo).then((text) => {
          if (text === null) return;
          captureUndoSnapshot();
          const trimmed = text.trim();
          if (trimmed) child.memo = trimmed;
          else delete child.memo;
          persist();
          renderCalendar();
        });
      } else if (choice === "addChild") {
        openNameModal("", (PLAN_CHILD_LABELS[depth] || "子タスク名を入力")).then((name) => {
          if (name === null || !name.trim()) return;
          captureUndoSnapshot();
          addPlanChildToTree(item, child.id, name.trim());
          persist();
          renderCalendar();
        });
      } else if (choice === "complete") {
        if (!toggleWorkflowChild(item, child, rootCompleted)) return;
        if (child.done) recordTasklistCompletion(child, todayStr(), item.label);
        else forgetTasklistCompletion(child);
        saveState();
        persist();
        renderCalendar();
      } else if (choice === "delete") {
        captureUndoSnapshot();
        removePlanChildAndDescendants(item, child.id);
        persist();
        renderCalendar();
      }
    });
  }

  // 最優先チップ/今日中(デイリー)行、どちらの横スクロールトレイの
  // チップも、いつかのチップ(onSomedayChipDragMove参照)と同じ3通りの
  // ジェスチャーを持つ — itemClass/fallbackLabelだけがトレイごとに違う
  // (見た目のクラス名と、ラベル未入力時のプレースホルダー文言):
  //   - 素早く横方向中心の動き: トレイをスクロール(JS駆動 — 対象クラスが
  //     touch-action:noneを持つので、チップ上で始まったタッチはJS側で
  //     scrollLeftを動かさない限りネイティブスクロールが始まらない)
  //   - 素早く縦方向中心の動き: 今日のグリッドへドロップしてスケジュール
  //     (またはいつかトレイへ落として、フラットなitemのままいつかへ戻す)
  //   - 静止したまま長押し(CHIP_REORDER_LONGPRESS_MS)してからdrag:
  //     このトレイ内での並べ替え
  let trayDragCtx = null;

  // scopeTypeは"day"(既定、itemsArrayForDate/persistItemsForDateで永続化
  // する今日中・最優先。持ち上げは自分の日付の列だけが対象)か"week"
  // (itemsArrayForWeek/persistItemsForWeekで永続化する今週中。特定の
  // 曜日に紐付いていないので、表示中の週の列すべて(過去日は除く)が
  // 持ち上げの対象になる — いつかへの差し戻しはまだ未対応)。
  function startTrayItemDrag(e, chip, item, dateStr, itemClass, fallbackLabel, scopeType = "day") {
    if (e.button !== undefined && e.button !== 0) return;
    e.stopPropagation();
    if (chipTrayMomentumCancel) {
      chipTrayMomentumCancel();
      chipTrayMomentumCancel = null;
    }
    const listEl = chip.parentElement;
    trayDragCtx = {
      chip,
      item,
      dateStr,
      scopeType,
      listEl,
      itemClass,
      fallbackLabel,
      phase: "pending", // "pending" -> "schedule" | "reorder" | "scroll"
      heldLongEnough: false,
      startClientX: e.clientX,
      startClientY: e.clientY,
      ...trayAxis(chip, listEl, e),
      targetCol: null,
      clientY: e.clientY,
      longPressTimer: null,
      lastMoveTime: null,
      scrollVelocity: 0,
      lastClientX: e.clientX,
      scrollRafId: null,
      autoScrollActive: false,
      autoScrollRafId: null,
      // ドラッグ中に一度でも指がstartClientX/Yからどれだけ離れたか(離れた
      // 最大距離)。指を離した瞬間の位置がstartに近くても、途中で大きく
      // 動かしていれば意図的なドラッグなので、タップ扱いにするかどうかの
      // 判定は「離した位置」ではなく「一番離れた距離」で見る必要がある
      // (今週中のタスクを持ち上げてからどこにも落とさず今週中欄自体へ
      // 戻した場合、離した位置はstartのすぐ近くに戻ってしまうため)。
      maxDistFromStart: 0,
    };
    trayDragCtx.longPressTimer = setTimeout(() => {
      if (!trayDragCtx || trayDragCtx.phase !== "pending") return;
      trayDragCtx.longPressTimer = null;
      trayDragCtx.heldLongEnough = true;
      trayDragCtx.chip.classList.add("armed");
      vibrate(10);
    }, CHIP_REORDER_LONGPRESS_MS);
    document.addEventListener("pointermove", onTrayItemDragMove);
    document.addEventListener("pointerup", onTrayItemDragEnd);
    document.addEventListener("pointercancel", onTrayItemDragEnd);
  }

  function runTrayReorderStep(ctx) {
    const desiredLeft = desiredTrayAxis(ctx);
    positionTrayReorderChip(ctx, desiredLeft);
    moveTrayReorderSlot(ctx, ctx.itemClass, desiredLeft);
  }

  function onTrayItemDragMove(e) {
    if (!trayDragCtx) return;
    const ctx = trayDragCtx;
    ctx.lastClientX = e.clientX;
    ctx.lastClientY = e.clientY;
    ctx.lastPointerAxis = ctx.vertical ? e.clientY : e.clientX;
    const distFromStart = Math.hypot(e.clientX - ctx.startClientX, e.clientY - ctx.startClientY);
    if (distFromStart > ctx.maxDistFromStart) ctx.maxDistFromStart = distFromStart;

    if (ctx.phase === "pending") {
      const dx = e.clientX - ctx.startClientX;
      const dy = e.clientY - ctx.startClientY;
      if (Math.hypot(dx, dy) < PLAN_MOVE_TOLERANCE) return;
      const along = Math.abs(ctx.vertical ? dy : dx);
      const across = Math.abs(ctx.vertical ? dx : dy);
      if (ctx.longPressTimer) {
        clearTimeout(ctx.longPressTimer);
        ctx.longPressTimer = null;
      }
      if (!ctx.heldLongEnough && along > across) {
        ctx.chip.classList.remove("armed");
        ctx.phase = "scroll";
      } else {
        // heldLongEnoughなら縦方向が横方向よりはるかに大きい場合だけ、
        // そうでなければ常に、「縦寄りの動き」とみなす。scopeTypeが
        // "day"(今日中/最優先)でも"week"(今週中)でも同じくスケジュール
        // への持ち上げとして扱う(下のscheduleフェーズ側でscopeType別に
        // 挙動を分ける)。保持済みで縦寄りでない(=保持した指のちょっと
        // したぶれの範囲)場合は並べ替えの継続 — スケジュール内で予定を
        // 動かす時と同様、保持した指が上下に少しずれても「持ち上げ」には
        // 化けないようにして、指で画面が見づらくなるのを防ぐ。
        const liftedVertically = ctx.heldLongEnough
          ? across > along * CHIP_HOLD_LIFT_AXIS_RATIO
          : along <= across;
        if (liftedVertically) {
          ctx.chip.classList.remove("armed");
          ctx.phase = "schedule";
          ctx.chip.classList.add("dragging");
          vibrate(15);
        } else {
          ctx.chip.classList.remove("armed");
          ctx.phase = "reorder";
          ctx.chip.classList.add("reordering");
          ctx.chip.style.transition = "none";
          vibrate(15);
          startChipReorderAutoScroll(ctx, () => runTrayReorderStep(ctx));
        }
      }
    }

    if (ctx.phase === "scroll") {
      e.preventDefault();
      // pointermove can fire faster than the browser repaints, so writing
      // scrollLeft straight from the event handler can end up doing extra
      // layout work the eye never sees a frame of — batching to one write
      // per animation frame keeps the finger-follow perfectly responsive
      // (still reads the very latest pointer position) while feeling
      // smoother, since the tray only actually moves once per paint.
      ctx.lastClientX = e.clientX;
      if (!ctx.scrollRafId) {
        ctx.scrollRafId = requestAnimationFrame(() => {
          ctx.scrollRafId = null;
          if (!trayDragCtx || trayDragCtx !== ctx || ctx.phase !== "scroll") return;
          updateTrayScroll(ctx);
        });
      }
      return;
    }

    if (ctx.phase === "schedule") {
      e.preventDefault();
      showDragGhost(e.clientX, e.clientY, labelOf(ctx.item, ctx.fallbackLabel));

      if (ctx.scopeType === "week") {
        // 今週中はいつか同様、いつかトレイへドロップすると差し戻せる。
        const boxRect = trayDropRect(calendarUnplannedBox);
        const overBox = rectContains(boxRect, e.clientX, e.clientY);
        calendarUnplannedBox.classList.toggle("drop-target", overBox);
        ctx.overUnplannedBox = overBox;
        if (overBox) {
          ctx.overZone = false;
          Array.from(calendarWeekGrid.children).forEach((c) => c.classList.remove("drop-target"));
          unscheduledZoneCols().forEach((c) => c.classList.remove("drop-target"));
          calendarUnscheduledRow.classList.remove("drop-target");
          ctx.targetCol = null;
          clearTaskPlacementPreview();
          return;
        }

        // 今日中/当日中への「時間未定」割り当て: いつか同様、子タスクを
        // 抱えたタスクは階層を持てないこのフラットな置き場には落とせない。
        // 列を持たないデイリーの「今日中」トレイでは、列の代わりにトレイ
        // 自身(dataset.dateが表示中の唯一の日付)を対象にする。
        const unschedCols = unscheduledZoneCols();
        let zoneTargetCol = null;
        let overZone = false;
        {
          if (unschedCols.length) {
            for (const col of unschedCols) {
              if (rectContains(col.getBoundingClientRect(), e.clientX, e.clientY)) {
                zoneTargetCol = col;
                overZone = true;
                break;
              }
            }
          } else if (rectContains(calendarUnscheduledRow.getBoundingClientRect(), e.clientX, e.clientY)) {
            zoneTargetCol = calendarUnscheduledRow;
            overZone = true;
          }
        }
        if (unschedCols.length) {
          unschedCols.forEach((c) => c.classList.toggle("drop-target", c === zoneTargetCol));
        } else {
          calendarUnscheduledRow.classList.toggle("drop-target", overZone);
        }
        ctx.overZone = overZone;
        if (overZone) {
          Array.from(calendarWeekGrid.children).forEach((c) => c.classList.remove("drop-target"));
          ctx.targetCol = zoneTargetCol;
          clearTaskPlacementPreview();
          return;
        }
        if (unschedCols.length) unschedCols.forEach((c) => c.classList.remove("drop-target"));
        else calendarUnscheduledRow.classList.remove("drop-target");

        // 特定の曜日に紐付いていないタスクなので、今日中/最優先の「自分の
        // 日付の列だけ」より対象を広げ、表示中の週の列すべてを対象にする。
        const bodyRect = calendarWeekBody.getBoundingClientRect();
        const weekCols = Array.from(calendarWeekGrid.children);
        let weekTargetCol = null;
        for (const col of weekCols) {
          const rect = col.getBoundingClientRect();
          if (
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= Math.max(rect.top, bodyRect.top) &&
            e.clientY <= Math.min(rect.bottom, bodyRect.bottom)
          ) {
            weekTargetCol = col;
            break;
          }
        }
        weekCols.forEach((c) => c.classList.toggle("drop-target", c === weekTargetCol));
        ctx.targetCol = weekTargetCol;
        ctx.clientY = e.clientY;
        if (weekTargetCol) {
          showTaskPlacementPreview(ctx, weekTargetCol, labelOf(ctx.item, ctx.fallbackLabel), e.clientX, e.clientY);
        } else {
          clearTaskPlacementPreview();
        }
        return;
      }

      const boxRect = trayDropRect(calendarUnplannedBox);
      const overBox = rectContains(boxRect, e.clientX, e.clientY);
      calendarUnplannedBox.classList.toggle("drop-target", overBox);
      ctx.overUnplannedBox = overBox;
      if (overBox) {
        ctx.overThisWeekBox = false;
        calendarThisWeekBox.classList.remove("drop-target");
        Array.from(calendarWeekGrid.children).forEach((c) => c.classList.remove("drop-target"));
        ctx.targetCol = null;
        clearTaskPlacementPreview();
        return;
      }

      // 今日中/最優先からも今週中へ移せる — いつか同様、まだ「時間未定」の
      // タスクなのでそのまま横滑りできる置き場という位置づけ。
      const thisWeekBoxRect = trayDropRect(calendarThisWeekBox);
      const overThisWeekBox = rectContains(thisWeekBoxRect, e.clientX, e.clientY);
      calendarThisWeekBox.classList.toggle("drop-target", overThisWeekBox);
      ctx.overThisWeekBox = overThisWeekBox;
      if (overThisWeekBox) {
        Array.from(calendarWeekGrid.children).forEach((c) => c.classList.remove("drop-target"));
        ctx.targetCol = null;
        clearTaskPlacementPreview();
        return;
      }

      const bodyRect = calendarWeekBody.getBoundingClientRect();
      const cols = Array.from(calendarWeekGrid.children);
      let targetCol = null;
      for (const col of cols) {
        if (col.dataset.date !== ctx.dateStr) continue;
        const rect = col.getBoundingClientRect();
        if (
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= Math.max(rect.top, bodyRect.top) &&
          e.clientY <= Math.min(rect.bottom, bodyRect.bottom)
        ) {
          targetCol = col;
          break;
        }
      }
      cols.forEach((c) => c.classList.toggle("drop-target", c === targetCol));
      ctx.targetCol = targetCol;
      ctx.clientY = e.clientY;

      if (targetCol) {
        showTaskPlacementPreview(ctx, targetCol, labelOf(ctx.item, ctx.fallbackLabel), e.clientX, e.clientY);
      } else {
        clearTaskPlacementPreview();
      }
      return;
    }

    if (ctx.phase === "reorder") {
      e.preventDefault();
      runTrayReorderStep(ctx);
    }
  }

  function onTrayItemDragEnd(e) {
    if (!trayDragCtx) return;
    const ctx = trayDragCtx;
    document.removeEventListener("pointermove", onTrayItemDragMove);
    document.removeEventListener("pointerup", onTrayItemDragEnd);
    document.removeEventListener("pointercancel", onTrayItemDragEnd);
    stopChipReorderAutoScroll(ctx);
    if (ctx.longPressTimer) clearTimeout(ctx.longPressTimer);
    ctx.chip.classList.remove("armed");
    Array.from(calendarWeekGrid.children).forEach((c) => c.classList.remove("drop-target"));
    unscheduledZoneCols().forEach((c) => c.classList.remove("drop-target"));
    calendarUnscheduledRow.classList.remove("drop-target");
    calendarUnplannedBox.classList.remove("drop-target");
    calendarThisWeekBox.classList.remove("drop-target");
    clearTaskPlacementPreview();
    clearDragGhost();

    if (e?.type === "pointercancel" && ctx.phase === "schedule") {
      ctx.chip.classList.remove("dragging");
      trayDragCtx = null;
      return;
    }

    // 今週中チップのタップ(子タスクを抱えていれば展開/折りたたみの
    // 切り替え、そうでなければhandleThisWeekLeafTap)は、実機の指の揺れで
    // 「pending」のまま最後まで留まらずschedule/scroll等へ倒れてしまっても
    // 確実に効くようにしたい。距離のしきい値で「これはタップだったはず」
    // と先読みするのではなく、各フェーズが実際に「有効な移動先が無かった/
    // 実質何も起きなかった」と結論した、まさにその地点でだけ扱う(距離に
    // 依存しないぶん、揺れの大小に関係なく確実に効く)。
    const isThisWeekTap = ctx.scopeType === "week";

    if (ctx.phase === "pending") {
      trayDragCtx = null;
      if (isThisWeekTap) {
        handleThisWeekTapLikeRelease(ctx.dateStr, ctx.item);
      } else if (ctx.itemClass === "cal-unscheduled-row") {
        handleTodayTaskTap(ctx.dateStr, ctx.item);
      } else if (activeTodayTask || activeThisWeekItem || activeSomedayIds.some((id) => id)) {
        // 今週中/いつかのどちらかをドリルダウン表示中に、無関係な
        // 最優先/今日中チップをタップした場合は、この項目自身の編集
        // モーダルは開かず、まずその展開を閉じるだけにする(他の家族の
        // タップハンドラと同じ「よそ見していた展開を閉じる」挙動)
        collapseAllDrilldowns();
      } else {
        promptRegularTaskEdit(ctx.dateStr, ctx.item);
      }
      return;
    }

    if (ctx.phase === "scroll") {
      flushTrayScroll(ctx);
      const velocity = ctx.scrollVelocity;
      trayDragCtx = null;
      // 横方向の揺れだけでscrollフェーズへ倒れた実質タップ(実際の移動量
      // がごくわずかなまま)は、トレイをスクロールする代わりにタップとして
      // 扱う — 本当に指でトレイをスワイプした場合はTAP_LIKE_RELEASE_
      // TOLERANCEよりずっと大きく動くので、通常のスクロール操作を巻き込む
      // 心配は無い。指を離した位置(start基準の差分)ではなく、ドラッグ中に
      // 一番離れた距離(maxDistFromStart)で判定する — 大きくスワイプした
      // 後に指がstart付近まで戻ってきて離された場合でも、実際には大きく
      // 動かした意図的な操作なのでタップ扱いにしないため。
      if (isThisWeekTap && ctx.maxDistFromStart < TAP_LIKE_RELEASE_TOLERANCE) {
        handleThisWeekTapLikeRelease(ctx.dateStr, ctx.item);
        return;
      }
      suppressNextOutsideTapCollapse = true;
      // ブラウザがスワイプ終端にclickを出さない(=既にトレイの内側で
      // 指を離した)場合にフラグが残り続けないよう、直後に自動で戻す。
      setTimeout(() => {
        suppressNextOutsideTapCollapse = false;
      }, 0);
      chipTrayMomentumCancel = startMomentumScroll(
        () => trayScroll(ctx),
        (v) => setTrayScroll(ctx, v),
        velocity
      );
      return;
    }

    if (ctx.phase === "reorder") {
      ctx.chip.classList.remove("reordering");
      ctx.chip.style.transition = "transform 0.15s ease";
      ctx.chip.style.transform = "";
      const domChips = Array.from(ctx.listEl.children).filter((n) => n.classList.contains(ctx.itemClass));
      const orderedItems = domChips.map((n) => n.trayItem);
      const items = ctx.scopeType === "week" ? itemsArrayForWeek(ctx.dateStr) : itemsArrayForDate(ctx.dateStr);
      captureUndoSnapshot();
      const reorderedSet = new Set(orderedItems);
      let ri = 0;
      const newOrder = items.map((it) => (reorderedSet.has(it) ? orderedItems[ri++] : it));
      items.length = 0;
      items.push(...newOrder);
      if (ctx.scopeType === "week") {
        persistItemsForWeek(ctx.dateStr);
        // 今週中はウィークリー/デイリー両方に同じ内容を独立して描画して
        // いるので、ドラッグが起きた側だけでなくもう片方も揃え直す。
        renderThisWeekTray();
      } else {
        persistItemsForDate(ctx.dateStr);
      }
      vibrate(15);
      const chipRef = ctx.chip;
      setTimeout(() => {
        chipRef.style.transition = "";
      }, 160);
      trayDragCtx = null;
      return;
    }

    if (ctx.phase === "schedule") {
      ctx.chip.classList.remove("dragging");
      const { item, dateStr, targetCol, overUnplannedBox, overThisWeekBox, overZone, fallbackLabel, scopeType } = ctx;
      trayDragCtx = null;

      if (scopeType === "week") {
        if (overUnplannedBox) {
          // いつかへの差し戻し。子タスクがあれば新しいいつかタスクの下へ
          // そのまま複製する(restorePlanChildrenToSomedayはplan.children
          // という形さえ持っていれば動くので、そのまま流用できる)。
          captureUndoSnapshot();
          const weekStartForRestore = dateStr;
          const weekItemsForRestore = itemsArrayForWeek(weekStartForRestore);
          const idxForRestore = weekItemsForRestore.indexOf(item);
          if (idxForRestore >= 0) weekItemsForRestore.splice(idxForRestore, 1);
          persistItemsForWeek(weekStartForRestore);
          const rootId = `someday_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          someday.push({ id: rootId, label: labelOf(item, fallbackLabel), parentId: null, ...taskTimerLink(item) });
          if (item.children && item.children.length) restorePlanChildrenToSomeday({ children: item.children }, rootId);
          saveSomeday();
          vibrate(20);
          renderCalendar();
          return;
        }

        if (overZone && targetCol) {
          // 今日中/当日中への「時間未定」割り当て。時間は決めず、その日の
          // フラットなタスクとして追加する(子タスクを抱えたタスクは
          // move側で対象から除外済み)。
          captureUndoSnapshot();
          const weekStartForZone = dateStr;
          const weekItemsForZone = itemsArrayForWeek(weekStartForZone);
          const idxForZone = weekItemsForZone.indexOf(item);
          if (idxForZone >= 0) weekItemsForZone.splice(idxForZone, 1);
          persistItemsForWeek(weekStartForZone);
          const zoneDate = targetCol.dataset.date;
          const zoneItem = Object.assign(freshItem(labelOf(item, fallbackLabel)), taskTimerLink(item));
          if (item.memo) zoneItem.memo = item.memo;
          if (item.children?.length) zoneItem.children = item.children;
          ensureItemsArrayForDate(zoneDate).push(zoneItem);
          sortItemsByPlan(zoneDate);
          persistItemsForDate(zoneDate);
          refreshTimerIfShowing(zoneDate);
          vibrate(20);
          renderCalendar();
          return;
        }

        if (!targetCol) {
          // いつかへの差し戻し・当日中への割り当て・スケジュールへの
          // 配置、そのどれの対象にもならなかった=実質何も起きない
          // 着地だった。移動量がごく小さい場合だけ、指の揺れで
          // 「pending」のまま留まらずscheduleフェーズへ倒れてしまった
          // だけの実質タップとみなしhandleThisWeekTapLikeReleaseで処理
          // する。トレイの外まで大きく動かしてから(いつか/当日中/
          // グリッドいずれにも)落とさず今週中へ戻した場合は、意図的な
          // ドラッグの取りやめなので、いつか側のonSomedayChipDragEnd
          // (targetCol無し分岐)と同じくタップ扱いにせず何もしない —
          // 判定は指を離した位置(start基準の差分)ではなくmaxDistFromStart
          // (ドラッグ中に一番離れた距離)で行う。持ち上げて今週中欄自体
          // まで戻す動作は、離した位置こそstartの近くに戻るが、途中では
          // 大きく動いているため。しきい値はTHISWEEK_SCHEDULE_ABANDON_
          // TOLERANCE(実機の相当ぞんざいなタップも許容できるよう、通常の
          // TAP_LIKE_RELEASE_TOLERANCEより緩め)。
          if (ctx.maxDistFromStart < THISWEEK_SCHEDULE_ABANDON_TOLERANCE) {
            handleThisWeekTapLikeRelease(dateStr, item);
          }
          return;
        }
        const weekStart = dateStr; // trayDragCtxの4番目の引数はweek scopeでは週の月曜日キー
        const targetDate = targetCol.dataset.date;
        const startMin = ctx.previewStartMin;
        const endMin = startMin + PLAN_DEFAULT_MIN;
        const planId = `plan_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

        captureUndoSnapshot();
        const newPlan = { id: planId, label: labelOf(item, fallbackLabel), startMin, endMin, plannerKind: "task", ...taskWorkflowLink(item) };
        // 子タスクを抱えていた場合はそのまま予定側の子タスクツリーへ運ぶ
        // (いつかから予定へスケジュールする時と同じ方針)。メモも一緒に
        // 引き継ぐ。
        if (item.children && item.children.length) newPlan.children = item.children.map((c) => ({ ...c }));
        if (item.memo) newPlan.memo = item.memo;
        addPlan(targetDate, newPlan);
        const newItem = Object.assign(freshItem(labelOf(item, fallbackLabel)), taskTimerLink(item));
        delete newItem.flow;
        newItem.planId = planId;
        ensureItemsArrayForDate(targetDate).push(newItem);
        sortItemsByPlan(targetDate);
        persistItemsForDate(targetDate);
        refreshTimerIfShowing(targetDate);

        const weekItems = itemsArrayForWeek(weekStart);
        const idx = weekItems.indexOf(item);
        if (idx >= 0) weekItems.splice(idx, 1);
        persistItemsForWeek(weekStart);

        vibrate(20);
        renderCalendar();
        return;
      }

      if (overUnplannedBox) {
        captureUndoSnapshot();
        adoptLegacyTaskTimer(item);
        const items = itemsArrayForDate(dateStr);
        const idx = items.indexOf(item);
        if (idx >= 0) items.splice(idx, 1);
        const rootId = `someday_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const parentId = item.children?.length ? null : somedayRestoreParentId(item.somedayParentId);
        someday.push({ id: rootId, label: labelOf(item, fallbackLabel), parentId, ...taskTimerLink(item),
          ...(item.memo !== undefined ? {memo: item.memo} : {}) });
        if (item.children?.length) restorePlanChildrenToSomeday(item, rootId);
        saveSomeday();
        persistItemsForDate(dateStr);
        refreshTimerIfShowing(dateStr);
        vibrate(20);
        renderCalendar();
        return;
      }

      if (overThisWeekBox) {
        captureUndoSnapshot();
        adoptLegacyTaskTimer(item);
        const items = itemsArrayForDate(dateStr);
        const idx = items.indexOf(item);
        if (idx >= 0) items.splice(idx, 1);
        const weekStart = currentWeekStartKey();
        const weekItem = { label: labelOf(item, fallbackLabel), ...taskTimerLink(item) };
        if (item.memo) weekItem.memo = item.memo;
        if (item.children?.length) weekItem.children = item.children.map(child => ({...child}));
        ensureItemsArrayForWeek(weekStart).push(weekItem);
        persistItemsForWeek(weekStart);
        persistItemsForDate(dateStr);
        refreshTimerIfShowing(dateStr);
        vibrate(20);
        renderCalendar();
        return;
      }

      if (!targetCol) return;

      const startMin = ctx.previewStartMin;
      const endMin = startMin + PLAN_DEFAULT_MIN;
      const id = `plan_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      captureUndoSnapshot();
      addPlan(dateStr, { id, label: labelOf(item, fallbackLabel), startMin, endMin, plannerKind: "task", ...taskWorkflowLink(item),
        ...(item.memo !== undefined ? {memo: item.memo} : {}),
        ...(item.children?.length ? {children: item.children.map(child => ({...child}))} : {}) });
      delete item.children;
      delete item.flow;
      delete item.carryoverFrom;
      item.planId = id;
      // 最優先とスケジュール済みは互いに排他(最優先は常にplanIdなしで
      // 保存される前提)なので、スケジュールに乗せた時点でフラグを外す
      // (今日中の項目はそもそもpriorityを立てていないので無害)
      item.priority = false;
      sortItemsByPlan(dateStr);
      persistItemsForDate(dateStr);
      refreshTimerIfShowing(dateStr);
      vibrate(20);
      renderCalendar();
    }
  }

  let somedayDragCtx = null;

  function startSomedayChipDrag(e, chip, task) {
    if (e.button !== undefined && e.button !== 0) return;
    e.stopPropagation();
    if (chipTrayMomentumCancel) {
      chipTrayMomentumCancel();
      chipTrayMomentumCancel = null;
    }
    const listEl = chip.parentElement;
    somedayDragCtx = {
      chip,
      task,
      listEl,
      phase: "pending", // "pending" -> "schedule" | "reorder" | "scroll"
      heldLongEnough: false, // long-press fired while still stationary
      startClientX: e.clientX,
      startClientY: e.clientY,
      ...trayAxis(chip, listEl, e),
      targetCol: null,
      clientY: e.clientY,
      longPressTimer: null,
      // velocity tracking for the momentum scroll kicked off if this turns
      // into the "scroll" phase and the pointer is released mid-swipe
      lastMoveTime: null,
      scrollVelocity: 0,
      lastClientX: e.clientX,
      scrollRafId: null,
      // reorderフェーズ中、ポインタが今どのチップ(または、いつかトレイの
      // 空きスペース)の上に乗っているか — 配置転換(reparent)の対象。
      // どちらも無ければnull(=通常の並べ替え)。
      reparentTargetEl: null,
      reparentTargetId: null,
      promoteZoneEl: null,
      autoScrollActive: false,
      autoScrollRafId: null,
    };
    somedayDragCtx.longPressTimer = setTimeout(() => {
      if (!somedayDragCtx || somedayDragCtx.phase !== "pending") return;
      somedayDragCtx.longPressTimer = null;
      somedayDragCtx.heldLongEnough = true;
      somedayDragCtx.chip.classList.add("armed");
      vibrate(10);
    }, CHIP_REORDER_LONGPRESS_MS);
    document.addEventListener("pointermove", onSomedayChipDragMove);
    document.addEventListener("pointerup", onSomedayChipDragEnd);
    document.addEventListener("pointercancel", onSomedayChipDragEnd);
  }

  function onSomedayChipDragMove(e) {
    if (!somedayDragCtx) return;
    const ctx = somedayDragCtx;
    ctx.lastClientX = e.clientX;
    ctx.lastClientY = e.clientY;
    ctx.lastPointerAxis = ctx.vertical ? e.clientY : e.clientX;

    if (ctx.phase === "pending") {
      const dx = e.clientX - ctx.startClientX;
      const dy = e.clientY - ctx.startClientY;
      if (Math.hypot(dx, dy) < PLAN_MOVE_TOLERANCE) return;
      const along = Math.abs(ctx.vertical ? dy : dx);
      const across = Math.abs(ctx.vertical ? dx : dy);
      if (ctx.longPressTimer) {
        clearTimeout(ctx.longPressTimer);
        ctx.longPressTimer = null;
      }
      // 未確定(長押しがまだ成立していない)状態では、動きの向きで
      // 「横スワイプ=トレイのスクロール」「縦スワイプ=スケジュールへ
      // 持ち上げ」を判定する。既に長押しで保持済み(heldLongEnough)なら、
      // 縦方向の動きが横方向よりはるかに大きいわけではない(=保持した
      // 指のちょっとしたぶれの範囲)場合だけ並べ替えの継続として扱う —
      // スケジュール内で予定を動かす時と同様、保持した指が上下に少し
      // ずれても「持ち上げ(スケジュール化)」には化けないようにして、
      // 指で画面が見づらくなるのを防ぐ。ただし保持済みでも明確に縦方向
      // 優位な大きな動きは、引き続き「スケジュールへ持ち上げ」として
      // 機能させる(長押し後にそのまま上へ運んで予定へ落とす操作を
      // 壊さないため)。
      if (ctx.heldLongEnough && across <= along * CHIP_HOLD_LIFT_AXIS_RATIO) {
        ctx.chip.classList.remove("armed");
        ctx.phase = "reorder";
        ctx.chip.classList.add("reordering");
        ctx.chip.style.transition = "none";
        vibrate(15);
        startChipReorderAutoScroll(ctx, () => runSomedayReorderStep(ctx));
      } else if (!ctx.heldLongEnough && along > across) {
        ctx.chip.classList.remove("armed");
        ctx.phase = "scroll";
      } else {
        ctx.chip.classList.remove("armed");
        // a parent task can be dragged too — dropping it onto the grid
        // brings its whole family along (see the "schedule" phase drop
        // handling in onSomedayChipDragEnd); dropping it on one of the
        // flat-item zones (今日中/最優先/マンスリー/タスク一覧) still just
        // promotes its children back to top-level, same as before.
        ctx.phase = "schedule";
        ctx.chip.classList.add("dragging");
        vibrate(15);
      }
    }

    if (ctx.phase === "scroll") {
      e.preventDefault();
      // batched to one write per animation frame — see the identical
      // comment in onTrayItemDragMove for why (pointermove can outpace
      // paint, so writing scrollLeft straight from the handler wastes
      // layout work the eye never sees a frame of).
      ctx.lastClientX = e.clientX;
      if (!ctx.scrollRafId) {
        ctx.scrollRafId = requestAnimationFrame(() => {
          ctx.scrollRafId = null;
          if (!somedayDragCtx || somedayDragCtx !== ctx || ctx.phase !== "scroll") return;
          updateTrayScroll(ctx);
        });
      }
      return;
    }

    if (ctx.phase === "schedule") {
      e.preventDefault();
      showDragGhost(e.clientX, e.clientY, ctx.task.label);

      // 複数の対象(グリッド列/マンスリーセル/最優先/今週中/タスク一覧)を
      // 順に判定していくが、途中で一致した対象はそこで早期returnし、
      // それより後ろの対象は「今回のイベントでは判定しない」だけで済ませて
      // いる。そのため、指がドラッグの通り道で一瞬だけ別の対象の上を
      // 通って立ったフラグを、ここで最初に一律リセットしておかないと、
      // 次に別の対象へ早期returnした時にも古いフラグが残り続け、実際の
      // 指の位置と無関係な対象へ誤って落ちてしまう(例: 今週中欄の上を
      // 通り過ぎてグリッドへ着地したのに、今週中側にタスクが登録されて
      // しまう)。
      ctx.targetMonthlyCell = null;
      ctx.targetPriorityList = false;
      ctx.targetThisWeekBox = false;
      ctx.targetTaskList = null;
      document.querySelectorAll(".monthly-cell.drop-target").forEach((c) => c.classList.remove("drop-target"));
      calendarPriorityBox.classList.remove("drop-target");
      calendarThisWeekBox.classList.remove("drop-target");
      listWrap.classList.remove("drop-target");

      const cols = Array.from(calendarWeekGrid.children);
      let targetCol = null;
      let overZone = false;
      // a column's own rect can be taller than what's actually visible,
      // while calendarWeekBody only shows a scrolled slice of it — without
      // also checking the visible viewport, dragging back down past the
      // calendar would still register as hovering the column instead of
      // finding no target at all.
      const bodyRect = calendarWeekBody.getBoundingClientRect();
      if (e.clientY >= bodyRect.top && e.clientY <= bodyRect.bottom) {
        for (const col of cols) {
          const rect = col.getBoundingClientRect();
          if (
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= rect.top &&
            e.clientY <= rect.bottom
          ) {
            targetCol = col;
            break;
          }
        }
      }

      // 「時間未定」への割り当て判定: 時間軸グリッドとは別の、常時表示の
      // 専用行(calendarUnscheduledRow)の各列を独立してチェックする。
      // 列を持たないデイリーの「今日中」トレイでは、列の代わりにトレイ
      // 自身(dataset.dateが表示中の唯一の日付)を対象にする。
      // 子タスクを持つタスクは、階層を持てないこのフラットな置き場には
      // 落とせない(下のtargetPriorityListも同様)ので、対象から外す。
      const unschedCols = unscheduledZoneCols();
      if (!targetCol) {
        if (unschedCols.length) {
          for (const col of unschedCols) {
            if (rectContains(col.getBoundingClientRect(), e.clientX, e.clientY)) {
              targetCol = col;
              overZone = true;
              break;
            }
          }
        } else if (rectContains(calendarUnscheduledRow.getBoundingClientRect(), e.clientX, e.clientY)) {
          targetCol = calendarUnscheduledRow;
          overZone = true;
        }
      }

      cols.forEach((c) => c.classList.toggle("drop-target", c === targetCol && !overZone));
      if (unschedCols.length) {
        unschedCols.forEach((c) => c.classList.toggle("drop-target", c === targetCol && overZone));
      } else {
        calendarUnscheduledRow.classList.toggle("drop-target", targetCol === calendarUnscheduledRow);
      }
      ctx.targetCol = targetCol;
      ctx.overZone = overZone;
      ctx.clientY = e.clientY;

      if (targetCol) {
        document.querySelectorAll(".monthly-cell.drop-target").forEach((c) => c.classList.remove("drop-target"));
        ctx.targetMonthlyCell = null;
        if (overZone) {
          clearTaskPlacementPreview();
        } else {
          showTaskPlacementPreview(ctx, targetCol, ctx.task.label, e.clientX, e.clientY);
        }
        return;
      }

      // No day-column target — we may be on the マンスリー page instead,
      // where a chip has no specific time slot to land on, only a date: it
      // always goes into that date's own "time undetermined" list.
      ctx.overZone = false;
      clearTaskPlacementPreview();
      let targetMonthlyCell = null;
      const monthlyCells = Array.from(document.querySelectorAll(".monthly-cell"));
      for (const cell of monthlyCells) {
        const rect = cell.getBoundingClientRect();
        if (
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= rect.top &&
          e.clientY <= rect.bottom
        ) {
          targetMonthlyCell = cell;
          break;
        }
      }
      monthlyCells.forEach((c) => c.classList.toggle("drop-target", c === targetMonthlyCell));
      ctx.targetMonthlyCell = targetMonthlyCell;
      if (targetMonthlyCell) return;

      // Still nothing — 今週中トレイの上かもしれない。最優先と違い、ここは
      // いつか同様に階層を許容するので、子タスクを抱えたタスク(親)も
      // そのまま対象にする。ウィークリー/デイリーどちらのページにも常に
      // 存在するので、最優先のような「表示中の日付」による有効/無効の
      // 区別は不要。
      const targetThisWeekBox = rectContains(trayDropRect(calendarThisWeekBox), e.clientX, e.clientY);
      calendarThisWeekBox.classList.toggle("drop-target", targetThisWeekBox);
      ctx.targetThisWeekBox = targetThisWeekBox;
      if (targetThisWeekBox) return;

      // Still nothing — we may be on the ログ page instead, where dropping
      // onto the task list adds it as a plain task with no time set, same
      // as a day's own "time undetermined" zone.
      let targetTaskList = null;
      const listWrapRect = listWrap.getBoundingClientRect();
      if (
        activePage === TASKLIST_PAGE && tasklistTimerDetails.open && listWrapRect.height > 0 &&
        e.clientX >= listWrapRect.left &&
        e.clientX <= listWrapRect.right &&
        e.clientY >= listWrapRect.top &&
        e.clientY <= listWrapRect.bottom
      ) {
        targetTaskList = listWrap;
      }
      listWrap.classList.toggle("drop-target", !!targetTaskList);
      ctx.targetTaskList = targetTaskList;
      return;
    }

    if (ctx.phase === "reorder") {
      e.preventDefault();
      runSomedayReorderStep(ctx);
    }
  }

  function runSomedayReorderStep(ctx) {
    const desiredLeft = desiredTrayAxis(ctx);
    positionTrayReorderChip(ctx, desiredLeft);

    // 別のチップの「真ん中(左右端から25%ずつを除いた中央帯)」に指
    // (ポインタ)が乗っていれば、それは「同じ列内での並べ替え」ではなく
    // 「このチップの子への配置転換」の合図 — 通常の並べ替え(下の
    // sibling-swap)より優先する。中央帯だけに絞るのは、チップの左右端
    // 付近への重なりまで配置転換にしてしまうと、隣り合う2枚を並べ替え
    // ようとする普通のドラッグ(チップの端が軽く重なるだけで起きる)まで
    // 意図せず配置転換に化けてしまうため — 真ん中への重なりは、それより
    // 踏み込んだ「このチップの上に落とす」という明確な意図として扱う。
    // 同じページ内のチップだけを対象にする(表示中でないページのチップ
    // は、ページ送りで単に画面外に置かれているだけで座標的にヒットしない
    // 設計だが、念のため明示的にスコープする)。
    const pageRoot = ctx.chip.closest(".page");
    let hoverChipEl = null;
    let hoverTask = null;
    if (pageRoot) {
      const candidates = pageRoot.querySelectorAll(".cal-unplanned-chip");
      for (const cand of candidates) {
        if (cand === ctx.chip) continue;
        const candId = cand.dataset.somedayId;
        if (!candId) continue;
        const rect = chipReorderLayoutRect(cand);
        const bandMargin = rect.width * 0.25;
        const inMiddleBand = ctx.vertical
          ? rectContains(trayDropRect(cand), ctx.lastClientX, ctx.lastClientY) &&
            ctx.lastClientX >= rect.left + rect.width * 0.75 &&
            ctx.lastClientY >= rect.top + rect.height * 0.2 && ctx.lastClientY <= rect.bottom - rect.height * 0.2
          : ctx.lastClientX >= rect.left + bandMargin && ctx.lastClientX <= rect.right - bandMargin &&
            ctx.lastClientY >= rect.top && ctx.lastClientY <= rect.bottom;
        if (inMiddleBand) {
          hoverChipEl = cand;
          hoverTask = someday.find((t) => t.id === candId);
          break;
        }
      }
    }

    if (ctx.reparentTargetEl && ctx.reparentTargetEl !== hoverChipEl) {
      ctx.reparentTargetEl.classList.remove("reparent-target");
      ctx.reparentTargetEl = null;
      ctx.reparentTargetId = null;
    }
    if (ctx.promoteZoneEl) {
      ctx.promoteZoneEl.classList.remove("drop-target");
      ctx.promoteZoneEl = null;
    }

    if (hoverTask && canReparentSomedayUnder(ctx.task, hoverTask.id)) {
      hoverChipEl.classList.add("reparent-target");
      ctx.reparentTargetEl = hoverChipEl;
      ctx.reparentTargetId = hoverTask.id;
    } else {
      ctx.reparentTargetId = null;
      // どのチップの上でもなければ、いつか(トップレベル)トレイの上に
      // 乗っているかを見る — 乗っていて、かつ今すでにトップレベルでは
      // ない場合だけ「トップレベルへ昇格」の対象になる。
      const topLevelListEl = pageRoot ? somedayLevelEls[0].lists.find((l) => pageRoot.contains(l)) : null;
      if (
        topLevelListEl &&
        ctx.task.parentId &&
        canReparentSomedayUnder(ctx.task, null) &&
        rectContains(trayDropRect(topLevelListEl), ctx.lastClientX, ctx.lastClientY)
      ) {
        topLevelListEl.classList.add("drop-target");
        ctx.promoteZoneEl = topLevelListEl;
        ctx.reparentTargetId = "TOP_LEVEL";
      }
    }

    // 配置転換の対象が乗っている間は、同じ列内でのX位置ベースの並べ替え
    // は行わない(このドラッグの意図は「別の場所へ落とす」ことであって
    // 「今の列内で順番を変える」ことではないため)。
    if (ctx.reparentTargetId) return;
    if (ctx.listEl.classList.contains("cal-thisweek-children-grid")) {
      const peers = Array.from(ctx.listEl.querySelectorAll(".cal-unplanned-chip")).filter(el =>
        el !== ctx.chip && someday.find(t => t.id === el.dataset.somedayId)?.parentId === ctx.task.parentId);
      // Pick the closest sibling's slot on the active axis; never reorder cousins.
      ctx.treeReorderTarget = null;
      let nearest = Infinity;
      peers.forEach(el => {
        const r = chipReorderLayoutRect(el);
        const x = ctx.vertical ? ctx.lastClientY : ctx.lastClientX;
        const center = ctx.vertical ? (r.top + r.bottom) / 2 : (r.left + r.right) / 2;
        const distance = Math.abs(x - center);
        if (distance < nearest) {
          nearest = distance;
          ctx.treeReorderTarget = { id: el.dataset.somedayId, after: x > center };
        }
      });
      return;
    }
    // 全展開ツリー表示中は、ctx.listElが「その家族・その深さだけの
    // セル」に自然にスコープされている(renderSomedayTreeInto参照)ので、
    // 通常モードと同じ位置ベースの並べ替えロジックがそのまま安全に使える。

    moveTrayReorderSlot(ctx, "cal-unplanned-chip", desiredLeft);
  }

  function onSomedayChipDragEnd(e) {
    if (!somedayDragCtx) return;
    const ctx = somedayDragCtx;
    document.removeEventListener("pointermove", onSomedayChipDragMove);
    document.removeEventListener("pointerup", onSomedayChipDragEnd);
    document.removeEventListener("pointercancel", onSomedayChipDragEnd);
    stopChipReorderAutoScroll(ctx);
    if (ctx.longPressTimer) clearTimeout(ctx.longPressTimer);
    ctx.chip.classList.remove("armed");
    Array.from(calendarWeekGrid.children).forEach((c) => c.classList.remove("drop-target"));
    Array.from(document.querySelectorAll(".cal-unscheduled-day.drop-target")).forEach((z) => z.classList.remove("drop-target"));
    calendarUnscheduledRow.classList.remove("drop-target");
    Array.from(document.querySelectorAll(".monthly-cell.drop-target")).forEach((c) => c.classList.remove("drop-target"));
    calendarPriorityBox.classList.remove("drop-target");
    calendarThisWeekBox.classList.remove("drop-target");
    listWrap.classList.remove("drop-target");
    if (ctx.reparentTargetEl) ctx.reparentTargetEl.classList.remove("reparent-target");
    if (ctx.promoteZoneEl) ctx.promoteZoneEl.classList.remove("drop-target");
    clearTaskPlacementPreview();
    clearDragGhost();

    if (e?.type === "pointercancel" && ctx.phase === "schedule") {
      ctx.chip.classList.remove("dragging");
      somedayDragCtx = null;
      return;
    }

    if (ctx.phase === "scroll") {
      flushTrayScroll(ctx);
      const velocity = ctx.scrollVelocity;
      somedayDragCtx = null;
      chipTrayMomentumCancel = startMomentumScroll(
        () => trayScroll(ctx),
        (v) => setTrayScroll(ctx, v),
        velocity
      );
      return;
    }

    if (ctx.phase === "schedule") {
      ctx.chip.classList.remove("dragging");
      somedayDragCtx = null;
      const { task, targetCol, targetMonthlyCell, targetTaskList, targetPriorityList, targetThisWeekBox, overZone } = ctx;

      if (targetCol || targetMonthlyCell || targetTaskList || targetPriorityList || targetThisWeekBox) {
        captureUndoSnapshot();
      }

      if (targetThisWeekBox) {
        addSomedayTaskToThisWeek(currentWeekStartKey(), task);
        vibrate(20);
        renderCalendar();
        return;
      }

      if (targetMonthlyCell) {
        // マンスリーには時間軸がないので、常にその日の「時間未定」リストへ。
        // マンスリーの日付セルへ直接ドロップした場合だけ、そのままマンス
        // リーにも表示する(タスクは原則マンスリーに出さない方針の例外)。
        const dateStr = targetMonthlyCell.dataset.date;
        const item = Object.assign(freshItem(task.label), taskTimerLink(task));
        item.somedayParentId = task.parentId || null;
        item.showOnMonthly = true;
        ensureItemsArrayForDate(dateStr).push(item);
        sortItemsByPlan(dateStr);
        persistItemsForDate(dateStr);
        refreshTimerIfShowing(dateStr);
        removeSomedayTaskPromotingChildren(task.id);
        saveSomeday();
        vibrate(20);
        renderCalendar();
        return;
      }

      if (targetTaskList) {
        // ログのタスク一覧に落とした場合も、時間は決めず現在表示中の日付の
        // タスクとして追加する
        const dateStr = viewingDate;
        const item = Object.assign(freshItem(task.label), taskTimerLink(task));
        item.somedayParentId = task.parentId || null;
        ensureItemsArrayForDate(dateStr).push(item);
        sortItemsByPlan(dateStr);
        persistItemsForDate(dateStr);
        refreshTimerIfShowing(dateStr);
        removeSomedayTaskPromotingChildren(task.id);
        saveSomeday();
        vibrate(20);
        renderCalendar();
        return;
      }

      if (!targetCol) return;

      const dateStr = targetCol.dataset.date;

      if (overZone) {
        const item = Object.assign(freshItem(task.label), taskTimerLink(task));
        item.somedayParentId = task.parentId || null;
        if (task.memo) item.memo = task.memo;
        const taskIsParent = isParentTask(task.id);
        if (taskIsParent) item.children = buildPlanChildrenFromSomedayTask(task);
        ensureItemsArrayForDate(dateStr).push(item);
        sortItemsByPlan(dateStr);
        persistItemsForDate(dateStr);
        refreshTimerIfShowing(dateStr);
        if (taskIsParent) removeSomedayTaskAndDescendants(task.id);
        else removeSomedayTaskPromotingChildren(task.id);
        saveSomeday();
        vibrate(20);
        renderCalendar();
        return;
      }

      const startMin = ctx.previewStartMin;
      const endMin = startMin + PLAN_DEFAULT_MIN;
      const id = `plan_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      const newPlan = { id, label: task.label, startMin, endMin, plannerKind: "task", somedayParentId: task.parentId || null, ...taskWorkflowLink(task) };
      // 血縁関係にある子孫ごとスケジュールへ落とした場合、その家系を
      // まるごと予定の子タスクツリーへコピーし、いつか側からは(昇格せず)
      // 家系全体を取り除く — 子タスクが無い普通のタスクはこれまで通り。
      const taskIsParent = isParentTask(task.id);
      if (taskIsParent) newPlan.children = buildPlanChildrenFromSomedayTask(task);
      addPlan(dateStr, newPlan);
      const item = Object.assign(freshItem(task.label), taskTimerLink(task));
      delete item.flow;
      item.planId = id;
      item.somedayParentId = task.parentId || null;
      ensureItemsArrayForDate(dateStr).push(item);
      sortItemsByPlan(dateStr);
      persistItemsForDate(dateStr);
      refreshTimerIfShowing(dateStr);
      if (taskIsParent) {
        removeSomedayTaskAndDescendants(task.id);
      } else {
        removeSomedayTaskPromotingChildren(task.id);
      }
      saveSomeday();
      vibrate(20);
      renderCalendar();
      return;
    }

    if (ctx.phase === "reorder") {
      ctx.chip.classList.remove("reordering");
      ctx.chip.style.transition = "transform 0.15s ease";
      ctx.chip.style.transform = "";

      if (ctx.reparentTargetId) {
        // 別のチップ(またはいつかトレイ)の上で離した = 並べ替えではなく
        // 配置転換。子孫ごと移動し、renderSomedayList()が列構成全体を
        // 作り直すので、通常の並べ替え側のsibling-syncは不要。
        const { task, reparentTargetId } = ctx;
        somedayDragCtx = null;
        performSomedayReparent(task, reparentTargetId === "TOP_LEVEL" ? null : reparentTargetId);
        return;
      }

      if (ctx.listEl.classList.contains("cal-thisweek-children-grid")) {
        const target = ctx.treeReorderTarget;
        if (target && e?.type !== "pointercancel") {
          captureUndoSnapshot();
          someday = someday.filter(t => t.id !== ctx.task.id);
          const targetIndex = someday.findIndex(t => t.id === target.id);
          someday.splice(targetIndex + (target.after ? 1 : 0), 0, ctx.task);
          saveSomeday();
          vibrate(15);
        }
        somedayDragCtx = null;
        renderSomedayList();
        return;
      }
      const domOrder = Array.from(ctx.listEl.children).filter((n) => n.classList.contains("cal-unplanned-chip"));
      const orderedIds = domOrder.map((n) => n.dataset.somedayId);
      // only the tasks actually shown in this scoped list (top-level, or one
      // parent's children — or in ツリー表示, one family's one depth) get
      // reordered — everything else keeps its slot
      const reorderedSet = new Set(orderedIds);
      const reorderedTasks = orderedIds.map((id) => someday.find((t) => t.id === id));
      let ri = 0;
      someday = someday.map((t) => (reorderedSet.has(t.id) ? reorderedTasks[ri++] : t));
      saveSomeday();
      vibrate(15);

      if (somedayExpandAll) {
        // ツリー表示のセルはページごとに動的生成されるだけで、通常モード
        // のような「他ページの同じスコープの一覧」というミラー関係が無い
        // ので、素直に全体(5ページぶん)を作り直して揃える。
        somedayDragCtx = null;
        renderSomedayList();
        return;
      }

      const chipRef = ctx.chip;
      setTimeout(() => {
        chipRef.style.transition = "";
      }, 160);
      // the other lists showing this same scope weren't touched by this
      // drag, so sync them too — ctx.listEl's own DOM order is already
      // correct and mid-settle-animation
      siblingSomedayLists(ctx.listEl).forEach((sibling) => renderSomedayListInto(sibling, tasksForSomedayList(sibling)));
      repositionSomedayConnectors();
      somedayDragCtx = null;
      return;
    }

    if (ctx.phase === "pending") {
      // a plain tap, with no drag ever starting
      const { task } = ctx;
      somedayDragCtx = null;
      handleSomedayChipTap(task);
      return;
    }

    // a gesture that bailed out early some other way — nothing to do
    somedayDragCtx = null;
  }

  // タップした際の挙動(変更修正/子タスク追加/削除の選択、または子タスク層
  // への掘り下げ)。横スクロールのトレイでは長押しドラッグが絡まない
  // プレーンなタップからも、縦一覧のタスクページのクリックからも、ここに
  // たどり着く。forceExpandedは、共有のsomedayExpandAllトグルとは別に
  // 「このタップは常時全展開のタスクページ由来なので、いつも全展開扱いで
  // 良い」ことを示す(タスクページは他ページの全展開トグルの状態に関係なく
  // 常に全ての親子が見えているので、まだ掘り下げていない親を選ぶ段階が
  // そもそも無く、常に選択肢パネルへ直接進む)。
  function handleSomedayChipTap(task, forceExpanded) {
    const depth = somedayTaskDepth(task);
    const expandAll = somedayExpandAll || forceExpanded;

    if (isParentTask(task.id)) {
      // already has subtasks of its own: tapping it drills into the next
      // layer down — but a SECOND tap on the SAME already-active one
      // opens the same 変更修正/子タスク追加 choice as a leaf task, instead
      // of always renaming — otherwise there was no way to add ANOTHER
      // child from an already-expanded parent without first collapsing
      // and re-tapping it。全展開中は全ての親の子が最初から見えているので
      // 「まだ掘り下げていない親を選ぶ」段階がそもそも無く、常にこちら
      // (選択肢パネル)へ直接進む。
      if (expandAll || depth > 0 || activeSomedayIds[0] === task.id) {
        promptSomedayEditOrAddChild(task, depth);
      } else {
        // 新しく別のいつかタスクを掘り下げる時は、今週中側で開いている
        // ドリルダウンがあれば一緒に畳む
        collapseTodayDrilldown();
        if (activeThisWeekItem) {
          activeThisWeekItem = null;
          renderThisWeekTray();
        }
        activateSomedayChain(depth, task.id);
        renderSomedayList();
      }
      return;
    }

    if (!expandAll && depth === 0 && (activeSomedayIds.some((id) => id) || activeThisWeekItem || activeTodayTask)) {
      // an unrelated childless いつか task, tapped while some other
      // family's 子/孫/ひ孫 trays are expanded below (いつか自身、または
      // 今週中側) — just close that expansion (like tapping outside does)
      // instead of also popping open this task's own edit choice on top of it
      collapseAllDrilldowns();
      return;
    }

    promptSomedayEditOrAddChild(task, depth);
  }

  // Lays same-day overlapping segments (e.g. a task plus a concurrent 割込
  // run) out side by side instead of stacking them on top of one another,
  // the way Google Calendar handles overlapping events.
  function layoutSegments(segments, longerFirst = false) {
    // In arrow mode, a containing plan with the same start belongs on the
    // outer (left) rail. Keep the existing ordering for ordinary blocks.
    const sorted = segments.slice().sort((a, b) => a.startMs - b.startMs ||
      (longerFirst ? b.endMs - a.endMs : a.endMs - b.endMs));
    const laidOut = [];
    let columns = [];
    let clusterMembers = [];
    let clusterEnd = -Infinity;

    function flushCluster() {
      if (!clusterMembers.length) return;
      const colCount = Math.max(...clusterMembers.map((m) => m.col)) + 1;
      clusterMembers.forEach((m) => laidOut.push({ seg: m.seg, col: m.col, colCount }));
      clusterMembers = [];
    }

    sorted.forEach((seg) => {
      if (seg.startMs >= clusterEnd) {
        flushCluster();
        columns = [];
        clusterEnd = -Infinity;
      }
      let col = columns.findIndex((endMs) => endMs <= seg.startMs);
      if (col === -1) {
        col = columns.length;
        columns.push(seg.endMs);
      } else {
        columns[col] = seg.endMs;
      }
      clusterMembers.push({ seg, col });
      clusterEnd = Math.max(clusterEnd, seg.endMs);
    });
    flushCluster();

    return laidOut;
  }

  // Labels have independent vertical slots. Spread overlapping arrows across
  // the available width, but reserve reading space only where a rail really
  // crosses the label's vertical range.
  function layoutArrowLabelSlots(laidOut, pixelForMinute, pixelsForDuration, daily = false, compactWeeklyTitles = false) {
    // The daily arrow lanes follow the actual occupied time (including
    // buffers), not the minimum height of their text. Consecutive plans
    // therefore stay in one vertical column even with zero gap.
    if (daily) {
      const comfortableHeight = 26, minLabelHeight = 10;
      const EPS = 0.01;
      const slots = laidOut.map(entry => {
        const plan = entry.seg.ref;
        const top = pixelForMinute(plan.startMin);
        const occupiedTop = pixelForMinute(entry.seg.startMs ?? plan.startMin);
        const occupiedEnd = pixelForMinute(entry.seg.endMs ?? plan.endMin);
        const reach = entry.colCount > 1 ? Math.min(entry.colCount === 3 ? 66 : 84,
          100 * (entry.colCount - 1) / entry.colCount) : 0;
        const position = entry.colCount > 1 ? reach * entry.col / (entry.colCount - 1) : 0;
        return { entry, plan, top, occupiedTop, occupiedEnd, position };
      }).sort((a, b) => a.top - b.top || a.entry.col - b.entry.col);
      // Keep the existing centered inner rail whenever only the outer
      // arrow actually overlaps, even in a cluster that contains three
      // or more simultaneous arrows elsewhere.
      for (const slot of slots) {
        if (slot.entry.col === 0 || slot.entry.colCount <= 2) continue;
        const neighbors = slots.filter(other => other !== slot &&
          other.occupiedTop < slot.occupiedEnd && other.occupiedEnd > slot.occupiedTop);
        if (neighbors.length === 1 && neighbors[0].entry.col === 0) slot.position = 50;
      }
      const groups = new Map();
      for (const slot of slots) {
        if (!groups.has(slot.position)) groups.set(slot.position, []);
        groups.get(slot.position).push(slot);
      }
      // Allocate vertical label room using only the next start on the
      // same rail. Never shift an arrow simply to give a title more space.
      // Short adjacent plans use a one-line label instead of overlapping.
      for (const group of groups.values()) {
        for (let i = 0; i < group.length; i++) {
          const slot = group[i];
          const next = group[i + 1];
          const desired = Math.max(comfortableHeight, Math.min(88,
            pixelsForDuration(slot.plan.endMin - slot.plan.startMin)));
          const available = next ? next.top - slot.top - 1 : Infinity;
          slot.height = Math.max(minLabelHeight, Math.min(desired, available));
          slot.inline = slot.height < 22;
        }
      }
      // Reserve a rail only while its arrow/buffer or its title occupies
      // the same vertical interval. A later label can use the full width
      // after the neighboring rail has ended.
      for (const slot of slots) {
        const others = slots.filter(other => other !== slot && other.position > slot.position &&
          ((other.occupiedTop < slot.top + slot.height && other.occupiedEnd > slot.top) ||
            (other.top < slot.top + slot.height && other.top + other.height > slot.top)));
        slot.labelEnd = others.length ? Math.min(...others.map(other => other.position)) : 100;
      }
      const result = new Map();
      for (const group of groups.values()) {
        // Five-minute plans may have just 3.3 pixels of vertical room.
        // In those extreme cases, share the reading area horizontally
        // ONLY for the text: the arrows still occupy the true time rail.
        let cluster = [], end = -Infinity;
        function flushLabels() {
          if (!cluster.length) return;
          const endX = Math.min(...cluster.map(slot => slot.labelEnd));
          const labels = layoutSegments(cluster.map(slot => ({
            ref: slot, startMs: slot.top, endMs: slot.top + slot.height - EPS,
          })), true);
          for (const {seg, col, colCount} of labels) {
            const slot = seg.ref;
            const labelStart = slot.position + (endX - slot.position) * col / colCount;
            const labelEnd = colCount === 1 ? slot.labelEnd :
              slot.position + (endX - slot.position) * (col + 1) / colCount;
            result.set(slot.plan, {
              top: slot.top, height: slot.height, offset: 0,
              lane: slot.entry.col, laneCount: slot.entry.colCount,
              position: slot.position, labelStart, labelEnd,
              inline: slot.inline,
              labelBufferLaneCount: labelStart === slot.position && hasPlanBuffer(slot.plan) ? slot.entry.colCount : 0,
            });
          }
          cluster = [];
          end = -Infinity;
        }
        for (const slot of group) {
          if (slot.top >= end - EPS) flushLabels();
          cluster.push(slot);
          end = Math.max(end, slot.top + slot.height);
        }
        flushLabels();
      }
      return result;
    }
    const sorted = laidOut.slice().sort((a, b) => a.seg.ref.startMin - b.seg.ref.startMin ||
      a.col - b.col || b.seg.ref.endMin - a.seg.ref.endMin);
    const labels = new Map();
    const minLabelHeight = 26;
    const railPosition = entry => {
      if (entry.col === 0 || entry.colCount <= 1) return 0;
      // Weekly leaves roughly half the column for reading.
      return 38 * entry.col / (entry.colCount - 1);
    };
    const rails = sorted.map(entry => ({
      entry,
      position: railPosition(entry),
      top: pixelForMinute(entry.seg.startMs ?? entry.seg.ref.startMin),
      bottom: pixelForMinute(entry.seg.endMs ?? entry.seg.ref.endMin),
    }));
    let lastBottom = -Infinity;
    for (let i = 0; i < sorted.length; i++) {
      const entry = sorted[i], plan = entry.seg.ref;
      const start = pixelForMinute(plan.startMin);
      const top = Math.max(start, lastBottom);
      const nextStart = i + 1 < sorted.length ? pixelForMinute(sorted[i + 1].seg.ref.startMin) : Infinity;
      // In a sparse weekly timeline, a longer label may use otherwise
      // empty space below a short arrow. Never push the next label just
      // to obtain this extra height, and leave short names as they were.
      const titleRoom = compactWeeklyTitles && Array.from(plan.label || "").length >= 6 ? 36 : minLabelHeight;
      const desired = Math.max(titleRoom, Math.min(88, pixelsForDuration(plan.endMin - plan.startMin)));
      const height = Math.max(minLabelHeight, Math.min(desired, nextStart - top - 1));
      const offset = Math.max(0, top - start);
      const position = railPosition(entry);
      const rightRails = rails.filter(r => r.entry !== entry && r.position > position &&
        r.top < top + height && r.bottom > top);
      // Weekly labels share the reading area beyond intersecting arrows,
      // including the second (short) arrow on a buffered rail.
      const labelStart = Math.max(position, ...rightRails.map(r => r.position));
      const labelBufferLaneCount = labelStart === position
        ? (hasPlanBuffer(plan) ? entry.colCount : 0)
        : Math.max(0, ...rightRails.filter(r => r.position === labelStart && hasPlanBuffer(r.entry.seg.ref))
          .map(r => r.entry.colCount));
      const labelEnd = 100;
      labels.set(plan, { top, height, offset, lane: entry.col, laneCount: entry.colCount,
        position, labelStart, labelEnd, labelBufferLaneCount });
      lastBottom = top + height + 1;
    }
    return labels;
  }

  function hasPlanBuffer(plan) {
    return (plan.beforeBufferMin || 0) > 0 || (plan.afterBufferMin || 0) > 0;
  }

  function arrowBufferShift(laneCount) {
    if (!laneCount) return "0px";
    // A full 6px gap for one/two rails; compact only in dense weekly columns.
    return laneCount <= 2 ? "6px" : `clamp(3px, ${22 / (laneCount - 1)}%, 6px)`;
  }

  function updatePlanBufferArrow(block, plan, startMin, endMin) {
    const buffer = block.querySelector(".plan-buffer-arrow");
    if (!buffer) return;
    const before = Math.min(Math.max(0, plan.beforeBufferMin || 0), startMin);
    const after = Math.min(Math.max(0, plan.afterBufferMin || 0), 1440 - endMin);
    buffer.style.top = `-${minToPx(before)}px`;
    buffer.style.bottom = `-${minToPx(after)}px`;
    buffer.hidden = !before && !after;
  }

  function decorateArrowPlan(block, plan, slot) {
    block.classList.add("arrow-plan-block");
    if (slot.inline) {
      block.dataset.arrowLabelMode = "inline";
      block.style.setProperty("--arrow-inline-primary", slot.height < 13 ? "0.50rem" : "0.70rem");
      block.style.setProperty("--arrow-inline-context", slot.height < 13 ? "0.36rem" : "0.44rem");
    }
    block.style.setProperty("--arrow-position", `${slot.position}%`);
    block.style.setProperty("--arrow-buffer-shift", arrowBufferShift(hasPlanBuffer(plan) ? slot.laneCount : 0));
    block.style.setProperty("--arrow-label-buffer-shift", arrowBufferShift(slot.labelBufferLaneCount));
    block.style.setProperty("--arrow-label-position", `${slot.labelStart}%`);
    block.style.setProperty("--arrow-label-limit", `${slot.labelEnd}%`);
    block.style.setProperty("--arrow-label-gap", slot.labelEnd < 100 ? "3px" : "0px");
    block.style.setProperty("--arrow-label-offset", `${slot.offset}px`);
    block.style.setProperty("--arrow-label-height", `${slot.height}px`);
    const arrow = document.createElement("div");
    arrow.className = "plan-duration-arrow";
    arrow.setAttribute("aria-hidden", "true");
    const stem = document.createElement("span");
    stem.className = "plan-duration-stem";
    arrow.appendChild(stem);
    // The original solid arrow spans only the plan itself. A lighter,
    // parallel double-headed arrow on its left spans the occupied buffer
    // and the actual plan as one continuous time range.
    if (hasPlanBuffer(plan)) {
      const buffer = document.createElement("div");
      buffer.className = "plan-buffer-arrow";
      buffer.setAttribute("aria-hidden", "true");
      const bufferStem = document.createElement("span");
      bufferStem.className = "plan-duration-stem";
      buffer.appendChild(bufferStem);
      block.appendChild(buffer);
      updatePlanBufferArrow(block, plan, plan.startMin, plan.endMin);
    }
    block.appendChild(arrow);
    const leader = document.createElement("span");
    leader.className = "plan-arrow-leader";
    leader.setAttribute("aria-hidden", "true");
    block.appendChild(leader);
    const labelBox = document.createElement("div");
    labelBox.className = "plan-arrow-label";
    block.appendChild(labelBox);
    return labelBox;
  }

  function renderCalendarDetail() {
    // Keep the existing editor mounted through ordinary redraws. The
    // individual edit handlers explicitly rebuild its controls when needed.
    if (currentPlanViewport(planViewportSession) &&
        selectedPlanId === planViewportSession.id && !calendarDetail.hidden) return;
    if (!selectedDayDetail) {
      calendarDetail.hidden = true;
      calendarDetail.innerHTML = "";
      return;
    }
    calendarDetail.hidden = false;
    calendarDetail.innerHTML = "";

    const top = document.createElement("div");
    top.className = "h-top";
    const dateLabel = document.createElement("span");
    dateLabel.className = "h-date";
    dateLabel.textContent = formatDateLabel(selectedDayDetail);
    top.appendChild(dateLabel);

    const rec = history.find((h) => h.date === selectedDayDetail);
    const totalEl = document.createElement("span");
    totalEl.className = "h-total";
    totalEl.textContent = formatTime(rec ? rec.totalMs : 0);
    top.appendChild(totalEl);
    calendarDetail.appendChild(top);

    if (!rec) {
      const empty = document.createElement("div");
      empty.className = "history-empty";
      empty.textContent = "この日の記録はありません。";
      calendarDetail.appendChild(empty);
      return;
    }

    const stack = document.createElement("div");
    stack.className = "history-stack";
    rec.items.forEach((it, i) => {
      const seg = document.createElement("span");
      seg.style.width = `${(it.elapsedMs / rec.totalMs) * 100}%`;
      seg.style.opacity = String(Math.max(0.32, 1 - i * 0.16));
      seg.title = `${it.label} ${formatTime(it.elapsedMs)}`;
      stack.appendChild(seg);
    });

    const legend = document.createElement("div");
    legend.className = "history-legend calendar-legend";
    legend.textContent = rec.items.map((it) => `${it.label} ${formatTime(it.elapsedMs)}`).join(" ・ ");

    calendarDetail.append(stack, legend);
  }

  // ウィークリー/デイリーの時間軸(.calendar-week-body)右端に重ねる、
  // タスクページと同じ考え方の縦スクロールバー(updateTasklistScrollbar
  // 参照)。表示時間帯を絞る設定でグリッドの高さが動的に変わるため、
  // renderCalendar()のたびに再計算する。
  const CAL_SCROLLBAR_INSET = 4;
  const CAL_SCROLLBAR_MIN_THUMB = 24;
  function makeCalScrollbarController(bodyEl, trackEl, thumbEl) {
    function update() {
      const viewH = bodyEl.clientHeight;
      const contentH = bodyEl.scrollHeight;
      if (contentH <= viewH + 1) {
        trackEl.hidden = true;
        return;
      }
      trackEl.hidden = false;
      const trackH = Math.max(0, viewH - CAL_SCROLLBAR_INSET * 2);
      const thumbH = Math.min(trackH, Math.max(CAL_SCROLLBAR_MIN_THUMB, (viewH / contentH) * trackH));
      const maxThumbTop = Math.max(0, trackH - thumbH);
      const maxScroll = contentH - viewH;
      const ratio = maxScroll > 0 ? bodyEl.scrollTop / maxScroll : 0;
      thumbEl.style.height = `${thumbH}px`;
      thumbEl.style.top = `${ratio * maxThumbTop}px`;
    }
    let fadeTimer;
    bodyEl.addEventListener("scroll", () => {
      update();
      trackEl.classList.add("scrolling");
      clearTimeout(fadeTimer);
      fadeTimer = setTimeout(() => trackEl.classList.remove("scrolling"), 700);
    }, { passive: true });
    window.addEventListener("resize", update);

    // つまみ自体を直接ドラッグしてスクロールする(タスクページの
    // スクロールバーと同じ操作性)。
    let dragCtx = null;
    function onThumbMove(e) {
      if (!dragCtx) return;
      e.preventDefault();
      const dy = e.clientY - dragCtx.startY;
      const newTop = Math.max(0, Math.min(dragCtx.maxThumbTop, dragCtx.startTop + dy));
      const ratio = dragCtx.maxThumbTop > 0 ? newTop / dragCtx.maxThumbTop : 0;
      bodyEl.scrollTop = ratio * dragCtx.maxScroll;
    }
    function onThumbEnd() {
      document.removeEventListener("pointermove", onThumbMove);
      document.removeEventListener("pointerup", onThumbEnd);
      document.removeEventListener("pointercancel", onThumbEnd);
      thumbEl.classList.remove("dragging");
      dragCtx = null;
    }
    thumbEl.addEventListener("pointerdown", (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      const viewH = bodyEl.clientHeight;
      const trackH = Math.max(0, viewH - CAL_SCROLLBAR_INSET * 2);
      const thumbH = thumbEl.getBoundingClientRect().height;
      const maxThumbTop = Math.max(0, trackH - thumbH);
      const maxScroll = bodyEl.scrollHeight - viewH;
      thumbEl.classList.add("dragging");
      dragCtx = { startY: e.clientY, startTop: parseFloat(thumbEl.style.top) || 0, maxThumbTop, maxScroll };
      document.addEventListener("pointermove", onThumbMove);
      document.addEventListener("pointerup", onThumbEnd);
      document.addEventListener("pointercancel", onThumbEnd);
    });

    return update;
  }
  const updateDailyCalScrollbar = makeCalScrollbarController(dailyWeekBodyEl, dailyCalScrollbarEl, dailyCalScrollbarThumbEl);
  const updateWeeklyCalScrollbar = makeCalScrollbarController(weeklyWeekBodyEl, weeklyCalScrollbarEl, weeklyCalScrollbarThumbEl);

  // Layer the work interval behind the plans without adding children to
  // calendarWeekGrid (drag handlers treat every child as a date column).
  function renderWorkHoursBand() {
    const band = clippedWorkHours(workHours, calendarHourRange);
    for (const el of [calendarWeekGrid, calendarHours]) {
      el.classList.toggle("work-hours-visible", !!band);
      el.classList.toggle("work-hours-start-visible", !!band?.showStart);
      el.classList.toggle("work-hours-end-visible", !!band?.showEnd);
      if (band) {
        el.style.setProperty("--work-band-top", `${dayMinToPx(band.start)}px`);
        el.style.setProperty("--work-band-height", `${minToPx(band.end - band.start)}px`);
      } else {
        el.style.removeProperty("--work-band-top");
        el.style.removeProperty("--work-band-height");
      }
    }
  }

  function buildWorkFreeLabel(dateStr, daily) {
    const minutes = workFreeMinutes(workHours, plansForDate(dateStr));
    if (minutes === null) return null;
    const range = `${formatMinHM(workHours.startMin)}〜${formatMinHM(workHours.endMin)}`;
    const label = document.createElement("span");
    label.className = daily ? "cdh-work-free daily-work-free" : "cdh-work-free";
    label.title = `勤務時間 ${range}・空き ${minutes}分（予定・タスク・バッファを除く）`;
    label.setAttribute("aria-label", label.title);
    if (daily) {
      const hours = document.createElement("span");
      hours.className = "cdh-work-range";
      hours.textContent = range;
      label.appendChild(hours);
    }
    const caption = document.createElement("span");
    caption.className = "cdh-work-caption";
    // Weekly columns are narrow on phones; preserve the full accessible
    // description while using one visible character.
    caption.textContent = daily ? "空き" : "空";
    const amount = document.createElement("span");
    amount.className = "cdh-work-minutes";
    amount.textContent = `${minutes}分`;
    label.append(caption, amount);
    return label;
  }

  function renderCalendar() {
    let viewportToRestore = null;
    const session = planViewportSession;
    if (session && (!currentPlanViewport(session) || selectedPlanId !== session.id ||
        !plansForDate(session.date).includes(session.plan))) {
      // Navigation, deletion or a replaced plan invalidates this editor.
      if (selectedPlanId === session.id) selectedPlanId = null;
      viewportToRestore = releasePlanViewport();
      if (selectedPlanId) viewportToRestore.restore = false;
    }
    reconcileTaskTimers();
    clearLongPress(); // the grid is about to be torn down and rebuilt
    if (planDrawCtx) onPlanRangeDrawEnd({ type: "pointercancel" });
    if (planDragCtx) onPlanDragEnd({ type: "pointercancel" });
    if (planResizeCtx) cancelPlanResizePreview();
    smartTitleLayoutObserver?.disconnect();
    const start = parseDateStr(weekAnchor);
    // Only the visible date list changes; CAL_DAYS stays at seven for weekly
    // navigation, week tasks, and page identity even with the weekend hidden.
    if (CAL_DAYS === 7) {
      if (weeklyWeekendRevealAnchor !== weekAnchor) weeklyWeekendRevealAnchor = null;
      updateWeeklyWeekendUI();
    }
    const visibleDayCount = CAL_DAYS === 7 && !weeklyWeekendDisplayed() ? 5 : CAL_DAYS;
    const end = new Date(start);
    end.setDate(end.getDate() + visibleDayCount - 1);
    if (CAL_DAYS === 1) {
      const dateEl = document.createElement("span");
      dateEl.className = "daily-date-number";
      dateEl.textContent = String(start.getDate());
      applyDateMark(dateEl, weekAnchor);
      calendarWeekLabel.setAttribute("aria-label", formatDateLabel(weekAnchor) + " の印を設定");
      calendarWeekLabel.title = "日付の印を設定";
      calendarWeekLabel.classList.toggle("date-elapsed", weekAnchor < todayStr());
      calendarWeekLabel.replaceChildren(document.createTextNode(`${start.getMonth() + 1}/`),
        dateEl, document.createTextNode(`(${WEEKDAYS[start.getDay()]})`));
      briefingMemoInput.value = briefingMemos[weekAnchor] || "";
      dailyNotesInput.value = dailyNotes[weekAnchor] || "";
      // Fixed notes are the same document on every day. Preserve caret and
      // scroll position across date navigation and ordinary calendar redraws.
      for (const [input, text] of [
        [fixedBriefingMemoInput, briefingMemos[FIXED_MEMO_ENTRY] || ""],
        [fixedMemoInput, dailyNotes[FIXED_MEMO_ENTRY] || ""],
      ]) {
        if (input.value !== text) {
          input.value = text;
          input.scrollTop = 0;
          input.setSelectionRange(0, 0);
        }
      }
      // Setting .value moves the cursor to the end but leaves scrollTop
      // wherever it last was (browsers don't reset it just because the value
      // changed) — so revisiting a day whose memo overflows the box showed
      // wherever the cursor/scroll happened to be left, not the first line.
      briefingMemoInput.scrollTop = 0;
      briefingMemoInput.setSelectionRange(0, 0);
      dailyNotesInput.scrollTop = 0;
      dailyNotesInput.setSelectionRange(0, 0);
      refreshMemoUndoButtons();
      renderPriorityBox();
      calendarTimetableToggleBtn.classList.toggle("active", isTimetableVisibleForDate(weekAnchor));
      calendarTimetableToggleBtn.setAttribute("aria-pressed", String(isTimetableVisibleForDate(weekAnchor)));
    } else {
      const startLabel = document.createElement("span");
      const endLabel = document.createElement("span");
      startLabel.textContent = `${start.getMonth() + 1}/${start.getDate()}`;
      endLabel.textContent = `〜 ${end.getMonth() + 1}/${end.getDate()}`;
      calendarWeekLabel.replaceChildren(startLabel, document.createTextNode(" "), endLabel);
    }

    calendarWeekHeader.innerHTML = "";
    if (CAL_DAYS !== 1) {
      // ウィークリーは下の時間軸グリッド(左に時刻のgutterがある)と日付列
      // の横位置を揃えるための余白。デイリーはこの行がグリッドと揃う
      // 必要のない独立した固定幅の列なので不要(付けると日付タイトルの
      // 列がその分だけ右にずれてしまう)。
      const spacer = document.createElement("div");
      spacer.className = "cal-gutter-spacer";
      calendarWeekHeader.appendChild(spacer);
    }

    calendarWeekGrid.innerHTML = "";
    calendarLiveBlocks = [];
    calendarNowLineEl = null;

    const dayDates = Array.from({ length: visibleDayCount }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    });
    const headerTitleLayout = CAL_DAYS !== 1 ? layoutDayTitleSpans(dayTitles, dayDates, 4) : null;
    const smartCalendarTitles = (CAL_DAYS === 1 ? dailySmartPlanTitles : smartPlanTitles) ? smartTitlesForWeek(dayDates) : null;
    const useArrowPlans = CAL_DAYS === 1 ? dailyArrowPlans : weeklyArrowPlans;
    // The hour gutter is shared by the whole displayed date range. Show
    // period badges only when at least one visible day has its timetable on.
    // On the daily page this naturally means just the selected date.
    calendarHours.classList.toggle("show-period-labels", dayDates.some(isTimetableVisibleForDate));
    const dayUnscheduled = {};
    dayDates.forEach((dateStr) => {
      dayUnscheduled[dateStr] = itemsArrayForDate(dateStr).filter((it) => !it.planId && (CAL_DAYS !== 1 || !it.priority) && !it.completed);
    });
    // 「時間未定」タスクはスクロール不要な常時表示の専用行(下記)にすべて
    // 表示するので、時間軸グリッド自体は設定された表示時間帯ぶんの高さで
    // 固定でよい。範囲外の時間はグリッドの外に出るため、スクロールしても
    // 見えなくなる(設定ページの「完全に切り取る」挙動)。
    calendarWeekGrid.style.height = `${dayMinToPx(calendarHourRange.endMin)}px`;
    // 背景の昼夜グラデーション(常に実時間0:00〜24:00にマッピングされる)は
    // グリッドの原点が表示時間帯の開始時刻にずれた分だけ位置も合わせて
    // ずらし、時間帯を絞っても色の対応がずれないようにする。
    // Anchor both the paper rules and the classic colors to real clock time,
    // even if the visible range begins at e.g. 7:15 rather than a whole hour.
    calendarWeekGrid.style.setProperty("--calendar-time-offset", `${dayMinToPx(0)}px`);
    renderWorkHoursBand();

    for (let i = 0; i < dayDates.length; i++) {
      const dateStr = dayDates[i];
      const d = parseDateStr(dateStr);

      const header = document.createElement("button");
      header.type = "button";
      header.className = "calendar-day-header";
      header.dataset.date = dateStr;
      if (dateStr === todayStr()) header.classList.add("today");
      if (dateStr === selectedDayDetail) header.classList.add("selected");
      if (d.getDay() === 6) header.classList.add("saturday");
      if (d.getDay() === 0) header.classList.add("sunday");

      if (CAL_DAYS === 1) {
        // デイリーはすでに表示中の日付なので、この列はもう「タップして
        // どこかへ飛ぶ」ナビゲーションを持たない — 曜日/日付circle/
        // 下書きドットは表示しない。
        const workFree = buildWorkFreeLabel(dateStr, true);
        if (workFree) header.appendChild(workFree);
        appendDayTitleStack(header, dateStr);
      } else {
        const weekdayEl = document.createElement("span");
        weekdayEl.className = "cdh-weekday";
        weekdayEl.textContent = WEEKDAYS[d.getDay()];
        const dateEl = document.createElement("span");
        dateEl.className = "cdh-date";
        dateEl.textContent = String(d.getDate());
        applyDateMark(dateEl, dateStr);
        bindDateMarkPress(dateEl, dateStr);
        // The past-day mark covers only weekday/date/free-time, never the
        // schedules below or the independently stacked date titles.
        const dateSummary = document.createElement("span");
        dateSummary.className = "cdh-date-summary";
        dateSummary.classList.toggle("date-elapsed", dateStr < todayStr());
        dateSummary.append(weekdayEl, dateEl);
        const workFree = buildWorkFreeLabel(dateStr, false);
        if (workFree) dateSummary.appendChild(workFree);
        header.appendChild(dateSummary);

        // Reserve the title lanes inside each date header; the continuous
        // bars themselves are drawn above them in a shared layer.
        if (headerTitleLayout) appendDayTitleTracks(header, headerTitleLayout, i, true);
        else appendDayTitleStack(header, dateStr);

        // 時間割の表示オン/オフは日付ごとなので、複数日を同時に見る
        // ウィークリーでは各日付ヘッダーに個別のトグルを持たせる(デイリー
        // は1日しか表示しないので、ページ上部の1つのボタンで足りる —
        // calendarTimetableToggleBtn参照)。headerが<button>要素なので
        // 入れ子は<button>ではなく<span role="button">にし、タップ時は
        // stopPropagationでヘッダー自体の日付ジャンプに伝播させない。
        if (timetableFeatureEnabled) {
          const timetableToggle = document.createElement("span");
          timetableToggle.className = "cdh-timetable-toggle";
          timetableToggle.setAttribute("role", "button");
          timetableToggle.setAttribute("tabindex", "0");
          timetableToggle.textContent = "時間割";
          timetableToggle.title = "この日の時間割の表示切替";
          timetableToggle.classList.toggle("active", isTimetableVisibleForDate(dateStr));
          timetableToggle.setAttribute("aria-pressed", String(isTimetableVisibleForDate(dateStr)));
          timetableToggle.addEventListener("click", (e) => {
            e.stopPropagation();
            toggleTimetableVisibleForDate(dateStr);
            renderCalendar();
          });
          header.appendChild(timetableToggle);
        }

        const draft = drafts[dateStr];
        if (dateStr > state.day && draft && draft.length) {
          const dot = document.createElement("span");
          dot.className = "cdh-dot";
          header.appendChild(dot);
        }

        header.addEventListener("click", () => onCalendarHeaderClick(dateStr));
      }
      calendarWeekHeader.appendChild(header);

      const dayCol = document.createElement("div");
      dayCol.className = "calendar-day-col";
      dayCol.dataset.date = dateStr;
      const dayStart = new Date(`${dateStr}T00:00:00`).getTime();

      let segs = closedSegmentsForDate(dateStr).map((seg) => ({ ...seg, live: false }));
      if (dateStr === state.day) {
        allTrackedEntries().forEach(({ item, fallback }) => {
          if (item.running && item.startedAt) {
            segs.push({ label: labelOf(item, fallback), startMs: item.startedAt, endMs: Date.now(), live: true });
          }
        });
      }

      layoutSegments(segs).forEach(({ seg, col, colCount }) => {
        const startMinOfDay = Math.max(0, (seg.startMs - dayStart) / 60000);
        const durMin = Math.max(1, (seg.endMs - seg.startMs) / 60000);
        const block = document.createElement("div");
        block.className = "cal-block";
        block.style.top = `${dayMinToPx(startMinOfDay)}px`;
        block.style.height = `${minToPx(durMin)}px`;
        block.style.left = `calc(${(col / colCount) * 100}% + 1px)`;
        block.style.width = `calc(${(1 / colCount) * 100}% - 2px)`;
        block.style.background = colorForLabel(seg.label);
        block.textContent = seg.label;
        block.addEventListener("click", (e) => onCalendarBlockClick(seg, e));
        dayCol.appendChild(block);
        if (seg.live) calendarLiveBlocks.push({ el: block, startMs: seg.startMs, dayStart });
      });

      if (dateStr === state.day) {
        const now = new Date();
        const nowMin = now.getHours() * 60 + now.getMinutes();
        const line = document.createElement("div");
        line.className = "cal-now-line";
        line.style.top = `${dayMinToPx(nowMin)}px`;
        dayCol.appendChild(line);
        calendarNowLineEl = line;
      }

      {
        // 前後の移動時間バッファも「その時間帯を占有している」ものとして
        // 重なり判定(layoutSegments)に含める — 他の予定が移動時間へ
        // めり込まず、正しく横に並んで避けてくれるようにするため。
        const plannedLayout = layoutSegments(
          plansForDate(dateStr).map((p) => ({
            startMs: p.startMin - (p.beforeBufferMin || 0),
            endMs: p.endMin + (p.afterBufferMin || 0),
            ref: p,
          })), useArrowPlans
        );
        const arrowSlots = useArrowPlans ? layoutArrowLabelSlots(plannedLayout, dayMinToPx, minToPx, CAL_DAYS === 1, !!smartCalendarTitles) : null;
        plannedLayout.forEach(({ seg, col, colCount }) => {
            const p = seg.ref;
            const ink = plannerInkForPlan(p);
            const linkedItem = itemsArrayForDate(dateStr).find((it) => it.planId === p.id);
            const completed = !!linkedItem?.completed;
            const appointmentEnd = appointmentEndTimestamp(dateStr, p);
            const hasBuffer = (p.beforeBufferMin || 0) > 0 || (p.afterBufferMin || 0) > 0;

            // 前後に移動時間があるものは、Tの字を左に90度倒した形にする:
            // 細い「幹」が前バッファ〜本体〜後バッファの全区間を貫き、
            // 本体(cal-plan-block)だけがそこから右へ張り出す幅広い箱に
            // なる — 幹の部分は「予定名は無いが時間は押さえてある」こと
            // を示す控えめな見た目。
            if (hasBuffer && !useArrowPlans) {
              const beforeMin = p.beforeBufferMin || 0;
              const afterMin = p.afterBufferMin || 0;
              const spineLeft = `calc(${(col / colCount) * 100}% + 1px)`;
              const stripePx = minToPx(PLAN_BUFFER_STRIPE_MIN);
              const periodPx = stripePx * 2;

              const makeSpinePiece = (cls, topMin, heightMin) => {
                if (heightMin <= 0) return null;
                const piece = document.createElement("div");
                piece.className = `cal-plan-buffer-spine ${cls}`;
                piece.dataset.plannerInk = ink;
                piece.classList.toggle("planner-completed", completed);
                setElapsedAppointmentElement(piece, appointmentEnd);
                piece.style.top = `${dayMinToPx(topMin)}px`;
                piece.style.height = `${minToPx(heightMin)}px`;
                piece.style.left = spineLeft;
                piece.style.width = `${PLAN_BUFFER_SPINE_W}px`;
                return piece;
              };

              // 前バッファ: 本体との境界(自分の下端)にちょうど色帯が
              // 接して終わるよう、縞の位相を高さ分だけオフセットする。
              const beforePiece = makeSpinePiece("striped", p.startMin - beforeMin, beforeMin);
              if (beforePiece) {
                beforePiece.style.backgroundSize = `100% ${periodPx}px`;
                const heightPx = minToPx(beforeMin);
                const offsetPx = ((heightPx - stripePx) % periodPx + periodPx) % periodPx;
                beforePiece.style.backgroundPositionY = `${offsetPx}px`;
                dayCol.appendChild(beforePiece);
              }

              // 本体と重なる区間: 縞無し、白一色で統一。
              const corePiece = makeSpinePiece("core", p.startMin, p.endMin - p.startMin);
              if (corePiece) dayCol.appendChild(corePiece);

              // 後バッファ: 本体が終わった瞬間(自分の上端)から色帯が
              // 始まるよう、縞の位相は既定(オフセット無し)のままにする。
              const afterPiece = makeSpinePiece("striped", p.endMin, afterMin);
              if (afterPiece) {
                afterPiece.style.backgroundSize = `100% ${periodPx}px`;
                dayCol.appendChild(afterPiece);
              }

              // 幹と本体を「一体の輪郭」に見せるため、内側で接する辺
              // (前後ピース同士の継ぎ目、本体と接するコアピースの右辺)
              // には枠線を引かず、外側の輪郭に当たる辺だけに枠線を残す
              // — 3ピースのうち実際に一番上/一番下に来るものだけへ
              // spine-edge-top/bottomを付け、外周の上下端を閉じる。
              (beforePiece || corePiece).classList.add("spine-edge-top");
              (afterPiece || corePiece).classList.add("spine-edge-bottom");
            }

            // 幹と本体が接する辺(本体の左辺)は枠線無しにして継ぎ目を
            // 消し、隣り合う2つの箱ではなく1つのT字形として見えるように
            // する(CSS .cal-plan-block.has-buffer参照)。すき間も無くし、
            // 本体の左辺が幹のコアピースの右辺にちょうど重なるようにする。
            const blockLeftCss = useArrowPlans ? "1px" : hasBuffer
              ? `calc(${(col / colCount) * 100}% + ${PLAN_BUFFER_SPINE_W + 1}px)`
              : `calc(${(col / colCount) * 100}% + 1px)`;
            const blockWidthCss = useArrowPlans ? "calc(100% - 2px)" : hasBuffer
              ? `calc(${(1 / colCount) * 100}% - ${PLAN_BUFFER_SPINE_W + 2}px)`
              : `calc(${(1 / colCount) * 100}% - 2px)`;

            const block = document.createElement("div");
            block.className = "cal-plan-block";
            block.dataset.plannerInk = ink;
            block.classList.toggle("has-buffer", hasBuffer);
            block.style.top = `${dayMinToPx(p.startMin)}px`;
            block.style.height = `${minToPx(Math.max(1, p.endMin - p.startMin))}px`;
            block.style.left = blockLeftCss;
            block.style.width = blockWidthCss;
            const labelHost = useArrowPlans ? decorateArrowPlan(block, p, arrowSlots.get(p)) : block;
            if (useArrowPlans) {
              block.title = p.label;
              block.setAttribute("aria-label", p.label);
            }
            // 予定名+開始時刻は1行目(省略記号付き)、メモ/子タスクの
            // 追加表示(ブロック表示設定、既定OFF)はその下に別行として
            // 積む — 短いブロックでは自然にoverflow:hiddenで隠れる。
            const titleRow = document.createElement("div");
            titleRow.className = "cal-plan-block-title";
            if (smartCalendarTitles) {
              block.classList.add("smart-plan-block");
              // Accessible, exact original title; normal editing and dragging
              // still use the same plan object and pointer handler below.
              block.title = p.label;
              block.setAttribute("aria-label", p.label);
              const parts = smartCalendarTitles.get(p) || smartTitleParts(p.label);
              // Prefix only the rendered primary run, after phrase analysis.
              // The fitting algorithm measures the mark together with the text.
              appendSmartPlanTitle(titleRow, { ...parts, primary: calendarPlanTitleText(p, parts.primary) });
            } else {
              const label = document.createElement("span");
              label.className = "cal-plan-name";
              label.textContent = calendarPlanTitleText(p);
              titleRow.appendChild(label);
            }
            const timeEl = document.createElement("span");
            timeEl.className = "cal-plan-time";
            timeEl.textContent = formatMinHM(p.startMin);
            if (useArrowPlans) {
              // The start time is always separate from the title, top-left,
              // Weekly labels may be displaced; daily labels stay on the arrow start.
              labelHost.appendChild(timeEl);
            } else {
              titleRow.appendChild(timeEl);
            }
            labelHost.appendChild(titleRow);
            if (p.blockDisplay === "memo" && p.memo) {
              const extra = document.createElement("div");
              extra.className = "cal-plan-block-extra";
              extra.textContent = p.memo;
              labelHost.appendChild(extra);
            } else if (p.blockDisplay === "children") {
              const directChildren = planChildrenOf(p, null);
              if (directChildren.length) {
                const extra = document.createElement("div");
                extra.className = "cal-plan-block-extra cal-plan-block-extra-children";
                // メモ表示と見分けやすいよう、子タスクの項目名の頭に「◻︎」を付ける
                extra.textContent = directChildren.map((c) => `◻︎${c.label}`).join(" / ");
                labelHost.appendChild(extra);
              }
            }
            const leafCount = planLeafChildCount(p);
            block.classList.toggle("has-children", leafCount > 0);
            if (leafCount > 0) {
              const childBadge = document.createElement("span");
              childBadge.className = "cal-child-count-badge";
              childBadge.dataset.count = String(leafCount);
              labelHost.appendChild(childBadge);
            }
            if (!completed) decorateTaskWorkflow(labelHost, p);
            block.classList.toggle("cal-plan-completed", completed);
            setElapsedAppointmentElement(block, appointmentEnd);
            block.addEventListener("pointerdown", (e) => startPlanDrag(e, block, dateStr, p));

            dayCol.appendChild(block);

            if (p.id === selectedPlanId) {
              block.classList.add("selected");
              // Siblings of the clipped block. Stagger their horizontal
              // positions so even short blocks have two reachable handles.
              for (const edge of ["start", "end"]) {
                const handle = document.createElement("div");
                handle.className = "cal-plan-resize-handle";
                handle.dataset.edge = edge;
                handle.title = edge === "start" ? "開始時刻を調整" : "終了時刻を調整";
                handle.style.top = `${dayMinToPx(edge === "start" ? p.startMin : p.endMin)}px`;
                handle.style.left = `calc(${blockLeftCss} + ${blockWidthCss} * ${edge === "start" ? 0.28 : 0.72})`;
                handle.addEventListener("pointerdown", (e) => startPlanResize(e, block, handle, dayCol, dateStr, p, edge));
                dayCol.appendChild(handle);
              }
            }
          }
        );
      }

      dayCol.addEventListener("pointerdown", (e) => onDayColPointerDown(e, dayCol, dateStr));

      calendarWeekGrid.appendChild(dayCol);
    }

    appendDayTitleSpanLayer(calendarWeekHeader, headerTitleLayout, true);

    if (smartCalendarTitles || useArrowPlans) {
      for (const block of calendarWeekGrid.querySelectorAll(".smart-plan-block, .arrow-plan-block")) {
        fitCalendarPlanContent(block);
        smartTitleLayoutObserver?.observe(block);
      }
    }

    // A one-line hint only when the entire displayed timeline is empty.
    // A plan outside the chosen visible hours still counts as a plan.
    const emptyHint = document.getElementById(CAL_DAYS === 1 ? "dailyEmptyHint" : "weeklyEmptyHint");
    emptyHint.hidden = calendarHintDismissed || !!calendarWeekGrid.querySelector(".cal-plan-block, .cal-block");

    // 「時間未定」タスク(日付は決まっているが時刻は未定)の一覧: 存在する
    // 数だけ常に見えていてほしい(スクロールで隠れると「未定のまま」に
    // 気づけないので、放置するほど邪魔になって早く時間帯を決めたくなる、
    // というのが狙い) ため、時間軸グリッドの中(スクロール領域)ではなく、
    // その下の常時表示の行にまとめて描画する。列の横幅は各日の
    // calendar-day-col と揃うよう、同じ gutter+flex 構成を使う。
    calendarUnscheduledRow.innerHTML = "";
    if (CAL_DAYS === 1) {
      // デイリー専用の「今日中」トレイ: 表示中の1日しかないので列分けせず、
      // 下部のタスクトレイと同じ横スクロールのチップ列として並べる。
      // dataset.dateはドラッグ判定(findUnscheduledZone*)がこのトレイ全体を
      // 「この日付のゾーン」として認識するために使う。
      const dateStr = dayDates[0];
      calendarUnscheduledRow.dataset.date = dateStr;
      const title = document.createElement("span");
      title.className = "calendar-unplanned-title";
      title.textContent = "今日中";
      calendarUnscheduledRow.appendChild(title);

      const list = document.createElement("div");
      list.className = "calendar-unplanned-list";
      const unscheduledForDay = dayUnscheduled[dateStr];
      updateCalendarTrayCount(calendarUnscheduledRow, unscheduledForDay.length);
      if (unscheduledForDay.length) {
        unscheduledForDay.forEach((item, idx) => {
          list.appendChild(createTodayTaskChip(item, dateStr, idx));
        });
      } else {
        const empty = document.createElement("span");
        empty.className = "calendar-unplanned-empty";
        empty.textContent = "なし";
        list.appendChild(empty);
      }
      calendarUnscheduledRow.appendChild(list);
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "calendar-someday-add";
      addBtn.setAttribute("aria-label", "今日中のタスクを追加");
      addBtn.textContent = "＋";
      addBtn.addEventListener("click", () => addUnscheduledTask(dateStr));
      calendarUnscheduledRow.appendChild(addBtn);
    } else {
      // 今週中/いつか欄の1番左の見出し(calendar-unplanned-title)と縦に
      // 揃う位置に、この行自身の見出しとして「当日中」を表示する(この
      // 行だけ元々は無地のgutterだったので、他の2行と違い専用のクラスで
      // 文字を収める)。
      const unschedGutter = document.createElement("div");
      unschedGutter.className = "cal-gutter-spacer cal-unsched-gutter-label";
      unschedGutter.textContent = "当日中";
      calendarUnscheduledRow.appendChild(unschedGutter);
      // Count the actual visible date columns. Hiding weekends changes the
      // displayed total without changing any stored tasks.
      updateCalendarTrayCount(calendarUnscheduledRow, dayDates.reduce((sum, dateStr) => sum + dayUnscheduled[dateStr].length, 0));
      dayDates.forEach((dateStr) => {
        const col = document.createElement("div");
        col.className = "cal-unscheduled-day";
        col.dataset.date = dateStr;
        const unscheduledForDay = dayUnscheduled[dateStr];
        unscheduledForDay.forEach((item, idx) => {
          col.appendChild(createTodayTaskChip(item, dateStr, idx));
        });
        // タスクが無い日は、何列も並ぶと「タスクなし」の連呼が目障りに
        // なるため、プレースホルダー文言を出さず空欄のままにする。
        calendarUnscheduledRow.appendChild(col);
      });
    }

    tickCalendarLive();

    renderTodayDrilldown();
    renderThisWeekTray();
    if (CAL_DAYS !== 1) {
      const weekTitle = weeklyThisWeekBoxEl.querySelector(".calendar-unplanned-title");
      const weekStart = mondayOfWeek(dayDates[0]);
      const weekEnd = addDaysStr(weekStart, 6);
      weekTitle.title = CAL_DAYS === 3 ? `表示初日を含む週（${formatDateLabel(weekStart)}〜${formatDateLabel(weekEnd)}）` : "";
      // At a Sunday/Monday boundary the date columns span two weeks. Make
      // the task tray's actual week visible even on touch-only devices.
      weekTitle.querySelector(".three-day-week-label")?.remove();
      const crossesWeek = CAL_DAYS === 3 && dayDates.at(-1) > weekEnd;
      weekTitle.classList.toggle("three-day-week-boundary", crossesWeek);
      if (crossesWeek) {
        const range = document.createElement("span");
        const date = parseDateStr(weekStart);
        range.className = "three-day-week-label";
        range.textContent = `${date.getMonth() + 1}/${date.getDate()}の週`;
        weekTitle.appendChild(range);
      }
    }
    // renderSomedayList()が末尾でrenderTasklistUnifiedList()も呼ぶので
    // タスクページ全体(最優先/スケジュール内/今日中/今週中/いつか)は
    // ここで自動的に同期される。
    renderSomedayList();
    applyCalendarPlanEditingVisibility();
    renderCalendarDetail();
    if (viewportToRestore) restorePlanViewport(viewportToRestore);
    if (planViewportSession) {
      keepSelectedPlanInView();
      schedulePlanViewport();
    }

    if (calendarAutoScrollPending) {
      calendarAutoScrollPending = false;
      const key = CAL_DAYS === 7 ? "weekly" : CAL_DAYS === 3 ? "threeDay" : "daily";
      // Capture the actual body/date so switching tabs before the frame
      // executes cannot accidentally scroll the other calendar.
      const body = calendarWeekBody;
      const anchor = weekAnchor;
      const saved = viewScroll[key];
      const now = new Date();
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const minute = saved?.anchor === anchor ? saved.minute : nowMin - 90;
      scheduleViewScroll(key, body, dayMinToPx(minute), anchor);
    }

    updateDailyCalScrollbar();
    updateWeeklyCalScrollbar();
    // 直後はまだレイアウトが確定しておらずscrollHeightが1フレーム古い
    // ままのことがあるため、確定後にもう一度合わせ直す(タスクページの
    // updateTasklistScrollbar呼び出しと同じ理由)。
    requestAnimationFrame(() => {
      updateDailyCalScrollbar();
      updateWeeklyCalScrollbar();
    });

    refreshAllMonthlyContent();
  }

  function tickCalendarLive() {
    if (calendarNowLineEl) {
      const now = new Date();
      const nowMin = now.getHours() * 60 + now.getMinutes();
      calendarNowLineEl.style.top = `${dayMinToPx(nowMin)}px`;
    }
    const now = Date.now();
    tickElapsedAppointments(now);
    calendarLiveBlocks.forEach(({ el, startMs, dayStart }) => {
      const startMinOfDay = Math.max(0, (startMs - dayStart) / 60000);
      const durMin = Math.max(1, (now - startMs) / 60000);
      el.style.top = `${dayMinToPx(startMinOfDay)}px`;
      el.style.height = `${minToPx(durMin)}px`;
    });
  }

  // Takes an explicit target (rather than reading the swappable calendarHours
  // pointer) since both デイリー's and ウィークリー's hour-label columns need
  // seeding once at boot, regardless of which page happens to be active then.
  function initCalendarHours(hoursEl) {
    hoursEl.innerHTML = "";
    hoursEl.style.height = `${dayMinToPx(calendarHourRange.endMin)}px`;
    const firstHour = Math.ceil(calendarHourRange.startMin / 60);
    // 上限は排他的(例: 終了21:00なら21:00のラベル自体は出さない)— 従来の
    // 0:00〜24:00固定表示でも24:00のラベルは出していなかったのと揃える。
    const lastHourExclusive = Math.ceil(calendarHourRange.endMin / 60);
    for (let h = firstHour; h < lastHourExclusive; h++) {
      const label = document.createElement("time");
      label.className = "cal-hour-label";
      label.style.top = `${dayMinToPx(h * 60)}px`;
      const fullTime = `${pad2(h)}:00`;
      label.dateTime = fullTime;
      label.title = fullTime;
      label.setAttribute("aria-label", `${h}時`);
      if (h * 60 === calendarHourRange.startMin) label.classList.add("cal-hour-start");
      if (h % 6 === 0) label.classList.add("cal-hour-major");
      const classic = document.createElement("span");
      classic.className = "cal-hour-classic";
      classic.textContent = `${h}:00`;
      const paper = document.createElement("span");
      paper.className = "cal-hour-paper";
      paper.textContent = String(h);
      label.append(classic, paper);
      hoursEl.appendChild(label);
    }
    if (!periodSettings.enabled) return;
    periodSettings.periods.forEach(({ hour, minute, endHour, endMinute, symbol, enabled, placement }) => {
      if (!enabled) return;
      const startMin = hour * 60 + minute;
      const endMin = endHour * 60 + endMinute;
      const posMin = placement === "middle" ? (startMin + endMin) / 2 : startMin;
      if (posMin < calendarHourRange.startMin || posMin > calendarHourRange.endMin) return;
      const label = document.createElement("div");
      label.className = "cal-period-label";
      label.style.top = `${dayMinToPx(posMin)}px`;
      label.textContent = symbol;
      hoursEl.appendChild(label);
    });
  }

  // 設定ページで時限表示のオン/オフや各時限を編集した後、両ページ
  // (デイリー/ウィークリー)の時間軸ラベルを一括で作り直す。
  function refreshCalendarHours() {
    initCalendarHours(dailyHoursEl);
    initCalendarHours(weeklyHoursEl);
  }

  // --- monthly calendar page (Monday-start; exactly the weeks the current
  // month needs, all fitting on one screen — changed only by
  // monthlyPrevBtn/monthlyNextBtn or a horizontal swipe, never by scrolling;
  // tap a day to jump the daily view to it) ---

  const MONTH_WEEKDAYS = ["月", "火", "水", "木", "金", "土", "日"];
  // px per week row — a month can need 4-6 rows, so unlike a fixed page this
  // is only known once the rows are actually laid out; renderMonthlyGrid()
  // remeasures it after every render and redraws event counts against the
  // real number (see its trailing requestAnimationFrame).
  let monthlyRowH = 147;
  let monthlyDisplayedMonth = null; // "YYYY-MM" of the month currently shown in the grid

  // Fixed, compact single-line monthly tracks. Keep these metrics in
  // agreement with the monthly-only CSS; the week/day header is unchanged.
  // Account for the bottom border as well as the vertical cell padding.
  const MC_CELL_PAD_V = 9;
  const MC_DATE_H = 22;
  const MC_BODY_GAP = 2;
  const MC_TITLE_H = 12;
  const MC_TITLE_GAP = 1;
  const MC_TITLE_CONTROL_H = 14; // keep the separate + add control reachable
  const MC_EVENT_ROW_H = 9;
  const MC_EVENT_GAP = 1;

  function maxMonthlyTitleLanes() {
    // Preserve space for one event (or its overflow count) when possible.
    const room = monthlyRowH - MC_CELL_PAD_V - MC_DATE_H - 2 * MC_BODY_GAP
      - MC_TITLE_CONTROL_H - MC_EVENT_ROW_H;
    return Math.max(0, Math.min(6, Math.floor(room / (MC_TITLE_H + MC_TITLE_GAP))));
  }

  // titleRowCount includes the compact add/overflow row.
  function maxEventsForCell(titleRowCount) {
    const tracks = Math.max(0, titleRowCount - 1);
    const titleAreaH = tracks * (MC_TITLE_H + MC_TITLE_GAP) + MC_TITLE_CONTROL_H;
    const avail = monthlyRowH - MC_CELL_PAD_V - MC_DATE_H - 2 * MC_BODY_GAP - titleAreaH;
    return Math.max(0, Math.floor((avail + MC_EVENT_GAP) / (MC_EVENT_ROW_H + MC_EVENT_GAP)));
  }

  function addDaysStr(dateStr, days) {
    const d = parseDateStr(dateStr);
    d.setDate(d.getDate() + days);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function mondayOfWeek(dateStr) {
    const d = parseDateStr(dateStr);
    const lead = (d.getDay() + 6) % 7; // JS getDay() is 0=Sun..6=Sat; shift so weeks start Monday
    d.setDate(d.getDate() - lead);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function firstOfMonthStr(dateStr) {
    const d = parseDateStr(dateStr);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-01`;
  }

  function jumpDailyToDate(dateStr) {
    if (dailyWeekAnchor !== dateStr) {
      viewScroll.daily = null;
      dailyWeekAnchor = dateStr;
      calendarAutoScrollPending = true;
    }
    if (activePage === DAILY_PAGE) {
      if (weekAnchor !== dateStr) {
        selectedPlanId = null;
        selectedDayDetail = null;
      }
      weekAnchor = dateStr;
      renderCalendar();
      rememberViewNavigation();
      return;
    }
    goToPage(DAILY_PAGE);
  }

  // タスクページの「予定(子タスクあり)」チップをタップした時: デイリー
  // ページへ遷移せず、タスクページの上にモーダルを重ねてその場で同じ
  // 詳細パネル(showPlanDetail)を編集できるようにする。モーダル自体を
  // 開く処理はshowPlanDetail側に任せる(中身ができたタイミングで開く)。
  function openTasklistPlanDetail(dateStr, plan) {
    planDetailTargetOverride = tasklistPlanDetailContent;
    planDetailCloseOverride = closeTasklistPlanDetail;
    showPlanDetail(dateStr, plan);
  }

  // タスクページの予定の樹形図で、子/孫/ひ孫チップ(ルート自身ではない)を
  // タップした時: 予定詳細パネル(showPlanDetail内のbuildPlanChildrenSection
  // →createPlanChildChip)が既に持っている、その子タスク1件ぶんの変更修正/
  // 子タスク追加/完了/削除の選択肢(promptPlanChildEditOrAddChild)を、
  // タスクページからもそのまま呼び出す。選択肢モーダルの返事を待つ間は
  // まだ何も描画しない(showPlanDetailが実際に呼ばれた時だけタスクページ
  // 側のモーダルが開く)ので、キャンセルした場合はモーダルは一切開かない。
  function openTasklistPlanChildEdit(dateStr, plan, child, depth) {
    planDetailTargetOverride = tasklistPlanDetailContent;
    planDetailCloseOverride = closeTasklistPlanDetail;
    promptPlanChildEditOrAddChild(dateStr, plan, child, depth);
  }

  function closeTasklistPlanDetail() {
    tasklistPlanDetailModal.hidden = true;
    tasklistPlanDetailContent.innerHTML = "";
    planDetailTargetOverride = null;
    planDetailCloseOverride = null;
  }

  tasklistPlanDetailCloseBtn.addEventListener("click", () => {
    closeTasklistPlanDetail();
  });

  // タスクは原則マンスリーに表示しない — showOnMonthly が立っている項目
  // (マンスリーの日付セルへ直接ドロップしたもの、またはウィークリー/
  // デイリー側でタップして「マンスリーにも表示」を選んだもの)だけを拾う。
  function labelsForDate(dateStr) {
    return monthlyEventsForDate(dateStr).map(event => event.label);
  }

  function monthlyEventsForDate(dateStr) {
    return itemsArrayForDate(dateStr)
      .filter(it => it.showOnMonthly)
      .map(it => {
        const plan = it.planId && plansForDate(dateStr).find(p => p.id === it.planId);
        return { label: labelOf(it, ""), ink: plan ? plannerInkForPlan(plan) : "green", completed: !!it.completed,
          appointmentEnd: appointmentEndTimestamp(dateStr, plan), flow: it.completed ? null : (plan || it).flow };
      })
      .filter(event => event.label);
  }

  // (Re)builds one cell's date circle / month tag / event list in place —
  // used both when a week row is first created and to refresh already-
  // rendered cells (e.g. after a task is added) without touching which
  // weeks are on screen or the scroll position.
  // Reuses the cell's own child nodes (.mc-date/.mc-body/...) across refreshes
  // instead of tearing them down and rebuilding from scratch every time —
  // now that .mc-body is always present (the day-title placeholder made it
  // so), rebuilding it fresh on every call meant a plain tap anywhere on a
  // cell's empty space could detach its own event target mid-click (the
  // cell's click handler navigates to デイリー, which ends by refreshing
  // every monthly cell), leaving document's later click listeners looking
  // at an already-removed node and skipping work that should still run
  // (e.g. collapsing the someday trays). Keeping the container nodes
  // themselves stable avoids that regardless of which cell content or
  // interaction is added here later.
  function refreshMonthlyCellContent(cell, dateStr, layout, index) {
    cell.classList.toggle("today", dateStr === todayStr());
    cell.classList.toggle("date-elapsed", dateStr < todayStr());
    cell.classList.toggle("other-month", dateStr.slice(0, 7) !== monthlyDisplayedMonth);

    const d = parseDateStr(dateStr);
    cell.classList.toggle("saturday", d.getDay() === 6);
    cell.classList.toggle("sunday", d.getDay() === 0);

    let dateEl = cell.querySelector(".mc-date");
    if (!dateEl) {
      dateEl = document.createElement("span");
      dateEl.className = "mc-date";
      bindDateMarkPress(dateEl, dateStr);
      cell.appendChild(dateEl);
    }
    dateEl.textContent = String(d.getDate());
    applyDateMark(dateEl, dateStr);

    let tagEl = cell.querySelector(".mc-month-tag");
    if (d.getDate() === 1) {
      if (!tagEl) {
        tagEl = document.createElement("span");
        tagEl.className = "mc-month-tag";
        cell.appendChild(tagEl);
      }
      tagEl.textContent = `${d.getMonth() + 1}月`;
    } else if (tagEl) {
      tagEl.remove();
    }

    // day title stacks above the event list, both inside .mc-body — it
    // takes priority over the timed plans/tasks below it. Always shown, a
    // real title or (like the weekly/daily day headers) a tappable "+"
    // placeholder when there's none yet, so a title can be added from
    // マンスリー too, not just デイリー/ウィークリー.
    let body = cell.querySelector(".mc-body");
    if (!body) {
      body = document.createElement("div");
      body.className = "mc-body";
      cell.appendChild(body);
    }
    body.innerHTML = "";

    // The same bounded tracks cover both single-day and multi-day titles.
    // Even many single-day titles cannot push the add control off-screen.
    const titleRowCount = appendDayTitleTracks(body, layout, index, false);

    // shows as many events as actually fit next to the title(s)
    const labels = monthlyEventsForDate(dateStr);
    if (labels.length) {
      const list = document.createElement("div");
      list.className = "mc-events";
      const maxEvents = maxEventsForCell(titleRowCount);
      if (!maxEvents) {
        // In a very short viewport, report the hidden events in the title
        // control row rather than rendering a clipped, inaccessible count.
        const controls = body.querySelector(".mc-title-controls");
        let more = controls.querySelector(".mc-title-overflow");
        if (!more) {
          more = document.createElement("span");
          more.className = "mc-day-title mc-title-overflow";
          more.addEventListener("click", e => { e.stopPropagation(); jumpDailyToDate(dateStr); });
          controls.appendChild(more);
        }
        const count = layout.hidden[index] + labels.length;
        more.textContent = `+${count}`;
        more.title = `ほか${count}件をデイリーで表示`;
        more.setAttribute("aria-label", more.title);
        return;
      }
      const showCount = labels.length > maxEvents ? Math.max(0, maxEvents - 1) : labels.length;
      labels.slice(0, showCount).forEach(({label, ink, completed, appointmentEnd, flow}) => {
        const row = document.createElement("span");
        row.className = "mc-event";
        row.textContent = label;
        row.style.color = colorForLabel(label);
        row.dataset.plannerInk = ink;
        row.classList.toggle("planner-completed", completed);
        decorateTaskWorkflow(row, {flow});
        setElapsedAppointmentElement(row, appointmentEnd);
        list.appendChild(row);
      });
      if (showCount < labels.length) {
        const more = document.createElement("span");
        more.className = "mc-event mc-event-more";
        more.textContent = `+${labels.length - showCount}`;
        list.appendChild(more);
      }
      body.appendChild(list);
    }
  }

  function buildMonthlyWeekRow(mondayStr) {
    const rowEl = document.createElement("div");
    rowEl.className = "monthly-week-row";
    for (let i = 0; i < 7; i++) {
      const dateStr = addDaysStr(mondayStr, i);
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "monthly-cell";
      cell.dataset.date = dateStr;
      cell.addEventListener("click", () => jumpDailyToDate(dateStr));
      rowEl.appendChild(cell);
    }
    refreshMonthlyWeekRow(rowEl);
    return rowEl;
  }

  function refreshMonthlyWeekRow(rowEl) {
    const cells = Array.from(rowEl.querySelectorAll(":scope > .monthly-cell"));
    const dates = cells.map(cell => cell.dataset.date);
    // Keep the add control accessible even in a compact six-week grid.
    // When titles are exceptionally dense, show the remainder's count;
    // the date itself still opens the comprehensive daily title stack.
    const maxLanes = maxMonthlyTitleLanes();
    const layout = layoutDayTitleSpans(dayTitles, dates, maxLanes, true);
    rowEl.querySelector(":scope > .mc-title-span-layer")?.remove();
    rowEl.classList.toggle("has-title-spans", layout.segments.some(({entry}) => entry.start !== entry.end));
    cells.forEach((cell, i) => refreshMonthlyCellContent(cell, dates[i], layout, i));
    appendDayTitleSpanLayer(rowEl, layout, false, monthlyDisplayedMonth);
  }

  // Keep the cell nodes stable for date navigation and task drag targets.
  function refreshAllMonthlyContent() {
    Array.from(monthlyWeeks.children).forEach(refreshMonthlyWeekRow);
    updateMonthlyEmptyHint();
  }

  function updateMonthlyEmptyHint() {
    const currentCells = Array.from(monthlyWeeks.querySelectorAll(".monthly-cell:not(.other-month)"));
    document.getElementById("monthlyEmptyHint").hidden = currentCells.some(cell =>
      dayTitleEntriesForDate(cell.dataset.date).length || cell.querySelector(".mc-event"));
  }

  // (Re)builds the whole visible grid for whichever month monthAnchor falls
  // in: a Monday-start week per row, exactly as many rows as that month
  // needs (4-6) and no more, so the entire month always fits on one screen
  // with no scrolling. Called on init and by shiftMonthlyMonth(); data-only
  // changes call refreshAllMonthlyContent() instead, which never rebuilds
  // the grid itself.
  function renderMonthlyGrid() {
    const first = firstOfMonthStr(monthAnchor);
    monthAnchor = first;
    monthlyDisplayedMonth = first.slice(0, 7);
    const d0 = parseDateStr(first);
    monthlyLabel.textContent = `${d0.getFullYear()}年${d0.getMonth() + 1}月`;

    const gridStart = mondayOfWeek(first);
    const lastDayOfMonth = new Date(d0.getFullYear(), d0.getMonth() + 1, 0);
    const lastDayStr = `${lastDayOfMonth.getFullYear()}-${pad2(lastDayOfMonth.getMonth() + 1)}-${pad2(lastDayOfMonth.getDate())}`;

    monthlyWeeks.innerHTML = "";
    for (let cursor = gridStart; cursor <= lastDayStr; cursor = addDaysStr(cursor, 7)) {
      const row = buildMonthlyWeekRow(cursor);
      monthlyWeeks.appendChild(row);
      positionDayTitleSpanLayer(row);
    }
    updateMonthlyEmptyHint();

    // monthlyRowH depends on how many weeks this month needed and on the
    // viewport, so it's only known for sure once the rows are actually laid
    // out (they're flex:1 siblings that split whatever height is
    // available) — remeasure now and, if it moved, redraw every cell's
    // event count against the real number.
    requestAnimationFrame(measureMonthlyRows);
  }

  function measureMonthlyRows() {
    const rowEl = monthlyWeeks.querySelector(".monthly-week-row");
    if (!rowEl) return;
    const measured = rowEl.getBoundingClientRect().height;
    if (measured > 0 && Math.abs(measured - monthlyRowH) > 1) {
      monthlyRowH = measured;
      refreshAllMonthlyContent();
    }
  }

  function shiftMonthlyMonth(delta) {
    const d = parseDateStr(monthAnchor);
    d.setMonth(d.getMonth() + delta);
    monthAnchor = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-01`;
    renderMonthlyGrid();
    rememberViewNavigation();
  }

  function initMonthlyCalendar() {
    MONTH_WEEKDAYS.forEach((w, i) => {
      const span = document.createElement("span");
      span.textContent = w;
      if (i === 5) span.classList.add("saturday"); // Monday-start: index 5 = 土
      if (i === 6) span.classList.add("sunday"); // index 6 = 日
      monthlyWeekdayRow.appendChild(span);
    });
    renderMonthlyGrid();
  }

  // Calendar Today buttons use the actual local day, not the previous
  // selected date or the last synchronized date. Preserve other tab anchors.
  function returnCalendarToToday(page) {
    if (activePage !== page) return;
    const today = todayStr();
    if (page === MONTHLY_PAGE) {
      monthAnchor = firstOfMonthStr(today);
      renderMonthlyGrid();
    } else if (isCalendarPage(page)) {
      selectedPlanId = null;
      selectedDayDetail = null;
      if (page === WEEKLY_PAGE) {
        weekAnchor = weeklyWeekAnchor = mondayOfWeek(today);
        const day = parseDateStr(today).getDay();
        weeklyWeekendRevealAnchor = !weeklyWeekendVisible && (day === 0 || day === 6) ? weekAnchor : null;
        viewScroll.weekly = null;
      } else if (page === THREE_DAY_PAGE) {
        weekAnchor = threeDayAnchor = today;
        viewScroll.threeDay = null;
      } else {
        weekAnchor = dailyWeekAnchor = today;
        viewScroll.daily = null;
      }
      calendarAutoScrollPending = true;
      renderCalendar();
    }
    rememberViewNavigation();
  }

  document.getElementById("monthlyTodayBtn").addEventListener("click", () => returnCalendarToToday(MONTHLY_PAGE));
  document.getElementById("weeklyTodayBtn").addEventListener("click", () => returnCalendarToToday(multiDayViewKey === "threeDay" ? THREE_DAY_PAGE : WEEKLY_PAGE));
  document.getElementById("calendarTodayBtn").addEventListener("click", () => returnCalendarToToday(DAILY_PAGE));
  monthlyPrevBtn.addEventListener("click", () => shiftMonthlyMonth(-1));
  monthlyNextBtn.addEventListener("click", () => shiftMonthlyMonth(1));

  calendarPrevBtn.addEventListener("click", () => shiftCalendarWeek(-1));
  calendarNextBtn.addEventListener("click", () => shiftCalendarWeek(1));
  weeklyPrevBtn.addEventListener("click", () => shiftCalendarWeek(-1));
  weeklyNextBtn.addEventListener("click", () => shiftCalendarWeek(1));
  calendarSomedayAddBtn.addEventListener("click", addSomedayTask);
  weeklySomedayAddBtn.addEventListener("click", addSomedayTask);
  monthlySomedayAddBtn.addEventListener("click", addSomedayTask);
  // タスクページの最優先/今日中/今週中/いつかの各＋ボタンは、カテゴリ
  // 見出しごと動的生成(renderTasklistUnifiedList内のappendTasklistAddBtn
  // 参照)になったため、ここでの静的な要素参照は不要になった。ログには
  // そもそも「いつか」欄自体が無い。

  // a connector line tracks its parent chip's real on-screen position, so
  // it needs to move along whenever the tray holding that chip is scrolled
  // horizontally — no listener on the ひ孫タスク lists, since nothing ever
  // connects out of them (always a leaf)
  somedayLevelEls.slice(0, 3).forEach((cfg) => {
    cfg.lists.forEach((listEl) => listEl.addEventListener("scroll", repositionSomedayConnectors, { passive: true }));
  });
  window.addEventListener("resize", () => positionDayTitleSpanLayer(weeklyWeekHeaderEl));
  window.addEventListener("resize", repositionSomedayConnectors);
  [weeklyThisWeekList, dailyThisWeekList, weeklyThisWeekDrilldownListEl, dailyThisWeekDrilldownListEl]
    .forEach(list => list.addEventListener("scroll", repositionThisWeekDrilldowns, { passive: true }));
  window.addEventListener("resize", repositionThisWeekDrilldowns);
  [dailyUnscheduledRowEl, weeklyUnscheduledRowEl].forEach(row => {
    row.addEventListener("scroll", repositionTodayDrilldown, { passive: true, capture: true });
    todayPanel(row).querySelector(".cal-thisweek-children").addEventListener("scroll", repositionTodayDrilldown, { passive: true });
  });
  window.addEventListener("resize", repositionTodayDrilldown);

  // Treat non-interactive space inside a task tray as background too.
  // A parent/child chip, full-expand/add button, input or modal remains
  // interactive: their existing tap behavior must not be interrupted.
  const DRILLDOWN_TRAY = ".calendar-unplanned, .unscheduled-week-row, .cal-thisweek-drilldown, .someday-tree";
  const DRILLDOWN_CONTROL = "button, input, textarea, select, a, [role='button'], [contenteditable='true'], .cal-unplanned-chip";

  function drilldownTrayControl(target) {
    return !!(target?.closest?.(DRILLDOWN_TRAY) && target.closest(DRILLDOWN_CONTROL));
  }

  function bindDrilldownDismissal(doc) {
    // Track the real gesture without preventing native scrolling or
    // interfering with the app's separate pointer drag handlers.
    let gesture = null;
    doc.addEventListener("pointerdown", (e) => {
      if (e.isPrimary === false || (e.button !== undefined && e.button !== 0)) return;
      gesture = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false,
        fromControl: drilldownTrayControl(e.target) };
    }, true);
    function trackMovement(e) {
      if (!gesture || gesture.id !== e.pointerId) return;
      if (Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) > PLAN_MOVE_TOLERANCE) gesture.moved = true;
    }
    doc.addEventListener("pointermove", trackMovement, true);
    doc.addEventListener("pointerup", trackMovement, true);
    doc.addEventListener("pointercancel", (e) => {
      if (gesture?.id === e.pointerId) gesture.moved = true;
    }, true);

    // Keep this click handler in the bubble phase: a chip handler may
    // already have replaced its DOM during the same action.
    doc.addEventListener("click", (e) => {
      const previous = gesture;
      gesture = null;
      if (suppressNextOutsideTapCollapse) {
        suppressNextOutsideTapCollapse = false;
        return;
      }
      if (e.detail !== 0 && previous && (previous.moved || previous.fromControl)) return;
      if (!doc.contains(e.target) || !e.target.closest) return;
      if (e.target.closest(".modal-backdrop, .tabs")) return;
      if (drilldownTrayControl(e.target)) return;
      collapseAllDrilldowns();
    });

    // Also supply an unambiguous close action for a crowded tray, or a
    // single parent with no other task available to switch to.
    doc.querySelectorAll(".drilldown-close-btn").forEach((button) => {
      button.addEventListener("click", (e) => {
        e.stopPropagation();
        collapseAllDrilldowns();
      });
    });
  }

  bindDrilldownDismissal(document);

  initCalendarHours(dailyHoursEl);
  initCalendarHours(weeklyHoursEl);
  initMonthlyCalendar();

  // --- tabs / paging ---
  // Page order: 0 設定, 1 タスク（時間計測・ログを含む）, 2 月, 3 週, 4 日。
  // Switching PAGES (tabs) is tap-only: goToPage() slides pagesTrack via a
  // CSS transform instead of relying on native horizontal scrolling. Swiping
  // left/right instead advances the content WITHIN whichever page is active
  // (next/prev month/week/day) — see the swipe-navigation block below.

  const SETTINGS_PAGE = 0;
  const TASKLIST_PAGE = 1;
  const MONTHLY_PAGE = 2;
  const WEEKLY_PAGE = 3;
  const DAILY_PAGE = 4;
  const LEGACY_LOG_PAGE = 5;
  // Keep persisted numeric IDs and legacy log migration intact. Both multi-day
  // tabs use the same physical page/DOM, but are separate logical views.
  const THREE_DAY_PAGE = 6;
  let restoreLegacyLogPage = false;
  const pagesTrack = document.getElementById("pagesTrack");
  const tabBtns = ["settings", "tasklist", "monthly", "weekly", "daily"].map(name => document.querySelector(".tab-" + name));
  tabBtns[THREE_DAY_PAGE] = document.querySelector(".tab-threeday");
  const threeDayUndoBadge = document.getElementById("threeDayUndoBadge");
  const threeDayRedoBadge = document.getElementById("threeDayRedoBadge");
  const monthlyUndoBadge = document.getElementById("monthlyUndoBadge");
  const weeklyUndoBadge = document.getElementById("weeklyUndoBadge");
  const dailyUndoBadge = document.getElementById("dailyUndoBadge");
  const monthlyRedoBadge = document.getElementById("monthlyRedoBadge");
  const weeklyRedoBadge = document.getElementById("weeklyRedoBadge");
  const dailyRedoBadge = document.getElementById("dailyRedoBadge");
  let activePage = 0;

  function isCalendarPage(i) {
    return i === WEEKLY_PAGE || i === DAILY_PAGE || i === THREE_DAY_PAGE;
  }

  function isUndoablePage(i) {
    return i === MONTHLY_PAGE || isCalendarPage(i);
  }

  // --- 月/週/日: 操作を1つ戻す/進める ---
  // 個々の操作ごとに専用の「逆操作」を書く代わりに、操作の直前の関連
  // データをまるごと複製してページごとのスタックに積んでおき、そのページ
  // のタブを(既にアクティブな状態で)もう一度タップしたら1件popして
  // そのまま上書き復元する方式。ブリーフィングメモ/メモ欄の自由入力は
  // 個々のメモ専用のundo履歴で扱い、この仕組みの対象外とする。
  //
  // スナップショットは対象を2系統に分けている(全部まとめて1つの巨大な
  // スナップショットにはしない): "schedule"(タイマー項目/下書き/予定/
  // いつか — これらは互いに絡み合って一緒に変化するので1セットにする)
  // と "dayTitles"(日付タイトルのみ、他とは無関係に変化する)。分けて
  // いないと、例えば月で日付タイトルを編集した後に週で何か操作して
  // それを戻すと、途中で挟まっていた月のタイトル編集まで(無関係なのに)
  // 巻き戻ってしまう。
  //
  // 「戻す」だけだと、変更が画面の見えている範囲の外(スクロールした
  // 先や、いつかの掘り下げた階層など)で起きていた場合、戻した瞬間に
  // 何が起きたのか確認しづらい — 「進む」で戻す前の状態へすぐ復帰できる
  // ようにしておけば、少なくとも比較しながら確認する手段が残る。戻す
  // 操作をした分だけ「進む」スタックに積み、逆に新しい操作(captureUndo
  // Snapshot)が入った時点でそのページの「進む」履歴は破棄する(戻した
  // 後に別の変更をしたら、その先の「進む」はもう意味を持たないため)。
  const UNDO_MAX_DEPTH = 20;
  const undoStacks = { [MONTHLY_PAGE]: [], [WEEKLY_PAGE]: [], [DAILY_PAGE]: [], [THREE_DAY_PAGE]: [] };
  const redoStacks = { [MONTHLY_PAGE]: [], [WEEKLY_PAGE]: [], [DAILY_PAGE]: [], [THREE_DAY_PAGE]: [] };

  function snapshotUndoData(scope) {
    if (scope.startsWith("dayMark:")) {
      return { scope, mark: dayMarks[scope.slice(8)] || "" };
    }
    if (scope === "dayTitles") {
      return { scope, dayTitles: JSON.parse(JSON.stringify(dayTitles)) };
    }
    return {
      scope: "schedule",
      items: JSON.parse(JSON.stringify(state.items)),
      completedTaskHistory: JSON.parse(JSON.stringify(state.completedTaskHistory)),
      carriedPlanKeys: [...(state.carriedPlanKeys || [])],
      thisWeekTasks: JSON.parse(JSON.stringify(thisWeekTasks)),
      drafts: JSON.parse(JSON.stringify(drafts)),
      plans: JSON.parse(JSON.stringify(plans)),
      someday: JSON.parse(JSON.stringify(someday)),
    };
  }

  // 月/週/日いずれかを表示中に、実際にデータを変更する直前で呼ぶ。今
  // アクティブなページが対象外(設定/タスク一覧/ログなど)なら何もしない
  // — その操作は「戻す」の対象にならない。scopeは"schedule"(既定)か
  // "dayTitles"。
  function captureUndoSnapshot(scope = "schedule") {
    if (!isUndoablePage(activePage)) return;
    const stack = undoStacks[activePage];
    stack.push(snapshotUndoData(scope));
    if (stack.length > UNDO_MAX_DEPTH) stack.shift();
    // 新しい操作が入った時点で、この先の「進む」は無意味になる
    redoStacks[activePage].length = 0;
    updateUndoBadges();
    // 実質的なユーザー編集操作のたびにここが呼ばれる(1秒おきのタイマー
    // 自動保存では呼ばれない)ため、「編集した数」の匿名カウンターとして
    // 使う。
    if (window.AppSync) window.AppSync.recordEdit();
  }

  function restoreUndoData(snap) {
    if (snap.scope.startsWith("dayMark:")) {
      const date = snap.scope.slice(8);
      if (snap.mark) dayMarks[date] = snap.mark;
      else delete dayMarks[date];
      saveDayMarks();
      return;
    }
    if (snap.scope === "dayTitles") {
      dayTitles = snap.dayTitles;
      saveDayTitles();
      return;
    }
    state.items = snap.items;
    state.completedTaskHistory = snap.completedTaskHistory;
    state.carriedPlanKeys = snap.carriedPlanKeys || [];
    thisWeekTasks = snap.thisWeekTasks;
    saveThisWeekTasks();
    drafts = snap.drafts;
    plans = snap.plans;
    someday = snap.someday;
    saveState();
    saveDrafts();
    savePlans();
    saveSomeday();
  }

  function performUndo(page) {
    const stack = undoStacks[page];
    if (!stack.length) {
      vibrate([10, 30, 10]);
      return;
    }
    const undone = stack.pop();
    // 戻す直前の(=今まさに手放す)状態を「進む」用に積んでおく
    const redoStack = redoStacks[page];
    redoStack.push(snapshotUndoData(undone.scope));
    if (redoStack.length > UNDO_MAX_DEPTH) redoStack.shift();
    restoreUndoData(undone);
    buildRows();
    render();
    renderCalendar();
    updateUndoBadges();
    vibrate(20);
  }

  function performRedo(page) {
    const stack = redoStacks[page];
    if (!stack.length) {
      vibrate([10, 30, 10]);
      return;
    }
    const redone = stack.pop();
    // 進む前の(=今まさに手放す)状態を「戻す」用に積み直しておく —
    // 進めた後にもう一度「戻す」でこの操作自体を打ち消せるように
    const undoStack = undoStacks[page];
    undoStack.push(snapshotUndoData(redone.scope));
    if (undoStack.length > UNDO_MAX_DEPTH) undoStack.shift();
    restoreUndoData(redone);
    buildRows();
    render();
    renderCalendar();
    updateUndoBadges();
    vibrate(20);
  }

  // アクティブなタブにだけ、そのページで戻せる/進められる操作がある間
  // だけバッジを出す(非アクティブなタブのタップは普通の画面遷移でしか
  // ないため)。
  function updateUndoBadges() {
    monthlyUndoBadge.hidden = !(activePage === MONTHLY_PAGE && undoStacks[MONTHLY_PAGE].length > 0);
    weeklyUndoBadge.hidden = !(activePage === WEEKLY_PAGE && undoStacks[WEEKLY_PAGE].length > 0);
    dailyUndoBadge.hidden = !(activePage === DAILY_PAGE && undoStacks[DAILY_PAGE].length > 0);
    threeDayUndoBadge.hidden = !(activePage === THREE_DAY_PAGE && undoStacks[THREE_DAY_PAGE].length > 0);
    monthlyRedoBadge.hidden = !(activePage === MONTHLY_PAGE && redoStacks[MONTHLY_PAGE].length > 0);
    weeklyRedoBadge.hidden = !(activePage === WEEKLY_PAGE && redoStacks[WEEKLY_PAGE].length > 0);
    dailyRedoBadge.hidden = !(activePage === DAILY_PAGE && redoStacks[DAILY_PAGE].length > 0);
    threeDayRedoBadge.hidden = !(activePage === THREE_DAY_PAGE && redoStacks[THREE_DAY_PAGE].length > 0);
  }

  // Swaps the calendarWeekGrid-etc. pointers (see their declaration above)
  // and CAL_DAYS/weekAnchor to represent whichever of ウィークリー/デイリー
  // is being entered, saving the page being left behind's own position
  // first so switching back to it later resumes where it was. Called
  // whenever entering either page, even if that page was already active
  // (harmless resync), so callers like jumpDailyToDate can rely on it
  // unconditionally rather than tracking activePage transitions themselves.
  function enterCalendarPage(target) {
    if (activePage === WEEKLY_PAGE) weeklyWeekAnchor = weekAnchor;
    else if (activePage === DAILY_PAGE) dailyWeekAnchor = weekAnchor;
    else if (activePage === THREE_DAY_PAGE) threeDayAnchor = weekAnchor;

    if (target === WEEKLY_PAGE || target === THREE_DAY_PAGE) {
      const threeDay = target === THREE_DAY_PAGE;
      CAL_DAYS = threeDay ? 3 : 7;
      multiDayViewKey = threeDay ? "threeDay" : "weekly";
      document.getElementById("weeklyCalendarView").classList.toggle("three-day-mode", threeDay);
      weeklyWeekendVisibilityBtn.hidden = threeDay;
      weeklyPrevBtn.setAttribute("aria-label", threeDay ? "前の日" : "前の週");
      weeklyNextBtn.setAttribute("aria-label", threeDay ? "次の日" : "次の週");
      document.getElementById("weeklyTodayBtn").setAttribute("aria-label", threeDay ? "今日から3日間に戻る" : "今週に戻る");
      document.getElementById("weeklyMoreBtn").setAttribute("aria-label", threeDay ? "3日のその他の操作" : "週のその他の操作");
      weeklyPrintBtn.title = threeDay ? "この3日間をA4横向きで印刷" : "この週をA4横向きで印刷";
      updateCalendarTaskTraysUI();
      calendarWeekLabel = weeklyWeekLabelEl;
      calendarWeekHeader = weeklyWeekHeaderEl;
      calendarWeekBody = weeklyWeekBodyEl;
      calendarHours = weeklyHoursEl;
      calendarWeekGrid = weeklyWeekGridEl;
      calendarDetail = weeklyDetailEl;
      calendarUnscheduledRow = weeklyUnscheduledRowEl;
      calendarUnplannedBox = weeklyUnplannedBoxEl;
      calendarThisWeekBox = weeklyThisWeekBoxEl;
      weekAnchor = threeDay ? threeDayAnchor : weeklyWeekAnchor;
    } else {
      CAL_DAYS = 1;
      calendarWeekLabel = dailyWeekLabelEl;
      calendarWeekHeader = dailyWeekHeaderEl;
      calendarWeekBody = dailyWeekBodyEl;
      calendarHours = dailyHoursEl;
      calendarWeekGrid = dailyWeekGridEl;
      calendarDetail = dailyDetailEl;
      calendarUnscheduledRow = dailyUnscheduledRowEl;
      calendarUnplannedBox = dailyUnplannedBoxEl;
      calendarThisWeekBox = dailyThisWeekBoxEl;
      weekAnchor = dailyWeekAnchor;
    }
  }

  // The original timer header now lives inside the task page disclosure.
  function updateHeaderForTab() {
    appHeaderEl.hidden = false;
    draftBadge.hidden = isLive();
  }

  let threeDayEverShown = false;
  let weeklyEverShown = false; // so ウィークリー auto-scrolls to "now" on its first visit only, like デイリー already does at boot

  function setActiveTab(i, restoring = false) {
    closeCalendarMenus();
    if (isCalendarPage(activePage) && activePage !== i && selectedPlanId) {
      selectedPlanId = null;
      renderCalendar();
    }
    // タスクページの予定編集モーダルを開いたまま別タブへ切り替えた場合、
    // 閉じるボタンを押さずに離脱してもplanDetailTargetOverrideが残り続けて
    // 他ページのcalendarDetail描画まで巻き込まないよう、ここで確実に閉じる。
    if (i !== TASKLIST_PAGE && planDetailTargetOverride === tasklistPlanDetailContent) {
      closeTasklistPlanDetail();
    }
    if (isCalendarPage(i)) {
      const firstWeeklyVisit = i === WEEKLY_PAGE && !weeklyEverShown;
      const firstThreeDayVisit = i === THREE_DAY_PAGE && !threeDayEverShown;
      const switchingMultiDay = (i === WEEKLY_PAGE || i === THREE_DAY_PAGE) &&
        multiDayViewKey !== (i === THREE_DAY_PAGE ? "threeDay" : "weekly");
      if (switchingMultiDay) {
        pendingViewScrolls.delete(multiDayViewKey);
        selectedPlanId = null;
        selectedDayDetail = null;
      }
      enterCalendarPage(i);
      if (firstWeeklyVisit || firstThreeDayVisit || switchingMultiDay) {
        if (i === WEEKLY_PAGE) weeklyEverShown = true;
        if (i === THREE_DAY_PAGE) threeDayEverShown = true;
        calendarAutoScrollPending = true;
      }
      if (i !== activePage) {
        renderCalendar(); // pick up any plan/label changes made elsewhere
      }
    }
    activePage = i;
    tabBtns.forEach((b, idx) => {
      const active = idx === i;
      b.classList.toggle("active", active);
      b.setAttribute("aria-current", active ? "page" : "false");
    });
    // Off-screen pages remain laid out for the horizontal slide, but cannot
    // receive keyboard focus or be exposed as active controls to assistive tech.
    Array.from(pagesTrack.children).forEach((page, idx) => { page.inert = idx !== (i === THREE_DAY_PAGE ? WEEKLY_PAGE : i); });
    updateHeaderForTab();
    updateUndoBadges();
  }

  function goToPage(i, restoring = false) {
    if (tasklistReorderCtx) cancelTasklistReorder();
    if (!restoring) captureActiveView();
    // 初期表示だけは横スライドせず、保存されたページを即座に表示する。
    if (restoring) pagesTrack.style.transition = "none";
    pagesTrack.style.transform = `translateX(-${(i === THREE_DAY_PAGE ? WEEKLY_PAGE : i) * 100}%)`;
    setActiveTab(i, restoring);
    if (restoring) {
      void pagesTrack.offsetWidth;
      pagesTrack.style.transition = "";
    }
    try { localStorage.setItem(LAST_PAGE_KEY, String(i)); } catch {}
    if (!restoring) rememberViewNavigation();
  }

  function loadLastPage() {
    try {
      const raw = localStorage.getItem(LAST_PAGE_KEY);
      const i = raw === null ? NaN : Number(raw);
      if (i === LEGACY_LOG_PAGE) {
        restoreLegacyLogPage = true;
        return TASKLIST_PAGE;
      }
      return (i === THREE_DAY_PAGE || (Number.isInteger(i) && i >= SETTINGS_PAGE && i <= DAILY_PAGE)) ? i : DAILY_PAGE;
    } catch {
      return DAILY_PAGE;
    }
  }

  // ---- Device-only viewport memory ----
  // Never store actual task data here. Invalid or yesterday's data is
  // ignored, and localStorage restrictions must not break the app.
  function validViewDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split("-").map(Number);
    if (y < 1000 || y > 9999) return false;
    const date = parseDateStr(value);
    return date.getFullYear() === y && date.getMonth() + 1 === m && date.getDate() === d;
  }

  function validViewOffset(value, max) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max ? value : null;
  }

  function readViewMemory(today) {
    try {
      const raw = JSON.parse(localStorage.getItem(VIEW_MEMORY_KEY) || "null");
      if (!raw || raw.version !== 1 || raw.day !== today) return null;
      const daily = validViewDate(raw.daily) ? raw.daily : today;
      const weekly = validViewDate(raw.weekly) ? mondayOfWeek(raw.weekly) : mondayOfWeek(today);
      const threeDay = validViewDate(raw.threeDay) ? raw.threeDay : today;
      const month = validViewDate(raw.month) ? firstOfMonthStr(raw.month) : firstOfMonthStr(today);
      const logDate = validViewDate(raw.logDate) ? raw.logDate : today;
      const scroll = (key, anchor, max, field) => {
        const value = raw.scroll?.[key];
        const offset = validViewOffset(value?.[field], max);
        return value?.anchor === anchor && offset !== null ? { anchor, [field]: offset } : null;
      };
      const tasklist = validViewOffset(raw.scroll?.tasklist, 10_000_000);
      return { daily, weekly, threeDay, month, logDate, logOpen: raw.logOpen === true, scroll: {
        daily: scroll("daily", daily, 1440, "minute"),
        weekly: scroll("weekly", weekly, 1440, "minute"),
        threeDay: scroll("threeDay", threeDay, 1440, "minute"),
        tasklist,
        log: scroll("log", logDate, 10_000_000, "top"),
      }};
    } catch {
      return null;
    }
  }

  function restoreViewMemoryForBoot(lastPage) {
    // After rolloverIfNeeded(), state.day already identifies today. The
    // stored date, rather than a synced timestamp, controls fresh starts.
    const today = todayStr();
    const saved = readViewMemory(today);
    viewMemoryDay = today;
    dailyWeekAnchor = saved?.daily || today;
    weeklyWeekAnchor = saved?.weekly || mondayOfWeek(today);
    threeDayAnchor = saved?.threeDay || today;
    monthAnchor = saved?.month || firstOfMonthStr(today);
    weekAnchor = dailyWeekAnchor; // initial calendar pointers are daily
    const showLog = false;
    tasklistTimerDetails.open = showLog;
    viewingDate = showLog ? (saved?.logDate || today) : today;
    viewScroll = saved?.scroll || { daily: null, weekly: null, threeDay: null, tasklist: null, log: null };
    viewScroll.log = null; // The unified task page has a single scroll position.
    calendarAutoScrollPending = true;
    if (monthlyDisplayedMonth !== monthAnchor.slice(0, 7)) renderMonthlyGrid();
    viewMemoryReady = true;
  }

  function writeViewMemory() {
    if (!viewMemoryReady) return;
    if (viewSaveTimer !== null) clearTimeout(viewSaveTimer);
    viewSaveTimer = null;
    try {
      localStorage.setItem(VIEW_MEMORY_KEY, JSON.stringify({
        version: 1, day: viewMemoryDay,
        daily: dailyWeekAnchor, weekly: weeklyWeekAnchor, threeDay: threeDayAnchor, month: monthAnchor,
        logDate: viewingDate, logOpen: tasklistTimerDetails.open, scroll: viewScroll,
      }));
    } catch { /* optional convenience only */ }
  }

  function rememberViewNavigation() {
    if (!viewMemoryReady) return;
    viewMemoryDay = todayStr();
    writeViewMemory();
  }

  function rememberScroll(key, el, anchor) {
    if (!viewMemoryReady || pendingViewScrolls.has(key) || el.clientHeight <= 0) return;
    // Safari overscroll may briefly be negative. Store the real position
    // clamped to the existing content instead of that transient value.
    const top = Math.max(0, Math.min(el.scrollTop, Math.max(0, el.scrollHeight - el.clientHeight)));
    if (!Number.isFinite(top)) return;
    if (key === "daily" || key === "weekly" || key === "threeDay") {
      // Absolute time-of-day survives display-hour-range adjustments.
      const session = planViewportSession;
      const minute = session?.body === el && session.anchor === anchor
        ? session.originalMinute : pxToDayMin(top);
      viewScroll[key] = { anchor, minute: Math.min(1440, Math.max(0, minute)) };
    } else if (key === "log") {
      viewScroll.log = { anchor, top };
    } else {
      viewScroll.tasklist = top;
    }
  }

  function captureActiveView() {
    if (!viewMemoryReady) return;
    if (activePage === DAILY_PAGE) rememberScroll("daily", dailyWeekBodyEl, dailyWeekAnchor);
    else if (activePage === WEEKLY_PAGE) rememberScroll("weekly", weeklyWeekBodyEl, weeklyWeekAnchor);
    else if (activePage === THREE_DAY_PAGE) rememberScroll("threeDay", weeklyWeekBodyEl, threeDayAnchor);
    else if (activePage === TASKLIST_PAGE) rememberScroll("tasklist", tasklistScrollArea, null);
  }

  function scheduleViewScroll(key, el, top, anchor) {
    const ticket = {};
    pendingViewScrolls.set(key, ticket);
    requestAnimationFrame(() => {
      // New navigation may have replaced this request in the same frame.
      if (pendingViewScrolls.get(key) !== ticket) return;
      const currentAnchor = key === "daily" ? dailyWeekAnchor : key === "weekly" ? weeklyWeekAnchor :
        key === "threeDay" ? threeDayAnchor : key === "log" ? viewingDate : null;
      pendingViewScrolls.delete(key);
      if (currentAnchor !== anchor || el.clientHeight <= 0) return;
      if (el === weeklyWeekBodyEl && key !== multiDayViewKey) return;
      const limit = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = Math.max(0, Math.min(top, limit));
      rememberScroll(key, el, anchor);
      writeViewMemory();
    });
  }

  function setupViewMemoryEvents(lastPage) {
    const entries = [
      ["daily", DAILY_PAGE, dailyWeekBodyEl, () => dailyWeekAnchor],
      ["weekly", WEEKLY_PAGE, weeklyWeekBodyEl, () => weeklyWeekAnchor],
      ["threeDay", THREE_DAY_PAGE, weeklyWeekBodyEl, () => threeDayAnchor],
      ["tasklist", TASKLIST_PAGE, tasklistScrollArea, () => null],
    ];
    entries.forEach(([key, page, el, anchor]) => {
      el.addEventListener("scroll", () => {
        // Ignore layout/scroll activity of other (offscreen) tabs.
        if (activePage !== page || document.visibilityState === "hidden" || pendingViewScrolls.has(key)) return;
        rememberScroll(key, el, anchor());
        viewMemoryDay = todayStr();
        if (viewSaveTimer === null) viewSaveTimer = setTimeout(writeViewMemory, 120);
      }, { passive: true });
    });
    if (viewScroll.tasklist !== null) scheduleViewScroll("tasklist", tasklistScrollArea, viewScroll.tasklist, null);
    if (lastPage === TASKLIST_PAGE && restoreLegacyLogPage) requestAnimationFrame(scrollTasklistLogIntoView);
    function flushViewMemory() {
      captureActiveView();
      writeViewMemory();
    }
    window.addEventListener("pagehide", flushViewMemory);
    window.addEventListener("beforeunload", flushViewMemory);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushViewMemory();
    });
  }

  tabBtns.forEach((btn, i) =>
    btn.addEventListener("click", () => {
      // 月/週/日は、すでにそのページを表示中に同じタブをもう一度タップ
      // すると、そのページでの直前の操作を1つ取り消す(通常の画面遷移は
      // 行わない)。
      if (i === activePage && isUndoablePage(i)) {
        performUndo(i);
        return;
      }
      goToPage(i);
    })
  );

  // 「進む」バッジ自体は独立したボタン — タブ本体の「戻す」クリックへ
  // 伝播させない(伝播すると、進んだ直後にもう一度戻ってしまう)。
  [
    [MONTHLY_PAGE, monthlyRedoBadge],
    [WEEKLY_PAGE, weeklyRedoBadge],
    [THREE_DAY_PAGE, threeDayRedoBadge],
    [DAILY_PAGE, dailyRedoBadge],
  ].forEach(([page, badge]) => {
    badge.addEventListener("click", (e) => {
      e.stopPropagation();
      performRedo(page);
    });
  });

  // --- swipe navigation (回転什器のように左右にスライドすると隣の月/週/日) ---
  // One shared horizontal-swipe detector, delegated from pagesTrack, covers
  // all four pages: swipe left -> 次(未来)側, swipe right -> 前(過去)側,
  // dispatched to whichever page is currently active. This does NOT switch
  // pages (that stays tap-only, see goToPage above) — it only advances the
  // content of the page you're already on, mirroring its existing prev/next
  // button.
  //
  // Elements that already own a horizontal or precision gesture of their own
  // are excluded so this never competes with them: day columns (handled
  // inline by onDayColPointerDown instead, since their long-press-to-create
  // gesture needs the same pointer stream and axis decision), plan blocks
  // and their resize handles, the someday-tray drag chips and its own
  // natively horizontally-scrolling list, and text inputs (whose native
  // drag-to-select must not be hijacked).
  const SWIPE_NAV_EXCLUDE =
    ".calendar-day-col, .cal-unplanned-chip, .cal-plan-block, " +
    ".cal-plan-resize-handle, .cal-unscheduled-row, .calendar-unplanned, .cal-thisweek-drilldown, .mc-day-title, input, textarea";

  function swipeToAdjacentPeriod(delta) {
    // delta: +1 = 次(未来)側, -1 = 前(過去)側
    if (activePage === MONTHLY_PAGE) shiftMonthlyMonth(delta);
    else if (isCalendarPage(activePage)) shiftCalendarWeek(delta);
  }

  let pageSwipeCtx = null;

  pagesTrack.addEventListener("pointerdown", (e) => {
    if (pageSwipeCtx) return;
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target.closest(SWIPE_NAV_EXCLUDE)) return;

    const ctx = { startX: e.clientX, startY: e.clientY, axis: null, lastDx: 0 };
    function onMove(ev) {
      const dx = ev.clientX - ctx.startX;
      const dy = ev.clientY - ctx.startY;
      if (!ctx.axis && Math.hypot(dx, dy) > PLAN_MOVE_TOLERANCE) {
        ctx.axis = Math.abs(dx) > Math.abs(dy) * SWIPE_NAV_AXIS_RATIO ? "h" : "v";
      }
      if (ctx.axis === "h") ctx.lastDx = dx;
    }
    function onEnd() {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onEnd);
      document.removeEventListener("pointercancel", onEnd);
      pageSwipeCtx = null;
      if (ctx.axis === "h" && Math.abs(ctx.lastDx) > SWIPE_NAV_MIN_DX) {
        swipeToAdjacentPeriod(ctx.lastDx < 0 ? 1 : -1);
      }
    }
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onEnd);
    document.addEventListener("pointercancel", onEnd);
    pageSwipeCtx = ctx;
  });

  openBreakdownBtn.addEventListener("click", () => {
    renderBreakdown();
    breakdownModal.hidden = false;
  });
  breakdownModalClose.addEventListener("click", () => {
    breakdownModal.hidden = true;
  });
  breakdownModal.addEventListener("mousedown", (e) => {
    if (e.target === breakdownModal) breakdownModal.hidden = true;
  });

  openHistoryBtn.addEventListener("click", () => {
    renderHistory();
    historyModal.hidden = false;
  });
  historyModalClose.addEventListener("click", () => {
    historyModal.hidden = true;
  });
  historyModal.addEventListener("mousedown", (e) => {
    if (e.target === historyModal) historyModal.hidden = true;
  });

  // --- day picker / draft mode ---

  const dayPicker = document.getElementById("dayPicker");
  const draftBadge = document.getElementById("draftBadge");
  const liveOnlyControls = [sideworkCircle, choreCircle, deductPrevBtn, newTaskBtn, resetAllBtn];

  function applyModeUI() {
    const live = isLive();
    dayPicker.classList.toggle("is-draft", !live);
    liveOnlyControls.forEach((btn) => {
      btn.disabled = !live;
    });
    updateHeaderForTab();
  }

  dayPicker.addEventListener("change", () => {
    const val = dayPicker.value;
    if (!val) {
      dayPicker.value = viewingDate;
      return;
    }
    goToDate(val);
  });

  // --- current timer strip (all views, including historical log view) ---
  const activeTimerBar = document.getElementById("activeTimerBar");
  const activeTimerRows = new Map();

  function renderActiveTimerBar() {
    const running = allTrackedEntries().filter(({ item }) => item.running);
    const runningItems = new Set(running.map(({ item }) => item));
    for (const [item, row] of activeTimerRows) {
      if (!runningItems.has(item)) {
        row.node.remove();
        activeTimerRows.delete(item);
      }
    }
    for (const { item, fallback } of running) {
      let row = activeTimerRows.get(item);
      if (!row) {
        const node = document.createElement("div");
        node.className = "active-timer-row";
        const link = document.createElement("button");
        link.type = "button";
        link.className = "active-timer-link";
        const status = document.createElement("span");
        status.className = "active-timer-status";
        status.textContent = "計測中";
        const label = document.createElement("span");
        label.className = "active-timer-label";
        const time = document.createElement("span");
        time.className = "active-timer-time";
        link.append(status, label, time);
        link.addEventListener("click", () => {
          if (activePage !== TASKLIST_PAGE) goToPage(TASKLIST_PAGE);
          requestAnimationFrame(() => {
            const control = [...tasklistUnifiedList.querySelectorAll(".tasklist-stopwatch")].find(el =>
              (taskTimerFor(el.stopwatchBinding.task) || el.stopwatchBinding.task) === item);
            if (control) control.scrollIntoView({block: "center", inline: "nearest"});
            else scrollTasklistLogIntoView();
          });
        });
        const stop = document.createElement("button");
        stop.type = "button";
        stop.className = "active-timer-stop";
        stop.textContent = "停止";
        stop.addEventListener("click", () => {
          // Verify this exact object is still live; never stop a different
          // timer or write to a selected historical/draft date.
          if (!allTrackedEntries().some(entry => entry.item === item && item.running)) return;
          stopIfRunning(item);
          saveState();
          render();
        });
        node.append(link, stop);
        activeTimerBar.appendChild(node);
        row = { node, link, label, time, stop };
        activeTimerRows.set(item, row);
      }
      const name = labelOf(item, fallback);
      const formatted = formatTime(Math.max(0, currentElapsed(item)));
      if (row.label.textContent !== name) {
        row.label.textContent = name;
        row.link.setAttribute("aria-label", name + "のタスクを表示");
        row.stop.setAttribute("aria-label", name + "の計測を停止");
      }
      if (row.time.textContent !== formatted) row.time.textContent = formatted;
    }
    activeTimerBar.hidden = running.length === 0;
  }

  // --- main render loop ---

  function render(opts) {
    const tickOnly = !!(opts && opts.tickOnly);
    renderActiveTimerBar();
    tickTasklistStopwatches();
    let total = 0;
    [...state.items, ...state.taskTimers].forEach((item) => {
      total += currentElapsed(item);
    });

    if (isLive()) {
      state.items.forEach((item, index) => {
        const { node, timeDisplay, toggleBtn, input } = rowEls[index];
        timeDisplay.textContent = formatTime(currentElapsed(item));
        node.classList.toggle("running", item.running);
        toggleBtn.textContent = item.running ? "停止" : "開始";
        input.disabled = item.running;
        input.title = item.running ? "実行中は変更できません" : "";
      });
    }

    const sideElapsed = currentElapsed(state.sidework);
    total += sideElapsed;
    total += currentElapsed(state.interrupt);
    sideworkTime.textContent = formatTime(sideElapsed);
    sideworkWidget.classList.toggle("running", state.sidework.running);
    sideworkInput.disabled = state.sidework.running;
    sideworkInput.title = state.sidework.running ? "実行中は変更できません" : "";

    const choreElapsed = currentElapsed(state.chore);
    total += choreElapsed;
    choreTime.textContent = formatTime(choreElapsed);
    choreWidget.classList.toggle("running", state.chore.running);
    choreInput.disabled = state.chore.running;
    choreInput.title = state.chore.running ? "実行中は変更できません" : "";

    totalTimeEl.textContent = formatTime(total);
    const timerLabel = isLive() ? "今日の計測" : "今日の計測・日付変更中";
    const timerTotal = formatTime(total);
    const inlineTotal = document.getElementById("tasklistInlineTotal");
    if (inlineTotal && inlineTotal.textContent !== timerTotal) inlineTotal.textContent = timerTotal;
    if (tasklistTimerLabel.textContent !== timerLabel) tasklistTimerLabel.textContent = timerLabel;
    if (tasklistTimerTotal.textContent !== timerTotal) tasklistTimerTotal.textContent = timerTotal;
    renderBreakdown();
    if (tickOnly) {
      tickCalendarLive();
    } else {
      renderCalendar();
    }
  }

  // UI-only onboarding. The preference belongs to this browser, not a
  // signed-in profile, and must never be added to the sync key map.
  function initBeginnerGuide() {
    const GUIDE_KEY = "todoStopwatch:beginnerGuide:v1";
    const intro = document.getElementById("beginnerGuideIntro");
    const modal = document.getElementById("beginnerGuideModal");
    const title = document.getElementById("beginnerGuideTitle");
    const count = document.getElementById("beginnerGuideCount");
    const body = document.getElementById("beginnerGuideBody");
    const prev = document.getElementById("beginnerGuidePrev");
    const next = document.getElementById("beginnerGuideNext");
    const demo = document.getElementById("beginnerGuideDemoParent");
    const demoChildren = document.getElementById("beginnerGuideDemoChildren");
    const demoArrow = document.getElementById("beginnerGuideDemoArrow");
    const demoTimer = document.getElementById("beginnerGuideDemoTimer");
    const demoTime = document.getElementById("beginnerGuideDemoTime");
    const demoStatus = document.getElementById("beginnerGuideDemoStatus");
    const steps = Array.from(body.querySelectorAll("[data-guide-step]"));
    const wrap = document.querySelector(".wrap");
    let step = 0;
    let opener = null;
    let previousInert = false;
    // A self-contained practice timer. Never touch app data, sync, real
    // timer state or the measurement history; stop on every exit.
    let demoStartedAt = null;
    let demoInterval = null;
    const showDemoTime = elapsed => {
      const seconds = Math.floor(Math.max(0, elapsed) / 1000);
      demoTime.textContent = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(x => String(x).padStart(2, "0")).join(":");
    };
    const resetDemoTimer = () => {
      if (demoInterval !== null) clearInterval(demoInterval);
      demoInterval = null;
      demoStartedAt = null;
      showDemoTime(0);
      demoTimer.textContent = "開始";
      demoStatus.textContent = "開始を押してみましょう。";
    };
    demoTimer.addEventListener("click", () => {
      if (modal.hidden || gated() || steps[step].hidden) return;
      if (demoStartedAt !== null) {
        showDemoTime(performance.now() - demoStartedAt);
        clearInterval(demoInterval);
        demoInterval = null;
        demoStartedAt = null;
        demoTimer.textContent = "もう一度";
        demoStatus.textContent = "練習終了。実際の記録には保存されていません。";
      } else {
        demoStartedAt = performance.now();
        showDemoTime(0);
        demoTimer.textContent = "停止";
        demoStatus.textContent = "計測中… 停止を押すと止まります。";
        demoInterval = setInterval(() => {
          if (demoStartedAt !== null) showDemoTime(performance.now() - demoStartedAt);
        }, 100);
      }
    });
    const gated = () => document.body.classList.contains("account-gated");
    const setDemoExpanded = expanded => {
      demo.setAttribute("aria-expanded", String(expanded));
      demoChildren.hidden = !expanded;
      demoArrow.textContent = expanded ? "▴" : "▾";
    };
    const rememberOffer = () => {
      try { localStorage.setItem(GUIDE_KEY, "offered"); } catch {}
    };
    const dismissIntro = () => {
      intro.hidden = true;
      rememberOffer();
    };
    const showStep = i => {
      resetDemoTimer();
      step = i;
      steps.forEach((section, idx) => { section.hidden = idx !== i; });
      title.textContent = steps[i].dataset.guideStep;
      count.textContent = (i + 1) + " / " + steps.length;
      prev.disabled = i === 0;
      next.textContent = i === steps.length - 1 ? "使い始める" : "次へ";
      body.scrollTop = 0;
      title.focus({preventScroll: true});
    };
    const openGuide = event => {
      if (gated() || !modal.hidden) return;
      opener = event.currentTarget;
      previousInert = wrap.inert;
      dismissIntro();
      setDemoExpanded(false);
      modal.hidden = false;
      wrap.inert = true;
      showStep(0);
    };
    const closeGuide = () => {
      if (modal.hidden) return;
      resetDemoTimer();
      modal.hidden = true;
      wrap.inert = previousInert;
      if (!gated() && !previousInert) {
        const target = opener && opener.getClientRects().length
          ? opener : document.querySelector(".tab-btn.active");
        target?.focus({preventScroll: true});
      }
      opener = null;
    };
    document.getElementById("beginnerGuideStart").addEventListener("click", openGuide);
    document.getElementById("beginnerGuideSettingsBtn").addEventListener("click", openGuide);
    document.getElementById("beginnerGuideSkip").addEventListener("click", () => {
      dismissIntro();
      document.querySelector(".tab-btn.active")?.focus({preventScroll: true});
    });
    document.getElementById("beginnerGuideClose").addEventListener("click", closeGuide);
    prev.addEventListener("click", () => { if (step > 0) showStep(step - 1); });
    next.addEventListener("click", () => {
      if (step === steps.length - 1) closeGuide();
      else showStep(step + 1);
    });
    demo.addEventListener("click", () => setDemoExpanded(demoChildren.hidden));
    modal.addEventListener("keydown", event => {
      if (modal.hidden || gated()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeGuide();
      } else if (event.key === "Tab") {
        const buttons = Array.from(modal.querySelectorAll("button:not(:disabled)"))
          .filter(button => button.getClientRects().length);
        const current = buttons.indexOf(document.activeElement);
        if (buttons.length && (current < 0 ||
            (event.shiftKey && current === 0) ||
            (!event.shiftKey && current === buttons.length - 1))) {
          event.preventDefault();
          buttons[event.shiftKey ? buttons.length - 1 : 0].focus();
        }
      }
    });
    // Never obscure a subsequent account-safety gate.
    new MutationObserver(() => {
      if (gated()) {
        intro.hidden = true;
        closeGuide();
      }
    }).observe(document.body, {attributes: true, attributeFilter: ["class"]});
    try {
      // Do not interrupt existing users. Test before goToPage writes LAST_PAGE_KEY.
      if (!gated() && localStorage.getItem(LAST_PAGE_KEY) === null &&
          localStorage.getItem(GUIDE_KEY) === null) {
        rememberOffer();
        intro.hidden = false;
      }
    } catch {}
  }

  migratePriorityTasksToItems();
  migrateLegacyPriorityToToday();
  unlinkOrphanedPlanIds();
  rolloverIfNeeded();
  reconcileTaskTimers();
  // The old interruption/chore controls are retired. Keep existing recorded
  // time, but do not let a now-hidden special timer continue indefinitely.
  let retiredTimer = false;
  for (const item of [state.sidework, state.interrupt, state.chore, ...state.items.filter(it => !greenTaskItem(state.day, it))]) {
    if (item.running) { stopIfRunning(item); retiredTimer = true; }
  }
  const activeTasks = allTrackedEntries().map(entry => entry.item)
    .filter(item => item.running).sort((a,b) => b.startedAt - a.startedAt);
  activeTasks.slice(1).forEach(item => { stopIfRunning(item); retiredTimer = true; });
  if (retiredTimer) saveState();
  const initialPage = loadLastPage();
  restoreViewMemoryForBoot(initialPage);
  sortItemsByPlan(state.day);
  dayPicker.value = viewingDate;
  applyModeUI();
  buildRows();
  render();
  renderHistory();
  initBeginnerGuide();
  goToPage(initialPage, true); // 直近開いていたタブと当日中の閲覧位置を復元
  setupViewMemoryEvents(initialPage);
  writeViewMemory();
  if (typeof ResizeObserver === "function") {
    const layoutObserver = new ResizeObserver(() => {
      measureMonthlyRows();
      positionDayTitleSpanLayer(weeklyWeekHeaderEl);
      updateDailyCalScrollbar();
      updateWeeklyCalScrollbar();
      updateTasklistScrollbar();
      repositionSomedayConnectors();
      repositionThisWeekDrilldowns();
    });
    [document.getElementById("monthlyWeeksScroll"), dailyWeekBodyEl, weeklyWeekBodyEl, tasklistScrollArea, dailyTaskStack].forEach(el => layoutObserver.observe(el));
  }

  setInterval(() => {
    const rolled = rolloverIfNeeded();
    if (rolled) {
      dayPicker.value = viewingDate;
      applyModeUI();
      buildRows();
      renderHistory();
      render();
    } else {
      render({ tickOnly: true });
    }
    saveState();
  }, 1000);

  // Refresh immediately on returning to a backgrounded app, without waiting
  // for a background-throttled interval or reconstructing the schedule.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (rolloverIfNeeded()) {
        dayPicker.value = viewingDate;
        applyModeUI();
        buildRows();
        renderHistory();
        render();
      } else tickElapsedAppointments();
    }
  });
  window.addEventListener("beforeunload", saveState);
})();
