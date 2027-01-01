// Logic regression tests that require only Node.js (no browser or network).
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname,'..','todo-stopwatch','script.js'),'utf8');
function section(start,end){
  const first = source.indexOf(start);
  const last = source.indexOf(end,first+start.length);
  assert(first>=0 && last>first);
  return source.slice(first,last);
}
class El {
  constructor(tag) {
    this.tag=tag; this.children=[]; this.dataset={}; this.style={}; this.attrs={}; this.events={}; this.textContent='';
    this.classList={add:(c)=>this.className=(this.className||'')+' '+c};
  }
  appendChild(el) {this.children.push(el); return el;}
  setAttribute(k,v) {this.attrs[k]=v;}
  addEventListener(k,fn){this.events[k]=fn;}
}
function harness(mobile=true){
  const frames=[],drags=[];
  const sandbox={document:{createElement:t=>new El(t)},window:{matchMedia:()=>({matches:mobile})},
    requestAnimationFrame:fn=>frames.push(fn),drawSomedayTreeConnectorLines:()=>{},startTasklistChipDrag:(...args)=>drags.push(args)};
  const code=[
    section('  function bindTasklistReorderChip(', '  function createTasklistFamilyWrapper('),
    section('  function wrapTasklistStopwatch(', '  function tickTasklistStopwatches('),
    section('  function appendTasklistAddBtn(', '  function insertCompletedAtOriginalSlots('),
    section('  const TASKLIST_TREE_DEPTH_LABELS =', '  // 今週中タスク・予定はどちらも')
  ].join('\n');
  vm.runInNewContext(code,sandbox);
  return {sandbox,frames,drags};
}
const node=(id,children=[])=>({id,children});
const root=node('root',[node('a',[node('aa',[node('aaa',[node('too-deep')])])]),node('b',[node('ba')])]);
function chip(task, depth){let el=new El('button');el.textContent=task.id;el.dataset.depth=String(depth);return el;}
function buttons(el){return (el.tag==='button'?[el]:[]).concat(el.children.flatMap(buttons));}

test('narrow layout uses nested branches in depth-first order without blank columns',()=>{
  const {sandbox,frames}=harness();
  const result=sandbox.buildTasklistTreeGrid(root,t=>t.children,3,chip);
  assert(result.className.includes('compact'));
  const ul=result.children[0];
  assert.equal(ul.attrs.role,'list');
  assert.equal(ul.children.length,1);
  const rootLi=ul.children[0], childList=rootLi.children[1];
  assert.equal(childList.children.length,2);
  assert.equal(childList.children[0].children[1].children[0].children[1].children[0].children.length,1);
  assert.deepEqual(buttons(result).map(e=>e.textContent),['root','a','aa','aaa','b','ba']);
  assert.deepEqual(buttons(result).map(e=>e.dataset.depth),['0','1','2','3','1','2']);
  assert.equal(frames.length,0);
});
test('narrow root-only task has no empty descendant list',()=>{
  const {sandbox}=harness();
  const el=sandbox.buildTasklistTreeGrid(node('only'),t=>t.children,3,chip);
  assert.equal(el.children[0].children[0].children.length,1);
  assert.equal(buttons(el)[0].textContent,'only');
});
test('wide layout keeps four columns and connectors',()=>{
  const {sandbox,frames}=harness(false);
  const result=sandbox.buildTasklistTreeGrid(root,t=>t.children,3,chip);
  assert.equal(result.className,'tasklist-family-tree');
  assert.equal(result.children.length,4);
  assert.deepEqual(result.children.map(e=>e.children[0].textContent),['親','子','孫','ひ孫']);
  assert.deepEqual(result.children.map(e=>buttons(e).map(b=>b.textContent)),[['root'],['a','b'],['aa','ba'],['aaa']]);
  assert.equal(frames.length,1);
});
test('reorder binding retains pointer behavior and enables keyboard activation without a duplicate ordinary click',()=>{
  const {sandbox,drags}=harness();const el=new El('button');let taps=0;const tap=()=>taps++, reorder=()=>{};
  sandbox.bindTasklistReorderChip(el,'wrapper','list',tap,reorder);
  const event={pointerId:1}; el.events.pointerdown(event);
  assert.deepEqual(drags,[[event,'wrapper','list',tap,reorder]]);
  el.events.click({detail:1}); assert.equal(taps,0);
  el.events.click({detail:0}); assert.equal(taps,1);
});
test('add buttons retain handler and accessible label, and supply a visible-label element for mobile',()=>{
  const {sandbox}=harness();const list=new El('div');let added=0;
  sandbox.appendTasklistAddBtn(list,'いつかを追加',()=>added++);
  const btn=list.children[0];
  assert.equal(btn.attrs['aria-label'],'いつかを追加');
  assert.equal(btn.children[0].textContent,'いつかを追加');
  btn.events.click();assert.equal(added,1);
});

test('task reorder uses the pointer instead of the height of the moved family',()=>{
  const sandbox={TASKLIST_REORDER_EDGE_PX:68,TASKLIST_REORDER_MAX_PX_PER_MS:.85};
  vm.runInNewContext(section('  function tasklistReorderTarget(', '  function startTasklistChipDrag('),sandbox);
  const row=(top,height)=>({getBoundingClientRect:()=>({top,height})});
  const a=row(0,55),parent=row(60,350),b=row(415,50),c=row(470,58);
  const target=y=>sandbox.tasklistReorderTarget([a,parent,b,c],parent,y);
  assert.equal(target(80),null);
  assert.equal(target(20).node,a);
  assert.equal(target(20).after,false);
  assert.equal(target(442).node,b);
  assert.equal(target(442).after,true);
  assert.equal(target(510).node,c);
  assert.equal(sandbox.tasklistReorderScrollVelocity(300,100,600),0);
  assert(sandbox.tasklistReorderScrollVelocity(105,100,600)<0);
  assert(sandbox.tasklistReorderScrollVelocity(595,100,600)>0);
  assert.equal(sandbox.tasklistReorderScrollVelocity(999,100,600),.85);
});

test('each weekly task subtree reserves disjoint leaf-column intervals',()=>{
  const document={createElement:tag=>new El(tag)};
  const sandbox={document,PLAN_CHILD_MAX_DEPTH:3,
    planChildrenOf:(item,parentId)=>item.children.filter(c=>c.parentId===parentId),
    createCalendarThisWeekDescendantChip:(_week,_item,child,depth)=>{
      const el=chip(child,depth);
      el.style.setProperty=(key,value)=>{el.style[key]=value;};
      return el;
    }};
  vm.runInNewContext(section('  function buildThisWeekChildrenTree(', '  // ルート(アイテム自身'),sandbox);
  const children=[
    {id:'leaf',parentId:null},{id:'a',parentId:null},{id:'b',parentId:null},
    {id:'a1',parentId:'a'},{id:'a2',parentId:'a'},
    {id:'b1',parentId:'b'},{id:'b2',parentId:'b'},
    {id:'a21',parentId:'a2'},{id:'a22',parentId:'a2'},{id:'b21',parentId:'b2'}
  ];
  const before=JSON.stringify(children);
  const grid=sandbox.buildThisWeekChildrenTree({children},'2026-12-28');
  const actual=Object.fromEntries(grid.children.map(el=>[el.textContent,[el.style.gridRow,el.style.gridColumn,el.style['--thisweek-depth']]]));
  assert.deepEqual(actual,{
    leaf:['1','1 / 2','0'],a:['1','2 / 5','0'],b:['1','5 / 7','0'],
    a1:['2','2 / 3','1'],a2:['2','3 / 5','1'],b1:['2','5 / 6','1'],b2:['2','6 / 7','1'],
    a21:['3','3 / 4','2'],a22:['3','4 / 5','2'],b21:['3','6 / 7','2']
  });
  assert.deepEqual(grid.children.map(el=>el.textContent),['leaf','a','a1','a2','a21','a22','b','b1','b2','b21']);
  assert.equal(JSON.stringify(children),before);
});

test('vertical branch geometry uses an outside root lane and separate nested lanes',()=>{
  const sandbox={SOMEDAY_BRANCH_LINE_W:2};
  vm.runInNewContext(section('  function sideTaskBranchSegments(', '  // A zero-size,'),sandbox);
  const box=(id,left,top,bottom)=>({id,left,top,bottom});
  const root=box('root',10,10,44), other=box('other',10,51,85);
  const a=box('a',24,100,134), b=box('b',24,250,284);
  const aa=box('aa',33,141,175), ab=box('ab',33,182,216);
  const ba=box('ba',33,291,325), bb=box('bb',33,332,366);
  const rootLines=sandbox.sideTaskBranchSegments(root,[a,b],true);
  const aLines=sandbox.sideTaskBranchSegments(a,[aa,ab],false);
  const bLines=sandbox.sideTaskBranchSegments(b,[ba,bb],false);
  const spine=lines=>lines.find(l=>l.kind==='spine');
  const children=lines=>Array.from(lines.filter(l=>l.kind==='child'),l=>l.childId);
  assert.deepEqual(children(rootLines),['a','b']);
  assert.deepEqual(children(aLines),['aa','ab']);
  assert.deepEqual(children(bLines),['ba','bb']);
  assert(spine(rootLines).x+spine(rootLines).width<other.left);
  assert(spine(aLines).x>a.left && spine(aLines).x+spine(aLines).width<aa.left);
  assert(spine(aLines).y+spine(aLines).height<spine(bLines).y);
  assert.equal(spine(aLines).y,a.bottom);
  assert.equal(spine(bLines).y,b.bottom);
});

test('unlimited tree retains every level on narrow and wide layouts',()=>{
  for(const mobile of [true,false]){
    const {sandbox}=harness(mobile);
    const deep=Array.from({length:12},(_,i)=>node('level'+i));
    deep.slice(0,-1).forEach((n,i)=>n.children.push(deep[i+1]));
    const result=sandbox.buildTasklistTreeGrid(deep[0],t=>t.children,Infinity,chip);
    assert.deepEqual(buttons(result).map(e=>e.textContent),deep.map(t=>t.id));
    if(!mobile){
      assert.equal(result.children.length,12);
      assert.equal(result.children[11].children[0].textContent,'第11階層');
      assert.match(result.style.gridTemplateColumns,/repeat\(12,/);
    }
  }
});

test('parent completion checks all descendants, not just leaves or tasks with successors',()=>{
  const notices=[];
  const sandbox={openModal:opt=>notices.push(opt),workflowNextTasks:()=>[]};
  vm.runInNewContext(section('  function unfinishedPlanDescendantCount(', '  function workflowSignature('),sandbox);
  const children=[
    {id:'a',parentId:null,done:false},
    {id:'b',parentId:'a',done:true},
    {id:'c',parentId:'b',done:false},
    {id:'d',parentId:'c',done:false},
    {id:'other',parentId:null,done:false},
  ];
  const root={children};
  assert.equal(sandbox.unfinishedPlanDescendantCount(root),4);
  assert.equal(sandbox.unfinishedPlanDescendantCount(root,'a'),2);
  assert.equal(sandbox.unfinishedPlanDescendantCount(root,'b'),2);
  assert.equal(sandbox.workflowCanAdvance(root),false);
  assert.match(notices[0].title,/4件あるため、完了できません/);
  assert.equal(notices[0].notice,true);
  assert.equal(sandbox.hasFinishedPlanAncestor(root,children[3]),true);
  children.forEach(c=>c.done=true);
  assert.equal(sandbox.workflowCanAdvance(root),true);
});
