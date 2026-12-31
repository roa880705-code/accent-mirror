const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'..','todo-stopwatch','script.js'),'utf8');
const start=source.indexOf('  function layoutDayTitleSpans('),end=source.indexOf('  function createDayTitleElement(',start);
assert(start>=0&&end>start);
const ctx=vm.createContext({});
vm.runInContext(source.slice(start,end),ctx);
const layout=(entries,dates,cap=4)=>JSON.parse(JSON.stringify(ctx.layoutDayTitleSpans(entries,dates,cap)));
const d=n=>'2026-12-'+String(n).padStart(2,'0');
const entry=(id,from,to,label='休み')=>({id,start:d(from),end:d(to),label});
const dates=Array.from({length:7},(_,i)=>d(i+7));

test('one range spans visible dates, same-name separate titles stay distinct',()=>{
  const result=layout([entry('same1',7,7),entry('same2',8,8),entry('range',12,13)],dates);
  assert.deepEqual(result.segments.map(s=>[s.entry.id,s.from,s.to,s.lane]),[['same1',0,0,0],['same2',1,1,0],['range',5,6,0]]);
  assert.equal(layout([entry('a',7,7),entry('b',8,8)],dates),null);
  assert.equal(result.slots[5][0].entry.id,'range');
  assert.equal(result.slots[6][0].entry.id,'range');
});
test('overlapping inclusive ranges occupy separate lanes and reuse free lanes',()=>{
  const result=layout([entry('long',7,11),entry('mid',8,10),entry('edge',11,13),entry('late',12,13)],dates);
  assert.deepEqual(result.segments.map(s=>[s.entry.id,s.lane]),[['long',0],['mid',1],['edge',1],['late',0]]);
  for(const s of result.segments)for(const other of result.segments)if(s!==other&&s.entry.id!==other.entry.id&&s.lane===other.lane)assert(s.to<other.from||other.to<s.from);
});
test('range clips to the actual visible dates and marks both continuations',()=>{
  const result=layout([entry('travel',5,15)],dates.slice(0,5));
  assert.deepEqual(result.segments.map(s=>[s.from,s.to,s.continuesStart,s.continuesEnd]),[[0,4,true,true]]);
  const tail=layout([entry('travel',5,7)],dates);
  assert.deepEqual(tail.segments.map(s=>[s.from,s.to,s.continuesStart,s.continuesEnd]),[[0,0,true,false]]);
  assert.equal(layout([entry('away',12,13)],dates.slice(0,5)),null);
});
test('overflow counts each hidden entry against its actual dates',()=>{
  const result=layout([entry('a',7,13),entry('b',8,10),entry('c',9,9),entry('d',12,13)],dates,1);
  assert.deepEqual(result.segments.map(s=>s.entry.id),['a']);
  assert.deepEqual(result.hidden,[0,1,2,1,0,1,1]);
});
