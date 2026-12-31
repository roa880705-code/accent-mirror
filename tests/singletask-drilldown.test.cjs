// Regression tests for one-parent drilldown dismissal, without live data.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const src=fs.readFileSync(path.join(__dirname,'..','todo-stopwatch','script.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'..','todo-stopwatch','index.html'),'utf8');
function section(a,b) {
  const i=src.indexOf(a), j=src.indexOf(b,i+a.length);
  assert(i>=0 && j>i); return src.slice(i,j);
}

function target(...selectors) {
  return { closest(query) {
    return query.split(',').some(s=>selectors.includes(s.trim())) ? this : null;
  }};
}
function dismissalHarness({someday=['only-parent',null,null],week=null,today=null}={}) {
  const events=new Map(), buttonEvents=new Map();
  const button={addEventListener:(type,fn)=>buttonEvents.set(type,fn)};
  const document={addEventListener:(type,fn)=>events.set(type,fn),querySelectorAll:()=>[button],contains:el=>!el.detached};
  const sandbox={document,PLAN_MOVE_TOLERANCE:8,activeSomedayIds:[...someday],activeThisWeekItem:week,
    suppressNextOutsideTapCollapse:false,
    renderSomedayList:()=>{},renderThisWeekTray:()=>{},activeTodayTask:today,collapseTodayDrilldown:()=>{sandbox.activeTodayTask=null;}};
  vm.runInNewContext([
    section('  function collapseSomedaySubtaskLayers()', '  // Activates taskId'),
    section('  function collapseAllDrilldowns()', '  // 子タスクを抱えたチップをタップした時の処理。'),
    section('  const DRILLDOWN_TRAY =','  initCalendarHours(dailyHoursEl);'),
  ].join('\n'),sandbox);
  function fire(type,el,props={}) {events.get(type)({type,target:el,clientX:10,clientY:10,pointerId:1,button:0,detail:1,...props});}
  function tap(el) {fire('pointerdown',el);fire('pointerup',el);fire('click',el);}
  return {sandbox,fire,tap,close:()=>buttonEvents.get('click')({stopPropagation(){}})};
}
const blankTray=()=>target('.calendar-unplanned');
const blankWeek=()=>target('.cal-thisweek-drilldown');
const chip=()=>target('.calendar-unplanned','button','.cal-unplanned-chip');

test('blank space in a tray closes the sole someday parent, including deeper descendants',()=>{
  const {sandbox,tap}=dismissalHarness({someday:['only-parent','child-parent',null]});
  tap(blankTray());
  assert.deepEqual(Array.from(sandbox.activeSomedayIds),[null,null,null]);
});
test('blank space in the weekly children panel closes the only parent',()=>{
  const {sandbox,tap}=dismissalHarness({someday:[null,null,null],week:{id:'only'}});
  tap(blankWeek());
  assert.equal(sandbox.activeThisWeekItem,null);
});
test('outside background closes either drilldown, and an explicit close button works with no blank space',()=>{
  let h=dismissalHarness({week:{id:'weekly'}});
  h.tap(target());
  assert.equal(h.sandbox.activeThisWeekItem,null);
  h=dismissalHarness({week:{id:'weekly'}});
  h.close();
  assert.equal(h.sandbox.activeThisWeekItem,null);
  assert.deepEqual(Array.from(h.sandbox.activeSomedayIds),[null,null,null]);
});
test('a chip, add/full-expand button, modal, tab or detached target retains its own handling',()=>{
  const h=dismissalHarness();
  for(const el of [chip(),target('.calendar-unplanned','button'),target('.modal-backdrop'),target('.tabs'),{...target(),detached:true}]) {
    h.tap(el);
    assert.equal(h.sandbox.activeSomedayIds[0],'only-parent');
  }
});
test('scrolls, swipes, canceled pointers and a click retargeted from a chip do not close the drilldown',()=>{
  const h=dismissalHarness(), background=blankTray();
  h.fire('pointerdown',background);
  h.fire('pointermove',background,{clientX:80});
  h.fire('pointerup',background,{clientX:80});
  h.fire('click',background);
  assert.equal(h.sandbox.activeSomedayIds[0],'only-parent');
  h.fire('pointerdown',background);h.fire('pointercancel',background);h.fire('click',background);
  assert.equal(h.sandbox.activeSomedayIds[0],'only-parent');
  h.fire('pointerdown',chip());h.fire('pointerup',background);h.fire('click',background);
  assert.equal(h.sandbox.activeSomedayIds[0],'only-parent');
  h.tap(background);
  assert.equal(h.sandbox.activeSomedayIds[0],null);
});
test('every calendar drilldown includes a labeled close button inside the initially hidden region',()=>{
  for(const prefix of ['monthly','weekly','calendar']) {
    assert.match(html,new RegExp('id="'+prefix+'SubtaskBox" hidden>[\\s\\S]*?<button[^>]*class="drilldown-close-btn"[^>]*>閉じる</button>\\s*</div>'));
  }
  for(const prefix of ['weekly','calendar']) {
    assert.match(html,new RegExp('id="'+prefix+'ThisWeekDrilldown" hidden>[\\s\\S]*?<button[^>]*class="drilldown-close-btn"[^>]*>閉じる</button>\\s*</div>'));
  }
});
function gridHarness() {
  const events=new Map(),timers=new Map(), calls=[];
  const dayCol={};
  let id=0;
  const sandbox={document:{addEventListener:(type,fn)=>events.set(type,fn),removeEventListener:type=>events.delete(type)},
    setTimeout:fn=>{timers.set(++id,fn);return id;},clearTimeout:i=>timers.delete(i),
    calendarMomentumCancel:null,calendarWeekBody:{scrollTop:200},PLAN_MOVE_TOLERANCE:8,
    PLAN_LONGPRESS_MS:500,SWIPE_NAV_AXIS_RATIO:1.5,SWIPE_NAV_MIN_DX:60,selectedPlanId:null,
    collapseAllDrilldowns:()=>calls.push('close'),shiftCalendarWeek:delta=>calls.push('navigate:'+delta),
    performance:{now:()=>100},startMomentumScroll:()=>{calls.push('scroll');return()=>{};},
    startPlanRangeDraw:()=>calls.push('longpress'),renderCalendar:()=>calls.push('render')};
  vm.runInNewContext(section('  let activeDayPress = null;', '  // --- New plans:'),sandbox);
  function down(){sandbox.onDayColPointerDown({target:dayCol,button:0,clientX:10,clientY:10},dayCol,'2026-12-24');}
  function event(type,coords={}){events.get(type)?.({type,clientX:10,clientY:10,...coords});}
  function hold(){for(const [i,fn] of timers){timers.delete(i);fn();}}
  return {down,event,hold,calls};
}
test('short blank-calendar-grid tap closes without depending on native click',()=>{
  const h=gridHarness();h.down();h.event('pointerup',{clientX:12});assert.deepEqual(h.calls,['close']);
});
test('calendar scrolling, swiping, canceled and long-press scheduling retain original action without closing',()=>{
  let h=gridHarness();h.down();h.event('pointermove',{clientY:70});h.event('pointerup',{clientY:70});
  assert.deepEqual(h.calls,['scroll']);
  h=gridHarness();h.down();h.event('pointermove',{clientX:90});h.event('pointerup',{clientX:90});
  assert.deepEqual(h.calls,['navigate:-1']);
  h=gridHarness();h.down();h.event('pointercancel');assert.deepEqual(h.calls,[]);
  h=gridHarness();h.down();h.hold();h.event('pointerup');assert.deepEqual(h.calls,['longpress']);
});
test('closing an expanded weekly task before its delayed connector draw does not throw',()=>{
  const week={id:'only',children:[{id:'child'}]},frames=[],box=()=>({hidden:false,classList:{toggle(){}},innerHTML:'',appendChild(){},querySelectorAll:()=>[],closest:()=>({})});
  let draws=0;
  const sandbox={activeThisWeekItem:week,thisWeekExpandAll:false,currentWeekStartKey:()=> '2026-12-21',
    itemsArrayForWeek:()=>[week],updateCalendarTrayCount:()=>{},weeklyThisWeekBoxEl:box(),dailyThisWeekBoxEl:box(),
    weeklyThisWeekList:box(),dailyThisWeekList:box(),weeklyThisWeekDrilldownEl:box(),dailyThisWeekDrilldownEl:box(),
    weeklyThisWeekDrilldownListEl:box(),dailyThisWeekDrilldownListEl:box(),
    createThisWeekChip:()=>box(),buildThisWeekChildrenTree:()=>box(),updateThisWeekExpandAllBtns:()=>{},
    thisWeekConnectorPairs:item=>{assert.ok(item);return [];},
    drawThisWeekConnectorLines:()=>draws++,requestAnimationFrame:fn=>frames.push(fn)};
  vm.runInNewContext(section('  function renderThisWeekTray()', '  // タスクページ専用:'),sandbox);
  sandbox.renderThisWeekTray();
  assert.equal(frames.length,1);
  sandbox.activeThisWeekItem=null;
  frames[0]();
  assert.equal(draws,0);
});

test('long press placement keeps an exact 30-minute duration, snaps in both directions, and clamps to visible boundaries',()=>{
  const calendarHourRange={startMin:435,endMin:1380};
  const previews=[],saved=[],listeners=new Map();
  const classes=new Set();
  const dayCol={getBoundingClientRect:()=>({top:100}),classList:{toggle:(c,on)=>on?classes.add(c):classes.delete(c),remove:c=>classes.delete(c)}};
  dayCol.parentElement={querySelectorAll:()=>[dayCol]};
  const bubble={hidden:true,style:{},getBoundingClientRect:()=>({width:136,height:48})};
  const fields={planDrawReadout:bubble,planDrawReadoutDate:{textContent:''},planDrawReadoutTime:{textContent:''}};
  const y=min=>100+(min-calendarHourRange.startMin)*40/60;
  const sandbox={
    calendarHourRange,CAL_DAYS:1,PLAN_DEFAULT_MIN:30,pxToDayMin:px=>px*60/40+calendarHourRange.startMin,
    vibrate:()=>{},formatMinHM:min=>String(min),formatDateLabel:date=>date,
    window:{innerWidth:390,innerHeight:844},
    showDragPreview:(col,label,start,duration)=>previews.push([start,duration]),
    clearDragPreview:()=>{},finalizePlanRangeDraw:(date,start,end)=>saved.push([date,start,end]),
    document:{getElementById:id=>fields[id],addEventListener:(kind,fn)=>listeners.set(kind,fn),removeEventListener:kind=>listeners.delete(kind)}
  };
  vm.runInNewContext(section('  let planDrawCtx = null;', '  function finalizePlanRangeDraw('),sandbox);
  const move=min=>listeners.get('pointermove')({clientX:20,clientY:y(min),preventDefault(){}});
  sandbox.startPlanRangeDraw(dayCol,'2026-12-25',20,y(600));
  assert.deepEqual(previews.at(-1),[600,30]);
  assert.equal(bubble.hidden,false);
  assert.equal(classes.has('plan-draw-target'),true);
  assert.equal(fields.planDrawReadoutDate.textContent,'2026-12-25');
  assert.equal(fields.planDrawReadoutTime.textContent,'600〜630');
  move(585);assert.deepEqual(previews.at(-1),[585,30]);
  move(615);assert.deepEqual(previews.at(-1),[615,30]);
  move(600);assert.deepEqual(previews.at(-1),[600,30]);
  move(410);assert.deepEqual(previews.at(-1),[435,30]);
  move(1380);assert.deepEqual(previews.at(-1),[1350,30]);
  listeners.get('pointerup')({type:'pointerup'});
  assert.deepEqual(saved,[['2026-12-25',1350,1380]]);
  assert.equal(bubble.hidden,true);
  assert.equal(classes.has('plan-draw-target'),false);
  sandbox.startPlanRangeDraw(dayCol,'2026-12-25',20,y(720));
  move(700);
  listeners.get('pointercancel')({type:'pointercancel'});
  assert.equal(saved.length,1);
  assert.equal(bubble.hidden,true);
  assert.equal(classes.has('plan-draw-target'),false);
  assert.equal(listeners.size,0);
});

test('weekly placement moves across day boundaries without changing duration; the floating date/time stays visible and is cleared',()=>{
  const dates=Array.from({length:7},(_,i)=>'2026-12-'+(21+i));
  const columns=dates.map((date,i)=>({dataset:{date},isConnected:true,getBoundingClientRect:()=>({top:100,left:20+i*40,right:60+i*40})}));
  for(const col of columns) {
    col.parentElement={querySelectorAll:()=>columns};
    const classes=new Set();
    col.classList={add:c=>classes.add(c),remove:c=>classes.delete(c),contains:c=>classes.has(c),toggle:(c,on)=>on?classes.add(c):classes.delete(c)};
  }
  const highlighted=()=>columns.filter(c=>c.classList.contains('plan-draw-target')).map(c=>c.dataset.date);
  const previews=[],saved=[],listeners=new Map(),vibrations=[];
  const bubble={hidden:true,style:{},getBoundingClientRect:()=>({width:136,height:48})};
  const fields={planDrawReadout:bubble,planDrawReadoutDate:{textContent:''},planDrawReadoutTime:{textContent:''}};
  const y=min=>100+min*40/60;
  const sandbox={
    calendarHourRange:{startMin:0,endMin:1440},CAL_DAYS:7,PLAN_DEFAULT_MIN:30,
    pxToDayMin:px=>px*60/40,vibrate:ms=>vibrations.push(ms),
    formatDateLabel:date=>date,formatMinHM:min=>String(min),
    showDragPreview:(col,label,start,duration)=>previews.push([col.dataset.date,start,duration]),
    clearDragPreview:()=>{},finalizePlanRangeDraw:(date,start,end)=>saved.push([date,start,end]),
    document:{getElementById:id=>fields[id],addEventListener:(kind,fn)=>listeners.set(kind,fn),removeEventListener:kind=>listeners.delete(kind)},
    window:{innerWidth:320,innerHeight:650}
  };
  vm.runInNewContext(section('  let planDrawCtx = null;', '  function finalizePlanRangeDraw('),sandbox);
  const move=(x,min)=>listeners.get('pointermove')({clientX:x,clientY:y(min),preventDefault(){}});
  sandbox.startPlanRangeDraw(columns[2],dates[2],120,y(480));
  assert.equal(bubble.hidden,false);
  assert.deepEqual(previews.at(-1),[dates[2],480,30]);
  assert.deepEqual(highlighted(),[dates[2]]);
  assert.equal(fields.planDrawReadoutDate.textContent,dates[2]);
  assert.equal(fields.planDrawReadoutTime.textContent,'480〜510');
  move(240,480);
  assert.deepEqual(previews.at(-1),[dates[5],480,30]);
  assert.deepEqual(highlighted(),[dates[5]]);
  assert.equal(vibrations.at(-1),16);
  move(0,465);
  assert.deepEqual(previews.at(-1),[dates[0],465,30]);
  assert.deepEqual(highlighted(),[dates[0]]);
  assert.equal(bubble.style.left,'8px');
  move(320,500);
  assert.deepEqual(previews.at(-1),[dates[6],500,30]);
  assert.deepEqual(highlighted(),[dates[6]]);
  assert.equal(bubble.style.left,'176px');
  assert.equal(fields.planDrawReadoutDate.textContent,dates[6]);
  assert.equal(fields.planDrawReadoutTime.textContent,'500〜530');
  assert.equal(parseFloat(bubble.style.top)+48,y(500)-48);
  listeners.get('pointerup')({type:'pointerup'});
  assert.deepEqual(saved,[[dates[6],500,530]]);
  assert.deepEqual(highlighted(),[]);
  assert.equal(bubble.hidden,true);
  assert.equal(listeners.size,0);
  sandbox.startPlanRangeDraw(columns[0],dates[0],40,y(0));
  assert.deepEqual(highlighted(),[dates[0]]);
  assert.equal(bubble.hidden,false);
  assert.equal(bubble.style.top,'148px'); // near the top, flip below the finger
  move(200,30);
  listeners.get('pointercancel')({type:'pointercancel'});
  assert.deepEqual(highlighted(),[]);
  assert.equal(bubble.hidden,true);
  assert.equal(saved.length,1);
  assert.equal(listeners.size,0);
});

test('outside tap and Close dismiss today as well as the other categories',()=>{
  const a=dismissalHarness({today:{item:{label:'parent'}}});
  a.tap(blankWeek());
  assert.equal(a.sandbox.activeTodayTask,null);
  const b=dismissalHarness({today:{item:{label:'parent'}}});
  b.close();
  assert.equal(b.sandbox.activeTodayTask,null);
  for(const prefix of ['weekly','calendar']) {
    assert.match(html,new RegExp('id="'+prefix+'TodayDrilldown" hidden>'));
  }
});
