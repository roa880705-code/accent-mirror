const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../todo-stopwatch/script.js'),'utf8');
const code=source.slice(source.indexOf('  function validWorkHours('),source.indexOf('  function loadPeriodSettings('));
function load(raw) {
  const ctx=vm.createContext({dataStorage:{getItem:()=>raw},WORK_HOURS_KEY:'todoStopwatch:workHours:v1'});
  vm.runInContext(code+';this.valid=validWorkHours;this.read=loadWorkHours;this.free=workFreeMinutes;this.clip=clippedWorkHours;',ctx);
  return ctx;
}
const plain=x=>JSON.parse(JSON.stringify(x));
const range={enabled:true,startMin:510,endMin:1050};
test('working hours default to off and validate exact same-day five-minute endpoints',()=>{
  for(const raw of [null,'invalid','{}',JSON.stringify({enabled:true,startMin:1100,endMin:600}),JSON.stringify({enabled:true,startMin:501,endMin:600})]) {
    assert.deepEqual(plain(load(raw).read()),{enabled:false,startMin:540,endMin:1080});
  }
  const {read,valid}=load(JSON.stringify(range));
  assert.deepEqual(plain(read()),range);
  assert(valid({enabled:true,startMin:0,endMin:1440}));
  assert(!valid({enabled:true,startMin:1440,endMin:1440}));
  assert(!valid({enabled:true,startMin:-5,endMin:600}));
  assert(!valid({enabled:true,startMin:600,endMin:1445}));
  assert(!valid({enabled:'true',startMin:600,endMin:1100}));
});
test('work free time subtracts clipped union of plans, tasks and buffers only once',()=>{
  const {free}=load();
  const plans=[
    {id:'outside',startMin:420,endMin:480},
    {id:'early',startMin:480,endMin:540,afterBufferMin:15},
    {id:'overlap',startMin:550,endMin:600,beforeBufferMin:5,afterBufferMin:10},
    {id:'green',startMin:660,endMin:690,plannerKind:'task',completed:true},
    {id:'late',startMin:1005,endMin:1080,beforeBufferMin:10},
    {id:'nested',startMin:565,endMin:580},
    {id:'invalid',startMin:750,endMin:720},
    null
  ];
  const before=JSON.stringify(plans);
  assert.equal(free(range,plans),355);
  assert.equal(free(range,[...plans].reverse()),355);
  assert.equal(JSON.stringify(plans),before);
  assert.equal(free(range,[]),540);
  assert.equal(free(range,[{startMin:510,endMin:1050}]),0);
  assert.equal(free(range,[{startMin:450,endMin:1200},{startMin:800,endMin:900}]),0);
  assert.equal(free(range,[{startMin:480,endMin:505,afterBufferMin:15}]),530);
  assert.equal(free(range,[{startMin:1055,endMin:1080,beforeBufferMin:10}]),535);
  assert.equal(free(range,[{startMin:510,endMin:600},{startMin:600,endMin:660}]),390);
  assert.equal(free({...range,enabled:false},plans),null);
});
test('work band clips to the visible time axis without changing full-day free time',()=>{
  const {clip,free}=load();
  assert.deepEqual(plain(clip(range,{startMin:435,endMin:1380})),{start:510,end:1050,showStart:true,showEnd:true});
  assert.deepEqual(plain(clip(range,{startMin:615,endMin:960})),{start:615,end:960,showStart:false,showEnd:false});
  assert.deepEqual(plain(clip(range,{startMin:600,endMin:1440})),{start:600,end:1050,showStart:false,showEnd:true});
  assert.equal(clip(range,{startMin:0,endMin:500}),null);
  assert.equal(clip({...range,enabled:false},{startMin:0,endMin:1440}),null);
  assert.equal(free(range,[]),540);
});
