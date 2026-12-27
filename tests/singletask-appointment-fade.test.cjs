const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../todo-stopwatch/script.js'), 'utf8');
const code = source.slice(source.indexOf('  const PLANNER_INKS ='), source.indexOf('  function toggleDisplaySetting('));
const parseDate = source.slice(source.indexOf('  function parseDateStr('), source.indexOf('  // ウィークリーは月曜始まり'));
function element() {
  const classes = new Set();
  return {
    dataset: {},
    classList: {toggle(c, enabled) { if (enabled) classes.add(c); else classes.delete(c); },
      remove(c) { classes.delete(c); }, contains(c) { return classes.has(c); }}
  };
}
function load(nodes = []) {
  const sandbox = vm.createContext({document: {querySelectorAll: () => nodes.filter(el=>el.dataset.plannerEndsAt)}});
  vm.runInContext(parseDate + code + '; this.end=appointmentEndTimestamp; this.set=setElapsedAppointmentElement; this.tick=tickElapsedAppointments;', sandbox);
  return sandbox;
}
test('timed appointments use local date and exact end, not buffer; green and missing times are excluded',()=>{
  const {end} = load();
  const day = '2026-12-27';
  const expected = new Date(2026,11,27,10,0).getTime();
  for (const plannerInk of ['pencil','red','blue','black']) {
    const plan = {plannerInk,startMin:540,endMin:600,afterBufferMin:45};
    const saved = JSON.stringify(plan);
    assert.equal(end(day,plan),expected);
    assert.equal(JSON.stringify(plan),saved);
  }
  assert.equal(end(day,{startMin:540,endMin:600}),expected);
  assert.equal(end(day,{plannerInk:'green',endMin:600}),null);
  assert.equal(end(day,{plannerKind:'task',endMin:600}),null);
  assert.equal(end(day,{somedayParentId:null,endMin:600}),null);
  assert.equal(end(day,undefined),null);
  assert.equal(end(day,{plannerInk:'blue'}),null);
  assert.equal(end(day,{plannerInk:'blue',endMin:-1}),null);
  assert.equal(end(day,{plannerInk:'blue',endMin:1440}),new Date(2026,11,28).getTime());
});
test('only view state fades on boundary and reverses when rescheduled; past/future days use their dates',()=>{
  const yesterday=element(), today=element(), tomorrow=element(), green=element();
  const {end,set,tick}=load([yesterday,today,tomorrow,green]);
  const plan={plannerInk:'pencil',endMin:600};
  const boundary=end('2026-12-27',plan);
  set(yesterday,end('2026-12-26',plan),boundary-1);
  set(today,boundary,boundary-1);
  set(tomorrow,end('2026-12-28',plan),boundary-1);
  set(green,end('2026-12-27',{plannerInk:'green',endMin:600}),boundary-1);
  assert.equal(yesterday.classList.contains('planner-elapsed'),true);
  assert.equal(today.classList.contains('planner-elapsed'),false);
  assert.equal(tomorrow.classList.contains('planner-elapsed'),false);
  assert.equal(green.classList.contains('planner-elapsed'),false);
  tick(boundary);
  assert.equal(today.classList.contains('planner-elapsed'),true);
  assert.equal(tomorrow.classList.contains('planner-elapsed'),false);
  assert.equal(green.classList.contains('planner-elapsed'),false);
  set(today,end('2026-12-27',{...plan,endMin:615}),boundary+1);
  assert.equal(today.classList.contains('planner-elapsed'),false);
  set(today,null,boundary+1);
  assert.equal('plannerEndsAt' in today.dataset,false);
});
