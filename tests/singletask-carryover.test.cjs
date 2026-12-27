const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../todo-stopwatch/script.js'),'utf8');
function section(a,b){const x=source.indexOf(a),y=source.indexOf(b,x+a.length);assert(x>=0&&y>x);return source.slice(x,y);}
function harness(state={items:[]},drafts={}){
  const counts={state:0,drafts:0};
  const ctx=vm.createContext({state,drafts,saveState(){counts.state++},saveDrafts(){counts.drafts++},todayStr:()=>state.day});
  vm.runInContext([
    section('  function freshItem(', '  function loadState('),
    section('  function taskTimerLink(', '  // The timer is kept'),
    section('  const PLANNER_INKS =', '  // An elapsed appointment'),
    section('  function planChildrenOf(', '  // 対象とその子孫'),
    section('  function migrateLegacyPriorityToToday(', '  function rolloverIfNeeded('),
    section('  const tasklistDateCategory =', '  function tasklistCategoryArray(')
  ].join('\n')+'\nthis.migrate=migrateLegacyPriorityToToday;this.carry=carryoverTasksForDay;this.canMove=canMoveTasklistCategory;',ctx);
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
