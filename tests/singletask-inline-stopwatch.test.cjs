const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const source = fs.readFileSync(path.join(__dirname,'../todo-stopwatch/script.js'),'utf8');
const piece = (a,b) => {
  const start=source.indexOf(a),end=source.indexOf(b,start+a.length);
  assert(start>=0&&end>start);return source.slice(start,end);
};
function harness(){
  const state={day:'2026-12-27',items:[],taskTimers:[],segments:[],completedTaskHistory:[],sidework:{label:'割込'},interrupt:{label:'割込対応'},chore:{label:'予定外'}};
  let time=1000;
  const box={state,drafts:{},plans:{},thisWeekTasks:{},someday:[],history:[],MAX_HISTORY:60,
    Date:{now:()=>time},todayStr:()=>state.day,saveState(){},saveHistory(){},
    greenTaskItem:()=>true,plannerInkForPlan:()=>'green',itemsArrayForDate:d=>d===state.day?state.items:box.drafts[d]||[],
    fallbackLabelFor:()=> 'タスク'};
  vm.runInNewContext([
    piece('  function freshItem(', '  function loadState('),
    piece('  function labelOf(', '  function resetAllTracking('),
    piece('  function recordTasklistCompletion(', '  function completionArchived('),
    piece('  function stopIfRunning(', '  function subtractElapsed('),
  ].join('\n'),box);
  return {box,state,advance(ms){time+=ms;}};
}
test('inline stopwatch identity is independent of title and legacy time is adopted once',()=>{
  const {box,state,advance}=harness();
  const a=box.freshItem('同名'),b=box.freshItem('同名');
  a.elapsedMs=2500;state.items.push(a,b);
  const x=box.ensureTaskTimer(a),y=box.ensureTaskTimer(b);
  assert.notEqual(x.id,y.id);assert.equal(x.elapsedMs,2500);assert.equal(a.elapsedMs,0);
  assert.equal(box.ensureTaskTimer(a),x);assert.equal(x.elapsedMs,2500);
  x.running=true;x.startedAt=1000;advance(4000);box.stopIfRunning(x);
  assert.equal(x.elapsedMs,6500);
  assert.equal(box.allTrackedEntries().filter(({item})=>item.elapsedMs>0).length,1);
  // A pause/resume adds a second segment, not a second timer.
  x.running=true;x.startedAt=5000;advance(3000);box.stopIfRunning(x);
  assert.equal(x.elapsedMs,9500);assert.equal(state.segments.length,2);
});
test('inline stopwatch follows an explicit moved identity and completion log without duplication',()=>{
  const {box,state,advance}=harness();
  const day=box.freshItem('作業');state.items.push(day);
  const timer=box.ensureTaskTimer(day);
  timer.running=true;timer.startedAt=1000;advance(3000);
  const someday={id:'source',label:'作業',...box.taskTimerLink(day)};
  state.items=[];box.someday.push(someday);
  box.reconcileTaskTimers();assert.equal(timer.running,true);
  someday.label='改名';box.reconcileTaskTimers();assert.equal(timer.label,'改名');
  const week={label:'改名',...box.taskTimerLink(someday)};
  box.someday=[];box.thisWeekTasks['2026-12-21']=[week];
  box.reconcileTaskTimers();assert.equal(timer.running,true);
  const completed={...box.freshItem('改名'),...box.taskTimerLink(week),completed:true};
  box.thisWeekTasks={};state.items.push(completed);advance(2000);
  box.recordTasklistCompletion(completed);
  assert.equal(timer.running,false);assert.equal(timer.elapsedMs,5000);
  assert.equal(timer.tasklistCompletionId,completed.tasklistCompletionId);
  box.archiveDay(state.day);
  assert.equal(box.history[0].items.length,1);
  assert.equal(box.history[0].items[0].completionId,completed.tasklistCompletionId);
  assert.equal(box.history[0].totalMs,5000);
  box.forgetTasklistCompletion(completed);
  assert.equal(timer.completed,false);assert.equal(timer.tasklistCompletionId,null);
});
test('child completion and orphaned timer stop safely, preserving elapsed work',()=>{
  const {box,state,advance}=harness();
  const child={id:'c',label:'子',done:false};
  box.plans[state.day]=[{id:'p',label:'親',children:[child]}];
  const timer=box.ensureTaskTimer(child);
  timer.running=true;timer.startedAt=1000;advance(2000);
  child.done=true;box.recordTasklistCompletion(child,state.day,'親');
  assert.equal(timer.elapsedMs,2000);assert.equal(timer.running,false);
  assert.equal(state.completedTaskHistory[0].parentLabel,'親');
  box.forgetTasklistCompletion(child);child.done=false;
  timer.running=true;timer.startedAt=3000;advance(1000);
  box.plans={};box.reconcileTaskTimers();
  assert.equal(timer.running,false);assert.equal(timer.elapsedMs,3000);
  assert.equal(state.taskTimers.length,1);
});
test('midnight cutoff does not attribute an overnight gap or a second counting record',()=>{
  const {box,advance}=harness();
  const task=box.freshItem('夜');const timer=box.ensureTaskTimer(task);
  timer.running=true;timer.startedAt=1000;advance(86400000);
  box.stopIfRunning(timer,6000);box.archiveDay('2026-12-27');
  assert.equal(box.history[0].totalMs,5000);
  assert.equal(box.history[0].segments[0].endMs,6000);
});
