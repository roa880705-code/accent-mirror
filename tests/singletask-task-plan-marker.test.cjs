const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'..','todo-stopwatch','script.js'),'utf8');
const start=source.indexOf('  const PLANNER_INKS ='),end=source.indexOf('  // An elapsed appointment',start);
assert(start>=0&&end>start);
const ctx=vm.createContext({});
vm.runInContext(source.slice(start,end),ctx);
const title=(plan,name)=>ctx.calendarPlanTitleText(plan,name);

test('scheduled task marker describes origin, not manually chosen ink or children',()=>{
  const base={label:'子なし'};
  for(const p of [{...base,plannerKind:'task'},{...base,plannerKind:'task',plannerInk:'red'},{...base,somedayParentId:null},{...base,somedayParentId:'parent'}]){
    assert.equal(title(p),'◦子なし');
    assert.equal(title(p,'短縮名'),'◦短縮名');
    assert.equal(p.label,'子なし');
  }
  for(const p of [base,{...base,plannerInk:'green'},{...base,fromTimetable:true},{...base,children:[{label:'確認'}]}]){
    assert.equal(title(p),'子なし');
    assert.equal(title(p,'短縮名'),'短縮名');
  }
  assert.equal(ctx.plannerInkForPlan({...base,plannerKind:'task',plannerInk:'red'}),'red');
  assert.equal(ctx.plannerInkForPlan({...base,plannerInk:'green'}),'green');
});
