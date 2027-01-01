// Device-only navigation memory; tests use fake storage, DOM and frames.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const src=fs.readFileSync(path.join(__dirname,'..','todo-stopwatch','script.js'),'utf8');
const sync=fs.readFileSync(path.join(__dirname,'..','todo-stopwatch','sync.js'),'utf8');
const KEY='todoStopwatch:viewMemory:v1',TODAY='2026-12-24';
function section(a,b) {
  const i=src.indexOf(a),j=src.indexOf(b,i+a.length);assert(i>=0&&j>i);return src.slice(i,j);
}
function makeScrollEl(top=0,max=1000) {
  return {scrollTop:top,clientHeight:200,scrollHeight:max+200,events:{},
    addEventListener(type,fn){const previous=this.events[type];this.events[type]=previous?()=>{previous();fn();}:fn;}};
}
function fixture(overrides={}) {
  return { version:1,day:TODAY,daily:'2026-12-26',weekly:'2027-01-04',month:'2027-02-01',logDate:'2026-12-21',logOpen:true,
    scroll:{daily:{anchor:'2026-12-26',minute:600},weekly:{anchor:'2027-01-04',minute:900},tasklist:350,log:{anchor:'2026-12-21',top:240}}, ...overrides};
}
function harness({raw=JSON.stringify(fixture()),today=TODAY,throwStorage=false}={}) {
  const rows=new Map([[KEY,raw],['todoStopwatch:plans:v1','["private data"]']]),writes=[],frames=[],timers=new Map();
  const windowEvents={},docEvents={},calls=[];
  let counter=0;
  const sandbox={
    todayStr:()=>today,pad2:n=>String(n).padStart(2,'0'),VIEW_MEMORY_KEY:KEY,LAST_PAGE_KEY:'todoStopwatch:lastPage:v1',
    SETTINGS_PAGE:0,TASKLIST_PAGE:1,MONTHLY_PAGE:2,WEEKLY_PAGE:3,DAILY_PAGE:4,LEGACY_LOG_PAGE:5,THREE_DAY_PAGE:6,multiDayViewKey:"weekly",restoreLegacyLogPage:false,activePage:0,
    tasklistTimerDetails:{open:false},scrollTasklistLogIntoView:()=>calls.push("log-scroll"),
    viewMemoryReady:false,viewMemoryDay:null,viewScroll:{daily:null,weekly:null,threeDay:null,tasklist:null,log:null},viewSaveTimer:null,pendingViewScrolls:new Map(),
    dailyWeekAnchor:today,weeklyWeekAnchor:today,threeDayAnchor:today,weekAnchor:today,monthAnchor:today,viewingDate:today,monthlyDisplayedMonth:today.slice(0,7),
    calendarAutoScrollPending:false, planViewportSession:null, CAL_DAYS:1, calendarHourRange:{startMin:0,endMin:1440},CAL_HOUR_H:40,
    dailyWeekBodyEl:makeScrollEl(),weeklyWeekBodyEl:makeScrollEl(),tasklistScrollArea:makeScrollEl(0,1500),listWrap:makeScrollEl(0,400),
    document:{visibilityState:'visible',addEventListener:(key,fn)=>docEvents[key]=fn},
    window:{addEventListener:(key,fn)=>windowEvents[key]=fn},
    requestAnimationFrame:fn=>frames.push(fn),
    setTimeout:fn=>{timers.set(++counter,fn);return counter;},clearTimeout:id=>timers.delete(id),
    localStorage:{getItem(key){if(throwStorage)throw Error('disabled');return rows.get(key)??null;},
      setItem(key,value){if(throwStorage)throw Error('disabled');rows.set(key,value);writes.push(key);}},
    renderMonthlyGrid:()=>calls.push('month'),renderCalendar:()=>calls.push('calendar'),goToPage:i=>calls.push('page:'+i),
  };
  vm.runInNewContext([
    section('  function minToPx(', '  // any date string within the currently-displayed window'),
    section('  function parseDateStr(', '  function closedSegmentsForDate('),
    section('  function firstOfMonthStr(', '  // タスクページの「予定(子タスクあり)」'),
    section('  function loadLastPage()', '  tabBtns.forEach((btn, i) =>'),
  ].join('\n'),sandbox);
  const plain=x=>JSON.parse(JSON.stringify(x));
  return {sandbox,rows,writes,frames,timers,windowEvents,docEvents,calls,plain,
    flushFrames(){while(frames.length)frames.shift()();},stored:()=>JSON.parse(rows.get(KEY))};
}
test('same-day boot restores independent calendar dates without reopening the retired timer editor',()=>{
  const h=harness();h.sandbox.restoreViewMemoryForBoot(1);
  assert.equal(h.sandbox.dailyWeekAnchor,'2026-12-26');
  assert.equal(h.sandbox.weekAnchor,'2026-12-26');
  assert.equal(h.sandbox.weeklyWeekAnchor,'2027-01-04');
  assert.equal(h.sandbox.monthAnchor,'2027-02-01');
  assert.equal(h.sandbox.viewingDate,TODAY);
  assert.deepEqual(h.plain(h.sandbox.viewScroll),{...fixture().scroll,threeDay:null,log:null});
  assert.equal(h.sandbox.tasklistTimerDetails.open,false);
  assert.deepEqual(h.calls,['month']);
});
test('a fresh launch on a new date resets date, week, month, log and offsets to today',()=>{
  const h=harness({today:'2027-01-01'});
  h.sandbox.restoreViewMemoryForBoot(1);
  assert.equal(h.sandbox.dailyWeekAnchor,'2027-01-01');
  assert.equal(h.sandbox.weeklyWeekAnchor,'2026-12-28');
  assert.equal(h.sandbox.monthAnchor,'2027-01-01');
  assert.equal(h.sandbox.viewingDate,'2027-01-01');
  assert.deepEqual(h.plain(h.sandbox.viewScroll),{daily:null,weekly:null,threeDay:null,tasklist:null,log:null});
});
test('invalid dates/offsets and corrupted storage fall back safely without throwing',()=>{
  const h=harness({raw:JSON.stringify(fixture({daily:'2026-02-31',weekly:'oops',month:'2026-13-01',
    scroll:{daily:{anchor:'2026-12-24',minute:'600'},weekly:{anchor:'2026-12-21',minute:Infinity},tasklist:-3,log:{anchor:'wrong',top:10}}}))});
  h.sandbox.restoreViewMemoryForBoot(1);
  assert.equal(h.sandbox.dailyWeekAnchor,TODAY);
  assert.equal(h.sandbox.weeklyWeekAnchor,'2026-12-21');
  assert.equal(h.sandbox.monthAnchor,'2026-12-01');
  assert.deepEqual(h.plain(h.sandbox.viewScroll),{daily:null,weekly:null,threeDay:null,tasklist:null,log:null});
  assert.doesNotThrow(()=>harness({raw:'broken'}).sandbox.restoreViewMemoryForBoot(4));
  const blocked=harness({throwStorage:true});
  assert.equal(blocked.sandbox.loadLastPage(),4);
  assert.doesNotThrow(()=>{blocked.sandbox.restoreViewMemoryForBoot(4);blocked.sandbox.writeViewMemory();});
});
test('view data is kept in its own local key, not in task data or the sync table key map',()=>{
  const h=harness();h.sandbox.restoreViewMemoryForBoot(4);h.sandbox.writeViewMemory();
  assert.deepEqual(h.writes,[KEY]);
  assert.equal(h.rows.get('todoStopwatch:plans:v1'),'["private data"]');
  assert.ok(!sync.includes(KEY));
  assert.equal(h.stored().logDate,TODAY);
  assert.equal(h.stored().scroll.log,null);
});
test('restoring a time uses the correct calendar body and clamps to the real scroll range',()=>{
  const h=harness();const s=h.sandbox;s.restoreViewMemoryForBoot(4);
  s.calendarHourRange.startMin=420;
  // 15:00 relative to a 7:00 start is 320 px, even though the other tab is active.
  s.scheduleViewScroll('weekly',s.weeklyWeekBodyEl,s.dayMinToPx(900),s.weeklyWeekAnchor);
  s.scheduleViewScroll('daily',s.dailyWeekBodyEl,s.dayMinToPx(600),s.dailyWeekAnchor);
  s.activePage=3;h.flushFrames();
  assert.equal(s.weeklyWeekBodyEl.scrollTop,320);
  assert.equal(s.dailyWeekBodyEl.scrollTop,120);
  assert.equal(h.stored().scroll.weekly.minute,900);
  s.dailyWeekBodyEl.scrollHeight=250;
  s.scheduleViewScroll('daily',s.dailyWeekBodyEl,900,s.dailyWeekAnchor);h.flushFrames();
  assert.equal(s.dailyWeekBodyEl.scrollTop,50);
});
test('new date/navigation supersedes delayed restoration of an older position',()=>{
  const h=harness();const s=h.sandbox;s.restoreViewMemoryForBoot(4);
  s.scheduleViewScroll('daily',s.dailyWeekBodyEl,100,s.dailyWeekAnchor);
  s.dailyWeekAnchor='2026-12-27';
  s.scheduleViewScroll('daily',s.dailyWeekBodyEl,300,s.dailyWeekAnchor);
  h.flushFrames();
  assert.equal(s.dailyWeekBodyEl.scrollTop,300);
  assert.equal(s.viewScroll.daily.anchor,'2026-12-27');
  s.scheduleViewScroll('daily',s.dailyWeekBodyEl,900,s.dailyWeekAnchor);
  s.dailyWeekAnchor='2026-12-28';h.flushFrames();
  assert.equal(s.dailyWeekBodyEl.scrollTop,300);
});
test('pagehide flushes the actual current scroll even if the throttled write or scroll event has not fired',()=>{
  const h=harness();const s=h.sandbox;s.restoreViewMemoryForBoot(4);s.activePage=4;
  s.setupViewMemoryEvents(4);s.dailyWeekBodyEl.scrollTop=440;
  h.windowEvents.pagehide();
  const stored=h.stored();
  assert.equal(stored.scroll.daily.minute,660);
  assert.equal(stored.daily,'2026-12-26');
});
test('temporary selected-plan scrolling does not replace the ordinary saved calendar position',()=>{
  const h=harness();const s=h.sandbox;s.restoreViewMemoryForBoot(4);s.activePage=4;
  s.setupViewMemoryEvents(4);s.dailyWeekBodyEl.scrollTop=440;
  s.planViewportSession={body:s.dailyWeekBodyEl,anchor:s.dailyWeekAnchor,originalMinute:600};
  h.windowEvents.pagehide();
  assert.equal(h.stored().scroll.daily.minute,600);
  s.planViewportSession=null;
  h.windowEvents.pagehide();
  assert.equal(h.stored().scroll.daily.minute,660);
});
test('pagehide before first restoration frame does not overwrite the previously stored position',()=>{
  const h=harness();const s=h.sandbox;s.restoreViewMemoryForBoot(4);s.activePage=4;
  s.setupViewMemoryEvents(4);s.scheduleViewScroll('daily',s.dailyWeekBodyEl,400,s.dailyWeekAnchor);
  h.windowEvents.pagehide();
  assert.equal(h.stored().scroll.daily.minute,600);
});
test('only active visible tab scroll is recorded; unified task and log scroll restores after layout',()=>{
  const h=harness();const s=h.sandbox;s.restoreViewMemoryForBoot(1);s.activePage=1;
  s.setupViewMemoryEvents(1);h.flushFrames();
  assert.equal(s.listWrap.scrollTop,0);
  assert.equal(s.tasklistScrollArea.scrollTop,350);
  s.dailyWeekBodyEl.scrollTop=100;s.dailyWeekBodyEl.events.scroll();
  assert.equal(s.viewScroll.daily.minute,600);
  s.tasklistScrollArea.scrollTop=260;s.tasklistScrollArea.events.scroll();
  assert.equal(s.viewScroll.tasklist,260);
  assert.equal(h.timers.size,1);
  s.document.visibilityState='hidden';s.tasklistScrollArea.scrollTop=280;s.tasklistScrollArea.events.scroll();
  assert.equal(s.viewScroll.tasklist,260);
  h.docEvents.visibilitychange();
  assert.equal(h.stored().scroll.tasklist,280);
  assert.equal(h.timers.size,0);
});
test('day/week navigation updates the correct persistent anchor before leaving for a different tab',()=>{
  const h=harness();const s=h.sandbox;s.restoreViewMemoryForBoot(4);
  s.shiftCalendarWeek(1);
  assert.equal(s.dailyWeekAnchor,'2026-12-27');
  assert.equal(h.stored().daily,'2026-12-27');
  assert.equal(h.stored().scroll.daily,null);
  s.CAL_DAYS=7;s.weekAnchor=s.weeklyWeekAnchor;s.shiftCalendarWeek(1);
  assert.equal(s.weeklyWeekAnchor,'2027-01-11');
  assert.equal(h.stored().weekly,'2027-01-11');
  assert.equal(h.stored().daily,'2026-12-27');
});
test('jumping to a date updates an already-open daily screen and persists it',()=>{
  const h=harness();const s=h.sandbox;s.restoreViewMemoryForBoot(4);s.activePage=4;
  s.jumpDailyToDate('2026-12-28');
  assert.equal(s.weekAnchor,'2026-12-28');
  assert.equal(h.stored().daily,'2026-12-28');
  assert.equal(s.viewScroll.daily,null);
  assert.ok(h.calls.includes('calendar'));
});

test('legacy log page migrates to task page history without opening the retired timer editor',()=>{
  const h=harness();
  h.rows.set('todoStopwatch:lastPage:v1','5');
  assert.equal(h.sandbox.loadLastPage(),1);
  assert.equal(h.sandbox.restoreLegacyLogPage,true);
  h.sandbox.restoreViewMemoryForBoot(1);
  assert.equal(h.sandbox.tasklistTimerDetails.open,false);
  assert.equal(h.sandbox.viewingDate,TODAY);
  h.sandbox.setupViewMemoryEvents(1);h.flushFrames();
  assert(h.calls.includes('log-scroll'));
});
test('reopening the unified task page does not reset its selected timer date on tab navigation',()=>{
  const calls=[];
  const sandbox={SETTINGS_PAGE:0,TASKLIST_PAGE:1,MONTHLY_PAGE:2,WEEKLY_PAGE:3,DAILY_PAGE:4,THREE_DAY_PAGE:6,
    activePage:0,tasklistReorderCtx:null,selectedPlanId:null,planDetailTargetOverride:null,tasklistPlanDetailContent:{},
    state:{day:TODAY},isCalendarPage:i=>i===3||i===4,goToDate:date=>calls.push(date),
    tabBtns:Array.from({length:5},()=>({classList:{toggle(){}},setAttribute(k,v){this[k]=v}})),updateHeaderForTab(){},updateUndoBadges(){},
    pagesTrack:{style:{},children:Array.from({length:5},()=>({inert:false}))},LAST_PAGE_KEY:'last',localStorage:{setItem(){}},captureActiveView(){},
    rememberViewNavigation(){},closeCalendarMenus(){}};
  vm.runInNewContext(section('  let weeklyEverShown = false;', '  function loadLastPage()'),sandbox);
  sandbox.goToPage(1,true);
  assert.deepEqual(calls,[]);
  assert.deepEqual(sandbox.pagesTrack.children.map(p=>p.inert),[true,false,true,true,true]);
  assert.equal(sandbox.tabBtns[1]["aria-current"],"page");
  sandbox.goToPage(2);
  sandbox.goToPage(1);
  assert.deepEqual(calls,[]);
});

test('unified log groups history by date without inferring completion from same-name legacy records',()=>{
  const sandbox={};
  vm.runInNewContext(section('  function tasklistHistoryGroups(', '  function appendTasklistCompletedArchive('),sandbox);
  const result=JSON.parse(JSON.stringify(sandbox.tasklistHistoryGroups([
    {id:'a',date:'2026-12-23',label:'unique'},
    {id:'b',date:'2026-12-23',label:'same name'},
    {id:'c',date:'2026-12-24',label:'today'}
  ],[
    {date:'2026-12-23',totalMs:15,items:[{label:'unique',elapsedMs:10,completionId:'a'},{label:'same name',elapsedMs:5}]},
    {date:'2026-12-22',totalMs:40,items:[{label:'work only',elapsedMs:40}]}
  ],TODAY)));
  assert.deepEqual(result.map(g=>g.date),['2026-12-23','2026-12-22']);
  assert.deepEqual(result[0].completed.map(x=>x.elapsedMs),[10,null]);
  assert.deepEqual(result[0].work,[{label:'same name',elapsedMs:5}]);
  assert.equal(result[0].totalMs,15);
  assert.equal(result[1].completed.length,0);
  assert.equal(result[1].work.length,1);
});

test('three-day memory restores exact start date, moves one day and keeps weekly scroll separate',()=>{
  const h=harness({raw:JSON.stringify(fixture({threeDay:'2026-12-31',scroll:{...fixture().scroll,threeDay:{anchor:'2026-12-31',minute:480}}}))});
  const s=h.sandbox;
  h.rows.set('todoStopwatch:lastPage:v1','6');assert.equal(s.loadLastPage(),6);
  s.restoreViewMemoryForBoot(6);
  assert.equal(s.threeDayAnchor,'2026-12-31');
  assert.equal(s.viewScroll.threeDay.minute,480);
  s.CAL_DAYS=3;s.activePage=6;s.multiDayViewKey='threeDay';s.weekAnchor=s.threeDayAnchor;
  s.shiftCalendarWeek(1);
  assert.equal(s.threeDayAnchor,'2027-01-01');
  assert.equal(h.stored().weekly,'2027-01-04');
  assert.equal(h.stored().daily,'2026-12-26');
  s.setupViewMemoryEvents(6);
  s.weeklyWeekBodyEl.scrollTop=320;s.weeklyWeekBodyEl.events.scroll();
  assert.equal(s.viewScroll.threeDay.minute,480);
  assert.equal(s.viewScroll.weekly.minute,900);
  s.scheduleViewScroll('threeDay',s.weeklyWeekBodyEl,10,s.threeDayAnchor);
  s.multiDayViewKey='weekly';s.activePage=3;
  h.flushFrames();
  assert.equal(s.weeklyWeekBodyEl.scrollTop,320);
});
