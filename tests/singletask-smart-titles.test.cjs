const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const src=fs.readFileSync(path.join(__dirname,'../todo-stopwatch/script.js'),'utf8');
const code=src.slice(src.indexOf('  function smartTitleParts('),src.indexOf('  function appendSmartPlanTitle('));
function models(plans) {
  const sandbox={plansForDate:day=>plans[day]||[]};
  vm.createContext(sandbox);
  vm.runInContext(code+'; this.parts=smartTitleParts; this.week=smartTitlesForWeek;',sandbox);
  return sandbox;
}
test('smart titles highlight distinguishing phrases without modifying plans',()=>{
  const p=[{label:'一般入試に関する会議'},{label:'一般入試に関する校内打ち合わせ'},{label:'一般入試に関する業者打ち合わせ'}];
  const {week,parts}=models({mon:[p[0],p[1]],tue:[p[2]]});
  assert.equal(parts(p[0].label).primary,'一般入試');
  const before=JSON.stringify(p);
  const m=week(['mon','tue']);
  assert.deepEqual(p.map(x=>m.get(x).primary),['会議','校内','業者']);
  assert.equal(m.get(p[1]).secondary,'打ち合わせ');
  assert.equal(m.get(p[1]).tertiary,'一般入試');
  assert.equal(m.get(p[1]).original,p[1].label);
  assert.equal(JSON.stringify(p),before);
});
test('smart titles use a limited grammar and preserve caution/status text verbatim',()=>{
  const {parts}=models({});
  assert.equal(parts('田中さんに来週の会議資料を送付する').primary,'資料送付');
  assert.equal(parts('田中さんに来週の会議資料を送付する').secondary,'田中さんに');
  assert.equal(parts('田中さんに来週の会議資料を送付する').tertiary,'来週の会議');
  for(const label of ['一般入試：中止','資料を提出しない','英語科会議','3BC','未知の予定名','仮：資料送付','キャンセルしない','Meeting postponed']){
    assert.equal(parts(label).primary,label);
    assert.equal(parts(label).secondary,'');
  }
});

test('smart titles preserve year or edition prefix as third-level context',()=>{
  const p=[{label:'令和9年度一般入試に関する校内打ち合わせ'},{label:'令和9年度一般入試に関する業者打ち合わせ'}];
  const m=models({mon:p}).week(['mon']);
  assert.equal(m.get(p[0]).primary,'校内');
  assert.equal(m.get(p[0]).secondary,'打ち合わせ');
  assert.equal(m.get(p[0]).tertiary,'一般入試 令和9年度');
  assert.equal(m.get(p[0]).original,p[0].label);
});

test('arrow labels have independent non-overlapping slots and preserve original arrow intervals',()=>{
  const code=src.slice(src.indexOf('  function layoutArrowLabelSlots('),src.indexOf('  function decorateArrowPlan('));
  const sandbox=vm.createContext({});
  vm.runInContext(code+'; this.layout=layoutArrowLabelSlots;',sandbox);
  const plans=[
    {id:'long',startMin:600,endMin:840},
    {id:'short',startMin:780,endMin:810},
    {id:'simultaneous',startMin:780,endMin:840}
  ];
  const entries=plans.map((ref,col)=>({seg:{ref},col,colCount:3}));
  const before=JSON.stringify(plans);
  const slots=sandbox.layout(entries,min=>min*2/3,min=>min*2/3);
  const [long,short,simultaneous]=plans.map(p=>slots.get(p));
  assert.equal(long.top,400);
  assert.equal(short.top,520);
  assert(short.height>=26);
  assert(long.top+long.height<short.top);
  assert(short.top+short.height<simultaneous.top);
  assert.equal(simultaneous.offset,simultaneous.top-520);
  assert.deepEqual([long.lane,short.lane,simultaneous.lane],[0,1,2]);
  assert.equal(JSON.stringify(plans),before);
});
