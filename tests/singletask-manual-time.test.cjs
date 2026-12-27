const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../todo-stopwatch/script.js'),'utf8');
const code=source.slice(source.indexOf('  function parseManualPlanTime('),source.indexOf('  function plansForDate('));
function load(){
  const calls=[];
  const sandbox=vm.createContext({
    PLAN_MIN_DURATION:5, captureUndoSnapshot:()=>calls.push('undo'), savePlans:()=>calls.push('save'),
    itemsArrayForDate:()=>[{planId:'p'}], sortItemsByPlan:()=>calls.push('sort'),
    persistItemsForDate:()=>calls.push('persist'), refreshTimerIfShowing:()=>calls.push('refresh')
  });
  vm.runInContext(code+'; this.parse=parseManualPlanTime; this.valid=validPlanTimeRange; this.format=formatPlanDuration; this.apply=applyPlanTimeRange;',sandbox);
  return {...sandbox,calls};
}
test('manual time parses numeric keyboard entry and exact minutes including midnight',()=>{
  const {parse,valid,format}=load();
  for(const [s,m] of [['0905',545],['905',545],['9:05',545],['09:37',577],['00:00',0],['2400',1440],['24:00',1440]])assert.equal(parse(s),m,s);
  for(const s of ['', '9','09:5','24:01','25:00','2360','-100','9.30','12001'])assert.equal(parse(s),null,s);
  assert(valid(0,5));assert(valid(1435,1440));assert(!valid(1440,1440));assert(!valid(540,544));assert(!valid(null,600));assert(!valid(1435,1445));
  assert.equal(format(5),'5分');assert.equal(format(60),'1時間');assert.equal(format(65),'1時間5分');
});
test('manual time edits keep data, clamp buffers to midnight and leave start fixed for length edits',()=>{
  const {apply,calls}=load();
  const plan={id:'p',label:'タスク',plannerKind:'task',startMin:540,endMin:570,beforeBufferMin:20,afterBufferMin:10,fromTimetable:true,memo:'memo',children:[{id:'child'}]};
  assert.equal(apply('2026-12-27',plan,540,605),true);
  assert.deepEqual(calls,['undo','save']);assert.equal(plan.startMin,540);assert.equal(plan.endMin,605);assert.equal(plan.fromTimetable,undefined);
  assert.equal(apply('2026-12-27',plan,5,1440),true);
  assert.deepEqual(calls,['undo','save','undo','save','sort','persist','refresh']);
  assert.equal(plan.beforeBufferMin,5);assert.equal(plan.afterBufferMin,undefined);
  assert.equal(plan.memo,'memo');assert.equal(plan.children[0].id,'child');assert.equal(plan.plannerKind,'task');
  const before=JSON.stringify(plan);
  assert.equal(apply('2026-12-27',plan,1440,1440),false);
  assert.equal(apply('2026-12-27',plan,5,1440),true);
  assert.equal(JSON.stringify(plan),before);assert.equal(calls.length,7);
});
