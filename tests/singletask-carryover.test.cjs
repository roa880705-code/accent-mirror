const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../todo-stopwatch/script.js'),'utf8');
function section(a,b){const x=source.indexOf(a),y=source.indexOf(b,x+a.length);assert(x>=0&&y>x);return source.slice(x,y);}
function harness(state={items:[]},drafts={},plans={},thisWeekTasks={},someday=[]){
  const counts={state:0,drafts:0};
  const ctx=vm.createContext({state,drafts,plans,thisWeekTasks,someday,saveState(){counts.state++},saveDrafts(){counts.drafts++},todayStr:()=>state.day});
  vm.runInContext([
    section('  function freshItem(', '  function loadState('),
    section('  function taskTimerLink(', '  // The timer is kept'),
    section('  const PLANNER_INKS =', '  // An elapsed appointment'),
    section('  function planChildrenOf(', '  // 対象とその子孫'),
    section('  function migrateLegacyPriorityToToday(', '  function rolloverIfNeeded('),
    section('  const tasklistDateCategory =', '  function tasklistCategoryArray(')
  ].join('\n')+'\nthis.migrate=migrateLegacyPriorityToToday;this.carry=carryoverTasksForDay;this.recover=recoverHistoricalPlan;this.status=historicalPlanRecoveryStatus;this.canMove=canMoveTasklistCategory;',ctx);
  return {ctx,counts};
}
const plain=(value)=>JSON.parse(JSON.stringify(value));
test('legacy priorities become today without touching memo, IDs, time or already-carried tasks',()=>{
  const state={items:[{label:'old',priority:true,taskTimerId:'t',memo:'memo',elapsedMs:1500},
    {label:'carried',priority:true,carryoverFrom:'2026-12-25'},
    {label:'done',completed:true,wasPriorityBeforeCompleted:true}]};
  const drafts={'2026-12-28':[{label:'future',priority:true}]};
  const {ctx,counts}=harness(state,drafts);
  ctx.migrate();
  assert.deepEqual(state.items,[{label:'old',priority:false,taskTimerId:'t',memo:'memo',elapsedMs:1500},
    {label:'carried',priority:true,carryoverFrom:'2026-12-25'},
    {label:'done',completed:true,wasPriorityBeforeCompleted:false}]);
  assert.equal(drafts['2026-12-28'][0].priority,false);
  assert.deepEqual(counts,{state:1,drafts:1});
  ctx.migrate();assert.deepEqual(counts,{state:1,drafts:1});
});
test('only incomplete green tasks carry over; timing is cleared; children/memos/IDs remain; originals are untouched',()=>{
  const {ctx}=harness();
  const items=[{label:'already carried',priority:true,carryoverFrom:'2026-12-24',elapsedMs:500,planId:null},
    {label:'today',priority:false,planId:null,elapsedMs:500,running:true,startedAt:1},
    {label:'green',planId:'green',taskTimerId:'root-timer'}, {label:'red',planId:'red'},
    {label:'blue',planId:'blue'}, {label:'pencil',planId:'pencil'},
    {label:'done',planId:'done',completed:true},{label:'done flat',completed:true}];
  const plans=[{id:'green',plannerInk:'green',memo:'root memo',children:[
    {id:'a',label:'child',memo:'child memo',parentId:null,taskTimerId:'child-timer'},
    {id:'b',label:'grandchild',parentId:'a'}, {id:'done',label:'finished child',done:true,parentId:null}]},
    ...['red','blue','pencil','done'].map(id=>({id,plannerInk:id==='done'?'green':id})),
    {id:'unlinked',label:'unlinked green',plannerInk:'green',taskTimerId:'unlinked-timer'}];
  const before=JSON.stringify({items,plans});
  const result=plain(ctx.carry('2026-12-27',items,plans));
  assert.deepEqual(result.map(i=>i.label),['already carried','today','green','unlinked green']);
  assert(result.every(i=>i.priority&&!i.planId&&!i.completed&&i.elapsedMs===0&&!i.running&&i.startedAt===null));
  assert.equal(result[0].carryoverFrom,'2026-12-24');
  assert.equal(result[1].carryoverFrom,'2026-12-27');
  assert.equal(result[2].memo,'root memo');
  assert.equal(result[2].taskTimerId,'root-timer');
  assert.deepEqual(result[2].children,plans[0].children.slice(0,2));
  assert.equal(result[3].taskTimerId,'unlinked-timer');
  assert.equal(JSON.stringify({items,plans}),before);
  const again=plain(ctx.carry('2026-12-28',result,[]));
  assert.deepEqual(again,result);
});
test('carryover accepts only own reorder; permits moving out to today or weekly',()=>{
  const {ctx}=harness();
  const task={label:'task'}, carry={kind:'priority',key:'2026-12-27'}, today={kind:'today',key:'2026-12-27'}, weekly={kind:'weekly',key:'2026-12-21'};
  assert.equal(ctx.canMove(task,today,carry),false);
  assert.equal(ctx.canMove(task,carry,carry),true);
  assert.equal(ctx.canMove(task,carry,{...carry,key:'2026-12-28'}),false);
  assert.equal(ctx.canMove(task,carry,today),true);
  assert.equal(ctx.canMove(task,carry,weekly),true);
  assert.equal(ctx.canMove(task,carry,{kind:'scheduled'}),false);
});

test('historical recovery is explicit, preserves the original, excludes completed branches and cannot repeat after removal',()=>{
  const state={day:'2026-12-31',items:[]};
  const plan={id:'past',label:'過去のタスク',plannerInk:'green',memo:'記録',
    children:[{id:'a',label:'子',parentId:null},{id:'b',label:'完了した子',done:true,parentId:null},
      {id:'c',label:'完了枝の孫',parentId:'b'}]};
  const {ctx}=harness(state);
  const before=JSON.stringify(plan);
  assert.equal(ctx.status('2026-12-25',plan),'ready');
  assert.equal(state.items.length,0);
  assert.equal(ctx.recover('2026-12-25',plan),true);
  assert.equal(JSON.stringify(plan),before);
  assert.deepEqual(plain(state.items[0]),{label:'過去のタスク',elapsedMs:0,running:false,startedAt:null,planId:null,
    showOnMonthly:false,priority:true,completed:false,carryoverFrom:'2026-12-25',memo:'記録',children:[plan.children[0]]});
  assert.equal(ctx.status('2026-12-25',plan),'handled');
  assert.equal(ctx.recover('2026-12-25',plan),false);
  state.items=[];
  assert.equal(ctx.recover('2026-12-25',plan),false);
  assert.equal(state.items.length,0);
  // Same name, different identity: not assumed to be the same task.
  assert.equal(ctx.status('2026-12-25',{...plan,id:'separate'}),'ready');
  assert.equal(ctx.status('2026-12-31',plan),'unavailable');
  assert.equal(ctx.status('2027-01-01',plan),'unavailable');
  assert.equal(ctx.status('2026-12-25',{...plan,plannerInk:'red'}),'unavailable');
  assert.equal(ctx.status('2026-12-25',{...plan,id:'completed'},{completed:true}),'unavailable');
});
test('known timer identity in other lists blocks legacy recovery; automatic rollover records the source once',()=>{
  const state={day:'2026-12-31',items:[]};
  const plan={id:'past',label:'過去のタスク',plannerInk:'green',taskTimerId:'timer1'};
  const {ctx}=harness(state,{}, {},{'2026-12-28':[{label:'移動済み',taskTimerId:'timer1'}]});
  assert.equal(ctx.status('2026-12-25',plan),'linked');
  assert.equal(ctx.recover('2026-12-25',plan),false);
  const another={id:'future-source',label:'翌日自動',plannerInk:'green'};
  const first=ctx.carry('2026-12-30',[],[another]);
  assert.equal(first.length,1);
  assert.equal(ctx.carry('2026-12-30',[],[another]).length,0);
  assert.equal(ctx.status('2026-12-30',another),'handled');
  assert.equal(ctx.recover('2026-12-30',another),false);
});

test('waiting and dormant successor metadata survive rollover without new active rows',()=>{
  const {ctx}=harness();
  const flow={id:'wf',waiting:true,next:[{id:'next',label:'次',waiting:false}]};
  const plan={id:'scheduled',label:'待ち',plannerKind:'task',flow,children:[{id:'child',label:'子',parentId:null,flow:{id:'child-flow',waiting:true,next:[]}}]};
  const result=plain(ctx.carry('2026-12-27',[{label:'待ち',planId:'scheduled'}],[plan]));
  assert.equal(result.length,1);
  assert.deepEqual(result[0].flow,flow);
  assert.deepEqual(result[0].children,plan.children);
  assert.equal(result[0].priority,true);
  assert.equal(plan.flow.next[0].label,'次');
});
