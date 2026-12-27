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

test('nested arrow lanes spread to the daily center and weekly inner area without shifting unrelated labels',()=>{
  const code=src.slice(src.indexOf('  function layoutSegments('),src.indexOf('  function decorateArrowPlan('));
  const sandbox=vm.createContext({});
  vm.runInContext(code+'; this.segments=layoutSegments; this.slots=layoutArrowLabelSlots;',sandbox);
  const outer={id:'outer',startMin:565,endMin:805};
  const inner={id:'inner',startMin:755,endMin:785};
  const alone={id:'alone',startMin:815,endMin:845};
  const entries=sandbox.segments([inner,alone,outer].map(ref=>({ref,startMs:ref.startMin,endMs:ref.endMin})),true);
  const day=sandbox.slots(entries,m=>m*2/3,m=>m*2/3,true);
  const week=sandbox.slots(entries,m=>m*2/3,m=>m*2/3,false);
  assert.deepEqual([day.get(outer).position,day.get(inner).position,day.get(alone).position],[0,50,0]);
  assert.deepEqual([week.get(outer).position,week.get(inner).position,week.get(alone).position],[0,38,0]);
  for(const slots of [day,week]){
    assert.equal(slots.get(outer).labelStart,0);
    assert.equal(slots.get(outer).labelEnd,100);
    assert.equal(slots.get(inner).labelStart,slots.get(inner).position);
    assert.equal(slots.get(alone).labelStart,0);
    assert.equal(slots.get(alone).labelEnd,100);
  }
});

test('same-start plans put the longest arrow to the left and route labels around active rails',()=>{
  const code=src.slice(src.indexOf('  function layoutSegments('),src.indexOf('  function decorateArrowPlan('));
  const sandbox=vm.createContext({});
  vm.runInContext(code+'; this.segments=layoutSegments; this.slots=layoutArrowLabelSlots;',sandbox);
  const outer={id:'outer',startMin:600,endMin:840};
  const child={id:'child',startMin:600,endMin:660};
  const third={id:'third',startMin:600,endMin:630};
  const input=[third,child,outer].map(ref=>({ref,startMs:ref.startMin,endMs:ref.endMin}));
  const entries=sandbox.segments(input,true);
  assert.deepEqual(Array.from(entries,x=>x.seg.ref.id),['outer','child','third']);
  const daily=sandbox.slots(entries,m=>m*2/3,m=>m*2/3,true);
  const weekly=sandbox.slots(entries,m=>m*2/3,m=>m*2/3,false);
  assert.deepEqual([daily.get(outer).position,daily.get(child).position,daily.get(third).position],[0,33,66]);
  assert.deepEqual([weekly.get(outer).position,weekly.get(child).position,weekly.get(third).position],[0,19,38]);
  assert.equal(daily.get(outer).labelStart,0);
  assert.equal(daily.get(outer).labelEnd,33);
  assert.equal(weekly.get(outer).labelStart,38);
  assert.equal(weekly.get(outer).labelEnd,100);
  assert.equal(sandbox.segments(input)[0].seg.ref.id,'third','rectangle ordering remains unchanged');
});

test('weekly smart arrow labels can use spare vertical space without displacing the following event',()=>{
  const code=src.slice(src.indexOf('  function layoutSegments('),src.indexOf('  function decorateArrowPlan('));
  const sandbox=vm.createContext({});
  vm.runInContext(code+'; this.segments=layoutSegments; this.slots=layoutArrowLabelSlots;',sandbox);
  const longName={id:'first',label:'朝のオンライン打ち合わせ',startMin:540,endMin:570};
  const close={id:'close',label:'次の予定確認作業',startMin:585,endMin:615};
  const isolated={id:'isolated',label:'会議資料の作成と確認',startMin:720,endMin:750};
  const plain={id:'plain',label:'予定',startMin:900,endMin:930};
  const entries=sandbox.segments([longName,close,isolated,plain].map(ref=>({ref,startMs:ref.startMin,endMs:ref.endMin})),true);
  const regular=sandbox.slots(entries,m=>m*2/3,m=>m*2/3,false,false);
  const dense=sandbox.slots(entries,m=>m*2/3,m=>m*2/3,false,true);
  const daily=sandbox.slots(entries,m=>m*2/3,m=>m*2/3,true,true);
  assert.equal(regular.get(isolated).height,26);
  assert.equal(daily.get(isolated).height,26);
  assert.equal(dense.get(isolated).height,36);
  assert.equal(dense.get(plain).height,26);
  assert(dense.get(longName).top+dense.get(longName).height<dense.get(close).top);
  assert.equal(dense.get(close).top,regular.get(close).top);
});

test('daily adjacent short nested plans share an inner rail while actual overlaps stay separate',()=>{
  const code=src.slice(src.indexOf('  function layoutSegments('),src.indexOf('  function decorateArrowPlan('));
  const sandbox=vm.createContext({});
  vm.runInContext(code+'; this.segments=layoutSegments; this.slots=layoutArrowLabelSlots;',sandbox);
  const plans=[
    {id:'outer',label:'会議',startMin:570,endMin:810},
    {id:'st',label:'ST',startMin:590,endMin:605},
    {id:'assembly',label:'集会',startMin:605,endMin:635},
    {id:'child',label:'予定',startMin:685,endMin:715},
    {id:'later',label:'独立予定',startMin:815,endMin:845}
  ];
  const before=JSON.stringify(plans), px=m=>m*2/3;
  const entries=sandbox.segments(plans.map(ref=>({ref,startMs:ref.startMin,endMs:ref.endMin})),true);
  const result=sandbox.slots(entries,px,px,true,true);
  const slots=plans.map(p=>result.get(p));
  assert(slots.every((s,i)=>s.offset===0&&s.top===px(plans[i].startMin)));
  assert.equal(slots[0].position,0);
  assert.equal(slots[1].position,50);
  assert.equal(slots[2].position,slots[1].position,'touching arrows share the same rail');
  assert.equal(slots[1].height,10);
  assert(slots[1].inline);
  assert.equal(slots[3].position,50,"later isolated nested rail remains centered");
  assert.equal(slots[4].position,0);
  for(let i=0;i<slots.length;i++)for(let j=i+1;j<slots.length;j++){
    const a=slots[i],b=slots[j];
    if(a.top+a.height>b.top+0.02&&b.top+b.height>a.top+0.02)
      assert(a.labelEnd<=b.labelStart||b.labelEnd<=a.labelStart,'labels must not overlap in both dimensions');
  }
  assert.equal(JSON.stringify(plans),before);
});

test('five-minute independent daily events share the arrow rail and spread only the labels',()=>{
  const code=src.slice(src.indexOf('  function layoutSegments('),src.indexOf('  function decorateArrowPlan('));
  const sandbox=vm.createContext({});
  vm.runInContext(code+'; this.segments=layoutSegments; this.slots=layoutArrowLabelSlots;',sandbox);
  const p=[{startMin:600,endMin:605},{startMin:605,endMin:610},{startMin:610,endMin:615}];
  const px=m=>m*2/3, entries=sandbox.segments(p.map(ref=>({ref,startMs:ref.startMin,endMs:ref.endMin})),true);
  const slots=sandbox.slots(entries,px,px,true);
  assert.equal(new Set(p.map(x=>slots.get(x).position)).size,1);
  assert.equal(new Set(p.map(x=>slots.get(x).labelStart)).size,3);
  assert(p.every(x=>slots.get(x).height>=10));
  assert(p.every(x=>slots.get(x).top===px(x.startMin)&&slots.get(x).offset===0));
});

test('three consecutive 30-minute daily plans stay on one rail, with compact labels and no overlap',()=>{
  const code=src.slice(src.indexOf('  function layoutSegments('),src.indexOf('  function decorateArrowPlan('));
  const sandbox=vm.createContext({});
  vm.runInContext(code+'; this.segments=layoutSegments; this.slots=layoutArrowLabelSlots;',sandbox);
  const p=[{startMin:660,endMin:690},{startMin:690,endMin:720},{startMin:720,endMin:750}];
  const px=m=>m*2/3,entries=sandbox.segments(p.map(ref=>({ref,startMs:ref.startMin,endMs:ref.endMin})),true);
  const slots=p.map(x=>sandbox.slots(entries,px,px,true).get(x));
  assert.deepEqual(slots.map(x=>x.position),[0,0,0]);
  assert.deepEqual(slots.map(x=>x.top),[440,460,480]);
  assert.deepEqual(slots.map(x=>x.labelStart),[0,0,0]);
  assert.deepEqual(slots.map(x=>x.labelEnd),[100,100,100]);
  assert.deepEqual(slots.slice(0,2).map(x=>x.height),[19,19]);
  assert(slots[0].inline&&slots[1].inline);
  assert(slots.slice(0,2).every((x,i)=>x.top+x.height<=slots[i+1].top));
});
test('adjacent plans with overlapping buffers still use separate rails',()=>{
  const code=src.slice(src.indexOf('  function layoutSegments('),src.indexOf('  function decorateArrowPlan('));
  const sandbox=vm.createContext({});
  vm.runInContext(code+'; this.segments=layoutSegments; this.slots=layoutArrowLabelSlots;',sandbox);
  const p=[{startMin:660,endMin:690,afterBufferMin:15},{startMin:690,endMin:720}];
  const px=m=>m*2/3,entries=sandbox.segments(p.map(ref=>({ref,startMs:ref.startMin,endMs:ref.endMin+(ref.afterBufferMin||0)})),true);
  const slots=sandbox.slots(entries,px,px,true);
  assert.equal(slots.get(p[0]).position,0);
  assert.equal(slots.get(p[1]).position,50);
  assert.equal(slots.get(p[0]).labelBufferLaneCount,2);
});
test('pointer time snaps to the actual timeline position, including a cropped time range and midnight',()=>{
  const code=src.slice(src.indexOf('  function planMinuteAtPointer('),src.indexOf('  // Weekly placement follows'));
  const calendarHourRange={startMin:420,endMin:1080};
  const sandbox=vm.createContext({
    calendarHourRange,PLAN_DEFAULT_MIN:30,pxToDayMin:px=>px*1.5+calendarHourRange.startMin,
  });
  vm.runInContext(code+';this.minute=planMinuteAtPointer;this.start=planStartAtPointer;',sandbox);
  const col={getBoundingClientRect:()=>({top:-100})};
  const y=min=>-100+(min-calendarHourRange.startMin)/1.5;
  assert.equal(sandbox.minute(col,y(677)),675);
  assert.equal(sandbox.start(col,y(680),90),680);
  assert.equal(sandbox.start(col,y(1075),90),990);
  assert.equal(sandbox.start(col,y(405),90),420);
  assert.equal(sandbox.start(col,y(700),1200),240);
  calendarHourRange.startMin=0;calendarHourRange.endMin=1440;
  assert.equal(sandbox.start(col,y(1435),60),1380);
});

test('buffer rails reserve the second arrow only where a buffered plan occupies the label interval',()=>{
  const code=src.slice(src.indexOf('  function layoutSegments('),src.indexOf('  function decorateArrowPlan('));
  const sandbox=vm.createContext({});
  vm.runInContext(code+'; this.segments=layoutSegments; this.slots=layoutArrowLabelSlots;',sandbox);
  const outer={label:'会議',startMin:570,endMin:810};
  const inner={label:'面談',startMin:575,endMin:605,beforeBufferMin:5,afterBufferMin:20};
  const isolated={label:'通常',startMin:840,endMin:870};
  const plans=[outer,inner,isolated],before=JSON.stringify(plans),px=m=>m*2/3;
  const entries=sandbox.segments(plans.map(ref=>({ref,startMs:ref.startMin-(ref.beforeBufferMin||0),endMs:ref.endMin+(ref.afterBufferMin||0)})),true);
  const week=sandbox.slots(entries,px,px,false,false),day=sandbox.slots(entries,px,px,true,false);
  assert.equal(week.get(outer).labelBufferLaneCount,2);
  assert.equal(week.get(inner).labelBufferLaneCount,2);
  assert.equal(day.get(outer).labelBufferLaneCount,0);
  assert.equal(day.get(inner).labelBufferLaneCount,2);
  assert.equal(week.get(isolated).labelBufferLaneCount,0);
  assert.equal(day.get(isolated).labelBufferLaneCount,0);
  assert.equal(JSON.stringify(plans),before);
});


test('task tray placement uses the exact displayed 15-minute slot and clears both overlays',()=>{
  const code=src.slice(src.indexOf('  function showTaskPlacementPreview('),src.indexOf('  // --- a small floating chip'));
  const calls=[];
  const sandbox=vm.createContext({
    calendarHourRange:{startMin:420,endMin:1200},PLAN_DEFAULT_MIN:30,
    pxToDayMin:px=>420+px*1.5,
    showDragPreview:(col,label,start,duration)=>calls.push(['preview',col.dataset.date,label,start,duration]),
    showPlanDrawReadout:(ctx,x,y)=>calls.push(['readout',ctx.dateStr,ctx.startMin,ctx.endMin,x,y]),
    clearDragPreview:()=>calls.push(['clear preview']),clearPlanDrawReadout:()=>calls.push(['clear readout'])
  });
  vm.runInContext(code+';this.preview=showTaskPlacementPreview;this.clear=clearTaskPlacementPreview;',sandbox);
  const ctx={},col={dataset:{date:'2026-12-28'},getBoundingClientRect:()=>({top:100})};
  for(const [y,start] of [[20,420],[200,570],[999,1170]]){
    sandbox.preview(ctx,col,'task',64,y);
    assert.equal(ctx.previewStartMin,start);
    assert.deepEqual(calls.splice(0),[['preview','2026-12-28','task',start,30],['readout','2026-12-28',start,start+30,64,y]]);
  }
  sandbox.clear();
  assert.deepEqual(calls,[['clear preview'],['clear readout']]);
});
