// Run with Node.js, Playwright and Chromium: node --test tests/singletask-mobile.browser.cjs
// Uses a loopback-only server and synthetic tasks. All external traffic is blocked.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const app = path.join(__dirname, '..', 'todo-stopwatch');
let server, browser, origin;
const family = [
  { id: 'r', parentId: null, label: '学校行事の事前準備と連絡', colorIdx: 0 },
  { id: 'a', parentId: 'r', label: '準備物の確認' },
  { id: 'aa', parentId: 'a', label: 'リストに必要なものを記入' },
  { id: 'aaa', parentId: 'aa', label: 'AAAAAAAAAAAAAAAAAAAAAAAA' },
  { id: 'b', parentId: 'r', label: '関係者へ連絡' },
  { id: 'bb', parentId: 'b', label: '文面の下書き' },
  { id: 'solo', parentId: null, label: '単独タスクを確認する' },
];
const expected = family.slice(0, 6).map(t => t.label);

before(async () => {
  server = http.createServer((req, res) => {
    const files = {'/':'index.html','/privacy.html':'privacy.html','/support.html':'support.html','/support.js':'support.js','/style.css':'style.css','/script.js':'script.js','/sync.js':'sync.js','/tasklist-gesture-guard.js':'tasklist-gesture-guard.js'};
    const file = files[req.url];
    if (!file) return res.writeHead(404).end();
    res.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'application/javascript' : 'text/html; charset=UTF-8');
    res.end(fs.readFileSync(path.join(app,file)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args:['--no-sandbox'] });
});
after(async () => {
  if(browser) await browser.close();
  if(server) await new Promise(resolve => server.close(resolve));
});

async function open(width, height=844, touch=true, colorScheme='light', tasks=family, engine=browser) {
  const context = await engine.newContext({ viewport: { width, height }, hasTouch:touch, isMobile:touch, colorScheme, timezoneId:'Asia/Tokyo' });
  await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await context.addInitScript(data => {
    if (!localStorage.getItem('mobile-fixture-initialized')) {
      localStorage.setItem('mobile-fixture-initialized','1');
      localStorage.setItem('todoStopwatch:profile:v1:guest:todoStopwatch:someday:v1',JSON.stringify(data));
      localStorage.setItem('todoStopwatch:lastPage:v1','1');
    }
  },tasks);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.goto(origin);
  await page.locator('.tab-tasklist.active').waitFor();
  // A selected tab is not necessarily on screen until its transform settles.
  await page.waitForFunction(() => {
    const p = document.querySelector('.tasklist-page').closest('.page').getBoundingClientRect();
    const v = document.getElementById('pages').getBoundingClientRect();
    return Math.abs(p.left-v.left)<1 && Math.abs(p.width-v.width)<1;
  });
  return {page,context,errors};
}
const list = p => p.locator('#tasklistUnifiedList');
const chip = (p,label) => list(p).getByRole('button',{name:label,exact:true});
const modal = p => p.locator('#somedayChoiceModal');
async function cancel(p) { await p.locator('#somedayChoiceCancelBtn').click(); await modal(p).waitFor({state:'hidden'}); }

for (const width of [320, 390, 430]) {
  test('compact mobile layout at ' + width + 'px', async () => {
    const {page,context,errors} = await open(width);
    try {
      const tree = list(page).locator('.tasklist-family-tree-compact').filter({hasText:family[0].label});
      const labels = await tree.locator('.cal-unplanned-chip-label').allTextContents();
      assert.deepEqual(labels,expected);
      const rects = await tree.locator('button.cal-unplanned-chip').evaluateAll(els => els.map(e => {const r=e.getBoundingClientRect(); return {x:r.x,right:r.right,w:r.width,h:r.height,scroll:e.querySelector('span').scrollWidth,client:e.querySelector('span').clientWidth};}));
      assert(rects.every(r=>r.x>=0 && r.right<=width && r.h>=28 && r.w>=170 && r.scroll<=r.client+1),JSON.stringify(rects));
      // Short task names really use the new compact height, not merely
      // a lower CSS minimum. Timers still have their own non-overlapping targets.
      assert(rects[1].h<=30 && rects[4].h<=30,JSON.stringify(rects));
      const timerRects=await tree.locator('.tasklist-timed-chip').evaluateAll(els=>els.map(e=>{
        const label=e.querySelector('.cal-unplanned-chip-label').getBoundingClientRect();
        const timer=e.querySelector('.tasklist-stopwatch').getBoundingClientRect();
        const time=e.querySelector('.tasklist-stopwatch-time').getBoundingClientRect();
        const badge=e.querySelector('.cal-child-count-badge')?.getBoundingClientRect();
        return {labelRight:label.right,timerLeft:timer.left,timerHeight:timer.height,timeTop:time.top,badgeBottom:badge?.bottom??0};
      }));
      assert(timerRects.every(r=>r.labelRight<=r.timerLeft+1 && r.timerHeight>=28 && r.badgeBottom<=r.timeTop+1),JSON.stringify(timerRects));
      assert(rects[0].x<rects[1].x && rects[1].x<rects[2].x && rects[2].x<rects[3].x && rects[1].x===rects[4].x);
      const tabs=await page.locator('.tab-btn').evaluateAll(els=>els.map(e=>({h:e.getBoundingClientRect().height,w:e.getBoundingClientRect().width})));
      assert(tabs.every(t=>t.h>=44 && t.w>=36));
      assert.equal(await list(page).getByRole('button',{name:'いつかを追加'}).locator('.tasklist-add-label').isVisible(),true);
      assert.deepEqual(errors,[]);
      if(process.env.SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'mobile-'+width+'.png')});
    } finally { await context.close(); }
  });
}

// Every spine must stop at the last *direct* child, not the bottom of
// that child's subtree. Check a wrapped title and both color schemes.
async function verifyCompactTaskBranches(engine, width, scheme){
  const longTitle='最後の子タスクの名前が長い場合でも中央につなぐことを確認する'.repeat(4);
  const fixture=[
    {id:'root',parentId:null,label:'親タスク'},
    {id:'first',parentId:'root',label:'最初の子'},
    {id:'first-leaf',parentId:'first',label:'最初の孫'},
    {id:'last',parentId:'root',label:longTitle},
    {id:'last-a',parentId:'last',label:'最後の親の子1'},
    {id:'last-b',parentId:'last',label:'最後の親の子2'},
    {id:'last-leaf',parentId:'last-b',label:'末端'},
    {id:'independent',parentId:null,label:'独立タスク'}
  ];
  const {page,context,errors}=await open(width,844,true,scheme,fixture,engine);
  try {
    const tree=list(page).locator('.tasklist-family-tree-compact').filter({hasText:'親タスク'});
    const nodes=await tree.locator('li').evaluateAll(els=>els.map(li=>{
      const row=li.querySelector(':scope > .tasklist-compact-node');
      const chip=row.querySelector('button.cal-unplanned-chip');
      const box=chip.getBoundingClientRect(),r=row.getBoundingClientRect(),l=li.getBoundingClientRect();
      const style=(el,pseudo)=>{const s=getComputedStyle(el,pseudo);return{
        visible:s.content!=='none'&&s.content!=='normal'&&s.display!=='none',
        top:parseFloat(s.top),bottom:parseFloat(s.bottom),left:parseFloat(s.left),
        height:parseFloat(s.height),width:parseFloat(s.width),ink:s.backgroundColor
      };};
      const parentList=li.parentElement;
      return {id:chip.dataset.somedayId,box:box.toJSON(),row:r.toJSON(),li:l.toJSON(),
        listBorder:parseFloat(getComputedStyle(parentList).borderLeftWidth),
        stem:style(li,'::before'),end:style(row,'::before'),arm:style(row,'::after')};
    }));
    assert.equal(nodes.length,7);
    const byId=id=>nodes.find(n=>n.id===id);
    assert(byId('last').box.height>30,'long final sibling wraps');
    const root=byId('root');
    assert(!root.stem.visible&&!root.end.visible&&!root.arm.visible);
    for(const id of ['first','first-leaf','last','last-a','last-b','last-leaf']){
      const n=byId(id),last=!['first','last-a'].includes(id);
      assert.equal(n.listBorder,0,JSON.stringify(n));
      assert.equal(n.stem.visible,!last,JSON.stringify(n));
      assert.equal(n.end.visible,last,JSON.stringify(n));
      assert(n.arm.visible&&n.arm.height===2&&n.arm.width>=6,JSON.stringify(n));
      const center=n.box.top+n.box.height/2;
      assert(Math.abs(n.row.top+n.arm.top-center)<1,JSON.stringify(n));
      const v=last?n.end:n.stem;
      assert.equal(v.width,2,JSON.stringify(n));
      assert.equal(v.ink,n.arm.ink);
      assert(v.top<0);
      if(last)assert(Math.abs(n.row.top+v.top+v.height-center)<1,JSON.stringify(n));
      else assert(Math.abs(n.li.top+v.top+v.height-n.li.bottom)<1,JSON.stringify(n));
    }
    // The last sibling is itself a parent, and its own spine must not
    // extend down beside the separate grandchildren's spine.
    const last=byId('last');
    assert(last.li.bottom>last.row.bottom+28);
    assert(Math.abs(byId('first').li.bottom-(last.li.top+last.end.top))<1);
    assert.deepEqual(errors,[]);
    if(process.env.SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'task-branches-'+scheme+'-'+width+'.png')});
  }finally{await context.close();}
}
test('compact mobile layout branch endpoints follow the real task rows',async()=>{
  await verifyCompactTaskBranches(browser,390,'light');
  await verifyCompactTaskBranches(browser,320,'dark');
});
test('WebKit compact mobile layout branch endpoints follow real task rows',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{await verifyCompactTaskBranches(engine,390,'light');await verifyCompactTaskBranches(engine,320,'dark');}
  finally{await engine.close();}
});

test('mobile tap/edit/add/complete/reload retain real tree structure', async()=>{
  const {page,context,errors}=await open(390);
  try {
    // Capture actual events on the first root tap to diagnose an editor
    // opening and then closing in the same touch gesture.
    await page.evaluate(() => {
      window.fixtureTapEvents = [];
      const record = e => window.fixtureTapEvents.push([e.type,e.target.id || e.target.className,e.pointerType || '',e.detail,
        document.getElementById('somedayChoiceModal').hidden]);
      for(const name of ['pointerdown','pointerup','pointercancel','mousedown','mouseup','click']) document.addEventListener(name,record,true);
      new MutationObserver(records => records.forEach(r => window.fixtureTapEvents.push(['modal hidden changed',r.oldValue, r.target.hidden])))
        .observe(document.getElementById('somedayChoiceModal'),{attributes:true,attributeFilter:['hidden'],attributeOldValue:true});
    });
    await chip(page,family[0].label).tap();
    try { await modal(page).waitFor(); }
    catch(error) { console.log('Synthetic root tap trace:',JSON.stringify(await page.evaluate(()=>window.fixtureTapEvents))); throw error; }
    await cancel(page);
    await chip(page,family[3].label).tap();
    await modal(page).waitFor();
    await page.locator('#somedayChoiceEditBtn').click();
    await page.locator('#nameModalInput').fill('ひ孫を変更');
    await page.locator('#nameModalOk').click();
    await chip(page,'ひ孫を変更').waitFor();
    await chip(page,family[0].label).tap();
    await modal(page).waitFor();
    await page.locator('#somedayChoiceAddChildBtn').click();
    await page.locator('#nameModalInput').fill('新しい子タスク');
    await page.locator('#nameModalOk').click();
    await chip(page,'新しい子タスク').waitFor();
    await list(page).getByRole('button',{name:'いつかを追加'}).tap();
    await page.locator('#nameModalInput').fill('新しい独立タスク');
    await page.locator('#nameModalOk').click();
    await chip(page,'新しい独立タスク').waitFor();
    await chip(page,'新しい独立タスク').tap();
    await modal(page).waitFor();
    await page.locator('#somedayChoiceCompleteBtn').click();
    await chip(page,'新しい独立タスク').waitFor({state:'visible'});
    assert.equal(await chip(page,'新しい独立タスク').evaluate(e=>e.classList.contains('planner-completed')),true);
    await page.reload();
    await chip(page,'ひ孫を変更').waitFor();
    const saved=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:someday:v1')));
    assert.equal(saved.find(t=>t.id==='aaa').parentId,'aa');
    assert.equal(saved.find(t=>t.label==='新しい子タスク').parentId,'r');
    assert.equal(saved.some(t=>t.label==='新しい独立タスク'),false);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('desktop four-column layout preserved, keyboard edit and resize work',async()=>{
  const {page,context,errors}=await open(1280,800,false);
  try{
    const tree=list(page).locator('.tasklist-family-tree').filter({hasText:family[0].label});
    assert.equal(await tree.locator('.tasklist-family-tree-col').count(),4);
    assert.equal(await tree.locator('.tasklist-family-tree-col-label').allTextContents().then(v=>v.join(',')),'親,子,孫,ひ孫');
    await chip(page,family[0].label).focus();
    await page.keyboard.press('Enter');
    await modal(page).waitFor();
    await cancel(page);
    await page.setViewportSize({width:390,height:844});
    await tree.locator('ul').first().waitFor();
    assert.deepEqual(await tree.locator('.cal-unplanned-chip-label').allTextContents(),expected);
    await page.setViewportSize({width:1280,height:800});
    await tree.locator('.tasklist-family-tree-col').first().waitFor();
    assert.equal(await tree.locator('.tasklist-family-tree-col').count(),4);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('all six tabs open on small screens (light and dark)', async()=>{
  for(const color of ['light','dark']){
    const {page,context,errors}=await open(390,844,true,color);
    try{
      for(const klass of ['settings','tasklist','monthly','weekly','threeday','daily']){
        await page.locator('.tab-'+klass).tap();
        assert.equal(await page.locator('.tab-'+klass).evaluate(el=>el.classList.contains('active')),true);
      }
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  }
});

test('a single parent on month/week/day can close its expanded children by tapping background or Close', async()=>{
  const {page,context,errors}=await open(390,844,true);
  try{
    for(const [tab,prefix] of [['monthly','monthly'],['weekly','weekly'],['daily','calendar']]){
      await switchTab(page,tab);
      if(tab!=='monthly') await page.locator('#'+prefix+'TaskVisibilityBtn').tap();
      const root=page.locator('#'+prefix+'UnplannedList [data-someday-id="r"]');
      const children=page.locator('#'+prefix+'SubtaskBox');
      await root.tap();
      await children.waitFor({state:'visible'});
      await page.locator('#'+prefix+'UnplannedBox > .calendar-unplanned-title').tap();
      await children.waitFor({state:'hidden'});
      await root.tap();
      await children.waitFor({state:'visible'});
      await children.getByRole('button',{name:'子タスクの展開を閉じる'}).tap();
      await children.waitFor({state:'hidden'});
      assert.equal(await modal(page).isVisible(),false);
    }
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

async function switchTab(page, tab, touch=true) {
  const timer=tab==='task';
  if(timer)tab='tasklist';
  const button=page.locator('.tab-'+tab);
  if(touch) await button.tap(); else await button.click();
  await page.waitForFunction(() => {
    const p = document.querySelector('#pagesTrack > .page:not([inert])').getBoundingClientRect();
    const v = document.getElementById('pages').getBoundingClientRect();
    return Math.abs(p.left-v.left)<1 && Math.abs(p.width-v.width)<1;
  });

}
const readView = page => page.evaluate(()=>JSON.parse(localStorage.getItem('todoStopwatch:viewMemory:v1')));
const todayInfo = page => page.evaluate(()=>{
  const fmt=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
  const now=new Date(), daily=fmt(now), week=new Date(now);
  week.setDate(week.getDate()-(week.getDay()+6)%7);
  return {daily,weekly:fmt(week),month:daily.slice(0,7)+'-01'};
});

test('Today returns only the active date range; compact headers fit 320px',async()=>{
  const {page,context,errors}=await open(320,650,true,'light',[]);
  try {
    const today=await todayInfo(page);
    for (const [tab,prefix,key] of [['monthly','monthly','month'],['weekly','weekly','weekly'],['daily','calendar','daily']]) {
      await switchTab(page,tab);
      if(tab!=='monthly') await page.locator('#'+prefix+'TaskVisibilityBtn').tap();
      const before=await readView(page);
      const header=page.locator('#pagesTrack > .page:not([inert]) .calendar-header');
      const sizes=await header.locator('button').evaluateAll(els=>els.filter(e=>e.getClientRects().length).map(e=>{
        const r=e.getBoundingClientRect();return {x:r.left,y:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};
      }));
      assert(sizes.every(r=>r.x>=0&&r.r<=320&&r.h>=34&&r.w>=36),JSON.stringify(sizes));
      if(tab!=='monthly'){
        assert(Math.max(...sizes.map(r=>r.b))-Math.min(...sizes.map(r=>r.y))<=45,JSON.stringify(sizes));
        const more=page.locator('#'+prefix+'MoreBtn'), panel=page.locator('#'+prefix+'MorePanel');
        await more.tap();
        await panel.waitFor();
        assert.equal(await more.getAttribute('aria-expanded'),'true');
        assert.equal(await panel.locator('.print-toggle-btn').isVisible(),true);
        assert(await panel.locator('button').evaluateAll(els=>els.filter(e=>e.getClientRects().length).every(e=>e.getBoundingClientRect().height>=44)));
        await more.tap();
        assert.equal(await panel.isVisible(),false);
      }
      await page.locator('#'+prefix+'PrevBtn').tap();
      assert.notEqual((await readView(page))[key],today[key]);
      await page.locator('#'+prefix+'TodayBtn').tap();
      const after=await readView(page);
      assert.equal(after[key],today[key]);
      for(const other of ['month','weekly','daily'].filter(k=>k!==key))assert.equal(after[other],before[other]);
      assert.equal(await page.locator('#pagesTrack > .page:not([inert])').count(),1);
      if(tab==='monthly'){
        const rows=await page.locator('#monthlyWeeks .monthly-week-row').evaluateAll(els=>els.map(e=>e.getBoundingClientRect().height));
        assert(rows.length>=4&&rows.length<=6&&rows.every(h=>h>=50),JSON.stringify(rows));
      }
    }
    assert.equal(await page.locator('#calendarPriorityBox').isVisible(),false);
    assert.equal(await page.locator('#calendarPriorityAddBtn').count(),0);
    await page.locator('#calendarUnscheduledRow button[aria-label="今日中のタスクを追加"]').tap();
    await page.locator('#nameModalInput').fill('今日のタスク');
    await page.locator('#nameModalOk').tap();
    await page.locator('#calendarUnscheduledRow').getByText('今日のタスク',{exact:true}).waitFor();
    assert.equal(await page.locator('#calendarPriorityBox').isVisible(),false);
    // Empty rows remain real, usable drop destinations, with working add buttons.
    assert(await page.locator('#calendarUnscheduledRow').evaluate(e=>e.getBoundingClientRect().height)>=32);
    await switchTab(page,'weekly');
    assert(await page.locator('#weeklyUnscheduledRow').evaluate(e=>e.getBoundingClientRect().height)>=39);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('running timer strip tracks one task, survives reload, and focuses the correct task',async()=>{
  const {page,context,errors}=await open(390,740,true,'dark',family);
  try{
    const bar=page.locator('#activeTimerBar');
    const timer=label=>list(page).getByRole('button',{name:label+'の計測を開始',exact:true});
    await bar.waitFor({state:'hidden'});
    await timer(family[0].label).tap();
    await bar.getByRole('button',{name:family[0].label+'の計測を停止'}).waitFor();
    const first=await bar.locator('.active-timer-time').textContent();
    await page.waitForFunction(time=>document.querySelector('.active-timer-time').textContent!==time,first);
    await timer(family[1].label).tap();
    assert.equal(await bar.locator('.active-timer-row').count(),1);
    const stop=bar.getByRole('button',{name:family[1].label+'の計測を停止'});
    await stop.waitFor();
    for(const tab of ['settings','tasklist','monthly','weekly','threeday','daily']){
      await switchTab(page,tab);
      assert.equal(await bar.locator('.active-timer-row').count(),1);
      assert(await bar.evaluate(e=>{const r=e.getBoundingClientRect();return r.top>=0&&r.bottom<innerHeight&&r.left>=0&&r.right<=innerWidth}));
    }
    await page.reload();
    await page.locator('.tab-daily.active').waitFor();
    await stop.waitFor();
    await bar.getByRole('button',{name:family[1].label+'のタスクを表示'}).tap();
    await page.locator('.tab-tasklist.active').waitFor();
    await list(page).getByRole('button',{name:family[1].label+'の計測を停止',exact:true}).tap();
    await bar.waitFor({state:'hidden'});
    const saved=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    assert(saved.taskTimers.some(t=>t.label===family[0].label&&t.elapsedMs>0&&!t.running));
    assert(saved.taskTimers.some(t=>t.label===family[1].label&&t.elapsedMs>0&&!t.running));
    assert(saved.segments.some(t=>t.label===family[0].label));
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

async function openFresh(width, height, colorScheme = 'light') {
  const context = await browser.newContext({
    viewport:{width,height}, hasTouch:true, isMobile:true,
    timezoneId:'Asia/Tokyo',colorScheme
  });
  await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.goto(origin);
  await page.locator('.tab-daily.active').waitFor();
  return {page,context,errors};
}
const guide = p => p.locator('#beginnerGuideModal');
const intro = p => p.locator('#beginnerGuideIntro');

test('fresh browser gets a non-blocking invitation once; skipping allows manual reopening',async()=>{
  const {page,context,errors}=await openFresh(320,650);
  try {
    await intro(page).waitFor({state:'visible'});
    assert.equal(await guide(page).isVisible(),false);
    assert.equal(await page.locator('.wrap').evaluate(el=>el.inert),false);
    await switchTab(page,'weekly');
    await page.locator('#beginnerGuideSkip').tap();
    await intro(page).waitFor({state:'hidden'});
    await page.reload();
    await page.locator('.tab-weekly.active').waitFor();
    assert.equal(await intro(page).isVisible(),false);
    assert.equal(await guide(page).isVisible(),false);
    await switchTab(page,'settings');
    await page.locator('#beginnerGuideSettingsBtn').tap();
    await guide(page).waitFor({state:'visible'});
    assert.equal(await page.locator('#beginnerGuideCount').textContent(),'1 / 5');
    await page.locator('#beginnerGuideClose').tap();
    assert.equal(await guide(page).isVisible(),false);
    assert.equal(await page.locator('#beginnerGuideSettingsBtn').evaluate(el=>document.activeElement===el),true);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('first-run guide: five steps, sample-only interactions, readable small dark layout, safety gate',async()=>{
  const {page,context,errors}=await openFresh(320,650,'dark');
  try {
    const dataKey='todoStopwatch:v6';
    await page.waitForFunction(key=>window.AppDataStorage.getItem(key)!==null,dataKey);
    const snapshot=()=>page.evaluate(()=>Object.fromEntries(
      ['v6','plans:v1','someday:v1','drafts:v1','priorityTasks:v1','thisWeekTasks:v1','history:v1']
        .map(key=>[key,window.AppDataStorage.getItem('todoStopwatch:'+key)])));
    const before=await snapshot();
    await page.locator('#beginnerGuideStart').tap();
    await guide(page).waitFor({state:'visible'});
    assert.equal(await page.locator('.wrap').evaluate(el=>el.inert),true);
    assert.equal(await page.locator('#beginnerGuidePrev').isDisabled(),true);
    assert.equal(await page.locator('#beginnerGuideTitle').evaluate(el=>document.activeElement===el),true);
    for (let step=1;step<=5;step++){
      assert.equal(await page.locator('#beginnerGuideCount').textContent(),step+' / 5');
      assert.equal(await guide(page).locator('[data-guide-step]:not([hidden])').count(),1);
      const rects=await guide(page).locator('#beginnerGuideClose,#beginnerGuidePrev,#beginnerGuideNext').evaluateAll(els=>els.map(el=>{
        const r=el.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,h:r.height};
      }));
      assert(rects.every(r=>r.x>=0&&r.y>=0&&r.right<=320&&r.bottom<=650&&r.h>=44),JSON.stringify(rects));
      if(step===2){
        const parent=page.locator('#beginnerGuideDemoParent');
        const children=page.locator('#beginnerGuideDemoChildren');
        await parent.tap();
        assert.equal(await parent.getAttribute('aria-expanded'),'true');
        assert.equal(await children.isVisible(),true);
        await parent.tap();
        assert.equal(await children.isVisible(),false);
        await page.locator('#beginnerGuidePrev').tap();
        assert.equal(await page.locator('#beginnerGuideCount').textContent(),'1 / 5');
        await page.locator('#beginnerGuideNext').tap();
      }
      if(step===4){
        const button=page.locator('#beginnerGuideDemoTimer');
        const time=page.locator('#beginnerGuideDemoTime');
        assert.equal(await time.textContent(),'00:00:00');
        await button.tap();
        assert.equal(await button.textContent(),'停止');
        await page.waitForFunction(()=>document.getElementById('beginnerGuideDemoTime').textContent!=='00:00:00');
        await button.tap();
        assert.equal(await button.textContent(),'もう一度');
        const stopped=await time.textContent();
        await page.waitForTimeout(1100);
        assert.equal(await time.textContent(),stopped);
        await button.tap();
        await page.locator('#beginnerGuideNext').tap();
        assert.equal(await time.textContent(),'00:00:00');
        await page.locator('#beginnerGuidePrev').tap();
        assert.equal(await button.textContent(),'開始');
      }
      await page.locator('#beginnerGuideNext').tap();
    }
    await guide(page).waitFor({state:'hidden'});
    assert.equal(await page.locator('.wrap').evaluate(el=>el.inert),false);
    assert.equal(await intro(page).isVisible(),false);
    assert.deepEqual(await snapshot(),before);
    await switchTab(page,'settings');
    await page.locator('#beginnerGuideSettingsBtn').tap();
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.locator('#beginnerGuideNext').evaluate(el=>document.activeElement===el),true);
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('#beginnerGuideClose').evaluate(el=>document.activeElement===el),true);
    await page.keyboard.press('Escape');
    await guide(page).waitFor({state:'hidden'});
    await page.locator('#beginnerGuideSettingsBtn').tap();
    // Simulate only the local gate visibility: never contact a real account.
    await page.evaluate(()=>document.body.classList.add('account-gated'));
    await page.waitForFunction(()=>document.getElementById('beginnerGuideModal').hidden && !document.querySelector('.wrap').inert);
    await page.evaluate(()=>document.body.classList.remove('account-gated'));
    assert.equal(await guide(page).isVisible(),false);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('established users are not interrupted by an automatic guide',async()=>{
  const {page,context,errors}=await open(390);
  try {
    assert.equal(await intro(page).isVisible(),false);
    assert.equal(await guide(page).isVisible(),false);
    assert.equal(await page.evaluate(()=>localStorage.getItem('todoStopwatch:beginnerGuide:v1')),null);
    await switchTab(page,'settings');
    await page.locator('#beginnerGuideSettingsBtn').tap();
    await guide(page).waitFor({state:'visible'});
    await page.locator('#beginnerGuideClose').tap();
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('empty task list offers confirmed today creation, disappears with entries, and returns when finished',async()=>{
  const {page,context,errors}=await open(320,650,true,'dark',[]);
  try {
    const panel=page.locator('#tasklistEmptyPanel');
    await panel.waitFor({state:'visible'});
    const sizes=await panel.locator('button').evaluateAll(els=>els.map(e=>{
      const r=e.getBoundingClientRect();return {x:r.x,right:r.right,bottom:r.bottom,h:r.height};
    }));
    assert(sizes.every(r=>r.x>=0&&r.right<=320&&r.bottom<=650&&r.h>=44),JSON.stringify(sizes));
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const state=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    assert.equal((await state()).items.length,0);
    await page.locator('#emptyAddTodayBtn').tap();
    await page.locator('#nameModal').waitFor();
    await page.locator('#nameModalCancel').tap();
    assert.equal((await state()).items.length,0);
    assert.equal(await panel.isVisible(),true);
    await page.locator('#emptyAddTodayBtn').tap();
    await page.locator('#nameModalInput').fill('最初の今日中タスク');
    await page.locator('#nameModalOk').tap();
    await chip(page,'最初の今日中タスク').waitFor();
    await panel.waitFor({state:'hidden'});
    assert.equal((await state()).items[0].priority,false);
    await chip(page,'最初の今日中タスク').tap();
    await modal(page).waitFor();
    await page.locator('#somedayChoiceCompleteBtn').tap();
    await panel.waitFor({state:'visible'});
    assert.equal((await state()).items[0].completed,true);
    assert.equal(await page.locator('#emptyAddPriorityBtn').count(),0);
    await page.locator('#emptyAddTodayBtn').tap();
    await page.locator('#nameModalInput').fill('次の今日中タスク');
    await page.locator('#nameModalOk').tap();
    await chip(page,'次の今日中タスク').waitFor();
    assert.equal((await state()).items.find(t=>t.label==='次の今日中タスク').priority,false);
    await panel.waitFor({state:'hidden'});
    await page.reload();
    await chip(page,'次の今日中タスク').waitFor();
    assert.equal(await panel.isVisible(),false);
    assert.equal(await list(page).getByRole('button',{name:'今週中のタスクを追加'}).isVisible(),true);
    assert.equal(await list(page).getByRole('button',{name:'いつかを追加'}).isVisible(),true);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('calendar hints disappear after learning, preserve gestures and keep the month on screen',async()=>{
  const {page,context,errors}=await openFresh(320,650);
  try {
    await page.locator('#beginnerGuideSkip').tap();
    await page.locator('#dailyEmptyHint').waitFor({state:'visible'});
    const today=await todayInfo(page);
    await switchTab(page,'monthly');
    await page.locator('#monthlyEmptyHint').waitFor({state:'visible'});
    const cell=page.locator('#monthlyWeeks .monthly-cell[data-date="'+today.daily+'"]');
    await cell.locator('.mc-date').tap();
    await page.locator('.tab-daily.active').waitFor();
    await page.waitForFunction(()=>{
      const r=document.getElementById('calendarWeekBody').getBoundingClientRect();
      return r.left>=0&&r.right<=innerWidth&&r.height>30;
    });
    assert.equal(await page.locator('#dailyEmptyHint').isVisible(),true);
    // Press blank space in the visible time grid without changing the app's
    // native plan-creation flow. (No fabricated task or special test API.)
    const point=await page.evaluate(()=>{
      const body=document.getElementById('calendarWeekBody').getBoundingClientRect();
      const col=document.querySelector('#calendarWeekGrid .calendar-day-col');
      const r=col.getBoundingClientRect(), x=(r.left+r.right)/2;
      for(let y=Math.max(r.top,body.top)+10;y<Math.min(r.bottom,body.bottom)-10;y+=8){
        if(document.elementFromPoint(x,y)===col) return {x,y};
      }
      return null;
    });
    assert(point,'empty time grid should remain reachable');
    await page.mouse.move(point.x,point.y);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
    await page.locator('#calendarWeekGrid .cal-plan-block').waitFor();
    await page.locator('#dailyEmptyHint').waitFor({state:'hidden'});
    const saved=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1')));
    assert.equal(saved[today.daily].length,1);
    assert.equal(await page.locator('#calendarWeekGrid .cal-plan-block').getAttribute('data-planner-ink'),'pencil');
    await page.locator('#quickPlanNameDone').tap();
    await page.locator('#quickPlanName').waitFor({state:'hidden'});
    await page.locator('#calendarWeekGrid .cal-plan-block').tap();
    await page.getByRole('combobox',{name:'予定のインク色'}).selectOption('red');
    assert.equal(await page.locator('#calendarWeekGrid .cal-plan-block').getAttribute('data-planner-ink'),'red');
    const colored=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1')));
    assert.equal(colored[today.daily][0].plannerInk,'red');
    const inkSelect=page.getByRole('combobox',{name:'予定のインク色'});
    assert.deepEqual(await inkSelect.locator('option').evaluateAll(es=>es.map(e=>e.value)),
      ['auto','pencil','green','red','blue','black']);
    const expectedInks={green:'rgb(0, 119, 64)',red:'rgb(200, 24, 32)',blue:'rgb(23, 73, 157)',black:'rgb(34, 34, 34)',pencil:'rgb(98, 98, 98)'};
    for(const ink of Object.keys(expectedInks)){
      await inkSelect.selectOption(ink);
      const plan=page.locator('#calendarWeekGrid .cal-plan-block');
      assert.equal(await plan.getAttribute('data-planner-ink'),ink);
      assert.equal(await plan.evaluate(e=>getComputedStyle(e).color),expectedInks[ink]);
    }
    await inkSelect.selectOption('black');
    await page.reload();
    const blackPlan=page.locator('#calendarWeekGrid .cal-plan-block');
    await blackPlan.waitFor();
    assert.equal(await blackPlan.getAttribute('data-planner-ink'),'black');
    assert.equal(await blackPlan.evaluate(e=>getComputedStyle(e).color),expectedInks.black);
    await blackPlan.tap();
    await page.getByRole('combobox',{name:'予定のインク色'}).selectOption('auto');
    assert.equal(await blackPlan.getAttribute('data-planner-ink'),'pencil');
    assert.equal(await page.evaluate(d=>Object.hasOwn(JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1'))[d][0],'plannerInk'),today.daily),false);
    await page.locator('#calendarNextBtn').tap();
    await page.locator('#dailyEmptyHint').waitFor({state:'hidden'});
    await page.locator('#calendarTodayBtn').tap();
    await page.locator('#dailyEmptyHint').waitFor({state:'hidden'});
    await switchTab(page,'weekly');
    assert.equal(await page.locator('#weeklyEmptyHint').isVisible(),false);
    await page.locator('#weeklyNextBtn').tap();
    await page.locator('#weeklyEmptyHint').waitFor({state:'hidden'});
    await page.locator('#weeklyTodayBtn').tap();
    await page.locator('#weeklyEmptyHint').waitFor({state:'hidden'});
    await switchTab(page,'monthly');
    // A timed plan not marked for monthly display is not a monthly event.
    assert.equal(await page.locator('#monthlyEmptyHint').isVisible(),true);
    await cell.locator('.mc-day-title.empty').tap();
    await page.locator('#nameModalInput').fill('日付のタイトル');
    await page.locator('#nameModalOk').tap();
    await cell.getByText('日付のタイトル',{exact:true}).waitFor();
    await page.locator('#monthlyEmptyHint').waitFor({state:'hidden'});
    await page.locator('#monthlyNextBtn').tap();
    await page.locator('#monthlyEmptyHint').waitFor({state:'visible'});
    const bounds=await page.locator('#monthlyWeeksScroll').evaluate(e=>({
      scroll:e.scrollHeight,client:e.clientHeight,rectBottom:e.getBoundingClientRect().bottom,
      rows:e.querySelectorAll('.monthly-week-row').length
    }));
    assert(bounds.rows>=4&&bounds.rows<=6&&bounds.client>0&&bounds.scroll<=bounds.client+2&&bounds.rectBottom<=650,JSON.stringify(bounds));
    await page.locator('#monthlyTodayBtn').tap();
    await page.locator('#monthlyEmptyHint').waitFor({state:'hidden'});
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('empty task hint guides creation; inline timer starts and stops without a second list',async()=>{
  const {page,context,errors}=await open(390,740,true,'light',[]);
  try {
    await page.locator('#tasklistEmptyPanel').waitFor();
    await page.locator('#emptyAddTodayBtn').tap();
    await page.locator('#nameModalInput').fill('初めての計測');
    await page.locator('#nameModalOk').tap();
    await chip(page,'初めての計測').waitFor();
    await list(page).getByRole('button',{name:'初めての計測の計測を開始',exact:true}).tap();
    await page.locator('#activeTimerBar').getByRole('button',{name:'初めての計測の計測を停止'}).waitFor();
    await list(page).getByRole('button',{name:'初めての計測の計測を停止',exact:true}).tap();
    await page.locator('#activeTimerBar').waitFor({state:'hidden'});
    assert.equal(await page.locator('#tasklistEmptyPanel').isVisible(),false);
    assert.equal(await page.locator('#tasklistTimerDetails').isVisible(),false);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

// Cross-browser cloud fixture. The application still runs the actual
// sync.js/script.js/HTML. Only the CDN SDK is replaced by a tiny browser
// fixture and all other non-loopback traffic is blocked.
function installReleaseFixtureSdk() {
  let listener;
  const SESSION='fixture:release-session';
  const getSession=()=>JSON.parse(localStorage.getItem(SESSION)||'null');
  const send=(op,payload={})=>window.fixtureReleaseCloud(op,{...payload,activeUser:getSession()?.user?.id||null});
  window.supabase={createClient(){
    return {
      auth:{
        async getSession(){return {data:{session:getSession()},error:null};},
        onAuthStateChange(fn){listener=fn;return {data:{subscription:{}}};},
        async signInWithOAuth(options){
          const answer=await send('oauth',{options});
          if(answer.error)return {data:null,error:answer.error};
          const session={user:{id:answer.user,email:answer.user+'@example.invalid'}};
          localStorage.setItem(SESSION,JSON.stringify(session));
          listener?.('SIGNED_IN',session);
          return {data:{provider:'google'},error:null};
        },
        async signOut(){
          localStorage.removeItem(SESSION);
          return {error:null};
        },
      },
      rpc(name,args){return send('usage',{name,args});},
      from(table){
        if(table==='page_visits'||table==='device_stats')throw Error('Legacy telemetry called');
        if(table==='app_data_snapshots'){
          const filters={};
          const q={
            select(){return q;},
            eq(key,value){filters[key]=value;return q;},
            lt(key,value){filters.before=value;return q;},
            order(){return q;},limit(){return q;},
            then(resolve,reject){return send('snapshot',{filters}).then(resolve,reject);}
          };
          return q;
        }
        if(table!=='app_data')throw Error('Unexpected fixture table '+table);
        return {
          select(){
            let user,key,keys;
            const q={eq(k,v){key=k;user=v;return q;},in(k,v){if(k!=='key')throw Error('unexpected filter');keys=v;return q;},
              then(resolve,reject){return send('read',{user,key,keys}).then(resolve,reject);}};
            return q;
          },
          insert(payload){return send('write',{payload,expected:null,insert:true});},
          update(payload){
            const filters={};
            const q={eq(key,value){filters[key]=value;return q;},
              select(){return send('write',{payload,expected:filters.updated_at,filters,insert:false});}};
            return q;
          }
        };
      }
    };
  }};
}
function createReleaseCloud(){
  const accounts=new Map, oauthCalls=[], writes=[], snapshots=new Map, usageCalls=[];
  const rows=user=>{if(!accounts.has(user))accounts.set(user,new Map);return accounts.get(user);};
  const reply=(data)=>({data:structuredClone(data),error:null});
  const error=message=>({data:null,error:{message}});
  return {rows,oauthCalls,writes,snapshots,usageCalls,async handle(controller,op,arg){
    if(op==='oauth'){
      oauthCalls.push(arg.options);
      if(controller.failLogin){controller.failLogin=false;return {error:{message:'fictional OAuth error'}};}
      return {user:controller.user};
    }
    if(!['fixture-a','fixture-b'].includes(arg.activeUser))return error('anonymous fixture read/write rejected');
    if(op==='usage'){
      usageCalls.push(arg);
      if(arg.name==='singletask_usage_summary_v1')return reply(arg.activeUser==='fixture-b'?{today:2,last7:3,last30:4,editedToday:1}:null);
      if(arg.name==='singletask_usage_record_v1'&&typeof arg.args?.p_edited==='boolean')return reply(true);
      return error('unknown usage request');
    }
    if(op==='read'){
      if(arg.key!=='user_id'||arg.user!==arg.activeUser)return error('fixture account mismatch');
      return reply([...rows(arg.user).values()].filter(r=>!arg.keys||arg.keys.includes(r.key)));
    }
    if(op==='write'){
      const p=arg.payload;
      if(p.user_id!==arg.activeUser)return error('fixture owner mismatch');
      if(controller.failWrites)return error('fictional connection failed');
      const map=rows(p.user_id), old=map.get(p.key);
      if(arg.insert&&old)return {data:null,error:{code:'23505',message:'fixture duplicate'}};
      if(!arg.insert&&(!old||old.updated_at!==arg.expected||arg.filters.user_id!==p.user_id||arg.filters.key!==p.key))return reply([]);
      const result={key:p.key,value:structuredClone(p.value),updated_at:p.updated_at};
      map.set(p.key,result);writes.push({user:p.user_id,key:p.key,value:structuredClone(p.value)});
      return reply([{key:p.key}]);
    }
    if(op==='snapshot'){
      const f=arg.filters;
      if(f.user_id!==arg.activeUser)return error('fixture snapshot owner mismatch');
      const items=(snapshots.get(arg.activeUser)||[]).filter(r=>(!f.snapshot_date||f.snapshot_date===r.snapshot_date)&&(!f.before||r.snapshot_date<f.before));
      return reply(items.sort((a,b)=>b.snapshot_date.localeCompare(a.snapshot_date)));
    }
    throw Error('Unexpected fixture operation '+op);
  }};
}
async function openReleaseBrowser(cloud,controller,width=390,height=740){
  const context=await browser.newContext({viewport:{width,height},hasTouch:true,isMobile:true,timezoneId:'Asia/Tokyo'});
  await context.exposeBinding('fixtureReleaseCloud',(_,op,arg)=>cloud.handle(controller,op,arg));
  await context.route('**/*',route=>{
    const url=route.request().url();
    if(url===origin+'/sync.js'&&controller.usageEnabled){
      return route.fulfill({status:200,contentType:'application/javascript',body:fs.readFileSync(path.join(app,'sync.js'),'utf8').replace('const USAGE_STATS_ENABLED = false;','const USAGE_STATS_ENABLED = true;')});
    }
    if(url.startsWith(origin+'/'))return route.continue();
    if(url==='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js'&&!controller.libraryMissing){
      return route.fulfill({status:200,contentType:'application/javascript',body:'('+installReleaseFixtureSdk.toString()+')()'});
    }
    return route.abort();
  });
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(15000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin);
  await page.locator('.tab-daily.active').waitFor();
  return {context,page,errors};
}
async function openAccount(page){
  if(!await page.locator('.tab-settings.active').count())await switchTab(page,'settings');
  const section=page.locator('.settings-page details').filter({has:page.locator('#syncBtn')});
  if(!await section.evaluate(e=>e.open))await section.locator('summary').tap();
  await page.locator('#syncBtn').waitFor();
}
async function loginFixture(page,emailPrefix){
  await openAccount(page);
  await page.locator('#syncBtn').tap();
  await page.waitForFunction(expected=>window.AppSync?.isSignedIn()&&window.AppSync?.userEmail()===expected+'@example.invalid',emailPrefix);
  await openAccount(page);
  await page.getByRole('button',{name:emailPrefix+' ログアウト',exact:true}).waitFor();
}
async function fixtureEventually(check,message){
  const until=Date.now()+15000;
  while(Date.now()<until){if(check())return;await new Promise(r=>setTimeout(r,100));}
  assert.fail(message);
}
async function syncFixture(page){
  await openAccount(page);
  await page.locator('#syncRetryBtn').tap();
}
async function enterFirstTask(page,label){
  await switchTab(page,'tasklist');
  await page.locator('#emptyAddTodayBtn').tap();
  await page.locator('#nameModalInput').fill(label);
  await page.locator('#nameModalOk').tap();
  await chip(page,label).waitFor();
}
async function makePlanInDaily(page){
  if(!await page.locator('.tab-daily.active').count())await switchTab(page,'daily');
  const pos=await page.evaluate(()=>{
    const body=document.getElementById('calendarWeekBody').getBoundingClientRect();
    const col=document.querySelector('#calendarWeekGrid .calendar-day-col');
    const r=col.getBoundingClientRect(),x=(r.left+r.right)/2;
    for(let y=Math.max(r.top,body.top)+10;y<Math.min(r.bottom,body.bottom)-10;y+=7){
      if(document.elementFromPoint(x,y)===col)return {x,y};
    }
    return null;
  });
  assert(pos,'daily grid must be usable');
  await page.mouse.move(pos.x,pos.y);await page.mouse.down();
  await page.waitForTimeout(650);await page.mouse.up();
  await page.locator('#calendarWeekGrid .cal-plan-block').waitFor();
  await page.locator('#quickPlanNameDone').tap();
  await page.locator('#quickPlanName').waitFor({state:'hidden'});
}

test('release journey: guest and login retry, task/plan/timer, two-device sync, account switch and SDK outage recovery',async()=>{
  const cloud=createReleaseCloud(), ca={user:'fixture-a',failLogin:true}, cb={user:'fixture-a'};
  const a=await openReleaseBrowser(cloud,ca,390,740);
  let b;
  const task='公開前の架空タスク',guest='ゲストの架空タスク',somedayTask='別端末の架空タスク';
  try {
    const p=a.page;
    await intro(p).waitFor({state:'visible'});
    await p.locator('#beginnerGuideSkip').tap();
    await enterFirstTask(p,guest);
    assert.equal(cloud.writes.length,0);
    await openAccount(p);
    await p.locator('#syncBtn').tap();
    await p.waitForFunction(()=>document.getElementById('syncStatus').textContent.includes('Googleログインを開始できませんでした。'));
    assert.equal(await p.locator('#syncBtn').isEnabled(),true);
    await loginFixture(p,'fixture-a');
    assert.deepEqual(cloud.oauthCalls[1],{provider:'google',options:{redirectTo:origin+'/'}});
    await enterFirstTask(p,task);
    await makePlanInDaily(p);
    await switchTab(p,'task');
    await list(p).getByRole('button',{name:task+'の計測を開始',exact:true}).tap();
    const stop=p.locator('#activeTimerBar').getByRole('button',{name:task+'の計測を停止'});
    await stop.waitFor();
    await switchTab(p,'daily');
    await stop.tap();
    await p.locator('#activeTimerBar').waitFor({state:'hidden'});
    await syncFixture(p);
    await fixtureEventually(()=>{
      const s=cloud.rows('fixture-a').get('v6')?.value;
      return !!s?.taskTimers?.some(t=>t.label===task&&t.elapsedMs>0&&!t.running)&&
        !!s?.segments?.some(x=>x.label===task)&&!!cloud.rows('fixture-a').get('plans:v1');
    },'task, plan and completed timer were not synchronized');
    assert(!JSON.stringify([...cloud.rows('fixture-a').values()]).includes(guest));

    b=await openReleaseBrowser(cloud,cb,390,740);
    const q=b.page;
    await q.locator('#beginnerGuideSkip').tap();
    await loginFixture(q,'fixture-a');
    await switchTab(q,'tasklist');
    await chip(q,task).waitFor();
    await switchTab(q,'daily');
    assert.equal(await q.locator('#calendarWeekGrid .cal-plan-block').count(),1);
    await switchTab(q,'task');
    await list(q).getByRole('button',{name:task+'の計測を開始',exact:true}).waitFor();
    const linked=await q.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    assert(linked.taskTimers.some(i=>i.label===task&&i.elapsedMs>0&&!i.running));
    assert(linked.items.some(i=>!!i.planId));
    await switchTab(q,'tasklist');
    cb.failWrites=true;
    await list(q).getByRole('button',{name:'いつかを追加'}).tap();
    await q.locator('#nameModalInput').fill(somedayTask);
    await q.locator('#nameModalOk').tap();
    await chip(q,somedayTask).waitFor();
    // Failed writes must retain the named task and expose the retry state.
    await syncFixture(q);
    await q.waitForFunction(()=>document.getElementById('settingsSyncBadge').dataset.syncState==='error'&&!document.getElementById('syncRetryBtn').disabled);
    assert(!cloud.rows('fixture-a').get('someday:v1')?.value?.some(t=>t.label===somedayTask));
    assert(await q.evaluate(label=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:someday:v1')).some(t=>t.label===label),somedayTask));
    cb.failWrites=false;
    await syncFixture(q);
    await fixtureEventually(()=>cloud.rows('fixture-a').get('someday:v1')?.value?.some(t=>t.label===somedayTask),'second-device edit not sent');
    await syncFixture(p);
    await p.waitForFunction(label=>window.AppSync?.isSignedIn()&&JSON.parse(window.AppDataStorage.getItem('todoStopwatch:someday:v1')||'[]').some(t=>t.label===label),somedayTask);
    await switchTab(p,'tasklist');
    await chip(p,somedayTask).waitFor();

    await openAccount(q);
    await q.locator('#syncBtn').tap();
    await q.locator('#nameModalOk').tap();
    await q.waitForFunction(()=>window.AppSync&&!window.AppSync.isSignedIn()&&document.getElementById('syncBtn').textContent==='Googleでログイン'&&!document.body.classList.contains('account-gated'));
    await switchTab(q,'tasklist');
    await q.locator('#tasklistEmptyPanel').waitFor({state:'visible'});
    cb.user='fixture-b';
    await loginFixture(q,'fixture-b');
    await switchTab(q,'tasklist');
    await q.locator('#tasklistEmptyPanel').waitFor({state:'visible'});
    assert(!JSON.stringify([...cloud.rows('fixture-b').values()]).includes(task));
    assert(await chip(p,somedayTask).isVisible());

    // Block only the SDK on the already signed-in browser. The account
    // profile remains untouched, and the user gets a specific retry gate.
    const accountData=await p.evaluate(()=>localStorage.getItem('todoStopwatch:profile:v1:account:fixture-a:todoStopwatch:v6'));
    ca.libraryMissing=true;
    await p.reload();
    await p.locator('#accountGate').waitFor({state:'visible'});
    assert.match(await p.locator('#accountGateMessage').textContent(),/ログイン機能を読み込めません/);
    assert.equal(await p.locator('.wrap').isVisible(),false);
    assert.equal(await p.evaluate(()=>localStorage.getItem('todoStopwatch:profile:v1:account:fixture-a:todoStopwatch:v6')),accountData);
    ca.libraryMissing=false;
    await p.locator('#accountGateRetry').tap();
    await chip(p,somedayTask).waitFor();
    assert.equal(await p.evaluate(()=>window.AppSync.isSignedIn()),true);
    assert.deepEqual(a.errors,[]);
    assert.deepEqual(b.errors,[]);
  }finally{await a.context.close();if(b)await b.context.close();}
});

test('usage UI is hidden by default, then requires consent and server admin authorization in enabled fixture', async () => {
  const cloud=createReleaseCloud(), regular={user:'fixture-a',usageEnabled:true};
  const a=await openReleaseBrowser(cloud,regular);
  let b;
  try{
    const p=a.page;
    await p.locator('#beginnerGuideSkip').tap();
    await switchTab(p,'settings');
    assert.equal(await p.locator('#usageConsentSection').isVisible(),false);
    assert.equal(await p.locator('#usageAdminSection').isVisible(),false);
    assert.equal(cloud.usageCalls.length,0);
    await loginFixture(p,'fixture-a');
    await p.locator('#usageConsentSection').waitFor({state:'visible'});
    assert.equal(await p.locator('#usageAdminSection').isVisible(),false);
    await p.locator('#usageConsentSection summary').tap();
    assert.equal(await p.locator('#usageConsentToggle').isChecked(),false);
    assert.equal(cloud.usageCalls.filter(x=>x.name==='singletask_usage_record_v1').length,0);
    await p.locator('#usageConsentToggle').check();
    await fixtureEventually(()=>cloud.usageCalls.some(x=>x.name==='singletask_usage_record_v1'),'consented visit not recorded');
    await p.locator('#usageConsentToggle').uncheck();
    assert.equal(await p.evaluate(()=>window.AppSync.hasUsageConsent()),false);
    b=await openReleaseBrowser(cloud,{user:'fixture-b',usageEnabled:true});
    const q=b.page;
    await q.locator('#beginnerGuideSkip').tap();
    await loginFixture(q,'fixture-b');
    await q.locator('#usageAdminSection').waitFor({state:'visible'});
    await q.locator('#usageAdminSection summary').tap();
    assert.equal(await q.locator('#usageSummary .usage-stat-value').count(),4);
    assert.deepEqual(await q.locator('#usageSummary .usage-stat-value').allTextContents(),['2人','3人','4人','1人']);
    assert.equal(await q.getByText('開発者用',{exact:true}).count(),0);
    assert.deepEqual(a.errors,[]);
    assert.deepEqual(b.errors,[]);
  }finally{await a.context.close();if(b)await b.context.close();}
});

test('standalone dated privacy notice is readable without auth, network SDK, or local data', async()=>{
  const context=await browser.newContext({viewport:{width:320,height:650},isMobile:true,hasTouch:true,colorScheme:'dark'});
  const external=[],errors=[];
  await context.route('**/*',route=>{
    if(route.request().url().startsWith(origin+'/'))return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  try {
    const page=await context.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin+'/privacy.html');
    assert.match(await page.locator('h1').textContent(),/^プライバシーポリシー$/);
    assert.match(await page.locator('.effective-date').textContent(),/制定日：2026年12月25日（一般公開版への掲載時から適用）/);
    assert.equal(await page.locator('script').count(),0);
    assert.equal(await page.evaluate(()=>localStorage.length),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    assert.equal(await page.locator('nav a').count(),7);
    await page.locator('nav a[href="#contact"]').tap();
    await page.waitForFunction(()=>location.hash==='#contact');
    assert.equal(await page.locator('#contact').isVisible(),true);
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
    await page.locator('footer a[href="./"]').tap();
    await page.locator('.tab-daily.active').waitFor();
  }finally{await context.close();}
});

test('privacy links work before login from Settings and the account-safety gate',async()=>{
  const {page,context,errors}=await openFresh(390,740);
  try {
    await page.locator('#beginnerGuideSkip').tap();
    await switchTab(page,'settings');
    await page.locator('.settings-privacy-link').tap();
    await page.waitForURL('**/privacy.html');
    await page.locator('main > a[href="./"]').tap();
    await page.locator('.tab-settings.active').waitFor();
    await page.evaluate(()=>{
      document.body.classList.add('account-gated');
      document.getElementById('accountGate').hidden=false;
    });
    await page.locator('#accountGate a[href="./privacy.html"]').tap();
    await page.waitForURL('**/privacy.html');
    assert.equal(await page.locator('h1').isVisible(),true);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('support page prepares a deletion request without sending, accessing accounts, or writing browser data',async()=>{
  const context=await browser.newContext({viewport:{width:320,height:650},isMobile:true,hasTouch:true,colorScheme:'dark'});
  const external=[],errors=[],requests=[];
  await context.route('**/*',route=>{
    const url=route.request().url();
    requests.push({method:route.request().method(),url});
    if(url.startsWith(origin+'/'))return route.continue();
    external.push(url);return route.abort();
  });
  await context.addInitScript(()=>{
    window.fixtureCopied=[];
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.fixtureCopied.push(text);}}});
  });
  try{
    const page=await context.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin+'/support.html');
    assert.match(await page.locator('.notice').textContent(),/文面は送信されず/);
    assert.equal(await page.locator('#publicContact').getAttribute('href'),'https://note.com/tachitecho/n/n955de4e77ca3');
    assert.equal(await page.locator('#privateContact').getAttribute('href'),'https://note.com/tachitecho/message');
    for(const id of ['publicContact','privateContact']){
      const link=page.locator('#'+id);
      assert.equal(await link.isVisible(),true);
      assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
      assert((await link.boundingBox()).height>=44);
    }
    assert.equal(await page.locator('form').count(),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    await page.locator('#supportType').selectOption('delete');
    const value=await page.locator('#supportTemplate').inputValue();
    assert.match(value,/希望する削除範囲/);
    assert.match(value,/運営者からの本人確認/);
    assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
    assert.equal(await page.evaluate(()=>window.fixtureCopied.length),0);
    await page.locator('#supportCopy').tap();
    await page.waitForFunction(()=>document.getElementById('copyStatus').textContent.includes('送信は行われていません'));
    assert.deepEqual(await page.evaluate(()=>window.fixtureCopied),[value]);
    await page.locator('#supportType').selectOption('data');
    assert.match(await page.locator('#supportTemplate').inputValue(),/希望する対応/);
    assert.equal(await page.locator('#copyStatus').textContent(),'');
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw new Error('fixture denial');}}}));
    await page.locator('#supportCopy').tap();
    await page.waitForFunction(()=>document.getElementById('copyStatus').textContent.includes('手動でコピー'));
    assert.deepEqual(external,[]);
    assert(requests.every(r=>r.method==='GET'));
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('support page is reachable from Settings, privacy notice and account-safety gate',async()=>{
  const {page,context,errors}=await openFresh(390,740);
  try{
    await page.locator('#beginnerGuideSkip').tap();
    await switchTab(page,'settings');
    await page.locator('.settings-support-link').tap();
    await page.waitForURL('**/support.html');
    await page.locator('footer a[href="./privacy.html"]').tap();
    await page.waitForURL('**/privacy.html');
    await page.locator('#contact a[href="./support.html"]').tap();
    await page.waitForURL('**/support.html');
    await page.locator('main > a[href="./"]').tap();
    await page.locator('.tab-settings.active').waitFor();
    await page.evaluate(()=>{
      document.body.classList.add('account-gated');
      document.getElementById('accountGate').hidden=false;
    });
    await page.locator('#accountGate a[href="./support.html"]').tap();
    await page.waitForURL('**/support.html');
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('day and week task toggles reclaim vertical space, keep data local and preserve real calendar drag/drop',async()=>{
  const {page,context,errors}=await open(390,844,true);
  try {
    const getHeight=prefix=>page.locator('#'+prefix+'WeekBody').evaluate(e=>e.clientHeight);
    const tasksBefore=await page.evaluate(()=>window.AppDataStorage.getItem('todoStopwatch:someday:v1'));
    for (const [tab,prefix] of [['daily','calendar'],['weekly','weekly']]) {
      await switchTab(page,tab);
      const button=page.locator('#'+prefix+'TaskVisibilityBtn');
      const box=page.locator('#'+prefix+'UnplannedBox');
      assert.equal(await button.textContent(),'タスク OFF');
      assert.equal(await box.isVisible(),false);
      assert.equal(await page.locator('#'+prefix+'UnscheduledRow').isVisible(),false);
      const off=await getHeight(prefix);
      await button.tap();
      await box.waitFor({state:'visible'});
      assert.equal(await button.getAttribute('aria-pressed'),'true');
      assert(off-await getHeight(prefix)>=50,tab+' did not reclaim at least 50px');
      const root=page.locator('#'+prefix+'UnplannedList [data-someday-id="r"]');
      await root.tap();
      await page.locator('#'+prefix+'SubtaskBox').waitFor();
      assert.equal(await page.locator('#'+prefix+'SomedayExpandAllBtn').count(),0);
      await page.locator('#'+prefix+'SubtaskBox .drilldown-close-btn').tap();
      await page.locator('#'+prefix+'SubtaskBox').waitFor({state:'hidden'});
      assert.equal(await page.locator('#'+prefix+'SubtaskBox').isVisible(),false);
      assert.equal(await page.locator('#'+prefix+'SomedayTree').isVisible(),false);
      await button.tap();
      assert.equal(await box.isVisible(),false);
      assert.equal(await getHeight(prefix),off);
    }
    assert.equal(await page.evaluate(()=>window.AppDataStorage.getItem('todoStopwatch:someday:v1')),tasksBefore);
    await switchTab(page,'daily');
    await page.locator('#calendarTaskVisibilityBtn').tap();
    await page.reload();
    await page.locator('.tab-daily.active').waitFor();
    assert.equal(await page.locator('#calendarTaskVisibilityBtn').textContent(),'タスク ON');
    assert.equal(await page.locator('#weeklyTaskVisibilityBtn').textContent(),'タスク OFF');
    const source=page.locator('#calendarUnplannedList [data-someday-id="r"]');
    await source.waitFor();
    const r=await source.boundingBox();
    const dest=await page.locator('#calendarWeekBody').boundingBox();
    const target=await page.locator('#calendarWeekGrid .calendar-day-col').boundingBox();
    const x=target.x+target.width/2, y=dest.y+Math.min(90,dest.height/2);
    await page.mouse.move(r.x+r.width/2,r.y+r.height/2);
    await page.mouse.down();
    await page.mouse.move(r.x+r.width/2,y,{steps:8});
    await page.mouse.move(x,y,{steps:8});
    await page.mouse.up();
    await page.locator('#calendarWeekGrid .cal-plan-block').waitFor();
    assert.equal(await page.locator('#calendarWeekGrid .cal-plan-block').count(),1);
    assert.equal(await page.locator('#calendarWeekGrid .cal-plan-block').getAttribute('data-planner-ink'),'green');
    await page.locator('#calendarTaskVisibilityBtn').tap();
    assert.equal(await page.locator('#calendarWeekGrid .cal-plan-block').count(),1);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

async function verifyTaskTrayPlacementReadout(engine){
  const tasks=[{id:'day-someday',label:'日いつか',parentId:null},{id:'week-someday',label:'週いつか',parentId:null}];
  const {page,context,errors}=await open(390,844,true,'light',tasks,engine);
  try{
    const today=await todayInfo(page);
    const addDays=(date,n)=>{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
    const monday=addDays(today.weekly,7),tuesday=addDays(monday,1);
    const item=label=>({label,elapsedMs:0,running:false,startedAt:null,planId:null,showOnMonthly:false,priority:false,completed:false});
    await context.addInitScript(({monday,weekTask,dayTask,today})=>{
      if(localStorage.getItem('readout-fixture-ready'))return;
      localStorage.setItem('readout-fixture-ready','1');
      const prefix='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(prefix+'thisWeekTasks:v1',JSON.stringify({[monday]:[weekTask]}));
      localStorage.setItem(prefix+'drafts:v1',JSON.stringify({[monday]:[dayTask]}));
      const state={day:today,items:[{...dayTask,label:'日繰越',priority:true,carryoverFrom:today}],sidework:{...dayTask,label:'割込'},interrupt:{...dayTask,label:'割込対応'},chore:{...dayTask,label:'予定外'},segments:[],completedTaskHistory:[],taskTimers:[]};
      localStorage.setItem(prefix+'v6',JSON.stringify(state));
      localStorage.setItem('todoStopwatch:weeklyWeekendVisible:v1','0');
    },{monday,weekTask:{label:'週今週中'},dayTask:item('週当日中'),today:today.daily});
    await page.reload();
    const add=async(selector,label)=>{
      await page.locator(selector).tap();
      await page.locator('#nameModalInput').fill(label);
      await page.locator('#nameModalOk').tap();
    };
    const readout=page.locator('#planDrawReadout');
    const dateLabel=date=>{const d=new Date(date+'T12:00:00Z');return (d.getUTCMonth()+1)+'/'+d.getUTCDate()+'('+['日','月','火','水','木','金','土'][d.getUTCDay()]+')';};
    const hm=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
    const point=async(prefix,date,minute)=>page.evaluate(({prefix,date,minute})=>{
      const col=document.querySelector('#'+prefix+'WeekGrid .calendar-day-col[data-date="'+date+'"]');
      const r=col.getBoundingClientRect();
      return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+minute*2/3)};
    },{prefix,date,minute});
    const readPlans=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1')||'{}'));
    const assertAt=async(prefix,date,minute,p,label)=>{
      await readout.waitFor({state:'visible'});
      assert.equal(await page.locator('#planDrawReadoutDate').textContent(),dateLabel(date));
      assert.equal(await page.locator('#planDrawReadoutTime').textContent(),hm(minute)+'〜'+hm(minute+30));
      const preview=page.locator('#'+prefix+'WeekGrid .cal-plan-preview');
      assert.equal(await preview.textContent(),label);
      assert.equal(await preview.evaluate(e=>e.parentElement.dataset.date),date);
      assert.equal(await preview.evaluate(e=>parseFloat(e.style.top)),minute*2/3);
      assert.equal(await readout.evaluate((e,p)=>{
        const r=e.getBoundingClientRect(),v=window.visualViewport;
        return r.left>=v.offsetLeft&&r.right<=v.offsetLeft+v.width+1&&r.top>=v.offsetTop&&r.bottom<=v.offsetTop+v.height+1&&
          (r.bottom<=p.y-40||r.top>=p.y+40)&&getComputedStyle(e).pointerEvents==='none';
      },p),true);
    };
    const drag=async({prefix,source,label,firstDate,finalDate=firstDate,minute,checkLeave=false,cancel=false})=>{
      await page.locator('#'+prefix+'WeekBody').evaluate(e=>e.scrollTop=330);
      await source.waitFor({state:'visible'});
      const from=await source.boundingBox();
      const dest=await point(prefix,firstDate,minute);
      const x=from.x+from.width/2,y=from.y+from.height/2;
      const old=await readPlans();
      await page.mouse.move(x,y);
      await page.mouse.down();
      // Lift vertically first; horizontal motion in a task tray is scrolling.
      await page.mouse.move(x,y+Math.sign(dest.y-y)*20,{steps:3});
      await page.mouse.move(dest.x,dest.y,{steps:6});
      await assertAt(prefix,firstDate,minute,dest,label);
      assert.deepEqual(await readPlans(),old);
      if(checkLeave){
        await page.mouse.move(8,dest.y,{steps:4});
        await readout.waitFor({state:'hidden'});
        assert.equal(await page.locator('#'+prefix+'WeekGrid .cal-plan-preview').count(),0);
        await page.mouse.move(dest.x,dest.y,{steps:4});
        await assertAt(prefix,firstDate,minute,dest,label);
      }
      const final=await point(prefix,finalDate,minute+15);
      await page.mouse.move(final.x,final.y,{steps:5});
      await assertAt(prefix,finalDate,minute+15,final,label);
      if(cancel)await page.evaluate(()=>document.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true})));
      await page.mouse.up();
      await readout.waitFor({state:'hidden'});
      assert.equal(await page.locator('#'+prefix+'WeekGrid .cal-plan-preview').count(),0);
      assert.equal(await page.locator('.drag-ghost').count(),0);
      if(cancel){
        assert.deepEqual(await readPlans(),old);
        assert.equal(await source.isVisible(),true);
      }else{
        const plans=await readPlans();
        const saved=plans[finalDate].find(p=>p.label===label);
        assert.deepEqual([saved.startMin,saved.endMin,saved.plannerKind],[minute+15,minute+45,'task']);
        const rendered=page.locator('#'+prefix+'WeekGrid .calendar-day-col[data-date="'+finalDate+'"] .cal-plan-name').filter({hasText:'◦'+label});
        assert.equal(await rendered.count(),1,'newly scheduled task shows the marker without changing the saved label');
        assert.equal(await source.count(),0);
      }
    };
    await switchTab(page,'daily');
    await page.locator('#calendarTaskVisibilityBtn').tap();
    await add('#calendarUnscheduledRow button[aria-label="今日中のタスクを追加"]','日今日中');
    await add('#calendarThisWeekAddBtn','日今週中');
    const daily=[
      ['#calendarUnplannedList [data-someday-id="day-someday"]','日いつか'],
      ['#calendarThisWeekList button.cal-unplanned-chip','日今週中'],
      ['#calendarUnscheduledRow .cal-unscheduled-row','日今日中'],
      ['#calendarPriorityList button.cal-unplanned-chip','日繰越']
    ];
    // Cancelling from both independently implemented drag paths leaves the task untouched.
    for(const [selector,label] of daily.slice(0,2)){
      const source=page.locator(selector).filter({hasText:label});
      await drag({prefix:'calendar',source,label,firstDate:today.daily,minute:600,checkLeave:true,cancel:true});
    }
    await switchTab(page,'tasklist',false);
    const startTimer=list(page).getByRole('button',{name:'日いつかの計測を開始',exact:true});
    await startTimer.click();
    await page.waitForTimeout(1100);
    await list(page).getByRole('button',{name:'日いつかの計測を停止',exact:true}).click();
    const timerBefore=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')).taskTimers.find(t=>t.label==='日いつか'));
    await switchTab(page,'daily',false);
    for(const [selector,label] of daily){
      const source=page.locator(selector).filter({hasText:label});
      await drag({prefix:'calendar',source,label,firstDate:today.daily,minute:600});
    }
    const stateAfter=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    assert(stateAfter.items.some(it=>it.label==='日いつか'&&it.planId&&it.taskTimerId===timerBefore.id));
    assert.equal(stateAfter.taskTimers.find(t=>t.id===timerBefore.id).elapsedMs,timerBefore.elapsedMs);
    await switchTab(page,'weekly');
    await page.locator('#weeklyNextBtn').tap();
    await page.locator('#weeklyTaskVisibilityBtn').tap();
    for(const [selector,label,finalDate] of [
      ['#weeklyUnplannedList [data-someday-id="week-someday"]','週いつか',tuesday],
      ['#weeklyThisWeekList button.cal-unplanned-chip','週今週中',tuesday],
      ['#weeklyUnscheduledRow .cal-unscheduled-row','週当日中',monday]
    ]){
      const source=page.locator(selector).filter({hasText:label});
      await drag({prefix:'weekly',source,label,firstDate:monday,finalDate,minute:600,checkLeave:true});
    }
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}

test('task tray placement shows date and matching drop time in daily and five-day weekly views',async()=>{
  await verifyTaskTrayPlacementReadout(browser);
});

test('WebKit mobile: task tray placement readout follows time and day and clears on cancel',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{await verifyTaskTrayPlacementReadout(engine);}finally{await engine.close();}
});

test('weekly task parents expand and collapse individually without global controls',async()=>{
  const {page,context,errors}=await open(390,844,true);
  try{
    const {weekly}=await todayInfo(page);
    await page.evaluate(week=>{
      window.AppDataStorage.setItem('todoStopwatch:thisWeekTasks:v1',JSON.stringify({
        [week]:[{label:'今週の親',memo:'',children:[
          {id:'week-a',label:'今週の子',parentId:null},
          {id:'week-aa',label:'今週の孫',parentId:'week-a'}
        ]},{label:'今週の単独',memo:''}]
      }));
    },weekly);
    await page.reload();
    await switchTab(page,'weekly');
    await page.locator('#weeklyTaskVisibilityBtn').tap();
    await page.locator('#weeklyThisWeekList').getByText('今週の親',{exact:true}).tap();
    await page.locator('#weeklyThisWeekDrilldown').waitFor();
    assert.equal(await page.locator('#weeklyThisWeekExpandAllBtn').count(),0);
    assert.equal(await page.locator('#weeklyUnplannedBox').isVisible(),true);
    await page.locator('#weeklyThisWeekDrilldown').getByText('今週の孫',{exact:true}).waitFor();
    await page.locator('#weeklyThisWeekDrilldown .drilldown-close-btn').tap();
    await page.locator('#weeklyThisWeekDrilldown').waitFor({state:'hidden'});
    assert.equal(await page.locator('#weeklyThisWeekList').getByText('今週の孫',{exact:true}).count(),0);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

async function verifyWeeklyChildCreation(engine) {
  const {page,context,errors}=await open(390,844,true,'light',[],engine);
  try {
    const {daily,weekly}=await todayInfo(page);
    const familyName='今週の新しい親';
    const saved=()=>page.evaluate(week=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:thisWeekTasks:v1')||'{}')[week]||[],weekly);
    const name=async label=>{
      await page.locator('#nameModalInput').fill(label);
      await page.locator('#nameModalOk').click();
      await page.locator('#nameModal').waitFor({state:'hidden'});
    };
    const addChild=async(label,title)=>{
      await modal(page).waitFor();
      await page.locator('#somedayChoiceAddChildBtn').tap();
      assert.equal(await page.locator('#nameModalTitle').textContent(),title);
      await name(label);
    };
    const changeLayout=async()=>{
      await page.locator('#calendarMoreBtn').tap();
      await page.locator('#dailyLayoutToggleBtn').tap();
      await page.locator('#calendarMorePanel').waitFor({state:'hidden'});
    };
    const root=prefix=>page.locator('#'+prefix+'ThisWeekList').getByText(familyName,{exact:true});
    const drill=prefix=>page.locator('#'+prefix+'ThisWeekDrilldown');
    const openFamily=async prefix=>{
      if(!await drill(prefix).isVisible())await root(prefix).tap();
      await drill(prefix).waitFor();
    };
    // Create the root and first child directly in the task page.
    await list(page).getByRole('button',{name:'今週中のタスクを追加'}).tap();
    await name(familyName);
    await chip(page,familyName).tap();
    await modal(page).waitFor();
    await page.locator('#somedayChoiceWorkflowBtn').tap();
    await page.locator('#taskWorkflowWaiting').check();
    await page.locator('#taskWorkflowSteps input[type=text]').fill('家系の次タスク');
    await page.locator('#taskWorkflowSave').tap();
    await chip(page,familyName).tap();
    await addChild('新しい子','子タスク名を入力');
    await chip(page,'新しい子').waitFor();
    // Add a second direct child and grandchild while using the alternate daily layout.
    await switchTab(page,'daily');
    await changeLayout();
    await openFamily('calendar');
    await root('calendar').tap();
    await addChild('二番目の子','子タスク名を入力');
    await drill('calendar').getByText('二番目の子',{exact:true}).waitFor();
    await drill('calendar').getByText('新しい子',{exact:true}).tap();
    await addChild('新しい孫','孫タスク名を入力');
    await drill('calendar').getByText('新しい孫',{exact:true}).waitFor();
    // Original daily layout: add a great-grandchild from the open tree.
    await changeLayout();
    if((await page.locator('#calendarTaskVisibilityBtn').textContent())==='タスク OFF')await page.locator('#calendarTaskVisibilityBtn').tap();
    await openFamily('calendar');
    await drill('calendar').getByText('新しい孫',{exact:true}).tap();
    await addChild('新しいひ孫','ひ孫タスク名を入力');
    await drill('calendar').getByText('新しいひ孫',{exact:true}).waitFor();
    // Weekly view: a great-grandchild can now have its own child.
    await switchTab(page,'weekly');
    if((await page.locator('#weeklyTaskVisibilityBtn').textContent())==='タスク OFF')await page.locator('#weeklyTaskVisibilityBtn').tap();
    await openFamily('weekly');
    await drill('weekly').getByText('新しいひ孫',{exact:true}).tap();
    await modal(page).waitFor();
    assert.equal(await page.locator('#somedayChoiceAddChildBtn').isVisible(),true);
    await page.locator('#somedayChoiceEditBtn').tap();
    await name('変更したひ孫');
    await drill('weekly').getByText('変更したひ孫',{exact:true}).waitFor();
    await drill('weekly').getByText('変更したひ孫',{exact:true}).tap();
    await addChild('第4階層','子タスク名を入力');
    await drill('weekly').getByText('第4階層',{exact:true}).waitFor();
    const [item]=await saved();
    const [child,second,grand,great,fourth]=item.children;
    assert.deepEqual(item.children.map(c=>c.label),['新しい子','二番目の子','新しい孫','変更したひ孫','第4階層']);
    assert.deepEqual(item.children.map(c=>c.parentId),[null,null,child.id,grand.id,great.id]);
    assert.equal(new Set(item.children.map(c=>c.id)).size,5);
    // Confirm the actual stored tree survives reload.
    await page.reload();
    await switchTab(page,'tasklist');
    assert.deepEqual((await saved())[0].children,item.children);
    // A descendant's child-count badge participates in its accessible
    // name. Match the exact visible label, not that combined name.
    const savedFamily=list(page).locator('.tasklist-family-block').filter({hasText:familyName});
    for(const label of [familyName,child.label,second.label,grand.label,great.label,fourth.label])await savedFamily.getByText(label,{exact:true}).waitFor();
    // Drag the parent from the alternate daily tray into the time grid.
    await switchTab(page,'daily');
    await changeLayout();
    const task=root('calendar');
    await task.scrollIntoViewIfNeeded();
    const r=await task.boundingBox();
    const time=await page.locator('#calendarWeekBody').boundingBox();
    const col=await page.locator('#calendarWeekGrid .calendar-day-col').boundingBox();
    const x=col.x+col.width/2, y=time.y+Math.min(95,time.height/2);
    await page.mouse.move(r.x+r.width/2,r.y+r.height/2);
    await page.mouse.down();
    await page.mouse.move(x,r.y+r.height/2,{steps:10});
    await page.mouse.move(x,y,{steps:10});
    await page.mouse.up();
    await page.locator('#calendarWeekGrid .cal-plan-block').filter({hasText:familyName}).waitFor();
    const plans=await page.evaluate(date=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1'))[date],daily);
    assert.deepEqual(plans.find(p=>p.label===familyName).children,item.children);
    assert.deepEqual(plans.find(p=>p.label===familyName).flow,item.flow);
    assert.equal(item.flow.waiting,true);
    assert.equal(item.flow.next[0].label,'家系の次タスク');
    assert.equal((await saved()).length,0);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('weekly task parents: weekly child creation works on task, daily arrangements and weekly pages and moves the tree to a plan',async()=>{await verifyWeeklyChildCreation(browser);});
test('WebKit weekly task parents: weekly child creation works across pages and moves the tree to a plan',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyWeeklyChildCreation(engine);}finally{await engine.close();}
});

test('paper ink can be reverted without modifying any task or plan data',async()=>{
  for(const scheme of ['light','dark']){
    const {page,context,errors}=await open(390,740,true,scheme);
    try{
      const root=chip(page,family[0].label), child=chip(page,family[1].label);
      const colors=()=>root.evaluate(e=>({border:getComputedStyle(e).borderTopColor,ink:getComputedStyle(e).color,root:getComputedStyle(document.documentElement).getPropertyValue('--planner-green').trim()}));
      assert.equal(await page.locator('html').getAttribute('data-planner-colors'),'paper');
      const paper=await colors();
      const inks=await page.evaluate(()=>Object.fromEntries(['pencil','green','red','blue','black'].map(k=>[k,getComputedStyle(document.documentElement).getPropertyValue('--planner-'+k).trim()])));
      assert.deepEqual(inks,scheme==='light'?
        {pencil:'#626262',green:'#007740',red:'#c81820',blue:'#17499d',black:'#222222'}:
        {pencil:'#bfc0c2',green:'#5bdc96',red:'#ff868a',blue:'#8cb9ff',black:'#f1f1f1'});

      const tasksBefore=await page.evaluate(()=>window.AppDataStorage.getItem('todoStopwatch:someday:v1'));
      await switchTab(page,'settings');
      await page.getByText('表示設定',{exact:true}).tap();
      await page.locator('#plannerColorsToggle').uncheck();
      await switchTab(page,'tasklist');
      assert.equal(await page.locator('html').getAttribute('data-planner-colors'),'classic');
      assert.notEqual((await colors()).border,paper.border);
      assert.equal(await page.evaluate(()=>window.AppDataStorage.getItem('todoStopwatch:someday:v1')),tasksBefore);
      await page.reload();
      await page.locator('.tab-tasklist.active').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-planner-colors'),'classic');
      await switchTab(page,'settings');
      const toggle=page.locator('#plannerColorsToggle');
      if(!await toggle.isVisible())await page.getByText('表示設定',{exact:true}).tap();
      await toggle.check();
      await switchTab(page,'tasklist');
      assert.equal((await colors()).border,paper.border);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  }
});

test('all daily and weekly task trays use green ink, including unscheduled rows',async()=>{
  for(const scheme of ['light','dark']){
    const {page,context,errors}=await open(390,844,true,scheme);
    try{
      const green=scheme==='light'?'rgb(0, 119, 64)':'rgb(91, 220, 150)';
      // Seed the task categories directly: this test checks color styles;
      // actual touch creation and placement are exercised separately.
      await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
      const {daily,weekly}=await todayInfo(page);
      const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
      const item=(label,priority=false)=>({label,priority,...(priority?{carryoverFrom:daily}:{}),planId:null,elapsedMs:0,running:false,startedAt:null,showOnMonthly:false,completed:false});
      state.items=[item('今日中の色テスト'),item('最優先の色テスト',true)];
      await context.addInitScript(({state,weekly})=>{
        if(localStorage.getItem('ink-fixture-initialized'))return;
        localStorage.setItem('ink-fixture-initialized','1');
        const prefix='todoStopwatch:profile:v1:guest:todoStopwatch:';
        localStorage.setItem(prefix+'v6',JSON.stringify(state));
        localStorage.setItem(prefix+'thisWeekTasks:v1',JSON.stringify({[weekly]:[{label:'今週中の色テスト'}]}));
      },{state,weekly});
      await page.reload();
      await chip(page,'今週中の色テスト').waitFor();
      const ink=async(locator)=>{
        await locator.waitFor({state:'visible'});
        return locator.evaluate(e=>({ink:getComputedStyle(e).color,border:getComputedStyle(e).borderTopColor}));
      };
      const checkTrays=async(tab,prefix)=>{
        await switchTab(page,tab);
        const toggle=page.locator('#'+prefix+'TaskVisibilityBtn');
        if(await toggle.getAttribute('aria-pressed')!=='true')await toggle.tap();
        const selectors=[
          '#'+prefix+'UnscheduledRow .cal-unscheduled-row',
          '#'+prefix+'ThisWeekList button.cal-unplanned-chip',
          '#'+prefix+'UnplannedList button.cal-unplanned-chip:not(.parent)'
        ];
        if(tab==='daily')selectors.push('#calendarPriorityList button.cal-unplanned-chip');
        for(const selector of selectors){
          const target=page.locator(selector).first();
          assert.deepEqual(await ink(target),{ink:green,border:green},tab+' '+selector);
        }
      };
      await checkTrays('daily','calendar');
      await checkTrays('weekly','weekly');
      await switchTab(page,'settings');
      await page.getByText('表示設定',{exact:true}).tap();
      await page.locator('#plannerColorsToggle').uncheck();
      for(const [tab,prefix] of [['daily','calendar'],['weekly','weekly']]){
        await switchTab(page,tab);
        const classic=await ink(page.locator('#'+prefix+'UnscheduledRow .cal-unscheduled-row').first());
        assert.notEqual(classic.ink,green);
        assert.notEqual(classic.border,green);
      }
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  }
});

test('paper completion fades appointments and keeps green task ink under graphite double strokes',async()=>{
  for(const scheme of ['light','dark']){
    const {page,context,errors}=await open(390,844,true,scheme,[]);
    try{
      const {daily}=await todayInfo(page);
      const inks=['pencil','red','blue','black','green'];
      const plans=inks.map((ink,i)=>({id:'completion-'+ink,label:'完了'+ink,plannerInk:ink,startMin:480+90*i,endMin:540+90*i,
        ...(ink==='red'?{beforeBufferMin:10,afterBufferMin:10}:{}),
        ...(ink==='green'?{children:[{id:'done-child',parentId:null,label:'完了した子タスク',done:true}]}:{})}));
      plans.push({id:'completion-active',label:'未完了タスク',plannerKind:'task',startMin:930,endMin:990});
      // A fresh guest saves its initial state asynchronously. Wait for it before seeding.
      await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
      const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
      state.items=plans.map((p,i)=>({label:p.label,elapsedMs:0,running:false,startedAt:null,planId:p.id,
        showOnMonthly:i===1||i===4,priority:false,completed:i<5}));
      state.items.push({label:'完了した時間未定タスク',elapsedMs:0,running:false,startedAt:null,planId:null,
        showOnMonthly:false,priority:false,completed:true});
      // The app persists its in-memory state on beforeunload. Seed only at the
      // next document initialization, after that save, and never on later reloads.
      await context.addInitScript(({daily,plans,state})=>{
        if(localStorage.getItem('completion-fixture-initialized'))return;
        localStorage.setItem('completion-fixture-initialized','1');
        localStorage.setItem('todoStopwatch:profile:v1:guest:todoStopwatch:v6',JSON.stringify(state));
        localStorage.setItem('todoStopwatch:profile:v1:guest:todoStopwatch:plans:v1',JSON.stringify({[daily]:plans}));
        for(const k of ['dailyArrowPlans','weeklyArrowPlans','dailySmartPlanTitles','smartPlanTitles'])localStorage.setItem('todoStopwatch:'+k+':v1','0');
      },{daily,plans,state});
      await page.reload();
      const graphite=scheme==='light'?'rgb(98, 98, 98)':'rgb(191, 192, 194)';
      const green=scheme==='light'?'rgb(0, 119, 64)':'rgb(91, 220, 150)';
      const decoration=loc=>loc.evaluate(e=>{const s=getComputedStyle(e);return {line:s.textDecorationLine,style:s.textDecorationStyle,stroke:s.textDecorationColor,color:s.color,opacity:s.opacity};});
      const double=async loc=>{const d=await decoration(loc);assert.equal(d.line,'line-through');assert.equal(d.style,'double');assert.equal(d.stroke,graphite);assert.equal(d.color,green);};
      const noLine=async loc=>assert.equal((await decoration(loc)).line,'none');
      const check=async(tab,gridId,arrow)=>{
        await switchTab(page,tab);
        const grid=page.locator(gridId);
        for(const ink of inks.slice(0,4)){
          const plan=grid.locator('.cal-plan-completed[data-planner-ink="'+ink+'"]');
          assert.equal(await plan.count(),1,tab+' '+ink);
          assert.equal((await decoration(plan)).opacity,'0.5');
          await noLine(plan);
          await noLine(plan.locator('.cal-plan-block-title'));
        }
        const done=grid.locator('.cal-plan-completed[data-planner-ink="green"]');
        assert.equal((await decoration(done)).opacity,'1');
        await noLine(done);
        const label=done.locator(arrow?'.smart-plan-primary':'.cal-plan-name').first();
        await double(label);
        await noLine(done.locator('.cal-plan-time'));
        const active=grid.locator('.cal-plan-block[data-planner-ink="green"]:not(.cal-plan-completed)');
        assert.equal((await decoration(active)).opacity,'1');
        await noLine(active.locator(arrow?'.smart-plan-primary':'.cal-plan-name').first());
        if(arrow){
          await noLine(done.locator('.plan-duration-arrow'));
          // The appointment arrow and buffer are faded with their parent.
          assert.equal(await grid.locator('.cal-plan-completed[data-planner-ink="red"] .plan-buffer-arrow').count(),1);
        }else{
          const buffers=grid.locator('.cal-plan-buffer-spine.planner-completed[data-planner-ink="red"]');
          assert.equal(await buffers.count(),3);
          assert((await buffers.evaluateAll(es=>es.map(e=>getComputedStyle(e).opacity))).every(v=>v==='0.5'));
        }
      };
      await check('daily','#calendarWeekGrid',false);
      await check('weekly','#weeklyWeekGrid',false);
      await switchTab(page,'tasklist');
      await double(page.locator('#tasklistUnifiedList .cal-plan-child-chip-done .cal-unplanned-chip-label'));
      await double(chip(page,'完了green').locator('.cal-unplanned-chip-label'));
      await double(chip(page,'完了した時間未定タスク').locator('.cal-unplanned-chip-label'));
      await switchTab(page,'task');
      await double(page.locator('#list .row-completed[data-planner-ink="green"] .row-input').first());
      const redRow=page.locator('#list .row-completed[data-planner-ink="red"]');
      assert.equal((await decoration(redRow)).opacity,'0.5');
      await noLine(redRow.locator('.row-input'));
      await switchTab(page,'monthly');
      const cell=page.locator('#monthlyWeeks .monthly-cell[data-date="'+daily+'"]');
      const greenEvent=cell.locator('.mc-event.planner-completed[data-planner-ink="green"]');
      if(await greenEvent.count())await double(greenEvent);
      const redEvent=cell.locator('.mc-event.planner-completed[data-planner-ink="red"]');
      assert.equal((await decoration(redEvent)).opacity,'0.5');
      await noLine(redEvent);
      await page.evaluate(()=>{
        for(const k of ['dailyArrowPlans','weeklyArrowPlans','dailySmartPlanTitles','smartPlanTitles'])localStorage.setItem('todoStopwatch:'+k+':v1','1');
      });
      await page.reload();
      await check('daily','#calendarWeekGrid',true);
      await check('weekly','#weeklyWeekGrid',true);
      await switchTab(page,'daily');
      const greenBlock=page.locator('#calendarWeekGrid .cal-plan-completed[data-planner-ink="green"]');
      await greenBlock.locator('.plan-arrow-label').tap();
      const complete=page.locator('#calendarDetail .cal-plan-complete');
      assert.equal(await complete.textContent(),'完了を取り消す');
      await complete.tap();
      assert.equal(await greenBlock.count(),0);
      const restored=page.locator('#calendarWeekGrid .cal-plan-block[title="完了green"]');
      await noLine(restored.locator('.smart-plan-primary'));
      assert.equal(await complete.textContent(),'完了');
      await complete.tap();
      await double(greenBlock.locator('.smart-plan-primary'));
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  }
});

test('elapsed appointments fade at end time without completing green tasks or rebuilding the grid', async()=>{
  const {page,context,errors}=await open(390,844,true,'light',[]);
  try {
    const {daily}=await todayInfo(page);
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const plans=[
      {id:'elapsed-pencil',label:'終了境界の予定',plannerInk:'pencil',startMin:570,endMin:600,afterBufferMin:15},
      {id:'elapsed-red',label:'過ぎた赤い予定',plannerInk:'red',startMin:480,endMin:540},
      {id:'elapsed-blue',label:'これからの青い予定',plannerInk:'blue',startMin:615,endMin:645},
      {id:'elapsed-green',label:'未完了の緑タスク',plannerInk:'green',startMin:480,endMin:510}
    ];
    state.items=plans.map(p=>({label:p.label,elapsedMs:0,running:false,startedAt:null,planId:p.id,
      showOnMonthly:p.plannerInk==='pencil',priority:false,completed:false}));
    await context.addInitScript(({daily,plans,state})=>{
      if(localStorage.getItem('elapsed-fixture-initialized'))return;
      localStorage.setItem('elapsed-fixture-initialized','1');
      localStorage.setItem('todoStopwatch:profile:v1:guest:todoStopwatch:v6',JSON.stringify(state));
      localStorage.setItem('todoStopwatch:profile:v1:guest:todoStopwatch:plans:v1',JSON.stringify({[daily]:plans}));
      for(const k of ['dailyArrowPlans','weeklyArrowPlans','dailySmartPlanTitles','smartPlanTitles'])localStorage.setItem('todoStopwatch:'+k+':v1','0');
    },{daily,plans,state});
    await page.clock.setFixedTime(new Date(daily+'T09:59:59+09:00'));
    await page.reload();
    await switchTab(page,'daily');
    const grid=page.locator('#calendarWeekGrid');
    const plan=(ink,g=grid)=>g.locator('.cal-plan-block[data-planner-ink="'+ink+'"]');
    const details=loc=>loc.evaluate(el=>({elapsed:el.classList.contains('planner-elapsed'),completed:el.classList.contains('cal-plan-completed'),
      opacity:getComputedStyle(el).opacity,line:getComputedStyle(el).textDecorationLine}));
    const faded={elapsed:true,completed:false,opacity:'0.5',line:'none'};
    const active={elapsed:false,completed:false,opacity:'1',line:'none'};
    assert.deepEqual(await details(plan('pencil')),active);
    assert.deepEqual(await details(plan('red')),faded);
    assert.deepEqual(await details(plan('blue')),active);
    assert.deepEqual(await details(plan('green')),active);
    await plan('pencil').evaluate(e=>{window.elapsedFixtureNode=e;});
    await page.clock.setFixedTime(new Date(daily+'T10:00:00+09:00'));
    await page.waitForFunction(()=>document.querySelector('#calendarWeekGrid .cal-plan-block[data-planner-ink="pencil"]').classList.contains('planner-elapsed'));
    assert.deepEqual(await details(plan('pencil')),faded);
    assert.equal(await plan('pencil').evaluate(e=>e===window.elapsedFixtureNode),true,'keep the existing plan node at the clock boundary');
    const spines=grid.locator('.cal-plan-buffer-spine[data-planner-ink="pencil"]');
    assert.equal(await spines.count(),2);
    assert((await spines.evaluateAll(es=>es.map(e=>getComputedStyle(e).opacity))).every(v=>v==='0.5'));
    assert.deepEqual(await details(plan('green')),active);
    // A display-only change must never complete an item or add a history entry.
    const saved=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    assert(saved.items.filter(i=>i.planId?.startsWith('elapsed-')).every(i=>!i.completed));
    assert(!saved.completedTaskHistory?.some(i=>i.label==='終了境界の予定'));
    await switchTab(page,'weekly');
    const weekGrid=page.locator('#weeklyWeekGrid');
    assert.deepEqual(await details(plan('pencil',weekGrid)),faded);
    assert.deepEqual(await details(plan('green',weekGrid)),active);
    await switchTab(page,'monthly');
    const monthEvent=page.locator('#monthlyWeeks .monthly-cell[data-date="'+daily+'"] .mc-event[data-planner-ink="pencil"]');
    assert.equal(await monthEvent.evaluate(e=>e.classList.contains('planner-elapsed')&&getComputedStyle(e).opacity==='0.5'),true);
    // Re-render after moving a plan back into the future; no completion flag
    // survives because it was never stored. Arrow mode fades the whole arrow.
    await page.evaluate(()=>{
      for(const k of ['dailyArrowPlans','weeklyArrowPlans'])localStorage.setItem('todoStopwatch:'+k+':v1','1');
    });
    await page.clock.setFixedTime(new Date(daily+'T09:59:59+09:00'));
    await page.reload();
    await switchTab(page,'daily');
    assert.deepEqual(await details(plan('pencil')),active);
    assert.equal(await plan('pencil').locator('.plan-buffer-arrow').count(),1);
    await page.clock.setFixedTime(new Date(daily+'T10:00:00+09:00'));
    await page.waitForFunction(()=>document.querySelector('#calendarWeekGrid .cal-plan-block[data-planner-ink="pencil"]').classList.contains('planner-elapsed'));
    assert.deepEqual(await details(plan('pencil')),faded);
    assert.deepEqual(await details(plan('green')),active);
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
});

async function verifyTaskCompletionArchive(engine){
  const {page,context,errors}=await open(390,844,true,'light',[],engine);
  try{
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const {daily,weekly}=await todayInfo(page);
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const item=(label,priority=false,planId=null)=>({label,priority,...(priority?{carryoverFrom:daily}:{}),planId,elapsedMs:0,running:false,startedAt:null,showOnMonthly:false,completed:false});
    const labels=['最優先完了A','最優先完了B','今日中完了','予定内完了','予定の子完了','今週中完了','今週中の子完了','いつか完了','いつかの子完了'];
    state.items=[item('最優先前',true),item(labels[0],true),item(labels[1],true),item('最優先後',true),item(labels[2]),item('今日中未完了'),item(labels[3],false,'green-done-plan'),item('予定の親',false,'green-parent')];
    const plans=[{id:'green-done-plan',label:labels[3],plannerInk:'green',startMin:540,endMin:600},
      {id:'green-parent',label:'予定の親',plannerInk:'green',startMin:600,endMin:660,children:[{id:'plan-child',label:labels[4],parentId:null,done:false}]}];
    const weeklyTasks=[{label:labels[5]},{label:'今週中未完了'}, {label:'今週中の親',children:[{id:'week-child',label:labels[6],parentId:null,done:false},{id:'week-active-child',label:'今週中の子未完了',parentId:null,done:false}]}];
    const someday=[{id:'s-done',label:labels[7],parentId:null},{id:'s-active',label:'いつか未完了',parentId:null},
      {id:'s-parent',label:'いつかの親',parentId:null},{id:'s-child',label:labels[8],parentId:'s-parent'},{id:'s-active-child',label:'いつかの子未完了',parentId:'s-parent'}];
    await context.addInitScript(({daily,weekly,state,plans,weeklyTasks,someday})=>{
      if(localStorage.getItem('archive-fixture-initialized'))return;
      localStorage.setItem('archive-fixture-initialized','1');
      const prefix='todoStopwatch:profile:v1:guest:todoStopwatch:';
      for(const [key,value] of Object.entries({'v6':state,'plans:v1':{[daily]:plans},'thisWeekTasks:v1':{[weekly]:weeklyTasks},'someday:v1':someday}))localStorage.setItem(prefix+key,JSON.stringify(value));
      localStorage.setItem('todoStopwatch:dailyArrowPlans:v1','0');
    },{daily,weekly,state,plans,weeklyTasks,someday});
    await page.reload();
    await chip(page,labels[0]).waitFor();
    const activeList=page.locator('#tasklistUnifiedList');
    const archived=page.locator('#tasklistCompletedArchive');
    const read=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const checkDouble=async(label)=>{
      const c=chip(page,label);
      await c.waitFor();
      assert.equal(await c.locator('.cal-unplanned-chip-label').evaluate(e=>getComputedStyle(e).textDecorationStyle),'double',label);
      assert.equal(await c.locator('.cal-unplanned-chip-label').evaluate(e=>getComputedStyle(e).textDecorationLine),'line-through',label);
    };
    // Scroll a long task page to a stable location before starting a touch.
    // The browser's automatic scrolling and mobile gesture can otherwise
    // overlap; retain an event trace so a true missed press is diagnosable.
    await page.evaluate(()=>{
      window.archiveTapTrace=[];
      for(const name of ['pointerdown','pointerup','pointercancel','click'])document.addEventListener(name,e=>{
        const button=e.target.closest('button');
        window.archiveTapTrace.push([e.type,button?.getAttribute('aria-label')||button?.textContent||e.target.id||e.target.className,e.pointerType||'',document.getElementById('somedayChoiceModal').hidden]);
      },true);
    });
    const openChoice=async(label)=>{
      const c=chip(page,label);
      await c.scrollIntoViewIfNeeded();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await page.evaluate(()=>{window.archiveTapTrace=[];});
      await c.tap();
      try{await modal(page).waitFor();}
      catch(error){
        console.log('Archive tap failed:',label,JSON.stringify(await page.evaluate(()=>window.archiveTapTrace)));
        throw error;
      }
      assert.equal(await page.locator('#somedayChoiceTitle').textContent(),`「${label}」を編集`);
    };
    const complete=async(label)=>{
      await openChoice(label);
      await page.locator('#somedayChoiceCompleteBtn').tap();
      await checkDouble(label);
    };
    const beforePriority=await activeList.locator('button.cal-unplanned-chip').evaluateAll(es=>es.slice(0,4).map(e=>e.getAttribute('aria-label')));
    assert.deepEqual(beforePriority,['最優先前',labels[0],labels[1],'最優先後']);
    await complete(labels[0]); await complete(labels[1]);
    assert.deepEqual(await activeList.locator('button.cal-unplanned-chip').evaluateAll(es=>es.slice(0,4).map(e=>e.getAttribute('aria-label'))),beforePriority);
    for(const label of [labels[2],labels[5],labels[6],labels[7],labels[8]])await complete(label);
    // Undo the original-category completion, then complete it again; no duplicates.
    await openChoice(labels[8]);
    assert.equal(await page.locator('#somedayChoiceCompleteBtn').textContent(),'完了を取り消す');
    await page.locator('#somedayChoiceCompleteBtn').tap();
    assert.equal(await chip(page,labels[8]).evaluate(e=>e.classList.contains('planner-completed')),false);
    await complete(labels[8]);
    await switchTab(page,'daily');
    const grid=page.locator('#calendarWeekGrid');
    await grid.locator('.cal-plan-block').filter({hasText:labels[3]}).tap();
    await page.locator('#calendarDetail .cal-plan-complete').tap();
    await switchTab(page,'tasklist');
    await checkDouble(labels[3]);
    await openChoice(labels[4]);
    await page.locator('#somedayChoiceCompleteBtn').tap();
    await checkDouble(labels[4]);
    assert.equal(await archived.count(),0);
    assert.equal((await read()).completedTaskHistory.length,labels.length);
    // Reload on the same day preserves all nine marked entries and source positions.
    await page.reload();
    await chip(page,labels[0]).waitFor();
    for(const label of labels)await checkDouble(label);
    // Freeze Date on tomorrow without fast-forwarding UI timers; the real
    // existing 1-second rollover loop observes the date change.
    const now=await page.evaluate(()=>Date.now());
    const tomorrow=new Date(now+86400000);
    await page.clock.setFixedTime(tomorrow);
    await archived.waitFor({state:'visible'});
    const found=await archived.locator('.tasklist-archive-label').allTextContents();
    assert.deepEqual([...found].sort(),[...labels].sort());
    assert.equal(await archived.locator('details').count(),1);
    assert.equal(await archived.locator('details').getAttribute('data-completed-date'),daily);
    assert.equal(await archived.evaluate(e=>e.closest('#tasklistLogSection').previousElementSibling.id),'tasklistUnifiedList');
    for(const label of labels)assert.equal(await chip(page,label).count(),0,label);
    for(const label of ['最優先前','最優先後','今日中未完了','今週中未完了','いつか未完了','今週中の子未完了','いつかの子未完了'])await chip(page,label).waitFor();
    assert.equal(await archived.locator('.tasklist-archive-label').first().evaluate(e=>getComputedStyle(e).textDecorationStyle),'double');
    const saved=await read();
    assert.equal(saved.completedTaskHistory.length,labels.length);
    assert.notEqual(saved.day,daily);
    await page.reload();
    await archived.waitFor();
    assert.deepEqual((await archived.locator('.tasklist-archive-label').allTextContents()).sort(),[...labels].sort());
    assert.equal((await read()).completedTaskHistory.length,labels.length);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}

async function verifyInlineStopwatch(engine){
  const {page,context,errors}=await open(390,844,true,'light',[],engine);
  try{
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const {daily,weekly}=await todayInfo(page);
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const item=(label,priority=false,planId=null)=>({label,priority,...(priority?{carryoverFrom:daily}:{}),planId,elapsedMs:0,running:false,startedAt:null,showOnMonthly:false,completed:false});
    state.items=[item('優先',true),item('今日'),item('予定内',false,'green'),item('赤予定',false,'red')];
    state.items[1].elapsedMs=3000;
    const plans=[{id:'green',label:'予定内',plannerInk:'green',startMin:540,endMin:600,children:[{id:'pc',label:'予定内の子',parentId:null,done:false}]},
      {id:'red',label:'赤予定',plannerInk:'red',startMin:660,endMin:720,children:[{id:'rc',label:'赤予定の子',parentId:null,done:false}]}];
    const week=[{label:'今週',children:[{id:'wc',label:'今週の子',parentId:null,done:false}]}];
    const someday=[{id:'s',label:'いつか',parentId:null},{id:'sc',label:'いつかの子',parentId:'s'}];
    await context.addInitScript(({state,daily,weekly,plans,week,someday})=>{
      if(localStorage.getItem('inline-fixture'))return;
      localStorage.setItem('inline-fixture','1');
      const prefix='todoStopwatch:profile:v1:guest:todoStopwatch:';
      for(const [key,value] of Object.entries({'v6':state,'plans:v1':{[daily]:plans},'thisWeekTasks:v1':{[weekly]:week},'someday:v1':someday}))localStorage.setItem(prefix+key,JSON.stringify(value));
    },{state,daily,weekly,plans,week,someday});
    await page.reload();
    const start=label=>list(page).getByRole('button',{name:label+'の計測を開始',exact:true});
    const stop=label=>list(page).getByRole('button',{name:label+'の計測を停止',exact:true});
    const read=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const labels=['優先','今日','予定内','予定内の子','赤予定の子','今週','今週の子','いつか','いつかの子'];
    for(const label of labels)await start(label).waitFor();
    assert.equal(await start('赤予定').count(),0);
    assert.equal(await page.locator('#tasklistTimerDetails').isVisible(),false);
    assert.equal(await start('今日').locator('.tasklist-stopwatch-time').textContent(),'00:03');
    for(const label of labels){
      await start(label).tap();
      await stop(label).waitFor();
      assert.equal((await read()).taskTimers.filter(t=>t.running).length,1);
    }
    const timerId=(await read()).taskTimers.find(t=>t.label==='いつかの子').id;
    await page.waitForTimeout(1100);
    await stop('いつかの子').tap();
    const before=(await read()).taskTimers.find(t=>t.id===timerId).elapsedMs;
    assert(before>=1000);
    await start('いつかの子').tap();
    await page.waitForTimeout(1100);
    await chip(page,'いつかの子').tap();
    await modal(page).waitFor();
    await page.locator('#somedayChoiceCompleteBtn').tap();
    assert.equal(await start('いつかの子').count(),0);
    assert.equal(await stop('いつかの子').count(),0);
    const done=chip(page,'いつかの子').locator('..').locator('.tasklist-stopwatch-time');
    assert.notEqual(await done.textContent(),'00:00');
    const record=(await read()).taskTimers.find(t=>t.id===timerId);
    assert(record.completed&&!record.running&&record.elapsedMs>before&&record.tasklistCompletionId);
    await page.reload();
    assert.equal(await chip(page,'いつかの子').locator('..').locator('.tasklist-stopwatch.completed').count(),1);
    await page.clock.setFixedTime(new Date((await page.evaluate(()=>Date.now()))+86400000));
    const group=page.locator('#tasklistCompletedArchive details[data-completed-date="'+daily+'"]');
    await group.waitFor();
    assert.equal(await group.locator('.tasklist-archive-row').filter({hasText:'いつかの子'}).locator('.tasklist-log-duration').count(),1);
    assert.equal((await read()).taskTimers.length,0);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('inline stopwatch supports every green task, exclusive running, completion and midnight history',async()=>{await verifyInlineStopwatch(browser);});
test('WebKit inline stopwatch supports every green task and midnight history',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyInlineStopwatch(engine);}finally{await engine.close();}
});

test('task page completion archive preserves source placement, undo and midnight rollover',async()=>{
  await verifyTaskCompletionArchive(browser);
});
test('WebKit task page completion archive preserves source placement and midnight rollover',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{await verifyTaskCompletionArchive(engine);}finally{await engine.close();}
});

async function verifyUnifiedTaskLog(engine){
  const {page,context,errors}=await open(390,740,true,'light',[],engine);
  try{
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const {daily}=await todayInfo(page);
    const day=offset=>{const d=new Date(daily+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+offset);return d.toISOString().slice(0,10);};
    const yesterday=day(-1),older=day(-2);
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    state.items=[
      {label:'今日の作業',priority:false,planId:null,elapsedMs:3000,running:false,startedAt:null,completed:false,showOnMonthly:false},
      {label:'今日の完了',priority:false,planId:null,elapsedMs:60000,running:false,startedAt:null,completed:true,tasklistCompletionId:'today-done',tasklistCompletedOn:daily,showOnMonthly:false}
    ];
    state.completedTaskHistory=[
      {id:'done',date:yesterday,label:'完了した作業'},
      {id:'legacy',date:yesterday,label:'同名の旧記録'},
      {id:'today-done',date:daily,label:'今日の完了'}
    ];
    const history=[
      {date:yesterday,totalMs:900000,items:[
        {label:'完了した作業',elapsedMs:600000,completionId:'done'},
        {label:'未完了の作業時間',elapsedMs:240000},
        {label:'同名の旧記録',elapsedMs:60000}
      ],segments:[]},
      {date:older,totalMs:120000,items:[{label:'計測だけの過去記録',elapsedMs:120000}],segments:[]}
    ];
    await context.addInitScript(({state,history})=>{
      if(localStorage.getItem('merged-log-fixture'))return;
      localStorage.setItem('merged-log-fixture','1');
      const prefix='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(prefix+'v6',JSON.stringify(state));
      localStorage.setItem(prefix+'history:v1',JSON.stringify(history));
      localStorage.setItem('todoStopwatch:lastPage:v1','5'); // previous release's log page
    },{state,history});
    await page.reload();
    await page.locator('.tab-tasklist.active').waitFor();
    assert.equal(await page.locator('.tab-btn').count(),6);
    assert.equal(await page.locator('#pagesTrack > .page').count(),5);
    assert.equal(await page.locator('#tasklistTimerDetails').isVisible(),false);
    assert.equal(await page.evaluate(()=>localStorage.getItem('todoStopwatch:lastPage:v1')),'1');
    const archive=page.locator('#tasklistCompletedArchive');
    await archive.waitFor();
    assert.equal(await archive.locator('details').count(),2);
    const group=archive.locator('details[data-completed-date="'+yesterday+'"]');
    assert.equal(await group.locator('summary .tasklist-log-duration').textContent(),'00:15:00');
    assert.match(await group.locator('summary').textContent(),/2件完了/);
    assert.equal(await group.locator('.tasklist-archive-row').count(),2);
    assert.equal(await group.locator('.tasklist-archive-row').filter({hasText:'完了した作業'}).locator('.tasklist-log-duration').textContent(),'00:10:00');
    assert.equal(await group.locator('.tasklist-work-log-row').count(),2);
    assert.equal(await group.locator('.tasklist-work-log-row').filter({hasText:'未完了の作業時間'}).evaluate(e=>getComputedStyle(e).textDecorationLine),'none');
    // An old label-only record must not silently be assigned to a completion.
    assert.equal(await group.locator('.tasklist-archive-row').filter({hasText:'同名の旧記録'}).locator('.tasklist-log-duration').count(),0);
    assert.equal(await group.locator('.tasklist-work-log-row').filter({hasText:'同名の旧記録'}).count(),1);
    const previous=archive.locator('details[data-completed-date="'+older+'"]');
    assert.equal(await previous.evaluate(e=>e.open),false);
    await previous.locator('summary').tap();
    await previous.getByText('計測だけの過去記録').waitFor();
    await chip(page,'今日の完了').waitFor();
    assert.equal(await chip(page,'今日の完了').locator('.cal-unplanned-chip-label').evaluate(e=>getComputedStyle(e).textDecorationStyle),'double');
    assert.equal(await archive.locator('details[data-completed-date="'+daily+'"]').count(),0);
    await switchTab(page,'task');
    await page.locator('#openHistoryBtn').tap();
    await page.locator('#historyModal').waitFor();
    await page.locator('#historyModalClose').tap();
    // The entire view has no duplicate timer list.
    assert.equal(await page.locator('#tasklistTimerDetails').isVisible(),false);
    await page.locator('#tasklistLogJumpBtn').tap();
    await chip(page,'今日の作業').tap();
    await page.locator('#somedayChoiceEditBtn').tap();
    await page.locator('#nameModalInput').fill('今日の作業・変更');
    await page.locator('#nameModalOk').tap();
    await chip(page,'今日の作業・変更').waitFor();
    await chip(page,'今日の作業・変更').tap();
    await page.locator('#somedayChoiceEditBtn').tap();
    await page.locator('#nameModalInput').fill('今日の作業');
    await page.locator('#nameModalOk').tap();
    await chip(page,'今日の作業').waitFor();
    // A day rollover merges newly archived timer time with the exact completed task.
    await page.clock.setFixedTime(new Date((await page.evaluate(()=>Date.now()))+86400000));
    const newDay=archive.locator('details[data-completed-date="'+daily+'"]');
    await newDay.waitFor();
    assert.equal(await newDay.locator('.tasklist-archive-row').filter({hasText:'今日の完了'}).locator('.tasklist-log-duration').textContent(),'00:01:00');
    assert.equal(await newDay.locator('.tasklist-work-log-row').filter({hasText:'今日の作業'}).count(),1);
    assert.equal(await chip(page,'今日の作業').count(),1);
    assert.equal(await chip(page,'今日の完了').count(),0);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('unified task log merges dates and exact completion IDs, migrates the old tab and retires standalone controls',async()=>{
  await verifyUnifiedTaskLog(browser);
});
test('WebKit unified task log merges dates and preserves old records',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{await verifyUnifiedTaskLog(engine);}finally{await engine.close();}
});

test('paper timeline uses a clock-aligned half-hour grid and reversible local preference',async()=>{
  for(const scheme of ['light','dark']){
    const {page,context,errors}=await open(390,740,true,scheme,[]);
    try {
      assert.equal(await page.locator('html').getAttribute('data-planner-timeline'),'paper');
      await switchTab(page,'settings');
      // A non-whole-hour start is important: the rules must not shift to :15 and :45.
      await page.getByText('表示時間帯',{exact:true}).tap();
      await page.locator('#calendarHourRangeStartHour').selectOption('7');
      await page.locator('#calendarHourRangeStartMinute').selectOption('15');
      await page.locator('#calendarHourRangeEndHour').selectOption('23');
      const storageKey='todoStopwatch:calendarHourRange:v1';
      const rangeBefore=await page.evaluate(key=>window.AppDataStorage.getItem(key),storageKey);
      assert.deepEqual(JSON.parse(rangeBefore),{startMin:435,endMin:1380});
      const checkGrid=async(tab,hoursId,gridId)=>{
        await switchTab(page,tab);
        const hour=page.locator(hoursId+' .cal-hour-label').first();
        assert.equal(await hour.innerText(),'8');
        assert.equal(await hour.getAttribute('datetime'),'08:00');
        assert.equal(await hour.getAttribute('aria-label'),'8時');
        assert.equal(await hour.evaluate(el=>el.style.top),'30px');
        const grid=await page.locator(gridId).evaluate(el=>{
          const cs=getComputedStyle(el);
          return {image:cs.backgroundImage,size:cs.backgroundSize,position:cs.backgroundPositionY,repeat:cs.backgroundRepeat,color:cs.backgroundColor,height:el.style.height,offset:el.style.getPropertyValue('--calendar-time-offset')};
        });
        assert.equal(grid.color,scheme==='light'?'rgb(252, 250, 245)':'rgb(36, 37, 32)');
        assert.equal(grid.size,'100% 40px');
        assert.equal(grid.position,'-290px');
        assert.equal(grid.offset,'-290px');
        assert.equal(grid.height,'630px');
        assert(grid.image.includes('20px') && grid.image.includes('21px'),grid.image);
        assert.equal(grid.repeat,'repeat-y');
      };
      await checkGrid('daily','#calendarHours','#calendarWeekGrid');
      assert.equal(await page.locator('#dailyNotesInput').evaluate(el=>getComputedStyle(el).backgroundImage),'none');
      assert.notEqual(await page.locator('#fixedMemoInput').evaluate(el=>getComputedStyle(el).backgroundImage),'none');
      await checkGrid('weekly','#weeklyHours','#weeklyWeekGrid');
      assert.equal(await page.locator('#weeklyWeekGrid .calendar-day-col').count(),7);

      await switchTab(page,'settings');
      const toggle=page.locator('#plannerTimelineToggle');
      if(!await toggle.isVisible()) await page.getByText('表示設定',{exact:true}).tap();
      await toggle.uncheck();
      await switchTab(page,'daily');
      assert.equal(await page.locator('html').getAttribute('data-planner-timeline'),'classic');
      assert.equal(await page.locator('html').getAttribute('data-planner-colors'),'paper');
      assert.equal(await page.locator('#calendarHours .cal-hour-label').first().innerText(),'8:00');
      assert.equal(await page.locator('#calendarWeekGrid').evaluate(el=>getComputedStyle(el).backgroundSize),'100% 40px, 100% 960px');
      assert.equal(await page.locator('#dailyNotesInput').evaluate(el=>getComputedStyle(el).backgroundImage),'none');
      assert.notEqual(await page.locator('#fixedMemoInput').evaluate(el=>getComputedStyle(el).backgroundImage),'none');
      assert.equal(await page.evaluate(key=>window.AppDataStorage.getItem(key),storageKey),rangeBefore);
      await page.reload();
      await page.locator('.tab-daily.active').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-planner-timeline'),'classic');
      await switchTab(page,'settings');
      if(!await toggle.isVisible()) await page.getByText('表示設定',{exact:true}).tap();
      await toggle.check();
      await checkGrid('daily','#calendarHours','#calendarWeekGrid');
      assert.equal(await page.evaluate(key=>window.AppDataStorage.getItem(key),storageKey),rangeBefore);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  }
});

async function verifyCompactDailyMemo(engine,width,touch=true){
  const {page,context,errors}=await open(width,844,touch,'light',[],engine);
  try{
    await switchTab(page,'daily',touch);
    const memo=page.locator('#dailyNotesInput'), short=page.locator('#briefingMemoInput');
    const stats=(field=memo)=>field.evaluate(e=>{
      const s=getComputedStyle(e),r=e.getBoundingClientRect(),f=e.parentElement.getBoundingClientRect();
      const sx=r.width/e.offsetWidth,sy=r.height/e.offsetHeight;
      const outline=getComputedStyle(e.parentElement).outlineStyle;
      return {font:parseFloat(s.fontSize),visualFont:parseFloat(s.fontSize)*sx,visualGrid:parseFloat(s.backgroundSize)*sx,
        equalBounds:Math.abs(r.left-f.left-1)<1&&Math.abs(r.top-f.top-1)<1&&Math.abs(f.right-r.right-1)<1&&Math.abs(f.bottom-r.bottom-1)<1,
        interactive:document.elementFromPoint(r.right-5,r.bottom-5)===e,
        x:r.left,y:r.top,width:r.width,height:r.height,scale:window.visualViewport.scale,
        sy,outline,scrollTop:e.scrollTop,frameScroll:e.parentElement.scrollTop};
    });
    // Both switches are overlaid in the top-right corner; neither consumes
    // layout height. The reserved text padding avoids obscured typing.
    const reverseGeometry=await page.locator('.memo-reverse-btn').evaluateAll(buttons=>buttons.map(button=>{
      const section=button.parentElement, frame=section.querySelector('div:not([hidden])');
      const field=frame.querySelector('textarea');
      const r=button.getBoundingClientRect(), f=frame.getBoundingClientRect(), b=section.getBoundingClientRect();
      const input=field.getBoundingClientRect(), padding=parseFloat(getComputedStyle(field).paddingRight)*(input.width/field.offsetWidth);
      return {height:r.height,width:r.width,inTopRight:Math.abs(r.top-f.top-1)<1&&Math.abs(f.right-r.right-1)<1,
        sameFrameHeight:Math.abs(b.height-f.height)<1,clear:input.right-padding<=r.left,
        clickable:button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),pressed:button.getAttribute('aria-pressed')};
    }));
    assert.equal(reverseGeometry.length,2);
    assert(reverseGeometry.every(g=>g.height>=24&&g.width>=24&&g.inTopRight&&g.sameFrameHeight&&g.clear&&g.clickable&&g.pressed==='false'),JSON.stringify(reverseGeometry));
    assert.equal(await page.locator('.daily-memo-tabs').count(),0);
    const initial=await stats();
    assert(initial.equalBounds&&initial.interactive&&initial.width>70&&initial.height>100,JSON.stringify(initial));
    assert.equal(initial.font,16);
    assert(Math.abs(initial.visualFont-12)<0.15&&Math.abs(initial.sy-0.75)<0.01,JSON.stringify(initial));
    const shortInitial=await stats(short);
    assert(shortInitial.equalBounds&&shortInitial.interactive&&Math.abs(shortInitial.height-62)<0.5,JSON.stringify(shortInitial));
    assert.equal(shortInitial.font,16);
    assert(Math.abs(shortInitial.visualFont-12)<0.15&&Math.abs(shortInitial.sy-0.75)<0.01,JSON.stringify(shortInitial));
    assert.equal(await short.evaluate(e=>getComputedStyle(e).backgroundImage),'none');
    assert.equal(await short.getAttribute('maxlength'),'200');
    const point={x:initial.x+initial.width-8,y:initial.y+initial.height-8};
    if(touch)await page.touchscreen.tap(point.x,point.y);else await page.mouse.click(point.x,point.y);
    await memo.waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.id),'dailyNotesInput');
    const focused=await stats();
    assert.equal(focused.scale,initial.scale);
    assert(focused.equalBounds&&focused.outline==='solid',JSON.stringify(focused));
    const content=Array.from({length:45},(_,i)=>`記録 ${i+1}：資料を確認する`).join('\n');
    await memo.fill(content);
    await memo.press('End');
    await memo.evaluate(e=>{e.scrollTop=e.scrollHeight;});
    const scrolled=await stats();
    assert(scrolled.scrollTop>0&&scrolled.frameScroll===0&&scrolled.equalBounds,JSON.stringify(scrolled));
    const shortPoint={x:shortInitial.x+shortInitial.width-8,y:shortInitial.y+shortInitial.height-8};
    if(touch)await page.touchscreen.tap(shortPoint.x,shortPoint.y);else await page.mouse.click(shortPoint.x,shortPoint.y);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'briefingMemoInput');
    const shortFocused=await stats(short);
    assert(shortFocused.equalBounds&&shortFocused.outline==='solid'&&shortFocused.scale===shortInitial.scale,JSON.stringify(shortFocused));
    const shortContent=Array.from({length:10},(_,i)=>`確認${i+1}：連絡事項`).join('\n');
    await short.fill(shortContent);
    await short.evaluate(e=>{e.scrollTop=e.scrollHeight;});
    const shortScrolled=await stats(short);
    assert(shortScrolled.scrollTop>0&&shortScrolled.frameScroll===0&&shortScrolled.equalBounds,JSON.stringify(shortScrolled));
    const daily=(await todayInfo(page)).daily;
    assert.equal(await page.evaluate(day=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:dailyNotes:v1'))[day],daily),content);
    await page.reload();
    await page.locator('.tab-daily.active').waitFor();
    assert.equal(await memo.inputValue(),content);
    assert.equal(await short.inputValue(),shortContent);
    assert.equal(await memo.evaluate(e=>e.scrollTop),0);
    assert.equal(await short.evaluate(e=>e.scrollTop),0);
    // The original daily note now has plain paper; the permanent memo retains
    // the same effective font, touch surface and grid as the old editor.
    const fixed=page.locator('#fixedMemoInput');
    const click=async selector=>touch?page.locator(selector).tap():page.locator(selector).click();
    assert.equal(await memo.evaluate(e=>getComputedStyle(e).backgroundImage),'none');
    assert.equal(await fixed.isVisible(),false);
    await click('#dailyMemoReverseBtn');
    assert.equal(await memo.isVisible(),false);
    assert.equal(await page.locator('#dailyMemoReverseBtn').getAttribute('aria-pressed'),'true');
    const fixedInitial=await stats(fixed);
    assert(fixedInitial.equalBounds&&fixedInitial.interactive&&fixedInitial.width>70&&fixedInitial.height>100,JSON.stringify(fixedInitial));
    assert.equal(fixedInitial.font,16);
    assert(Math.abs(fixedInitial.visualFont-12)<0.15&&Math.abs(fixedInitial.visualGrid-15.6)<0.2&&Math.abs(fixedInitial.sy-0.75)<0.01,JSON.stringify(fixedInitial));
    assert.notEqual(await fixed.evaluate(e=>getComputedStyle(e).backgroundImage),'none');
    const fixedPoint={x:fixedInitial.x+fixedInitial.width-8,y:fixedInitial.y+fixedInitial.height-8};
    if(touch)await page.touchscreen.tap(fixedPoint.x,fixedPoint.y);else await page.mouse.click(fixedPoint.x,fixedPoint.y);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'fixedMemoInput');
    assert.equal((await stats(fixed)).scale,fixedInitial.scale);
    await fixed.fill('共通の覚え書き');
    await click('#calendarNextBtn');
    assert.equal(await fixed.inputValue(),'共通の覚え書き');
    assert.equal(await fixed.isVisible(),true);
    await click('#dailyMemoReverseBtn');
    assert.equal(await memo.inputValue(),'');
    await memo.fill('翌日の記録');
    await click('#calendarPrevBtn');
    assert.equal(await memo.inputValue(),content);
    await click('#dailyMemoReverseBtn');
    assert.equal(await fixed.inputValue(),'共通の覚え書き');
    await page.reload();
    await page.locator('.tab-daily.active').waitFor();
    assert.equal(await fixed.isVisible(),true);
    assert.equal(await fixed.inputValue(),'共通の覚え書き');
    assert.equal(await memo.inputValue(),content);
    assert.equal(await short.inputValue(),shortContent);
    await fixed.fill('');
    assert.equal(await page.evaluate(day=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:dailyNotes:v1'))[day],daily),content);
    assert.equal(await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:dailyNotes:v1')).__fixedMemo),undefined);
    // Short memos have independent reverse controls and retain the original 64px frame,
    // 12px visual font and native 200-character input limit.
    const fixedShort=page.locator('#fixedBriefingMemoInput');
    assert.equal(await fixedShort.isVisible(),false);
    await click('#briefingMemoReverseBtn');
    assert.equal(await short.isVisible(),false);
    assert.equal(await fixed.isVisible(),true);
    assert.equal(await page.locator('#briefingMemoReverseBtn').getAttribute('aria-pressed'),'true');
    assert.equal(await fixedShort.getAttribute('maxlength'),'200');
    const fixedShortInitial=await stats(fixedShort);
    assert(fixedShortInitial.equalBounds&&fixedShortInitial.interactive&&Math.abs(fixedShortInitial.height-62)<0.5,JSON.stringify(fixedShortInitial));
    assert.equal(fixedShortInitial.font,16);
    assert(Math.abs(fixedShortInitial.visualFont-12)<0.15&&Math.abs(fixedShortInitial.visualGrid-15.6)<0.2&&Math.abs(fixedShortInitial.sy-0.75)<0.01,JSON.stringify(fixedShortInitial));
    assert.notEqual(await fixedShort.evaluate(e=>getComputedStyle(e).backgroundImage),'none');
    const fixedShortPoint={x:fixedShortInitial.x+fixedShortInitial.width-8,y:fixedShortInitial.y+fixedShortInitial.height-8};
    if(touch)await page.touchscreen.tap(fixedShortPoint.x,fixedShortPoint.y);else await page.mouse.click(fixedShortPoint.x,fixedShortPoint.y);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'fixedBriefingMemoInput');
    assert.equal((await stats(fixedShort)).scale,fixedShortInitial.scale);
    await fixedShort.fill('毎日確認すること');
    await click('#calendarNextBtn');
    assert.equal(await fixedShort.inputValue(),'毎日確認すること');
    assert.equal(await fixedShort.isVisible(),true);
    await click('#briefingMemoReverseBtn');
    assert.equal(await short.inputValue(),'');
    await short.fill('翌日の短いメモ');
    await click('#calendarPrevBtn');
    assert.equal(await short.inputValue(),shortContent);
    await click('#briefingMemoReverseBtn');
    await click('#dailyMemoReverseBtn');
    assert.equal(await fixedShort.isVisible(),true);
    assert.equal(await memo.inputValue(),content);
    await page.reload();
    await page.locator('.tab-daily.active').waitFor();
    assert.equal(await fixedShort.isVisible(),true);
    assert.equal(await page.locator('#briefingMemoReverseBtn').getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('#dailyMemoReverseBtn').getAttribute('aria-pressed'),'false');
    assert.equal(await fixedShort.inputValue(),'毎日確認すること');
    assert.equal(await memo.isVisible(),true);
    assert.equal(await short.inputValue(),shortContent);
    assert.equal(await fixed.inputValue(),'');
    await fixedShort.fill('');
    assert.equal(await page.evaluate(day=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:briefingMemo:v1'))[day],daily),shortContent);
    assert.equal(await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:briefingMemo:v1')).__fixedMemo),undefined);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}

test('both compact daily memos use corner reverse controls and retain full-size native inputs and 12px visual fonts at mobile and desktop widths',async()=>{
  for(const width of [320,390,430,1280])await verifyCompactDailyMemo(browser,width,width!==1280);
});

async function verifyWeeklyWeekendVisibility(engine,width,touch=true){
  const {page,context,errors}=await open(width,844,touch,'light',[],engine);
  try{
    const addDays=(date,n)=>{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
    const today=await todayInfo(page), monday=addDays(today.weekly,7);
    const dates=Array.from({length:7},(_,i)=>addDays(monday,i));
    const plans=Object.fromEntries(dates.map((date,i)=>[date,[{id:'fixture-'+i,label:'予定'+i,startMin:570,endMin:600}]]));
    const draft=Object.fromEntries(dates.map((date,i)=>[date,[{label:'当日中'+i,elapsedMs:0,running:false,startedAt:null,planId:null,showOnMonthly:false,priority:false,completed:false}]]));
    const planKey='todoStopwatch:plans:v1', draftKey='todoStopwatch:drafts:v1';
    const localKey='todoStopwatch:weeklyWeekendVisible:v1';
    await page.evaluate(({planKey,draftKey,plans,draft})=>{
      window.AppDataStorage.setItem(planKey,JSON.stringify(plans));
      window.AppDataStorage.setItem(draftKey,JSON.stringify(draft));
      localStorage.setItem('todoStopwatch:weeklyArrowPlans:v1','1');
      localStorage.setItem('todoStopwatch:smartPlanTitles:v1','1');
    },{planKey,draftKey,plans,draft});
    await page.reload();
    await switchTab(page,'weekly',touch);
    const click=async e=>touch?e.tap():e.click();
    await click(page.locator('#weeklyNextBtn'));
    const toggle=page.locator('#weeklyWeekendVisibilityBtn');
    const task=page.locator('#weeklyTaskVisibilityBtn');
    const cols=page.locator('#weeklyWeekGrid .calendar-day-col');
    const dateList=locator=>locator.evaluateAll(es=>es.map(e=>e.dataset.date));
    const headers=page.locator('#weeklyWeekHeader .calendar-day-header');
    const trays=page.locator('#weeklyUnscheduledRow .cal-unscheduled-day');
    const readData=()=>page.evaluate(keys=>keys.map(k=>window.AppDataStorage.getItem(k)),[planKey,draftKey]);
    const before=await readData();
    assert.equal(await toggle.textContent(),'土日 ON');
    assert.equal(await toggle.getAttribute('aria-pressed'),'true');
    assert.equal(await toggle.isVisible(),true);
    assert.deepEqual(await dateList(cols),dates);
    await click(task);
    const geometry=()=>page.evaluate(()=>{
      const select=s=>Array.from(document.querySelectorAll(s)).map(e=>{const r=e.getBoundingClientRect();return {x:r.left,right:r.right,w:r.width,y:r.top,b:r.bottom};});
      const label=document.getElementById('weeklyWeekLabel');
      return {cols:select('#weeklyWeekGrid .calendar-day-col'),headers:select('#weeklyWeekHeader .calendar-day-header'),trays:select('#weeklyUnscheduledRow .cal-unscheduled-day'),
        buttons:select('#weeklyCalendarView .calendar-header-nav button, #weeklyCalendarView .calendar-header-toggles > button'),
        labelWidth:label.clientWidth,labelScroll:label.scrollWidth,range:label.textContent};
    });
    const seven=await geometry();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const scroll=await page.locator('#weeklyWeekBody').evaluate(e=>{e.scrollTop=220;return e.scrollTop;});
    await click(toggle);
    assert.equal(await toggle.textContent(),'土日 OFF');
    assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    assert.equal(await task.textContent(),'タスク ON');
    assert.equal(await page.evaluate(k=>localStorage.getItem(k),localKey),'0');
    for(const group of [cols,headers,trays])assert.deepEqual(await dateList(group),dates.slice(0,5));
    assert.equal(await cols.locator('.cal-plan-block').count(),5);
    assert.equal(await trays.locator('.cal-unscheduled-row').count(),5);
    const five=await geometry();
    assert(five.cols.every((c,i)=>Math.abs(c.w-seven.cols[0].w*7/5)<1.5&&Math.abs(c.x-five.headers[i].x)<1.5&&Math.abs(c.right-five.headers[i].right)<1.5&&Math.abs(c.x-five.trays[i].x)<1.5&&Math.abs(c.right-five.trays[i].right)<1.5),JSON.stringify({width,seven,five}));
    assert(five.buttons.every(r=>r.x>=0&&r.right<=width+0.5&&r.w>=36&&r.b-r.y>=43)&&Math.max(...five.buttons.map(r=>r.b))-Math.min(...five.buttons.map(r=>r.y))<=45,JSON.stringify(five));
    assert(five.labelScroll<=five.labelWidth+1,JSON.stringify(five));
    const dateText=d=>Number(d.slice(5,7))+'/'+Number(d.slice(8,10));
    assert.equal(five.range,`${dateText(dates[0])} 〜 ${dateText(dates[4])}`);
    assert.equal(await page.locator('#weeklyWeekBody').evaluate(e=>e.scrollTop),scroll);
    assert.deepEqual(await readData(),before);
    // OFF still moves an entire calendar week, including across months/years.
    await click(page.locator('#weeklyNextBtn'));
    assert.deepEqual(await dateList(cols),Array.from({length:5},(_,i)=>addDays(monday,7+i)));
    await click(page.locator('#weeklyPrevBtn'));
    assert.deepEqual(await dateList(cols),dates.slice(0,5));
    await click(task);
    assert.equal(await toggle.isVisible(),true);
    assert.equal(await page.locator('#weeklyUnscheduledRow').isVisible(),false);
    await page.reload();
    await page.locator('.tab-weekly.active').waitFor();
    assert.equal(await toggle.textContent(),'土日 OFF');
    assert.deepEqual(await dateList(cols),dates.slice(0,5));
    assert.deepEqual(await readData(),before);
    await click(toggle);
    assert.deepEqual(await dateList(cols),dates);
    assert.equal(await cols.locator('.cal-plan-block').count(),7);
    assert.deepEqual(await readData(),before);
    // A weekend stays accessible on the daily page, independently of the
    // screen-only five-day preference (use a future Saturday to jump there).
    await click(headers.nth(5).locator('.cdh-date'));
    await page.locator('.tab-daily.active').waitFor();
    assert.equal(await page.locator('#calendarWeekGrid .calendar-day-col').getAttribute('data-date'),dates[5]);
    assert.equal(await page.locator('#calendarWeekGrid .cal-plan-block-title').filter({hasText:'予定5'}).count(),1);
    await switchTab(page,'weekly',touch);
    await click(toggle);
    await switchTab(page,'daily',touch);
    assert.equal(await page.locator('#calendarWeekGrid .calendar-day-col').getAttribute('data-date'),dates[5]);
    await switchTab(page,'weekly',touch);
    assert.deepEqual(await dateList(cols),dates.slice(0,5));
    assert.deepEqual(await readData(),before);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}

test('weekly weekend switch reflows all date columns by 7/5, preserves data, navigation and per-device preference',async()=>{
  for(const width of [320,390,430,1280])await verifyWeeklyWeekendVisibility(browser,width,width!==1280);
});

async function verifyWeeklyTodayWithHiddenWeekend(engine) {
  const {page,context,errors}=await open(390,844,true,'light',[],engine);
  try {
    const toggle=page.locator('#weeklyWeekendVisibilityBtn');
    const headers=page.locator('#weeklyWeekHeader .calendar-day-header');
    const cols=page.locator('#weeklyWeekGrid .calendar-day-col');
    const dates=()=>headers.evaluateAll(es=>es.map(e=>e.dataset.date));
    const todayBtn=page.locator('#weeklyTodayBtn');
    const stored=()=>page.evaluate(()=>localStorage.getItem('todoStopwatch:weeklyWeekendVisible:v1'));
    const fullWeek=['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03'];
    await page.clock.setFixedTime(new Date('2027-01-02T00:31:00+09:00'));
    await switchTab(page,'weekly');
    if(await toggle.getAttribute('aria-pressed')==='true') await toggle.tap();
    await page.locator('#weeklyPrevBtn').tap();
    await todayBtn.tap();
    assert.deepEqual(await dates(),fullWeek);
    assert.equal(await cols.count(),7);
    assert.equal(await headers.locator('.date-is-today').count(),1);
    assert.equal(await headers.locator('.date-is-today').evaluate(e=>e.closest('.calendar-day-header').dataset.date),'2027-01-02');
    assert.equal(await toggle.getAttribute('aria-pressed'),'true');
    assert.equal(await stored(),'0');
    await page.locator('#weeklyNextBtn').tap();
    assert.equal(await cols.count(),5);
    assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    await page.clock.setFixedTime(new Date('2027-01-03T12:00:00+09:00'));
    await todayBtn.tap();
    assert.deepEqual(await dates(),fullWeek);
    assert.equal(await headers.locator('.date-is-today').evaluate(e=>e.closest('.calendar-day-header').dataset.date),'2027-01-03');
    await toggle.tap();
    assert.deepEqual(await dates(),fullWeek.slice(0,5));
    assert.equal(await stored(),'0');
    await todayBtn.tap();
    assert.equal(await cols.count(),7);
    await page.clock.setFixedTime(new Date('2027-01-04T12:00:00+09:00'));
    await todayBtn.tap();
    assert.equal(await cols.count(),5);
    assert.equal((await dates())[0],'2027-01-04');
    assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    assert.equal(await stored(),'0');
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}
test('compact mobile layout: weekly Today reveals hidden Saturday or Sunday without overwriting preference',async()=>{
  await verifyWeeklyTodayWithHiddenWeekend(browser);
});
test('WebKit compact mobile layout: weekly Today reveals hidden Saturday or Sunday',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{await verifyWeeklyTodayWithHiddenWeekend(engine);}finally{await engine.close();}
});

test('WebKit mobile emulation: five-day weekly header and grid remain aligned', {skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{await verifyWeeklyWeekendVisibility(engine,390,true);}finally{await engine.close();}
});

test('WebKit mobile emulation: both compact memo fields remain editable, scrollable and saved', {skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{await verifyCompactDailyMemo(engine,390,true);}finally{await engine.close();}
});

test('period badges follow per-date timetable switches without altering the registered timetable', async()=>{
  const {page,context,errors}=await open(390,844,true,'light',[]);
  try {
    const today=await todayInfo(page);
    const todayIndex=(new Date(today.daily+'T12:00:00Z').getUTCDay()+6)%7;
    const subject='時間割のテスト科目';
    const timetableKey='todoStopwatch:timetable:v1';
    const readTimetable=()=>page.evaluate(key=>window.AppDataStorage.getItem(key),timetableKey);
    const assertAxis=async(prefix,show)=>{
      const hours=page.locator(prefix==='calendar'?'#calendarHours':'#weeklyHours');
      assert.equal(await hours.locator('.cal-hour-label').count(),24);
      const periods=hours.locator('.cal-period-label:visible');
      assert.equal(await periods.count(),show?11:0);
    };
    const setDaily=async(on)=>{
      const menu=page.locator('#calendarMoreBtn');
      const toggle=page.locator('#calendarTimetableToggleBtn');
      if(!await toggle.isVisible()) await menu.tap();
      if((await toggle.getAttribute('aria-pressed')==='true')!==on) await toggle.tap();
      assert.equal(await toggle.getAttribute('aria-pressed'),String(on));
      if(await toggle.isVisible()) await menu.tap();
    };
    const weekToggle=i=>page.locator('#weeklyWeekHeader .cdh-timetable-toggle').nth(i);

    // Fresh accounts see no timetable controls until explicitly enabled.
    await switchTab(page,'weekly');
    assert.equal(await page.locator('#weeklyWeekHeader .cdh-timetable-toggle').count(),0);
    await assertAxis('weekly',false);
    await switchTab(page,'daily');
    await page.locator('#calendarMoreBtn').tap();
    assert.equal(await page.locator('#calendarTimetableToggleBtn').isVisible(),false);
    await page.locator('#calendarMoreBtn').tap();
    await switchTab(page,'settings');
    await page.locator('summary.settings-section-title').filter({hasText:/^時間割$/}).tap();
    assert.equal(await page.locator('#timetableFeatureToggle').isChecked(),false);
    assert.equal(await page.locator('#timetableSettingsBody').isVisible(),false);
    await page.locator('#timetableFeatureToggle').check();
    assert.equal(await page.locator('#timetableSettingsBody').isVisible(),true);
    const input=page.locator('#timetablePeriodList .timetable-subject-input').nth(1);
    await input.fill(subject);
    await input.press('Tab');
    const saved=await readTimetable();
    assert(saved.includes(subject));

    await switchTab(page,'daily');
    await assertAxis('calendar',false);
    await setDaily(true);
    await assertAxis('calendar',true);
    assert.equal(await page.locator('#calendarWeekGrid .cal-plan-block').filter({hasText:subject}).count(),1);
    await page.locator('#calendarNextBtn').tap();
    await assertAxis('calendar',false);
    await page.locator('#calendarPrevBtn').tap();
    await assertAxis('calendar',true);
    await page.reload();
    await page.locator('.tab-daily.active').waitFor();
    await assertAxis('calendar',true);

    // In a weekly view, the shared hour gutter stays visible while any
    // day in this week is on, but not in a different, all-off week.
    await switchTab(page,'weekly');
    await assertAxis('weekly',true);
    assert.equal(await weekToggle(todayIndex).getAttribute('aria-pressed'),'true');
    await page.locator('#weeklyNextBtn').tap();
    await assertAxis('weekly',false);
    await page.locator('#weeklyPrevBtn').tap();
    await assertAxis('weekly',true);
    const otherIndex=(todayIndex+1)%7;
    await weekToggle(otherIndex).tap();
    await weekToggle(todayIndex).tap();
    await assertAxis('weekly',true);
    await weekToggle(otherIndex).tap();
    await assertAxis('weekly',false);
    assert.equal(await readTimetable(),saved);

    await switchTab(page,'daily');
    await assertAxis('calendar',false);
    assert.equal(await page.locator('#calendarWeekGrid .cal-plan-block').filter({hasText:subject}).count(),0);
    await setDaily(true);
    await assertAxis('calendar',true);
    assert.equal(await page.locator('#calendarWeekGrid .cal-plan-block').filter({hasText:subject}).count(),1);

    // The existing global setting remains an additional opt-out, and the
    // classic timeline follows the same date-based rule as paper mode.
    await switchTab(page,'settings');
    if(!await page.locator('#timetableFeatureToggle').isVisible()) await page.locator('summary.settings-section-title').filter({hasText:/^時間割$/}).tap();
    await page.getByText('時限表示',{exact:true}).tap();
    await page.locator('#periodEnabledToggle').uncheck();
    await switchTab(page,'daily');
    await assertAxis('calendar',false);
    await switchTab(page,'settings');
    await page.locator('#periodEnabledToggle').check();
    const timeline=page.locator('#plannerTimelineToggle');
    if(!await timeline.isVisible()) await page.getByText('表示設定',{exact:true}).tap();
    await timeline.uncheck();
    await switchTab(page,'daily');
    await assertAxis('calendar',true);
    // Feature-level disable is purely a visibility setting: existing plans,
    // registered subjects and day-on flags remain intact.
    const readPlans=()=>page.evaluate(()=>window.AppDataStorage.getItem('todoStopwatch:plans:v1'));
    const before=await readPlans();
    await switchTab(page,'settings');
    await page.locator('#timetableFeatureToggle').uncheck();
    await switchTab(page,'daily');
    await assertAxis('calendar',false);
    assert.equal(await readPlans(),before);
    assert.equal(await readTimetable(),saved);
    await page.reload();
    await page.locator('.tab-daily.active').waitFor();
    await assertAxis('calendar',false);
    await switchTab(page,'settings');
    await page.locator('summary.settings-section-title').filter({hasText:/^時間割$/}).tap();
    assert.equal(await page.locator('#timetableFeatureToggle').isChecked(),false);
    await page.locator('#timetableFeatureToggle').check();
    await switchTab(page,'daily');
    await assertAxis('calendar',true);
    await setDaily(false);
    await assertAxis('calendar',false);
    assert.equal(await readTimetable(),saved);
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
});

test('new plans track either direction as a 30-minute frame; name and both edges can be edited immediately', async()=>{
  const {page,context,errors}=await open(390,844,true,'light',[]);
  try {
    const today=await todayInfo(page);
    const readPlans=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1')||'{}'));
    const range=async(date)=>{const p=(await readPlans())[date][0];return [p.startMin,p.endMin,p.label];};
    const position=async(prefix,column,minute)=>page.evaluate(({prefix,column,minute})=>{
      const body=document.getElementById(prefix+'WeekBody');
      const col=document.querySelectorAll('#'+prefix+'WeekGrid .calendar-day-col')[column];
      const perMin=col.getBoundingClientRect().height/1440;
      body.scrollTop=Math.max(0,minute*perMin-60);
      const rect=col.getBoundingClientRect();
      return {x:rect.left+rect.width/2,y:rect.top+perMin*minute,perMin};
    },{prefix,column,minute});
    const preview=(prefix)=>page.locator('#'+prefix+'WeekGrid .cal-plan-preview');
    const hold=async(point,prefix)=>{
      await page.mouse.move(point.x,point.y);
      await page.mouse.down();
      await preview(prefix).waitFor({state:'visible'});
    };
    const dragHandle=async(prefix,edge,minutes,perMin)=>{
      const handle=page.locator('#'+prefix+'WeekGrid .cal-plan-resize-handle[data-edge="'+edge+'"]');
      await handle.waitFor({state:'visible'});
      const rect=await handle.boundingBox();
      const x=rect.x+rect.width/2, y=rect.y+rect.height/2;
      await page.mouse.move(x,y);
      await page.mouse.down();
      await page.mouse.move(x,y+minutes*perMin,{steps:4});
      await page.mouse.up();
    };
    await switchTab(page,'daily');
    const point=await position('calendar',0,600);
    assert.equal(await page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.classList.contains('calendar-day-col'),point),true);
    await hold(point,'calendar');
    assert.equal(await preview('calendar').innerText(),'10:00〜10:30');
    assert.equal(await page.locator('#planDrawReadout').isVisible(),true);
    assert.equal(await page.locator('#planDrawReadoutTime').textContent(),'10:00〜10:30');
    assert.equal(await page.locator('#calendarWeekGrid .calendar-day-col.plan-draw-target').getAttribute('data-date'),today.daily);
    assert.equal(await preview('calendar').evaluate(e=>e.style.height),'20px');
    await page.mouse.move(point.x,point.y-15*point.perMin,{steps:5});
    assert.equal(await preview('calendar').innerText(),'09:45〜10:15');
    await page.mouse.move(point.x,point.y+15*point.perMin,{steps:5});
    assert.equal(await preview('calendar').innerText(),'10:15〜10:45');
    assert.equal(await page.locator('#planDrawReadoutTime').textContent(),'10:15〜10:45');
    await page.mouse.up();
    assert.equal(await page.locator('#planDrawReadout').isVisible(),false);
    assert.equal(await page.locator('.calendar-day-col.plan-draw-target').count(),0);
    const name=page.locator('#quickPlanNameInput');
    await name.waitFor({state:'visible'});
    assert.deepEqual(await range(today.daily),[615,645,'予定']);
    assert.equal(await name.evaluate(e=>e===document.activeElement && e.value==='' && parseFloat(getComputedStyle(e).fontSize)>=18),true);
    assert.equal(await page.locator('#calendarDetail').isVisible(),false);
    assert.equal(await page.locator('#quickPlanNameTime').textContent(),'10:15〜10:45');
    // Simulate the smaller visible area that an on-screen keyboard leaves.
    // This checks positioning and focus; Chromium does not simulate an iOS keyboard.
    await page.setViewportSize({width:320,height:450});
    await page.waitForFunction(()=>{
      const v=window.visualViewport, r=document.getElementById('quickPlanName').getBoundingClientRect();
      return r.left>=v.offsetLeft && r.right<=v.offsetLeft+v.width+1 &&
        r.top>=v.offsetTop && Math.abs(r.bottom-(v.offsetTop+v.height-10))<2 &&
        v.scale===1 && document.activeElement===document.getElementById('quickPlanNameInput');
    });
    await name.fill('英語科会議');
    // The Enter used to select Japanese IME candidates cannot save the slot.
    await name.evaluate(e=>e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true})));
    assert.equal(await name.isVisible(),true);
    assert.deepEqual(await range(today.daily),[615,645,'予定']);
    await name.press('Enter');
    await page.locator('#quickPlanName').waitFor({state:'hidden'});
    assert.deepEqual(await range(today.daily),[615,645,'英語科会議']);
    await page.setViewportSize({width:390,height:844});
    assert.equal(await page.locator('#calendarWeekGrid .cal-plan-block').getAttribute('data-planner-ink'),'pencil');
    assert.equal(await page.locator('#calendarWeekGrid .cal-plan-resize-handle').count(),2);
    await dragHandle('calendar','start',-15,point.perMin);
    assert.deepEqual(await range(today.daily),[600,645,'英語科会議']);
    await dragHandle('calendar','end',15,point.perMin);
    assert.deepEqual(await range(today.daily),[600,660,'英語科会議']);
    await page.reload();
    await page.locator('.tab-daily.active').waitFor();
    assert.deepEqual(await range(today.daily),[600,660,'英語科会議']);

    // The weekly view shares the same gesture. A canceled gesture must
    // not create a plan, and leaving the name unchanged remains supported.
    await switchTab(page,'weekly');
    const todayIndex=(new Date(today.daily+'T12:00:00Z').getUTCDay()+6)%7;
    const otherIndex=(todayIndex+1)%7;
    const cols=page.locator('#weeklyWeekGrid .calendar-day-col');
    const destIndex=(todayIndex+2)%7;
    const otherDate=await cols.nth(otherIndex).getAttribute('data-date');
    const destDate=await cols.nth(destIndex).getAttribute('data-date');
    const dateLabel=date=>{const d=new Date(date+'T12:00:00Z');return (d.getUTCMonth()+1)+'/'+d.getUTCDate()+'('+['日','月','火','水','木','金','土'][d.getUTCDay()]+')';};
    const weekPoint=await position('weekly',otherIndex,720);
    const destPoint=await position('weekly',destIndex,720);
    const floating=page.locator('#planDrawReadout');
    const readoutAt=async(date,time,point)=>{
      assert.equal(await page.locator('#planDrawReadoutDate').textContent(),dateLabel(date));
      assert.equal(await page.locator('#planDrawReadoutTime').textContent(),time);
      assert.equal(await preview('weekly').evaluate(e=>e.parentElement.dataset.date),date);
      // Exactly one full-height column is tinted, behind the schedule and
      // without intercepting the ongoing pointer gesture.
      assert.deepEqual(await cols.evaluateAll(es=>es.filter(e=>e.classList.contains('plan-draw-target')).map(e=>e.dataset.date)),[date]);
      assert.equal(await cols.evaluateAll(es=>es.every(e=>{
        const style=getComputedStyle(e,'::before');
        return e.classList.contains('plan-draw-target')
          ? style.content==='""' && style.pointerEvents==='none' && style.backgroundColor!=='rgba(0, 0, 0, 0)' &&
            Math.abs(parseFloat(style.height)-e.clientHeight)<2
          : style.content==='none';
      })),true);
      assert.equal(await floating.evaluate((e,p)=>{
        const r=e.getBoundingClientRect(),v=window.visualViewport;
        return r.left>=v.offsetLeft&&r.right<=v.offsetLeft+v.width+1&&r.top>=v.offsetTop&&r.bottom<=v.offsetTop+v.height+1&&
          (r.bottom<=p.y-40||r.top>=p.y+40)&&getComputedStyle(e).pointerEvents==='none';
      },point),true);
    };
    await hold(weekPoint,'weekly');
    await floating.waitFor({state:'visible'});
    await readoutAt(otherDate,'12:00〜12:30',weekPoint);
    await page.mouse.move(destPoint.x,weekPoint.y,{steps:5});
    await readoutAt(destDate,'12:00〜12:30',destPoint);
    await page.mouse.move(weekPoint.x,weekPoint.y+10*weekPoint.perMin,{steps:5});
    await readoutAt(otherDate,'12:10〜12:40',{...weekPoint,y:weekPoint.y+10*weekPoint.perMin});
    await page.evaluate(()=>document.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true})));
    await page.mouse.up();
    await floating.waitFor({state:'hidden'});
    assert.equal(await page.locator('.calendar-day-col.plan-draw-target').count(),0);
    assert.equal((await readPlans())[otherDate],undefined);
    assert.equal((await readPlans())[destDate],undefined);
    await hold(weekPoint,'weekly');
    await page.mouse.move(destPoint.x,weekPoint.y-10*weekPoint.perMin,{steps:6});
    await readoutAt(destDate,'11:50〜12:20',{...destPoint,y:weekPoint.y-10*weekPoint.perMin});
    assert.equal(await preview('weekly').innerText(),'11:50〜12:20');
    await page.mouse.up();
    await floating.waitFor({state:'hidden'});
    assert.equal(await page.locator('.calendar-day-col.plan-draw-target').count(),0);
    await name.waitFor({state:'visible'});
    assert.equal(await page.locator('#weeklyDetail').isVisible(),false);
    assert.equal(await page.locator('#quickPlanNameTime').textContent(),dateLabel(destDate)+'　11:50〜12:20');
    assert.equal((await readPlans())[otherDate],undefined);
    assert.deepEqual(await range(destDate),[710,740,'予定']);
    await page.locator('#quickPlanNameDone').tap();
    await page.locator('#quickPlanName').waitFor({state:'hidden'});
    assert.deepEqual(await range(destDate),[710,740,'予定']);
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
});

for (const weekendVisible of [true,false]) test('weekly finger gesture keeps the readout visible at both edges on a narrow touch screen ('+(weekendVisible?'7':'5')+' days)', async()=>{
  const {page,context,errors}=await open(320,650,true,'dark',[]);
  try {
    await switchTab(page,'weekly');
    if(!weekendVisible) await page.locator('#weeklyWeekendVisibilityBtn').tap();
    assert.equal(await page.locator('#weeklyWeekGrid .calendar-day-col').count(),weekendVisible?7:5);
    const cdp=await context.newCDPSession(page);
    const points=await page.evaluate(()=>{
      const body=document.getElementById('weeklyWeekBody');
      body.scrollTop=360;
      const cols=[...document.querySelectorAll('#weeklyWeekGrid .calendar-day-col')];
      const a=cols[0].getBoundingClientRect(), b=cols.at(-1).getBoundingClientRect();
      const y=Math.max(body.getBoundingClientRect().top+12,a.top+12);
      return {a:{x:Math.round(a.left+a.width/2),y:Math.round(y)},b:{x:Math.round(b.left+b.width/2),y:Math.round(y)},
        first:cols[0].dataset.date,last:cols.at(-1).dataset.date};
    });
    const touch=(type,point)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:point?[point]:[]});
    const floating=page.locator('#planDrawReadout');
    const assertReadout=async(point)=>{
      await floating.waitFor({state:'visible'});
      assert.equal(await floating.evaluate((e,p)=>{
        const r=e.getBoundingClientRect(),v=window.visualViewport;
        return r.left>=v.offsetLeft+7&&r.right<=v.offsetLeft+v.width-7&&r.top>=v.offsetTop&&r.bottom<=v.offsetTop+v.height&&
          (r.bottom<=p.y-40||r.top>=p.y+40)&&getComputedStyle(e).pointerEvents==='none';
      },point),true);
    };
    await touch('touchStart',points.a);
    await assertReadout(points.a);
    const preview=page.locator('#weeklyWeekGrid .cal-plan-preview');
    assert.equal(await preview.evaluate(e=>e.parentElement.dataset.date),points.first);
    assert.deepEqual(await page.locator('#weeklyWeekGrid .plan-draw-target').evaluateAll(es=>es.map(e=>e.dataset.date)),[points.first]);
    const firstTime=await page.locator('#planDrawReadoutTime').textContent();
    await touch('touchMove',points.b);
    await page.waitForFunction(date=>document.querySelector('#weeklyWeekGrid .cal-plan-preview')?.parentElement.dataset.date===date,points.last);
    await assertReadout(points.b);
    assert.deepEqual(await page.locator('#weeklyWeekGrid .plan-draw-target').evaluateAll(es=>es.map(e=>e.dataset.date)),[points.last]);
    assert.equal(await page.locator('#weeklyWeekGrid .plan-draw-target').evaluate(e=>{
      const s=getComputedStyle(e,'::before');
      return s.content==='""'&&s.pointerEvents==='none'&&s.backgroundColor!=='rgba(0, 0, 0, 0)';
    }),true);
    assert.equal(await page.locator('#planDrawReadoutTime').textContent(),firstTime);
    await touch('touchEnd');
    await floating.waitFor({state:'hidden'});
    assert.equal(await page.locator('.calendar-day-col.plan-draw-target').count(),0);
    await page.locator('#quickPlanNameInput').waitFor({state:'visible'});
    assert.equal(await page.locator('#quickPlanNameInput').evaluate(e=>e===document.activeElement),true);
    await page.locator('#quickPlanNameDone').tap();
    const saved=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1')));
    assert.equal(saved[points.first],undefined);
    assert.equal(saved[points.last].length,1);
    assert.equal(saved[points.last][0].endMin-saved[points.last][0].startMin,30);
    assert.deepEqual(errors,[]);
    await cdp.detach();
  } finally { await context.close(); }
});

test('smart weekly titles emphasize contrasts, fit variable plan sizes, preserve originals and persist an opt-in', async () => {
  let mixedLineCount=0;
  for (const width of [320,390,430]) {
    const {page,context,errors}=await open(width,844,true,'light',[]);
    try {
      const {daily,weekly}=await todayInfo(page);
      const other=new Date(weekly+'T12:00:00Z');
      other.setUTCDate(other.getUTCDate()+(daily===weekly?1:0));
      const otherDate=other.toISOString().slice(0,10);
      const labels=['一般入試に関する校内打ち合わせ','一般入試に関する業者打ち合わせ','職員会議・進路に関する最終確認','一般入試の会議は中止','田中さんに会議資料を送付する','<img src=x onerror=alert(1)>'];
      const fixture={
        [daily]:[
          {id:'smart-a',label:labels[0],startMin:540,endMin:570},
          {id:'smart-c',label:labels[2],startMin:600,endMin:840},
          {id:'smart-status',label:labels[3],startMin:855,endMin:915},
          {id:'smart-literal',label:labels[5],startMin:960,endMin:1020}
        ],
        [otherDate]:[
          {id:'smart-b',label:labels[1],startMin:540,endMin:660},
          {id:'smart-recipient',label:labels[4],startMin:720,endMin:840}
        ]
      };
      const key='todoStopwatch:plans:v1';
      await page.evaluate(({key,fixture})=>window.AppDataStorage.setItem(key,JSON.stringify(fixture)),{key,fixture});
      await page.reload();
      await switchTab(page,'weekly');
      const blocks=page.locator('#weeklyWeekGrid .cal-plan-block');
      assert.equal(await blocks.count(),6);
      const read=()=>page.evaluate(k=>window.AppDataStorage.getItem(k),key);
      const before=await read();
      const geometry=()=>blocks.evaluateAll(els=>els.map(el=>[el.style.top,el.style.height,el.style.left,el.style.width,el.dataset.plannerInk]));
      const initialGeometry=await geometry();
      assert.equal(await page.locator('.smart-plan-block').count(),0);
      const toggle=page.locator('#smartPlanTitlesToggle');
      const setSmart=async(on)=>{
        await switchTab(page,'settings');
        if(!await toggle.isVisible()) await page.getByText('表示設定',{exact:true}).tap();
        await toggle.setChecked(on);
        assert.equal(await toggle.isChecked(),on);
        await switchTab(page,'weekly');
      };
      await setSmart(true);
      assert.equal(await blocks.locator('.smart-plan-title').count(),6);
      assert.deepEqual(await geometry(),initialGeometry);
      const block=label=>page.locator('#weeklyWeekGrid .cal-plan-block[title='+JSON.stringify(label)+']');
      const short=block(labels[0]), long=block(labels[1]), status=block(labels[3]), recipient=block(labels[4]);
      assert.equal(await short.locator('.smart-plan-primary').textContent(),'校内');
      assert.equal(await long.locator('.smart-plan-primary').textContent(),'業者');
      assert.equal(await long.locator('.smart-plan-context').textContent(),'打ち合わせ');
      assert.equal(await long.locator('.smart-plan-detail').textContent(),'一般入試');
      assert.equal(await status.getAttribute('title'),labels[3]);
      assert.equal(await status.locator('.smart-plan-context').count(),0);
      assert.equal(await recipient.locator('.smart-plan-primary').textContent(),'資料送付');
      assert.equal(await recipient.locator('.smart-plan-context').textContent(),'田中さんに');
      assert.equal(await recipient.locator('.smart-plan-detail').textContent(),'会議');
      assert.equal(await page.locator('#weeklyWeekGrid img').count(),0);
      const stats=await long.evaluate(e=>{
        const a=e.querySelector('.smart-plan-primary'), b=e.querySelector('.smart-plan-context');
        const row=a.parentElement;
        // Compare individual glyphs at the size boundary: the whole inline
        // span can have multiple rects when wrapped in a very narrow column.
        const last=document.createRange(), first=document.createRange();
        last.setStart(a.firstChild,a.firstChild.length-1);last.setEnd(a.firstChild,a.firstChild.length);
        first.setStart(b.firstChild,0);first.setEnd(b.firstChild,1);
        const ar=last.getBoundingClientRect(), br=first.getBoundingClientRect();
        return {primary:parseFloat(getComputedStyle(a).fontSize),context:parseFloat(getComputedStyle(b).fontSize),contextDisplay:getComputedStyle(b).display,
          sameLine:br.left>=ar.right-1&&br.top<ar.bottom&&br.bottom>ar.top,
          canShareLine:row.getBoundingClientRect().right-ar.right>=br.width+2,
          fits:row.scrollHeight<=row.clientHeight&&row.scrollWidth<=row.clientWidth};
      });
      assert(stats.primary>stats.context && stats.contextDisplay==='inline' && stats.fits,JSON.stringify({width,...stats}));
      assert(!stats.canShareLine || stats.sameLine,JSON.stringify({width,...stats}));
      if(stats.sameLine) mixedLineCount++;
      const three=await recipient.evaluate(e=>{
        const sizes=['.smart-plan-primary','.smart-plan-context','.smart-plan-detail'].map(s=>parseFloat(getComputedStyle(e.querySelector(s)).fontSize));
        const visible=['.smart-plan-primary','.smart-plan-context','.smart-plan-detail'].every(s=>getComputedStyle(e.querySelector(s)).display!=='none');
        return {sizes,visible};
      });
      assert(three.visible && three.sizes[0]>three.sizes[1] && three.sizes[1]>three.sizes[2],JSON.stringify(three));
      assert(three.sizes[2] <= 6 && three.sizes[1] <= 8,JSON.stringify(three));
      assert.equal(await short.locator('.smart-plan-title').evaluate(row=>row.scrollHeight<=row.clientHeight&&row.scrollWidth<=row.clientWidth),true);
      assert.equal(await read(),before);
      await page.reload();
      await page.locator('.tab-weekly.active').waitFor();
      assert.equal(await blocks.locator('.smart-plan-title').count(),6);
      assert.equal(await read(),before);
      await switchTab(page,'daily');
      assert.equal(await page.locator('#calendarWeekGrid .smart-plan-title').count(),0);
      assert.equal(await page.locator('#calendarWeekGrid .cal-plan-block-title').filter({hasText:labels[0]}).count(),1);
      await setSmart(false);
      assert.equal(await blocks.locator('.smart-plan-title').count(),0);
      assert.deepEqual(await geometry(),initialGeometry);
      assert.equal(await read(),before);
      await page.reload();
      await page.locator('.tab-weekly.active').waitFor();
      assert.equal(await blocks.locator('.smart-plan-title').count(),0);
      assert.deepEqual(errors,[]);
    } finally {await context.close();}
  }
  assert(mixedLineCount>0,'different font sizes must share a line when space permits');
});

test('weekly arrow mode keeps accurate durations and gives overlapping labels a common reading area', async () => {
  const {page,context,errors}=await open(390,844,true,'light',[]);
  try {
    const {daily}=await todayInfo(page);
    const plans=[
      {id:'arrow-long',label:'職員会議',startMin:600,endMin:840},
      {id:'arrow-short',label:'個別面談',startMin:780,endMin:810},
      {id:'arrow-same',label:'田中さんに会議資料を送付する',startMin:780,endMin:840}
    ];
    const key='todoStopwatch:plans:v1';
    await page.evaluate(({key,date,plans})=>window.AppDataStorage.setItem(key,JSON.stringify({[date]:plans})),{key,date:daily,plans});
    await page.reload();
    await switchTab(page,'weekly');
    const all=page.locator('#weeklyWeekGrid .cal-plan-block');
    assert.equal(await all.count(),3);
    assert.equal(await all.locator('.plan-duration-arrow').count(),0);
    const before=await page.evaluate(k=>window.AppDataStorage.getItem(k),key);
    const toggle=page.locator('#weeklyArrowPlansToggle');
    const setArrow=async(on)=>{
      await switchTab(page,'settings');
      if(!await toggle.isVisible()) await page.getByText('表示設定',{exact:true}).tap();
      await toggle.setChecked(on);
      await switchTab(page,'weekly');
    };
    await setArrow(true);
    assert.equal(await all.locator('.plan-duration-arrow').count(),3);
    const geom=await all.evaluateAll(blocks=>blocks.map(e=>{
      const col=e.parentElement.getBoundingClientRect(), arrow=e.querySelector('.plan-duration-arrow').getBoundingClientRect();
      const label=e.querySelector('.plan-arrow-label').getBoundingClientRect(), time=e.querySelector('.cal-plan-time');
      return {title:e.title,arrowLeft:arrow.left-col.left,arrowTop:arrow.top-col.top,arrowHeight:arrow.height,
        labelLeft:label.left-col.left,labelTop:label.top-col.top,labelHeight:label.height,labelWidth:label.width,colWidth:col.width,
        time:time.textContent,timeFont:parseFloat(getComputedStyle(time).fontSize),pointer:getComputedStyle(e).pointerEvents};
    }));
    const a=geom.find(g=>g.title==='職員会議'), b=geom.find(g=>g.title==='個別面談'), c=geom.find(g=>g.title===plans[2].label);
    assert.deepEqual([a.time,b.time,c.time],['10:00','13:00','13:00']);
    assert([a,b,c].every(g=>g.timeFont<7 && g.labelWidth>g.colWidth/2 && g.pointer==='none'),JSON.stringify(geom));
    assert(Math.abs(a.arrowHeight-160)<1 && Math.abs(b.arrowHeight-20)<1 && Math.abs(c.arrowHeight-40)<1,JSON.stringify(geom));
    assert.equal(b.arrowTop,c.arrowTop);
    assert(c.arrowLeft<b.arrowLeft,'the longer of the two equal-start plans stays closer to the left');
    const verticallySorted=[a,b,c].sort((u,v)=>u.labelTop-v.labelTop);
    assert(verticallySorted.every((g,i)=>i===0||verticallySorted[i-1].labelTop+verticallySorted[i-1].labelHeight<=g.labelTop),JSON.stringify(geom));
    // The two display modes are independent and never edit the plan records.
    await switchTab(page,'settings');
    if(!await toggle.isVisible()) await page.getByText('表示設定',{exact:true}).tap();
    await page.locator('#smartPlanTitlesToggle').check();
    await switchTab(page,'weekly');
    assert.equal(await all.locator('.smart-plan-title').count(),3);
    // A short arrow must not shrink its independent title into only an ellipsis.
    const shortBlock=page.locator('#weeklyWeekGrid .cal-plan-block[title="個別面談"]');
    assert.equal(await shortBlock.count(),1);
    assert((await shortBlock.locator('.smart-plan-primary').textContent()).length>0);
    assert.equal(await shortBlock.locator('.smart-plan-primary').isVisible(),true);
    assert.equal(await page.evaluate(k=>window.AppDataStorage.getItem(k),key),before);
    await page.reload();
    await page.locator('.tab-weekly.active').waitFor();
    assert.equal(await all.locator('.plan-duration-arrow').count(),3);
    await setArrow(false);
    assert.equal(await all.locator('.plan-duration-arrow').count(),0);
    assert.equal(await all.locator('.smart-plan-title').count(),3);
    assert.equal(await page.evaluate(k=>window.AppDataStorage.getItem(k),key),before);
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
});

async function verifyPreciseBufferedPlanEditing(engine,width=390) {
  const {page,context,errors}=await open(width,844,true,'light',[],engine);
  try {
    const {weekly}=await todayInfo(page);
    const addDays=(d,n)=>{const date=new Date(d+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+n);return date.toISOString().slice(0,10);};
    const monday=addDays(weekly,7),tuesday=addDays(monday,1),key='todoStopwatch:plans:v1';
    const plans=[
      {id:'before',label:'前だけ',startMin:480,endMin:510,beforeBufferMin:15},
      {id:'pair',label:'面談と移動',startMin:570,endMin:630,beforeBufferMin:20,afterBufferMin:25},
      {id:'after',label:'後だけ',startMin:610,endMin:635,afterBufferMin:15},
      {id:'none',label:'通常予定',startMin:840,endMin:870}
    ];
    await page.evaluate(({key,monday,plans})=>{
      window.AppDataStorage.setItem(key,JSON.stringify({[monday]:plans}));
      for(const k of ['weeklyArrowPlans','dailyArrowPlans','smartPlanTitles','dailySmartPlanTitles'])
        localStorage.setItem('todoStopwatch:'+k+':v1','1');
      localStorage.setItem('todoStopwatch:weeklyWeekendVisible:v1','0');
    },{key,monday,plans});
    await page.reload();
    await switchTab(page,'weekly');
    await page.locator('#weeklyNextBtn').tap();
    const week=page.locator('#weeklyWeekGrid'),day=page.locator('#calendarWeekGrid');
    const read=()=>page.evaluate(k=>window.AppDataStorage.getItem(k),key);
    const before=await read();
    const pair=grid=>grid.locator('.arrow-plan-block[title="面談と移動"]');
    const assertArrows=async grid=>{
      assert.equal(await grid.locator('.plan-duration-arrow').count(),plans.length);
      assert.equal(await grid.locator('.plan-buffer-arrow').count(),3);
      const bounds=await grid.locator('.arrow-plan-block').evaluateAll(es=>es.map(e=>{
        const a=e.querySelector('.plan-duration-arrow').getBoundingClientRect(),
          b=e.querySelector('.plan-buffer-arrow')?.getBoundingClientRect(),
          l=e.querySelector('.plan-arrow-label').getBoundingClientRect(),
          c=e.parentElement.getBoundingClientRect();
        return {name:e.title, a:{x:a.left,y:a.top,b:a.bottom,h:a.height,r:a.right},
          b:b?{x:b.left,y:b.top,b:b.bottom,h:b.height}:null,
          labelX:l.left,colX:c.left,colY:c.top, time:e.querySelector('.cal-plan-time').textContent,
          bufferPointer:e.querySelector('.plan-buffer-arrow')?getComputedStyle(e.querySelector('.plan-buffer-arrow')).pointerEvents:null,
          bufferStemStyle:b?getComputedStyle(e.querySelector('.plan-buffer-arrow .plan-duration-stem')).borderLeftStyle:null};
      }));
      const near=(a,b)=>Math.abs(a-b)<0.8;
      for(const p of plans){
        const g=bounds.find(b=>b.name===p.label);
        assert(near(g.a.y-g.colY,p.startMin*2/3)&&near(g.a.h,(p.endMin-p.startMin)*2/3),JSON.stringify(g));
        if(!p.beforeBufferMin&&!p.afterBufferMin){assert.equal(g.b,null);continue;}
        assert(g.b.x>=g.colX&&g.a.x-g.b.x>=3&&g.labelX>=g.a.r-0.5,JSON.stringify(g));
        assert(near(g.a.y-g.b.y,(p.beforeBufferMin||0)*2/3)&&near(g.b.b-g.a.b,(p.afterBufferMin||0)*2/3),JSON.stringify(g));
        assert.equal(g.bufferPointer,'none');
        assert.equal(g.bufferStemStyle,'solid');
      }
      assert.equal(await grid.locator('.cal-plan-buffer-spine').count(),0);
    };
    assert.equal(await week.locator('.calendar-day-col').count(),5);
    await assertArrows(week);
    await page.locator('#weeklyWeekHeader .calendar-day-header[data-date="'+monday+'"] .cdh-date').tap();
    await page.locator('.tab-daily.active').waitFor();
    await assertArrows(day);
    assert.equal(await read(),before);
    await switchTab(page,'weekly');
    // A genuine touch in Chromium; WebKit uses the same pointer handlers.
    const cdp=engine===browser?await context.newCDPSession(page):null;
    const point=async(prefix,date,minute,xFraction=0.5)=>page.evaluate(({prefix,date,minute,xFraction})=>{
      const body=document.getElementById(prefix+'WeekBody');
      const col=document.querySelector('#'+prefix+'WeekGrid .calendar-day-col[data-date="'+date+'"]');
      const r=col.getBoundingClientRect();
      return {x:Math.round(r.left+r.width*xFraction),y:Math.round(r.top+minute*2/3)};
    },{prefix,date,minute,xFraction});
    const down=async p=>{if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p]});else{await page.mouse.move(p.x,p.y);await page.mouse.down();}};
    const move=async p=>{if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[p]});else await page.mouse.move(p.x,p.y,{steps:5});};
    const up=async()=>{if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});else await page.mouse.up();};
    const readout=page.locator('#planDrawReadout'),time=page.locator('#planDrawReadoutTime');
    await page.locator('#weeklyWeekBody').evaluate(e=>e.scrollTop=290);
    const r=await pair(week).locator('.plan-arrow-label').boundingBox();
    const grip={x:Math.round(r.x+r.width*0.7),y:Math.round(r.y+Math.min(10,r.height/2))};
    await down(grip);
    await pair(week).locator('.plan-duration-arrow').waitFor({state:'hidden'});
    assert.equal(await pair(week).locator('.plan-buffer-arrow').isVisible(),false);
    const target=await point('weekly',tuesday,675,0.15);
    await move(target);
    await page.waitForFunction(()=>document.getElementById('planDrawReadoutTime').textContent==='11:15〜12:15');
    assert.equal(await week.locator('.plan-draw-target').getAttribute('data-date'),tuesday);
    assert.equal(await pair(week).evaluate(e=>e.style.top),'450px');
    assert.equal(await read(),before);
    await up();
    await pair(week).locator('.plan-buffer-arrow').waitFor({state:'visible'});
    assert.equal(await readout.isVisible(),false);
    const saved=JSON.parse(await read());
    assert.deepEqual(saved[tuesday].map(p=>[p.id,p.startMin,p.endMin,p.beforeBufferMin,p.afterBufferMin]),[['pair',675,735,20,25]]);
    assert.equal(saved[monday].some(p=>p.id==='pair'),false);

    // Resize the real end in both views; the label temporarily shows the
    // end, the readout is above the finger, and the longer arrow grows too.
    const resizeEnd=async(prefix,grid,oldEnd,nextEnd,cancel)=>{
      await page.locator('#'+prefix+'WeekBody').evaluate(e=>e.scrollTop=350);
      const block=pair(grid);
      const handle=grid.locator('.cal-plan-resize-handle[data-edge="end"]');
      if(!await handle.isVisible()) await block.locator('.plan-arrow-label').click();
      await handle.waitFor({state:'visible'});
      await page.locator('#'+prefix+'WeekBody').evaluate(e=>e.scrollTop=350);
      const rect=await handle.boundingBox();
      const at={x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};
      const hm=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
      const original=await read();
      await down(at);
      await readout.waitFor({state:'visible'});
      assert.equal(await time.textContent(),'終了 '+hm(oldEnd));
      const dest=await point(prefix,tuesday,nextEnd);
      await move({x:at.x,y:dest.y});
      await page.waitForFunction(t=>document.getElementById('planDrawReadoutTime').textContent===t,'終了 '+hm(nextEnd));
      assert.equal(await block.locator('.cal-plan-time').textContent(),hm(nextEnd));
      const g=await block.evaluate(e=>{const a=e.querySelector('.plan-duration-arrow').getBoundingClientRect(),b=e.querySelector('.plan-buffer-arrow').getBoundingClientRect();return [a.height,b.height];});
      assert(Math.abs(g[0]-(nextEnd-675)*2/3)<0.8&&Math.abs(g[1]-(nextEnd-675+45)*2/3)<0.8,JSON.stringify(g));
      assert.equal(await read(),original);
      if(cancel) {
        if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
        else{await page.evaluate(()=>document.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true})));await up();}
      } else await up();
      await readout.waitFor({state:'hidden'});
      assert.equal(await block.locator('.cal-plan-time').textContent(),'11:15');
      const p=JSON.parse(await read())[tuesday].find(p=>p.id==='pair');
      assert.equal(p.endMin,cancel?oldEnd:nextEnd);
      assert.deepEqual([p.startMin,p.beforeBufferMin,p.afterBufferMin],[675,20,25]);
      if(cancel)assert.equal(await read(),original);
    };
    await resizeEnd('weekly',week,735,785,false);
    // Keep the CDP touch stream dedicated to editing gestures. Navigate
    // using normal mouse controls rather than mixing a second synthetic
    // tap stream immediately following the touch release.
    await switchTab(page,'daily',false);
    assert.equal(await day.locator('.calendar-day-col').getAttribute('data-date'),monday);
    await page.locator('#calendarNextBtn').click();
    assert.equal(await day.locator('.calendar-day-col').getAttribute('data-date'),tuesday);
    await resizeEnd('calendar',day,785,770,true);
    await resizeEnd('calendar',day,785,770,false);
    if(cdp)await cdp.detach();
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
}

test('five-day weekly and daily buffered arrows, absolute pointer move and temporary end time',async()=>{
  await verifyPreciseBufferedPlanEditing(browser,390);
});

test('WebKit: precise plan placement, dual buffer arrows and resize readout',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{await verifyPreciseBufferedPlanEditing(engine,390);}finally{await engine.close();}
});

test('arrow mode uses the old rectangle during creation and movement, then restores the arrow', async () => {
  const {page,context,errors}=await open(390,844,true,'light',[]);
  try {
    const {daily}=await todayInfo(page);
    const key='todoStopwatch:plans:v1';
    const label='移動テスト予定';
    await page.evaluate(({key,date,label})=>window.AppDataStorage.setItem(key,JSON.stringify({[date]:[{id:'arrow-drag',label,startMin:600,endMin:660}]})),{key,date:daily,label});
    await page.reload();
    await switchTab(page,'settings');
    const toggle=page.locator('#weeklyArrowPlansToggle');
    if(!await toggle.isVisible()) await page.getByText('表示設定',{exact:true}).tap();
    await toggle.check();
    await switchTab(page,'weekly');
    const grid=page.locator('#weeklyWeekGrid');
    const arrow=grid.locator('.arrow-plan-block[title='+JSON.stringify(label)+']');
    const target=await page.evaluate(date=>{
      const body=document.getElementById('weeklyWeekBody');
      const cols=[...document.querySelectorAll('#weeklyWeekGrid .calendar-day-col')];
      const index=cols.findIndex(e=>e.dataset.date===date);
      const source=cols[index], dest=cols[(index+1)%cols.length];
      const perMin=source.getBoundingClientRect().height/1440;
      body.scrollTop=Math.max(0,600*perMin-80);
      const r=dest.getBoundingClientRect();
      return {date:dest.dataset.date,x:r.left+r.width/2,y:r.top+600*perMin};
    },daily);
    const preview=grid.locator('.cal-plan-preview');
    await page.mouse.move(target.x,target.y);
    await page.mouse.down();
    await preview.waitFor({state:'visible'});
    assert.equal(await preview.evaluate(e=>e.classList.contains('arrow-plan-block')),false);
    assert.equal(await preview.evaluate(e=>getComputedStyle(e).borderTopStyle),'dashed');
    const frameStyle=e=>{const c=getComputedStyle(e);return [c.color,c.backgroundColor,c.borderTopColor,c.borderTopStyle,c.borderTopWidth,c.opacity,c.boxShadow,c.borderRadius];};
    const frame=await preview.evaluate(frameStyle);
    const floating=page.locator('#planDrawReadout');
    await page.evaluate(()=>document.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true})));
    await page.mouse.up();
    await preview.waitFor({state:'hidden'});
    const rect=await arrow.locator('.plan-arrow-label').boundingBox();
    await page.mouse.move(rect.x+rect.width/2,rect.y+Math.min(8,rect.height/2));
    await page.mouse.down();
    await arrow.locator('.plan-duration-arrow').waitFor({state:'hidden'});
    assert.deepEqual(await arrow.evaluate(frameStyle),frame);
    assert.equal(await floating.isVisible(),true);
    assert.equal(await page.locator('#planDrawReadoutTime').textContent(),'10:00〜11:00');
    assert.equal(await grid.locator('.plan-draw-target').getAttribute('data-date'),daily);
    await page.mouse.move(target.x,target.y+45*2/3,{steps:8});
    await page.locator('.arrow-plan-block.dragging').waitFor();
    assert.deepEqual(await arrow.evaluate(frameStyle),frame);
    const dateLabel=date=>{const d=new Date(date+'T12:00:00Z');return (d.getUTCMonth()+1)+'/'+d.getUTCDate()+'('+['日','月','火','水','木','金','土'][d.getUTCDay()]+')';};
    assert.equal(await page.locator('#planDrawReadoutDate').textContent(),dateLabel(target.date));
    assert.equal(await page.locator('#planDrawReadoutTime').textContent(),'10:45〜11:45');
    assert.equal(await grid.locator('.plan-draw-target').getAttribute('data-date'),target.date);
    await page.mouse.up();
    assert.equal(await floating.isVisible(),false);
    assert.equal(await grid.locator('.plan-draw-target').count(),0);
    await arrow.locator('.plan-duration-arrow').waitFor({state:'visible'});
    assert.equal(await arrow.evaluate(e=>getComputedStyle(e).borderTopWidth),'0px');
    const stored=await page.evaluate(k=>JSON.parse(window.AppDataStorage.getItem(k)),key);
    assert.equal(stored[target.date][0].label,label);
    assert.equal(stored[target.date][0].startMin,645);
    assert.equal(stored[target.date][0].endMin,705);
    assert.equal(stored[daily],undefined);
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
});

test('short smart arrow plans keep a visible Japanese name on narrow and wide screens', async () => {
  for (const width of [320,1363]) {
    const touch=width<500;
    const {page,context,errors}=await open(width,844,touch,'light',[]);
    try {
      const {daily}=await todayInfo(page);
      const key='todoStopwatch:plans:v1';
      const label='一般入試に関する校内打ち合わせ';
      await page.evaluate(({key,date,label})=>window.AppDataStorage.setItem(key,JSON.stringify({[date]:[{id:'short-jp',label,startMin:600,endMin:630}]})),{key,date:daily,label});
      await page.reload();
      await switchTab(page,'settings',touch);
      const arrow=page.locator('#weeklyArrowPlansToggle');
      if(!await arrow.isVisible()) {
        const section=page.getByText('表示設定',{exact:true});
        if(touch) await section.tap(); else await section.click();
      }
      await arrow.check();
      await page.locator('#smartPlanTitlesToggle').check();
      await switchTab(page,'weekly',touch);
      const block=page.locator('#weeklyWeekGrid .cal-plan-block[title='+JSON.stringify(label)+']');
      assert.equal(await block.count(),1);
      const result=await block.evaluate(e=>{
        const main=e.querySelector('.smart-plan-primary'), row=e.querySelector('.smart-plan-title');
        return {primary:main.textContent,visible:!main.hidden,time:e.querySelector('.cal-plan-time').textContent,
          arrowHeight:e.querySelector('.plan-duration-arrow').clientHeight, labelHeight:e.querySelector('.plan-arrow-label').clientHeight,
          fits:row.scrollHeight<=row.clientHeight+1&&row.scrollWidth<=row.clientWidth};
      });
      assert(result.primary.length>0&&result.visible&&result.time==='10:00'&&result.arrowHeight===20&&result.labelHeight>=26&&result.fits,JSON.stringify({width,...result}));
      assert.deepEqual(errors,[]);
    } finally { await context.close(); }
  }
});

test('daily experimental display settings are independent; overlapping labels and move feedback work without modifying saved names', async()=>{
  const {page,context,errors}=await open(390,844,true,'light',[]);
  try {
    const {daily}=await todayInfo(page);
    const key='todoStopwatch:plans:v1';
    const plans=[
      {id:'daily-long',label:'英語科の職員会議についての資料準備',startMin:600,endMin:840},
      {id:'daily-short',label:'英語科の職員会議についての議事録作成',startMin:600,endMin:630}
    ];
    await page.evaluate(({key,daily,plans})=>window.AppDataStorage.setItem(key,JSON.stringify({[daily]:plans})),{key,daily,plans});
    await page.reload();
    await switchTab(page,'daily');
    const grid=page.locator('#calendarWeekGrid');
    const all=grid.locator('.cal-plan-block');
    const read=()=>page.evaluate(k=>window.AppDataStorage.getItem(k),key);
    const before=await read();
    assert.equal(await all.count(),2);
    assert.equal(await all.locator('.plan-duration-arrow').count(),0);
    assert.equal(await all.locator('.smart-plan-title').count(),0);
    await switchTab(page,'settings');
    const arrowToggle=page.locator('#dailyArrowPlansToggle');
    const smartToggle=page.locator('#dailySmartPlanTitlesToggle');
    if(!await arrowToggle.isVisible()) await page.getByText('表示設定',{exact:true}).tap();
    assert.equal(await arrowToggle.isChecked(),false);
    assert.equal(await smartToggle.isChecked(),false);
    await arrowToggle.check();
    await smartToggle.check();
    assert.equal(await page.locator('#weeklyArrowPlansToggle').isChecked(),false);
    assert.equal(await page.locator('#smartPlanTitlesToggle').isChecked(),false);
    await switchTab(page,'daily');
    assert.equal(await all.locator('.plan-duration-arrow').count(),2);
    assert.equal(await all.locator('.smart-plan-title').count(),2);
    const geometry=await all.evaluateAll(es=>es.map(e=>{
      const a=e.querySelector('.plan-duration-arrow').getBoundingClientRect(), l=e.querySelector('.plan-arrow-label').getBoundingClientRect(), t=e.querySelector('.cal-plan-time');
      return {aHeight:a.height,aX:a.left,aTop:a.top,labelTop:l.top,labelBottom:l.bottom,labelLeft:l.left,labelRight:l.right, time:t.textContent, font:parseFloat(getComputedStyle(t).fontSize),name:e.title};
    }));
    assert.deepEqual(geometry.map(g=>g.aHeight).sort((a,b)=>a-b),[20,160]);
    assert(geometry.every(g=>g.time==='10:00'&&g.font<7));
    assert.notEqual(geometry[0].aX,geometry[1].aX);
    assert(geometry.every(g=>Math.abs(g.aTop-g.labelTop)<0.5),'daily labels stay exactly at their start');
    assert(geometry[0].labelRight<=geometry[1].labelLeft || geometry[1].labelRight<=geometry[0].labelLeft);
    assert.equal(await read(),before);
    await switchTab(page,'weekly');
    assert.equal(await page.locator('#weeklyWeekGrid .arrow-plan-block').count(),0);
    assert.equal(await page.locator('#weeklyWeekGrid .smart-plan-title').count(),0);
    await switchTab(page,'daily');
    await page.reload();
    await page.locator('.tab-daily.active').waitFor();
    assert.equal(await all.locator('.plan-duration-arrow').count(),2);
    await page.evaluate(()=>{document.getElementById('calendarWeekBody').scrollTop=320;});
    const block=grid.locator('.arrow-plan-block[title='+JSON.stringify(plans[0].label)+']');
    const rect=await block.locator('.plan-arrow-label').boundingBox();
    const x=rect.x+rect.width/2,y=rect.y+Math.min(8,rect.height/2);
    await page.mouse.move(x,y);
    await page.mouse.down();
    await block.locator('.plan-duration-arrow').waitFor({state:'hidden'});
    assert.equal(await page.locator('#planDrawReadoutTime').textContent(),'10:00〜14:00');
    const moveY=await block.evaluate(e=>e.parentElement.getBoundingClientRect().top+675*2/3);
    await page.mouse.move(x,moveY,{steps:5});
    await block.locator('.plan-arrow-label').waitFor({state:'visible'});
    assert.equal(await page.locator('#planDrawReadoutTime').textContent(),'11:15〜15:15');
    assert.equal(await grid.locator('.plan-draw-target').getAttribute('data-date'),daily);
    await page.evaluate(()=>document.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true})));
    await page.mouse.up();
    assert.equal(await page.locator('#planDrawReadout').isVisible(),false);
    assert.equal(await grid.locator('.plan-draw-target').count(),0);
    await block.locator('.plan-duration-arrow').waitFor({state:'visible'});
    assert.equal(await read(),before);
    // Repeat, this time dropping successfully.
    const rect2=await block.locator('.plan-arrow-label').boundingBox();
    const x2=rect2.x+rect2.width/2,y2=rect2.y+Math.min(8,rect2.height/2);
    await page.mouse.move(x2,y2);
    await page.mouse.down();
    await block.locator('.plan-duration-arrow').waitFor({state:'hidden'});
    const moveY2=await block.evaluate(e=>e.parentElement.getBoundingClientRect().top+675*2/3);
    await page.mouse.move(x2,moveY2,{steps:5});
    assert.equal(await page.locator('#planDrawReadoutTime').textContent(),'11:15〜15:15');
    await page.mouse.up();
    await block.locator('.plan-duration-arrow').waitFor({state:'visible'});
    const stored=JSON.parse(await read())[daily].find(p=>p.id===plans[0].id);
    assert.deepEqual([stored.label,stored.startMin,stored.endMin],[plans[0].label,675,915]);
    assert.equal(await page.locator('#planDrawReadout').isVisible(),false);
    await switchTab(page,'settings');
    if(!await arrowToggle.isVisible()) await page.getByText('表示設定',{exact:true}).tap();
    await arrowToggle.uncheck();
    await smartToggle.uncheck();
    await page.locator('#weeklyArrowPlansToggle').check();
    await page.locator('#smartPlanTitlesToggle').check();
    await switchTab(page,'daily');
    assert.equal(await all.locator('.plan-duration-arrow').count(),0);
    assert.equal(await all.locator('.smart-plan-title').count(),0);
    await switchTab(page,'weekly');
    assert.equal(await page.locator('#weeklyWeekGrid .arrow-plan-block').count(),2);
    assert.equal(await page.locator('#weeklyWeekGrid .smart-plan-title').count(),2);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
});

test('nested arrows sit near the daily center and farther apart weekly while unrelated labels keep their full reading width', async()=>{
  for(const width of [320,390,430]){
    const {page,context,errors}=await open(width,844,true,'light',[]);
    try{
      const {daily}=await todayInfo(page);
      const key='todoStopwatch:plans:v1';
      const plans=[
        {id:'outer',label:'長時間の会議',startMin:565,endMin:805},
        {id:'inner',label:'短時間の確認',startMin:755,endMin:785},
        {id:'alone',label:'独立した予定',startMin:815,endMin:845}
      ];
      await page.evaluate(({key,daily,plans})=>window.AppDataStorage.setItem(key,JSON.stringify({[daily]:plans})),{key,daily,plans});
      await page.reload();
      const before=await page.evaluate(k=>window.AppDataStorage.getItem(k),key);
      await switchTab(page,'settings');
      const toggle=page.locator('#dailyArrowPlansToggle');
      if(!await toggle.isVisible()) await page.getByText('表示設定',{exact:true}).tap();
      await toggle.check();
      await page.locator('#weeklyArrowPlansToggle').check();
      await page.locator('#dailySmartPlanTitlesToggle').check();
      await page.locator('#smartPlanTitlesToggle').check();
      const geom=async(id)=>page.locator('#'+id+' .arrow-plan-block').evaluateAll(es=>es.map(e=>{
        const c=e.parentElement.getBoundingClientRect(), b=e.getBoundingClientRect();
        const a=e.querySelector('.plan-duration-arrow').getBoundingClientRect(), l=e.querySelector('.plan-arrow-label').getBoundingClientRect();
        return {name:e.title,colWidth:c.width,blockWidth:b.width,arrowX:(a.left+a.right)/2-c.left,arrowHeight:a.height,
          labelLeft:l.left-c.left,labelRight:l.right-c.left,labelWidth:l.width,time:e.querySelector('.cal-plan-time').textContent};
      }));
      const verify=async(id,expectedRatio)=>{
        const g=await geom(id);
        assert.equal(g.length,3);
        const a=g.find(x=>x.name===plans[0].label),b=g.find(x=>x.name===plans[1].label),c=g.find(x=>x.name===plans[2].label);
        assert(a.arrowX<6&&c.arrowX<6,JSON.stringify(g));
        assert(Math.abs(b.arrowX/b.colWidth-expectedRatio)<0.04,JSON.stringify(g));
        assert(b.arrowX-a.arrowX>7,JSON.stringify(g));
        assert(Math.abs(a.labelLeft-c.labelLeft)<1 && a.labelLeft<10,JSON.stringify(g));
        assert(a.labelWidth>a.colWidth*0.72 && c.labelWidth>c.colWidth*0.72,JSON.stringify(g));
        assert(b.labelLeft>b.arrowX && b.labelRight<=b.colWidth+1,JSON.stringify(g));
        assert.deepEqual([a.time,b.time,c.time],['09:25','12:35','13:35']);
        assert.deepEqual([a.arrowHeight,b.arrowHeight,c.arrowHeight],[160,20,20]);
      };
      await switchTab(page,'daily');
      await verify('calendarWeekGrid',0.50);
      await switchTab(page,'weekly');
      await verify('weeklyWeekGrid',0.38);
      assert.equal(await page.evaluate(k=>window.AppDataStorage.getItem(k),key),before);
      assert.deepEqual(errors,[]);
    } finally {await context.close();}
  }
});

test('weekly smart titles display substantially more characters in short arrows without shrinking daily text',async()=>{
  for(const width of [320,390,430]){
    const {page,context,errors}=await open(width,844,true,'light',[]);
    try {
      const {daily}=await todayInfo(page);
      const key='todoStopwatch:plans:v1';
      const plans=[
        {id:'isolated',label:'朝のオンライン打ち合わせ',startMin:480,endMin:510},
        {id:'outer',label:'長時間の会議',startMin:600,endMin:840},
        {id:'inner',label:'保護者への連絡事項確認',startMin:720,endMin:750},
        {id:'tight',label:'あいうえお作文の添削',startMin:855,endMin:885},
        {id:'next',label:'次の予定',startMin:885,endMin:915}
      ];
      await page.evaluate(({key,daily,plans})=>window.AppDataStorage.setItem(key,JSON.stringify({[daily]:plans})),{key,daily,plans});
      await page.reload();
      const before=await page.evaluate(k=>window.AppDataStorage.getItem(k),key);
      await switchTab(page,'settings');
      const toggle=page.locator('#smartPlanTitlesToggle');
      if(!await toggle.isVisible()) await page.getByText('表示設定',{exact:true}).tap();
      await toggle.check();
      await page.locator('#weeklyArrowPlansToggle').check();
      await page.locator('#dailyArrowPlansToggle').check();
      await page.locator('#dailySmartPlanTitlesToggle').check();
      const getStats=async(grid,label)=>page.locator('#'+grid+' .cal-plan-block[title='+JSON.stringify(label)+']').evaluate(e=>{
        const row=e.querySelector('.smart-plan-title'),p=e.querySelector('.smart-plan-primary');
        const runs=[...row.querySelectorAll('.smart-plan-primary,.smart-plan-context,.smart-plan-detail')];
        return {letters:runs.filter(x=>!x.hidden).map(x=>x.textContent).join(''),font:parseFloat(getComputedStyle(p).fontSize),
          time:e.querySelector('.cal-plan-time').textContent,arrowHeight:e.querySelector('.plan-duration-arrow').clientHeight,
          labelHeight:e.querySelector('.plan-arrow-label').clientHeight,
          fits:row.scrollHeight<=row.clientHeight+1&&row.scrollWidth<=row.clientWidth+1};
      });
      await switchTab(page,'weekly');
      const a=await getStats('weeklyWeekGrid',plans[0].label);
      const b=await getStats('weeklyWeekGrid',plans[2].label);
      const c=await getStats('weeklyWeekGrid',plans[3].label);
      assert(a.letters.length>=8 && b.letters.length>=5 && c.letters.length>=5,JSON.stringify({width,a,b,c}));
      assert([a,b,c].every(g=>g.fits&&g.font<=9&&g.font>=7&&g.arrowHeight===20),JSON.stringify({width,a,b,c}));
      assert(a.labelHeight>=36&&c.labelHeight===26,JSON.stringify({width,a,b,c}));
      assert.deepEqual([a.time,b.time,c.time],['08:00','12:00','14:15']);
      await switchTab(page,'daily');
      const d=await getStats('calendarWeekGrid',plans[0].label);
      assert.equal(d.font,11.2);
      assert.equal(d.labelHeight,26);
      assert.equal(await page.evaluate(k=>window.AppDataStorage.getItem(k),key),before);
      assert.deepEqual(errors,[]);
    } finally {await context.close();}
  }
});

test('two signed-in mobile browsers edit the same live memos without reload, preserve IME and cursor, and sync deletion', {timeout:150000}, async()=>{
  const cloud=createReleaseCloud(),ca={user:'fixture-a'},cb={user:'fixture-a'};
  const a=await openReleaseBrowser(cloud,ca,390,740);
  let b;
  try {
    const p=a.page, day=(await todayInfo(p)).daily;
    const NOTE='dailyNotes:v1', SHORT='briefingMemo:v1';
    const seed=(key,text)=>cloud.rows('fixture-a').set(key,{key,value:{[day]:text},updated_at:'2026-01-01T00:00:00.000Z'});
    const base='朝：確認\n昼：準備\n夜：終了';
    seed(NOTE,base);seed(SHORT,'ABC時間XYZ');
    await p.locator('#beginnerGuideSkip').tap();
    await loginFixture(p,'fixture-a');
    await switchTab(p,'daily');
    b=await openReleaseBrowser(cloud,cb,390,740);
    const q=b.page;
    await q.locator('#beginnerGuideSkip').tap();
    await loginFixture(q,'fixture-a');
    await switchTab(q,'daily');
    const pn=p.locator('#dailyNotesInput'),qn=q.locator('#dailyNotesInput'),
      ps=p.locator('#briefingMemoInput'),qs=q.locator('#briefingMemoInput');
    assert.equal(await pn.inputValue(),base);assert.equal(await qn.inputValue(),base);
    for(const page of [p,q])await page.evaluate(()=>{window.fixtureMemoDocument='no-reload';});
    const expected='朝：確認済み\n昼：準備\n夜：片付け';
    await Promise.all([pn.fill('朝：確認済み\n昼：準備\n夜：終了'),qn.fill('朝：確認\n昼：準備\n夜：片付け')]);
    await fixtureEventually(()=>cloud.rows('fixture-a').get(NOTE)?.value?.[day]===expected,'concurrent memo edits did not combine');
    for(const page of [p,q])await page.waitForFunction(text=>document.getElementById('dailyNotesInput').value===text,expected);
    assert.equal(await p.evaluate(()=>document.activeElement.id),'dailyNotesInput');
    assert.equal(await q.evaluate(()=>document.activeElement.id),'dailyNotesInput');
    // Incoming insertion before the live selection must preserve the caret.
    await qs.focus();await qs.evaluate(e=>e.setSelectionRange(5,5));
    await ps.fill('先頭ABC時間XYZ');
    await q.waitForFunction(()=>document.getElementById('briefingMemoInput').value==='先頭ABC時間XYZ');
    assert.equal(await qs.evaluate(e=>e.selectionStart),7);
    assert.equal(await q.evaluate(()=>document.activeElement.id),'briefingMemoInput');
    // Incoming data may never interrupt the IME conversion.
    await qs.dispatchEvent('compositionstart',{data:'仮'});
    await ps.fill('先頭ABC時間XYZ追加');
    await fixtureEventually(()=>cloud.rows('fixture-a').get(SHORT)?.value?.[day]==='先頭ABC時間XYZ追加','short memo change was not sent');
    await q.waitForTimeout(5500);
    assert.equal(await qs.inputValue(),'先頭ABC時間XYZ');
    await qs.dispatchEvent('compositionend',{data:''});
    await q.waitForFunction(()=>document.getElementById('briefingMemoInput').value==='先頭ABC時間XYZ追加');
    // A deletion and then a new edit on the other device must not revive old content.
    await pn.fill('');
    await q.waitForFunction(()=>document.getElementById('dailyNotesInput').value==='');
    assert.deepEqual(cloud.rows('fixture-a').get(NOTE).value,{});
    await qn.fill('新しいメモ');
    await p.waitForFunction(()=>document.getElementById('dailyNotesInput').value==='新しいメモ');
    assert.deepEqual(cloud.rows('fixture-a').get(NOTE).value,{[day]:'新しいメモ'});
    // Editing two different memo sides on two devices must combine entries,
    // and an update to a hidden field is ready when its side is opened.
    await p.locator('#dailyMemoReverseBtn').tap();
    await p.locator('#fixedMemoInput').fill('共通の情報');
    await qn.fill('日別の更新');
    await fixtureEventually(()=>cloud.rows('fixture-a').get(NOTE)?.value?.__fixedMemo==='共通の情報'&&cloud.rows('fixture-a').get(NOTE)?.value?.[day]==='日別の更新','daily and fixed entries did not merge');
    await q.waitForFunction(()=>document.getElementById('fixedMemoInput').value==='共通の情報');
    await q.locator('#dailyMemoReverseBtn').tap();
    assert.equal(await q.locator('#fixedMemoInput').inputValue(),'共通の情報');
    await q.locator('#calendarNextBtn').tap();
    assert.equal(await q.locator('#fixedMemoInput').inputValue(),'共通の情報');
    await q.locator('#fixedMemoInput').fill('共通の情報・追記');
    await p.waitForFunction(()=>document.getElementById('fixedMemoInput').value==='共通の情報・追記');
    await q.locator('#fixedMemoInput').fill('');
    await p.waitForFunction(()=>document.getElementById('fixedMemoInput').value==='');
    assert.deepEqual(cloud.rows('fixture-a').get(NOTE).value,{[day]:'日別の更新'});
    // The short fixed memo is a different document from both long memos.
    // Remote updates also reach the hidden short side, with no page reload.
    await p.locator('#briefingMemoReverseBtn').tap();
    await p.locator('#fixedBriefingMemoInput').fill('共通短文');
    await qs.fill('翌日の確認');
    await fixtureEventually(()=>cloud.rows('fixture-a').get(SHORT)?.value?.__fixedMemo==='共通短文'&&Object.values(cloud.rows('fixture-a').get(SHORT)?.value||{}).includes('翌日の確認'),'short daily and fixed entries did not merge');
    await q.waitForFunction(()=>document.getElementById('fixedBriefingMemoInput').value==='共通短文');
    await q.locator('#briefingMemoReverseBtn').tap();
    assert.equal(await q.locator('#fixedBriefingMemoInput').inputValue(),'共通短文');
    assert.equal(await q.locator('#fixedMemoInput').inputValue(),'');
    await q.locator('#fixedBriefingMemoInput').fill('共通短文・更新');
    await p.waitForFunction(()=>document.getElementById('fixedBriefingMemoInput').value==='共通短文・更新');
    await q.locator('#fixedBriefingMemoInput').fill('');
    await p.waitForFunction(()=>document.getElementById('fixedBriefingMemoInput').value==='');
    assert.equal(cloud.rows('fixture-a').get(SHORT).value.__fixedMemo,undefined);
    assert.equal(cloud.rows('fixture-a').get(SHORT).value[day],'先頭ABC時間XYZ追加');
    assert.deepEqual(cloud.rows('fixture-a').get(NOTE).value,{[day]:'日別の更新'});
    for(const page of [p,q]){
      assert.equal(await page.evaluate(()=>window.fixtureMemoDocument),'no-reload');
      assert.equal(await page.evaluate(()=>window.AppSync.conflictArchive()),null);
    }
    assert.deepEqual(a.errors,[]);assert.deepEqual(b.errors,[]);
  }finally{await a.context.close();if(b)await b.context.close();}
});

test('idle signed-in daily view never reloads for an already migrated legacy priority row',async()=>{
  const cloud=createReleaseCloud(),controller={user:'fixture-a'};
  const key='priorityTasks:v1';
  cloud.rows('fixture-a').set(key,{key,value:{},updated_at:'2026-01-01T00:00:00.000Z'});
  const a=await openReleaseBrowser(cloud,controller,390,740);
  try{
    const page=a.page;
    await page.locator('#beginnerGuideSkip').tap();
    await loginFixture(page,'fixture-a');
    await switchTab(page,'daily');
    await page.waitForTimeout(1200);
    const before=await page.evaluate(()=>{
      window.fixtureIdleDocument='same-document';
      const body=document.getElementById('calendarWeekBody');
      body.scrollTop=Math.min(350,body.scrollHeight-body.clientHeight);
      return {top:body.scrollTop,legacy:window.AppDataStorage.getItem('todoStopwatch:priorityTasks:v1')};
    });
    assert.equal(before.legacy,'{}');
    // Invoke the very same background sync path repeatedly while idle.
    for(let i=0;i<3;i++){
      await page.evaluate(()=>window.AppSync.syncNow());
      assert.equal(await page.evaluate(()=>window.fixtureIdleDocument),'same-document');
      assert.equal(await page.locator('.tab-daily.active').count(),1);
      assert.equal(await page.evaluate(()=>document.getElementById('calendarWeekBody').scrollTop),before.top);
    }
    assert.equal(cloud.writes.filter(w=>w.key===key).length,0);
    assert.deepEqual(a.errors,[]);
  }finally{await a.context.close();}
});

test('daily adjacent and nested arrows anchor the labels; child previews and scrollbar adapt without touching saved plans',async()=>{
  for(const width of [320,390,430]){
    const {page,context,errors}=await open(width,844,true,'light',[]);
    try{
      const {daily}=await todayInfo(page),key='todoStopwatch:plans:v1';
      const plans=[
        {id:'outer',label:'職員会議',startMin:570,endMin:810},
        {id:'st',label:'ST',startMin:590,endMin:605},
        {id:'assembly',label:'全校集会',startMin:605,endMin:635},
        {id:'sub',label:'予定',startMin:685,endMin:715,blockDisplay:'children',
          children:[{id:'sub-1',label:'買い物'},{id:'sub-2',label:'確認を行う'}]},
        {id:'wide',label:'確認作業',startMin:840,endMin:930,blockDisplay:'children',
          children:[{id:'wide-1',label:'資料を確認'},{id:'wide-2',label:'次回日程の連絡'}]},
      ];
      await page.evaluate(({key,daily,plans})=>{
        window.AppDataStorage.setItem(key,JSON.stringify({[daily]:plans}));
        localStorage.setItem('todoStopwatch:dailyArrowPlans:v1','1');
        localStorage.setItem('todoStopwatch:dailySmartPlanTitles:v1','1');
      },{key,daily,plans});
      await page.reload();
      await switchTab(page,'daily');
      const grid=page.locator('#calendarWeekGrid');
      const before=await page.evaluate(k=>window.AppDataStorage.getItem(k),key);
      const all=grid.locator('.arrow-plan-block');
      assert.equal(await all.count(),plans.length);
      const geom=await all.evaluateAll(es=>es.map(e=>{
        const a=e.querySelector('.plan-duration-arrow').getBoundingClientRect(),
          l=e.querySelector('.plan-arrow-label').getBoundingClientRect(),
          title=e.querySelector('.cal-plan-block-title'),time=e.querySelector('.cal-plan-time');
        const r=time.getBoundingClientRect();
        return {name:e.title,arrowX:a.left,arrowTop:a.top,arrowHeight:a.height,
          left:l.left,right:l.right,top:l.top,bottom:l.bottom,
          time:time.textContent,timeTop:r.top,timeVisible:r.width>0&&r.height>0,
          title:title.innerText.trim()};
      }));
      const a=geom.find(g=>g.name==='ST'),b=geom.find(g=>g.name==='全校集会');
      assert.deepEqual([a.time,b.time],['09:50','10:05']);
      if(width>=390)assert.deepEqual([a.title,b.title],['ST','全校集会']);
      assert(Math.abs(a.arrowHeight-10)<0.5&&Math.abs(b.arrowHeight-20)<0.5,JSON.stringify(geom));
      assert(Math.abs(a.arrowX-b.arrowX)<0.5,JSON.stringify(geom));
      assert(geom.every(g=>Math.abs(g.arrowTop-g.top)<0.5&&Math.abs(g.top-g.timeTop)<0.5&&g.timeVisible&&g.title.replace(/…/g,'').length>0),JSON.stringify(geom));
      for(let i=0;i<geom.length;i++)for(let j=i+1;j<geom.length;j++){
        const x=geom[i],y=geom[j];
        assert(x.bottom<=y.top+0.5||y.bottom<=x.top+0.5||x.right<=y.left+0.5||y.right<=x.left+0.5,JSON.stringify({width,x,y}));
      }
      const toggle=page.locator('#calendarTaskVisibilityBtn');
      const child=grid.locator('.cal-plan-block[title="確認作業"]');
      const preview=child.locator('.cal-plan-block-extra-children'),badge=child.locator('.cal-child-count-badge');
      assert.equal(await toggle.textContent(),'タスク OFF');
      assert.equal(await preview.isVisible(),false);
      assert.equal(await badge.isVisible(),false);
      await toggle.tap();
      await preview.waitFor({state:'visible'});
      assert(await badge.isVisible());
      const extras=await grid.locator('.cal-plan-block-extra-children').evaluateAll(es=>es.filter(e=>e.getClientRects().length).map(e=>({
        bottom:e.getBoundingClientRect().bottom,limit:e.parentElement.getBoundingClientRect().bottom,
        height:e.getBoundingClientRect().height,line:parseFloat(getComputedStyle(e).lineHeight)
      })));
      assert(extras.length>=1&&extras.every(e=>e.bottom<=e.limit+0.6&&e.height+0.5>=e.line),JSON.stringify(extras));
      await toggle.tap();
      assert(!await preview.isVisible()&&!await badge.isVisible());
      // The narrow visual thumb keeps the large invisible touch target.
      const thumb=page.locator('#calendarCalScrollbarThumb');
      await page.evaluate(()=>{document.getElementById('calendarWeekBody').scrollTop=150;});
      await page.waitForTimeout(950);
      const idle=await thumb.evaluate(e=>({hit:e.getBoundingClientRect().width,visual:parseFloat(getComputedStyle(e,'::before').width),opacity:parseFloat(getComputedStyle(e,'::before').opacity)}));
      assert(idle.hit>=20&&idle.visual<=5.1&&idle.opacity<0.5,JSON.stringify(idle));
      const r=await thumb.boundingBox();
      await page.mouse.move(r.x+r.width/2,r.y+r.height/2);
      await page.mouse.down();
      await page.mouse.move(r.x+r.width/2,r.y+r.height/2+25,{steps:5});
      await page.mouse.up();
      assert(await page.evaluate(()=>document.getElementById('calendarWeekBody').scrollTop)>150);
      assert.equal(await page.evaluate(k=>window.AppDataStorage.getItem(k),key),before);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  }
});

async function verifyDailyConsecutivePlans(engine, widths) {
  for (const width of widths) {
    const {page,context,errors}=await open(width,844,true,'light',[],engine);
    try {
      const {daily}=await todayInfo(page),key='todoStopwatch:plans:v1';
      const plans=[
        {id:'one',label:'資料確認',startMin:660,endMin:690},
        {id:'two',label:'電話連絡',startMin:690,endMin:720},
        {id:'three',label:'書類提出',startMin:720,endMin:750},
        {id:'buffer',label:'打ち合わせ',startMin:780,endMin:810,afterBufferMin:15},
        {id:'buffer-overlap',label:'次の作業',startMin:810,endMin:840},
        {id:'standalone',label:'別の予定',startMin:870,endMin:900},
      ];
      await page.evaluate(({key,daily,plans})=>{
        window.AppDataStorage.setItem(key,JSON.stringify({[daily]:plans}));
        localStorage.setItem('todoStopwatch:dailyArrowPlans:v1','1');
        localStorage.setItem('todoStopwatch:dailySmartPlanTitles:v1','1');
      },{key,daily,plans});
      await page.reload();
      const before=await page.evaluate(k=>window.AppDataStorage.getItem(k),key);
      for (const smart of [true,false]) {
        if(!smart){
          await switchTab(page,'settings');
          const toggle=page.locator('#dailySmartPlanTitlesToggle');
          if(!await toggle.isVisible())await page.getByText('表示設定',{exact:true}).tap();
          await toggle.uncheck();
        }
        await switchTab(page,'daily');
        const geom=await page.locator('#calendarWeekGrid .arrow-plan-block').evaluateAll(es=>es.map(e=>{
          const a=e.querySelector('.plan-duration-arrow').getBoundingClientRect();
          const l=e.querySelector('.plan-arrow-label').getBoundingClientRect();
          const row=e.querySelector('.cal-plan-block-title'),t=e.querySelector('.cal-plan-time');
          const tr=row.getBoundingClientRect(),ti=t.getBoundingClientRect();
          return {name:e.title,x:a.left,y:a.top,h:a.height,labelX:l.left,labelTop:l.top,labelBottom:l.bottom,
            time:t.textContent,mode:e.dataset.arrowLabelMode||'stacked',text:row.innerText.trim(),
            titleWidth:tr.width,titleHeight:tr.height,timeWidth:ti.width,titleTop:tr.top,timeTop:ti.top,
            fits:row.scrollHeight<=row.clientHeight+1&&row.scrollWidth<=row.clientWidth+1};
        }));
        const chain=plans.slice(0,3).map(p=>geom.find(x=>x.name===p.label));
        assert(chain.every(p=>p&&Math.abs(p.x-chain[0].x)<0.5&&Math.abs(p.labelX-chain[0].labelX)<0.5&&Math.abs(p.h-20)<0.5));
        assert.deepEqual(chain.map(p=>p.time),['11:00','11:30','12:00']);
        assert.deepEqual(chain.map(p=>p.text),plans.slice(0,3).map(p=>p.label));
        assert(chain.every(p=>p.titleWidth>0&&p.titleHeight>0&&p.timeWidth>0&&p.fits),JSON.stringify({width,smart,chain}));
        assert(chain.slice(0,2).every((p,i)=>p.mode==='inline'&&p.labelBottom<=chain[i+1].labelTop+0.5&&Math.abs(p.y-chain[i+1].y+20)<0.5));
        assert(Math.abs(geom.find(p=>p.name===plans[3].label).x-geom.find(p=>p.name===plans[4].label).x)>8);
        assert(Math.abs(geom.find(p=>p.name===plans[5].label).x-chain[0].x)<0.5);
      }
      assert.equal(await page.evaluate(k=>window.AppDataStorage.getItem(k),key),before);
      assert.deepEqual(errors,[]);
    }finally{await context.close();}
  }
}
test('daily consecutive 30-minute plans align while actual buffered overlaps separate',async()=>{await verifyDailyConsecutivePlans(browser,[320,390,430]);});
test('WebKit daily consecutive 30-minute plans align in both title modes',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyDailyConsecutivePlans(engine,[320,390]);}finally{await engine.close();}
});

test('compact settings gear and task group headings preserve dates, task order and timers',async()=>{
  const {page,context,errors}=await open(320,844,true);
  try{
    const {daily,weekly}=await todayInfo(page);
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const tomorrow=await page.evaluate(()=>{const d=new Date();d.setDate(d.getDate()+1);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');});
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const item=(label,priority=false,planId=null)=>({label,priority,...(priority?{carryoverFrom:daily}:{}),planId,elapsedMs:0,running:false,startedAt:null,showOnMonthly:false,completed:false});
    state.items=[item('優先タスク',true),item('予定タスク',false,'p1'),item('今日タスク')];
    await context.addInitScript(({state,daily,weekly,tomorrow})=>{
      if(localStorage.getItem('group-fixture'))return;
      localStorage.setItem('group-fixture','1');
      const p='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(p+'v6',JSON.stringify(state));
      localStorage.setItem(p+'plans:v1',JSON.stringify({[daily]:[{id:'p1',label:'予定タスク',startMin:540,endMin:570,ink:'green',children:[{id:'c1',label:'予定の子',parentId:null}]}]}));
      localStorage.setItem(p+'drafts:v1',JSON.stringify({[tomorrow]:[{label:'未来の今日中',priority:false,elapsedMs:0,running:false}]}));
      localStorage.setItem(p+'thisWeekTasks:v1',JSON.stringify({[weekly]:[{label:'週タスク'}]}));
    },{state,daily,weekly,tomorrow});
    await page.reload();
    await page.locator('.tab-tasklist.active').waitFor();
    const nav=await page.locator('#tabs .tab-btn').evaluateAll(els=>els.map(e=>({cls:e.className,w:e.getBoundingClientRect().width,x:e.getBoundingClientRect().x})));
    assert.match(nav.at(-1).cls,/tab-settings/);
    assert(nav.at(-1).w<nav[0].w);
    assert(nav.at(-1).x>nav[3].x);
    assert.equal(await page.locator('#settingsTabBtn').getAttribute('aria-label'),'設定');
    const groups=await list(page).locator('.tasklist-group').evaluateAll(els=>els.map(el=>({heading:el.querySelector('h2').firstChild.textContent,date:el.querySelector('.tasklist-group-date')?.textContent||'',labels:[...el.querySelectorAll('.cal-unplanned-chip-label')].map(e=>e.textContent)})));
    assert.deepEqual(groups.slice(0,3).map(g=>g.heading),['繰越','スケジュール内','今日中']);
    assert(groups.some(g=>g.date&&g.labels.includes('未来の今日中')));
    assert.equal(groups.at(-1).heading,'いつか');
    assert(groups.some(g=>g.heading==='今週中'&&g.labels.includes('週タスク')));
    assert.equal(await list(page).locator('.tasklist-stopwatch').count()>0,true);
    assert.equal(await page.locator('button.someday-expand-all-btn').count(),0);
    await switchTab(page,'settings');
    await page.reload();
    await page.locator('.tab-settings.active').waitFor();
    await switchTab(page,'tasklist');
    assert.equal(await list(page).locator('.tasklist-group').count(),groups.length);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

async function verifySmoothTaskReordering(engine, useTouch) {
  // Distinct roots in the same category plus a parent family and many
  // rows below the fold. Nothing is written to an actual user account.
  const tasks=[
    {id:'a',label:'先頭',parentId:null},
    {id:'p',label:'親タスク',parentId:null,colorIdx:0},
    {id:'child',label:'子タスク',parentId:'p'},
    {id:'grandchild',label:'孫タスク',parentId:'child'},
    ...Array.from({length:24},(_,i)=>({id:'r'+i,label:'並べ替え確認'+i,parentId:null}))
  ];
  const {page,context,errors}=await open(390,740,true,'light',tasks,engine);
  try {
    const cdp=useTouch?await context.newCDPSession(page):null;
    const down=async p=>{if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p]});else{await page.mouse.move(p.x,p.y);await page.mouse.down();}};
    const move=async p=>{if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[p]});else await page.mouse.move(p.x,p.y,{steps:6});};
    const up=async()=>{if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});else await page.mouse.up();};
    const cancelDrag=async()=>{if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});else{await page.evaluate(()=>document.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1})));await page.mouse.up();}};
    const stored=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:someday:v1')));
    const roots=async()=> (await stored()).filter(t=>!t.parentId).map(t=>t.id);
    const pos=async label=>{
      const el=chip(page,label);await el.scrollIntoViewIfNeeded();
      const r=await el.boundingBox();return {x:r.x+Math.min(40,r.width*.27),y:r.y+r.height/2};
    };
    const preview=page.locator('.tasklist-drag-preview');
    const slot=page.locator('.tasklist-reorder-slot');
    const start=async label=>{const p=await pos(label);await down(p);await preview.waitFor({state:'visible'});return p;};
    const before=await roots();
    // A longer family is lifted as a single slot; moving its root above
    // another task shows the animation while the data remains uncommitted.
    const p=await start('親タスク');
    const head=await pos('先頭');
    const initial=await preview.boundingBox();
    await move({x:p.x,y:head.y-2});
    const moved=await preview.boundingBox();
    assert(Math.abs((moved.y-initial.y)-(head.y-2-p.y))<3);
    assert.equal(await slot.getByText('子タスク',{exact:true}).count(),1);
    assert.deepEqual(await roots(),before);
    await page.waitForFunction(()=>document.querySelector('.tasklist-reorder-slot')===document.querySelector('.tasklist-reorder-slot').parentElement.querySelector('.tasklist-family-block'));
    await up();
    await preview.waitFor({state:'hidden'});
    assert.deepEqual((await roots()).slice(0,3),['p','a','r0']);
    const after=await stored();
    assert.equal(after.find(t=>t.id==='child').parentId,'p');
    assert.equal(after.find(t=>t.id==='grandchild').parentId,'child');
    // Cancel after changing the visible slot: no persistence, no modal.
    const order=await roots();
    const a=await start('先頭');
    const h=await pos('親タスク');
    await move({x:a.x,y:h.y-2});
    await cancelDrag();await preview.waitFor({state:'hidden'});
    assert.deepEqual(await roots(),order);
    assert.equal(await modal(page).isVisible(),false);
    // Move via the bottom edge. Even a stationary pointer must advance
    // the scroll position and the insertion slot without losing its anchor.
    const startPoint=await start('先頭');
    const bounds=await page.locator('#tasklistScrollArea').boundingBox();
    const scrollBefore=await page.locator('#tasklistScrollArea').evaluate(e=>e.scrollTop);
    const bottom={x:startPoint.x,y:bounds.y+bounds.height-5};
    await move(bottom);
    await page.waitForFunction(top=>document.getElementById('tasklistScrollArea').scrollTop>top+95,scrollBefore);
    const fixed=await preview.boundingBox();
    await page.waitForTimeout(180);
    assert(Math.abs((await preview.boundingBox()).y-fixed.y)<2);
    await up();await preview.waitFor({state:'hidden'});
    const scrolledOrder=await roots();
    assert(scrolledOrder.indexOf('a')>3,JSON.stringify(scrolledOrder));
    await page.reload();
    await page.locator('.tab-tasklist.active').waitFor();
    assert.deepEqual(await roots(),scrolledOrder);
    // Lifting a family and dropping outside the task area must restore it.
    await page.locator('#tasklistScrollArea').evaluate(el=>el.scrollTop=0);
    const rootPoint=await start('親タスク');
    const navRect=await page.locator('#tabs').boundingBox();
    await move({x:rootPoint.x,y:navRect.y+navRect.height/2});
    await up();await preview.waitFor({state:'hidden'});
    assert.deepEqual(await roots(),scrolledOrder);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}

async function verifyTasklistSelectionGuard(engine, useTouch) {
  const {page,context,errors}=await open(390,740,true,'light',[],engine);
  try {
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    state.items=[
      ...['優先の一番','優先の二番','優先の三番','今日中の一番'].map((label,i)=>({
        label,priority:i<3,...(i<3?{carryoverFrom:state.day}:{}),planId:null,elapsedMs:0,running:false,startedAt:null,completed:false,showOnMonthly:false
      })),
      {label:'完了した優先',priority:false,carryoverFrom:state.day,wasPriorityBeforeCompleted:true,planId:null,elapsedMs:0,running:false,
        startedAt:null,completed:true,tasklistCompletedOn:state.day,tasklistCompletedIndex:3,showOnMonthly:false}
    ];
    await context.addInitScript(s=>{
      if(localStorage.getItem('selection-guard-fixture'))return;
      localStorage.setItem('selection-guard-fixture','1');
      localStorage.setItem('todoStopwatch:profile:v1:guest:todoStopwatch:v6',JSON.stringify(s));
    },state);
    await page.reload();
    const first=chip(page,'優先の一番'),third=chip(page,'優先の三番');
    await first.waitFor();
    // The native selection prevention must be in force BEFORE the drag
    // starts, including the timer, the non-draggable completed card and
    // group heading. A rule limited to a dragging class is too late on iOS.
    const guard=await list(page).evaluate(el=>{
      const nodes=[...el.querySelectorAll('.cal-unplanned-chip-label,.tasklist-stopwatch-time,.tasklist-group-heading')];
      const styles=nodes.map(node=>getComputedStyle(node).userSelect||getComputedStyle(node).webkitUserSelect);
      const label=el.querySelector('button.tasklist-reorder-handle .cal-unplanned-chip-label');
      const cancelled=['selectstart','contextmenu','dragstart'].map(type=>
        !label.dispatchEvent(new Event(type,{bubbles:true,cancelable:true})));
      const touch=new Event('touchstart',{bubbles:true,cancelable:true});
      Object.defineProperty(touch,'touches',{value:[{}]});
      return {styles,cancelled,touchCancelled:!label.dispatchEvent(touch)};
    });
    assert(guard.styles.length>=12&&guard.styles.every(v=>v==='none'),JSON.stringify(guard));
    assert.deepEqual(guard.cancelled,[true,true,true]);
    assert.equal(guard.touchCancelled,true);

    const cdp=useTouch?await context.newCDPSession(page):null;
    const a=await first.locator('.cal-unplanned-chip-label').boundingBox();
    const c=await third.locator('.cal-unplanned-chip-label').boundingBox();
    const from={x:c.x+20,y:c.y+c.height/2},to={x:a.x+20,y:a.y+a.height/2-3};
    const preview=page.locator('.tasklist-drag-preview');
    if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[from]});
    else{await page.mouse.move(from.x,from.y);await page.mouse.down();}
    await preview.waitFor();
    // Hold beyond Safari's native text-selection threshold, then move over
    // neighbouring labels. A duplicate native text drag must never occur.
    await page.waitForTimeout(600);
    assert.equal(await preview.locator('.cal-unplanned-chip-label').evaluate(el=>getComputedStyle(el).userSelect||getComputedStyle(el).webkitUserSelect),'none');
    if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[to]});
    else await page.mouse.move(to.x,to.y,{steps:8});
    assert.equal(await page.evaluate(()=>window.getSelection().toString()),'');
    if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    else await page.mouse.up();
    await preview.waitFor({state:'hidden'});
    const priority=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')).items
      .filter(t=>t.priority&&!t.completed).map(t=>t.label));
    assert.deepEqual(priority,['優先の三番','優先の一番','優先の二番']);
    assert.equal(await page.evaluate(()=>window.getSelection().toString()),'');
    await third.tap();
    await modal(page).waitFor();
    await page.locator('#somedayChoiceEditBtn').click();
    const input=page.locator('#nameModalInput');
    await input.waitFor();
    const editable=await input.evaluate(el=>{
      el.focus();el.setSelectionRange(0,el.value.length);
      return el.selectionEnd>el.selectionStart &&
        el.dispatchEvent(new Event('selectstart',{bubbles:true,cancelable:true}));
    });
    assert.equal(editable,true);
    await page.locator('#nameModalCancel').click();
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}

async function verifyTasklistCrossCategory(engine,useTouch) {
  const tasks=[
    {id:'sroot',label:'いつかの親',parentId:null,memo:'親メモ',flow:{id:'transfer-parent',waiting:true,next:[{id:'transfer-next',label:'親の次',waiting:false}]}},
    {id:'sc',label:'いつかの子',parentId:'sroot',memo:'子メモ',taskTimerId:'child-timer',flow:{id:'transfer-child',waiting:false,next:[{id:'transfer-child-next',label:'子の次',waiting:true}]}},
    {id:'leaf',label:'いつかの単独',parentId:null}
  ];
  const {page,context,errors}=await open(390,930,true,'light',tasks,engine);
  try {
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const {daily,weekly}=await todayInfo(page);
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const item=(label,priority=false,extra={})=>({label,priority,...(priority?{carryoverFrom:daily}:{}),planId:null,elapsedMs:0,running:false,startedAt:null,showOnMonthly:false,completed:false,...extra});
    state.items=[
      item('優先A',true,{memo:'移動するメモ',taskTimerId:'moving-timer'}),item('優先B',true),item('予定のタスク',false,{planId:'fixed-plan'}),
      item('今日タスク'),
      item('完了済み',false,{completed:true,carryoverFrom:daily,wasPriorityBeforeCompleted:true,tasklistCompletedIndex:1,tasklistCompletionId:'complete-fixture',tasklistCompletedOn:daily})
    ];
    state.completedTaskHistory=[{id:'complete-fixture',date:daily,label:'完了済み'}];
    state.taskTimers=[item('優先A',false,{id:'moving-timer',elapsedMs:12345}),item('いつかの子',false,{id:'child-timer',elapsedMs:6789})];
    await context.addInitScript(({state,daily,weekly})=>{
      if(localStorage.getItem('cross-category-fixture'))return;
      localStorage.setItem('cross-category-fixture','1');
      const p='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(p+'v6',JSON.stringify(state));
      localStorage.setItem(p+'plans:v1',JSON.stringify({[daily]:[{id:'fixed-plan',label:'予定のタスク',startMin:600,endMin:630,plannerKind:'task'}]}));
      localStorage.setItem(p+'thisWeekTasks:v1',JSON.stringify({[weekly]:[{label:'週タスク'}]}));
    },{state,daily,weekly});
    await page.reload();
    const cdp=useTouch?await context.newCDPSession(page):null;
    const down=async p=>{if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p]});else{await page.mouse.move(p.x,p.y);await page.mouse.down();}};
    const move=async p=>{if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[p]});else await page.mouse.move(p.x,p.y,{steps:6});};
    const up=async()=>{if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});else await page.mouse.up();};
    const getState=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const getWeeks=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:thisWeekTasks:v1')||'{}'));
    const getSomeday=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:someday:v1')||'[]'));
    const group=(kind,key)=>list(page).locator('.tasklist-list[data-tasklist-kind="'+kind+'"][data-tasklist-key="'+key+'"]');
    const displayed=target=>target.locator(':scope > .tasklist-family-block').evaluateAll(els=>els.map(e=>e.querySelector('button.cal-unplanned-chip').getAttribute('aria-label')));
    const preview=page.locator('.tasklist-drag-preview'),slot=page.locator('.tasklist-cross-slot');
    const start=async label=>{
      const el=chip(page,label);await el.scrollIntoViewIfNeeded();
      const r=await el.locator('.cal-unplanned-chip-label').boundingBox();
      const p={x:r.x+20,y:r.y+r.height/2};
      await down(p);await preview.waitFor();return p;
    };
    const go=async (p,target,fraction=.3)=>{
      const r=await target.boundingBox();
      await move({x:p.x,y:r.y+r.height*fraction});
    };
    const priority=group('priority',daily),today=group('today',daily),week=group('weekly',weekly),someday=group('someday','');
    await chip(page,'今日タスク').waitFor();
    assert.deepEqual(await displayed(priority),['優先A','完了済み','優先B']);
    const startState=await getState();
    // Carryover is automatic: today -> carryover must be rejected.
    let p=await start('今日タスク');
    await go(p,priority.locator(':scope > .tasklist-family-block').filter({hasText:'完了済み'}),.2);
    await page.locator('.tasklist-group.tasklist-drop-blocked').waitFor();
    assert.equal(await slot.count(),0);
    await up();await preview.waitFor({state:'hidden'});
    assert.deepEqual((await getState()).items,startState.items);
    // Scheduled tasks remain unavailable as drop targets.
    p=await start('優先A');
    await go(p,chip(page,'予定のタスク'),.5);
    await page.locator('.tasklist-group.tasklist-drop-blocked').waitFor();
    assert.equal(await slot.count(),0);
    await up();await preview.waitFor({state:'hidden'});
    assert.deepEqual((await getState()).items,startState.items);
    // An actual carried task can return to today's list at the shown slot.
    p=await start('優先A');
    await go(p,today.locator(':scope > .tasklist-family-block').first(),.2);
    await slot.waitFor();
    assert.equal(await today.locator('.tasklist-cross-slot').count(),1);
    assert.equal(await slot.evaluate(e=>e.nextElementSibling?.querySelector('button.cal-unplanned-chip')?.getAttribute('aria-label')),'今日タスク');
    assert.deepEqual((await getState()).items,startState.items);
    await up();await preview.waitFor({state:'hidden'});
    assert.deepEqual(await displayed(today),['優先A','今日タスク']);
    const saved=await getState();
    assert.equal(saved.items.find(t=>t.label==='優先A').priority,false);
    assert.equal(saved.items.find(t=>t.label==='優先A').carryoverFrom,undefined);
    assert.equal(saved.items.find(t=>t.label==='優先A').memo,'移動するメモ');
    assert.equal(saved.taskTimers.find(t=>t.id==='moving-timer').elapsedMs,12345);

    // A parent can cross between hierarchical categories with its child,
    // memo and timer. It cannot be sent to a flat daily group.
    await page.locator('#tasklistScrollArea').evaluate(e=>e.scrollTop=e.scrollHeight);
    p=await start('いつかの親');
    await go(p,week.locator(':scope > .tasklist-family-block').first(),.2);
    await slot.waitFor();assert.equal(await week.locator('.tasklist-cross-slot').count(),1);
    await up();await preview.waitFor({state:'hidden'});
    const weeklyItems=(await getWeeks())[weekly];
    assert.deepEqual(weeklyItems.map(t=>t.label),['いつかの親','週タスク']);
    assert.equal(weeklyItems[0].memo,'親メモ');
    assert.equal(weeklyItems[0].children[0].memo,'子メモ');
    assert.equal(weeklyItems[0].children[0].taskTimerId,'child-timer');
    assert.deepEqual(weeklyItems[0].flow,tasks[0].flow);
    assert.deepEqual(weeklyItems[0].children[0].flow,tasks[1].flow);
    assert(!(await getSomeday()).some(t=>t.id==='sroot'||t.id==='sc'));
    p=await start('いつかの親');
    await go(p,someday.locator(':scope > .tasklist-family-block').first(),.2);
    await slot.waitFor();
    await up();await preview.waitFor({state:'hidden'});
    const tree=await getSomeday();
    const parent=tree.find(t=>t.label==='いつかの親'),child=tree.find(t=>t.label==='いつかの子');
    assert.equal(child.parentId,parent.id);
    assert.equal(child.taskTimerId,'child-timer');
    assert.deepEqual(parent.flow,tasks[0].flow);
    assert.deepEqual(child.flow,tasks[1].flow);
    assert.deepEqual((await getWeeks())[weekly].map(t=>t.label),['週タスク']);
    await page.reload();await chip(page,'いつかの親').waitFor();
    assert.deepEqual(await displayed(today),['優先A','今日タスク']);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}

async function verifyCalendarTrayNeighborAnimation(engine,useTouch) {
  const tasks=['いつか甲','いつか乙','いつか丙'].map((label,i)=>({id:'h'+i,label,parentId:null}));
  const {page,context,errors}=await open(390,844,true,'light',tasks,engine);
  try {
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    state.items=['甲','乙'].map(label=>({label,priority:true,carryoverFrom:state.day,planId:null,elapsedMs:0,running:false,startedAt:null,completed:false,showOnMonthly:false}));
    await context.addInitScript(data=>{
      if(localStorage.getItem('horizontal-reorder-fixture'))return;
      localStorage.setItem('horizontal-reorder-fixture','1');
      localStorage.setItem('todoStopwatch:profile:v1:guest:todoStopwatch:v6',JSON.stringify(data));
    },state);
    await page.reload();
    await switchTab(page,'daily');
    const todayTray=page.locator('#calendarUnplannedList');
    if(!await todayTray.isVisible()) await page.locator('#calendarTaskVisibilityBtn').tap();
    await todayTray.waitFor();
    const cdp=useTouch?await context.newCDPSession(page):null;
    async function dragNeighbor(tray,firstLabel,secondLabel,edge=true) {
      const first=tray.getByText(firstLabel,{exact:true}).locator('..');
      const second=tray.getByText(secondLabel,{exact:true}).locator('..');
      await first.waitFor();await second.waitFor();
      const a=await first.boundingBox(),b=await second.boundingBox();
      // Use the edge rather than the middle of the destination chip so
      // Someday does not interpret the gesture as a child-task transfer.
      const from={x:a.x+a.width/2,y:a.y+a.height/2},to={x:edge?b.x+b.width-3:b.x+b.width/2,y:from.y};
      if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[from]});
      else{await page.mouse.move(from.x,from.y);await page.mouse.down();}
      await tray.locator('.armed').waitFor();
      if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[to]});
      else await page.mouse.move(to.x,to.y);
      const animated=await second.evaluate(el=>{
        const animation=el.getAnimations().find(a=>a.effect?.getTiming().duration===340);
        return {duration:animation?.effect.getTiming().duration, moving:animation?.playState==='running'};
      });
      assert.deepEqual(animated,{duration:340,moving:true});
      const grabbed=await first.boundingBox();
      assert(Math.abs(grabbed.x+grabbed.width/2-to.x)<3,JSON.stringify({grabbed,to}));
      await page.waitForFunction(()=>!document.querySelector('#calendarUnplannedList .reordering, #calendarPriorityList .reordering') ||
        [...document.querySelectorAll('#calendarUnplannedList .cal-unplanned-chip,#calendarPriorityList .cal-unplanned-chip')].every(el=>el.getAnimations().every(a=>a.effect?.getTiming().duration!==340)));
      if(cdp)await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      else await page.mouse.up();
      assert.equal(await tray.locator('.reordering').count(),0);
      assert.deepEqual((await tray.locator('.cal-unplanned-chip-label').allTextContents()).slice(0,2),[secondLabel,firstLabel]);
    }
    await dragNeighbor(todayTray,'いつか甲','いつか乙');
    const priority=page.locator('#calendarPriorityList');
    await dragNeighbor(priority,'甲','乙',false);
    const saved=await page.evaluate(()=>({
      someday:JSON.parse(window.AppDataStorage.getItem('todoStopwatch:someday:v1')),
      items:JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')).items
    }));
    assert.deepEqual(saved.someday.map(t=>t.id),['h1','h0','h2']);
    assert(saved.someday.every(t=>!t.parentId));
    assert.deepEqual(saved.items.filter(t=>t.priority).map(t=>t.label),['乙','甲']);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}

test('task page smooth reorder tracks touch, animates family slots and auto-scrolls',async()=>{
  await verifySmoothTaskReordering(browser,true);
  await verifyTasklistSelectionGuard(browser,true);
  await verifyTasklistCrossCategory(browser,true);
  await verifyCalendarTrayNeighborAnimation(browser,true);
});
test('WebKit task page smooth reorder retains family, cancels and auto-scrolls',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{
    await verifySmoothTaskReordering(engine,false);
    await verifyTasklistSelectionGuard(engine,false);
    await verifyTasklistCrossCategory(engine,false);
    await verifyCalendarTrayNeighborAnimation(engine,false);
  }finally{await engine.close();}
});

test('carryover midnight preserves trees, memo, timer history and future tasks; tray is optional',async()=>{
  const {page,context,errors}=await open(390,844,true,'light',[]);
  try {
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const {daily}=await todayInfo(page);
    const next=await page.evaluate(()=>{const d=new Date();d.setDate(d.getDate()+1);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');});
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const item=(label,extra={})=>({label,priority:false,planId:null,elapsedMs:0,running:false,startedAt:null,showOnMonthly:false,completed:false,...extra});
    state.items=[item('旧最優先',{priority:true,memo:'旧メモ'}),item('今日中の残り'),item('すでに繰越',{priority:true,carryoverFrom:'2026-01-01'}),
      item('緑の予定',{planId:'green',taskTimerId:'carry-timer'}),item('赤の予定',{planId:'red'}),item('青の予定',{planId:'blue'}),
      item('鉛筆の予定',{planId:'pencil'}),item('完了済み緑',{planId:'done',completed:true})];
    state.taskTimers=[item('緑の予定',{id:'carry-timer',elapsedMs:60000})];
    const plans=[
      {id:'green',label:'緑の予定',plannerInk:'green',startMin:600,endMin:630,memo:'予定メモ',
        children:[{id:'child',label:'残った子',parentId:null,memo:'子メモ',done:false},{id:'completed',label:'完了済み子',parentId:null,done:true}]},
      ...['red','blue','pencil','done'].map((id,i)=>({id,label:['赤の予定','青の予定','鉛筆の予定','完了済み緑'][i],plannerInk:id==='done'?'green':id,startMin:660+i*30,endMin:690+i*30}))
    ];
    await context.addInitScript(({state,plans,daily,next})=>{
      if(localStorage.getItem('carryover-fixture'))return;
      localStorage.setItem('carryover-fixture','1');
      const prefix='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(prefix+'v6',JSON.stringify(state));
      localStorage.setItem(prefix+'plans:v1',JSON.stringify({[daily]:plans}));
      localStorage.setItem(prefix+'drafts:v1',JSON.stringify({[next]:[{label:'翌日の既存タスク',priority:true,planId:null,elapsedMs:0,running:false,startedAt:null,completed:false}]}));
    },{state,plans,daily,next});
    await page.reload();
    const read=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const group=kind=>list(page).locator('.tasklist-list[data-tasklist-kind="'+kind+'"]');
    await chip(page,'旧最優先').waitFor();
    assert.equal((await read()).items.find(t=>t.label==='旧最優先').priority,false);
    assert.equal(await group('priority').getByRole('button',{name:'旧最優先',exact:true}).count(),0);
    assert.equal(await group('priority').getByRole('button',{name:'すでに繰越',exact:true}).count(),1);
    await page.clock.setFixedTime(new Date((await page.evaluate(()=>Date.now()))+86400000));
    await page.waitForFunction(date=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')).day===date,next);
    await group('priority').getByRole('button',{name:'残った子',exact:true}).waitFor();
    const saved=await read();
    const carried=saved.items.filter(t=>t.priority);
    assert.deepEqual(carried.map(t=>t.label),['すでに繰越','緑の予定','旧最優先','今日中の残り']);
    assert(carried.every(t=>!t.planId&&!t.completed));
    assert.equal(carried.find(t=>t.label==='緑の予定').memo,'予定メモ');
    assert.equal(carried.find(t=>t.label==='緑の予定').taskTimerId,'carry-timer');
    assert(saved.carriedPlanKeys.includes(JSON.stringify([daily,'green'])));
    assert.deepEqual(carried.find(t=>t.label==='緑の予定').children.map(c=>[c.label,c.memo]),[['残った子','子メモ']]);
    assert.equal(saved.items.find(t=>t.label==='翌日の既存タスク').priority,false);
    const history=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:history:v1')));
    assert(history.some(h=>h.items.some(it=>it.label==='緑の予定'&&it.elapsedMs===60000)));
    await switchTab(page,'daily');
    assert.equal(await page.locator('#calendarPriorityBox').isVisible(),false);
    const before=await page.locator('#calendarWeekBody').evaluate(e=>e.clientHeight);
    await page.locator('#calendarTaskVisibilityBtn').tap();
    await page.locator('#calendarPriorityList').getByText('緑の予定',{exact:true}).waitFor();
    assert.equal(await page.locator('#calendarPriorityAddBtn').count(),0);
    assert(await page.locator('#calendarWeekBody').evaluate(e=>e.clientHeight)<before);
    // Reschedule a carried family with the ordinary calendar drag.
    const source=page.locator('#calendarPriorityList').getByText('緑の予定',{exact:true});
    await source.scrollIntoViewIfNeeded();
    const sourceRect=await source.boundingBox(), body=await page.locator('#calendarWeekBody').boundingBox();
    const target=await page.locator('#calendarWeekGrid .calendar-day-col').boundingBox();
    await page.mouse.move(sourceRect.x+sourceRect.width/2,sourceRect.y+sourceRect.height/2);
    await page.mouse.down();
    await page.mouse.move(sourceRect.x+sourceRect.width/2,body.y+100,{steps:8});
    await page.mouse.move(target.x+target.width/2,body.y+100,{steps:8});
    await page.mouse.up();
    await page.locator('#calendarWeekGrid .cal-plan-block').filter({hasText:'緑の予定'}).waitFor();
    const scheduled=(await read()).items.find(t=>t.label==='緑の予定');
    assert(scheduled.planId&&!scheduled.priority&&!scheduled.carryoverFrom);
    const newPlans=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1')));
    assert.equal(newPlans[next].find(p=>p.id===scheduled.planId).children[0].memo,'子メモ');
    assert.equal(newPlans[daily].find(p=>p.id==='green').children.length,2);
    await page.reload();
    await switchTab(page,'tasklist');
    assert.equal((await read()).items.filter(t=>t.label==='緑の予定').length,1);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
});

async function verifyHistoricalCarryoverRecovery(engine,width) {
  const {page,context,errors}=await open(width,844,true,'light',[],engine);
  try {
    const {daily}=await todayInfo(page);
    const past=await page.evaluate(()=>{const d=new Date();d.setDate(d.getDate()-6);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');});
    await page.waitForFunction(()=>window.AppDataStorage.getItem("todoStopwatch:v6")!==null);
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const item=(label,extra={})=>({label,priority:false,planId:null,elapsedMs:0,running:false,startedAt:null,showOnMonthly:false,completed:false,...extra});
    const source={id:'old-green',label:'救済対象',plannerInk:'green',startMin:480,endMin:540,memo:'元のメモ',
      children:[{id:'one',label:'未完了の子',parentId:null},{id:'two',label:'完了の子',parentId:null,done:true}]};
    const other=[{id:'old-done',label:'完了済み予定',plannerInk:'green',startMin:540,endMin:600},
      {id:'old-red',label:'赤の予定',plannerInk:'red',startMin:600,endMin:660},
      {id:'old-linked',label:'移動済み予定',plannerInk:'green',startMin:660,endMin:720,taskTimerId:'linked-timer'}];
    state.items=[item('移動先',{taskTimerId:'linked-timer'})];
    await context.addInitScript(({state,past,source,other,completed})=>{
      if(localStorage.getItem('legacy-carryover-fixture'))return;
      localStorage.setItem('legacy-carryover-fixture','1');
      const prefix='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(prefix+'v6',JSON.stringify(state));
      localStorage.setItem(prefix+'plans:v1',JSON.stringify({[past]:[source,...other]}));
      localStorage.setItem(prefix+'drafts:v1',JSON.stringify({[past]:[completed]}));
    },{state,past,source,other,completed:item('完了済み予定',{planId:'old-done',completed:true})});
    await page.reload();
    await switchTab(page,'daily');
    await page.locator('#calendarTodayBtn').tap();
    const visibility=page.locator('#calendarTaskVisibilityBtn');
    if((await visibility.textContent()).includes('OFF'))await visibility.tap();
    for(let i=0;i<6;i++)await page.locator('#calendarPrevBtn').tap();
    const read=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const detail=page.locator('#calendarDetail');
    const recover=detail.locator('.cal-plan-carryover-recover');
    async function select(label) {
      const block=page.locator('#calendarWeekGrid .cal-plan-block').filter({hasText:label});
      await block.scrollIntoViewIfNeeded();
      await block.tap();
      await detail.waitFor();
    }
    // Merely browsing history does not restore anything.
    assert.equal((await read()).items.filter(t=>t.priority).length,0);
    await select('完了済み予定');
    assert.equal(await recover.count(),0);
    await select('赤の予定');
    assert.equal(await recover.count(),0);
    await select('移動済み予定');
    assert.equal(await recover.textContent(),'同じタスクが登録済み');
    assert.equal(await recover.isDisabled(),true);
    await select('救済対象');
    assert.equal(await recover.textContent(),'今日の繰越へ追加');
    await recover.tap();
    await page.locator('#nameModalCancel').tap();
    assert.equal((await read()).items.filter(t=>t.priority).length,0);
    await recover.tap();
    await page.locator('#nameModalOk').tap();
    await page.waitForFunction(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')).items.some(t=>t.label==='救済対象'&&t.priority));
    assert.equal(await recover.textContent(),'繰越へ追加済み');
    assert.equal(await recover.isDisabled(),true);
    const recovered=(await read()).items.filter(t=>t.label==='救済対象');
    assert.equal(recovered.length,1);
    assert.equal(recovered[0].carryoverFrom,past);
    assert.equal(recovered[0].memo,'元のメモ');
    assert.deepEqual(recovered[0].children.map(c=>c.label),['未完了の子']);
    assert.equal(recovered[0].planId,null);
    assert.deepEqual(await page.evaluate(d=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1'))[d],past),[source,...other]);
    await page.reload();
    // Date navigation returns to the user's historical day on reload.
    await page.locator('.tab-daily.active').waitFor();
    await select('救済対象');
    assert.equal(await recover.textContent(),'繰越へ追加済み');
    assert.equal(await recover.isDisabled(),true);
    await page.locator('#calendarTodayBtn').tap();
    assert.equal((await read()).day,daily);
    await page.locator('#calendarPriorityList').getByText('救済対象',{exact:true}).waitFor();
    assert.equal(await page.locator('#calendarPriorityList').getByText('救済対象',{exact:true}).count(),1);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('historical carryover recovery is opt-in and once per source',async()=>verifyHistoricalCarryoverRecovery(browser,390));
test('WebKit historical carryover recovery is opt-in and once per source',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyHistoricalCarryoverRecovery(engine,390);}finally{await engine.close();}
});

async function verifyManualPlanTimes(engine, width) {
  const {page,context,errors}=await open(width,844,true,'light',[],engine);
  try {
    const {daily}=await todayInfo(page);
    await page.clock.setFixedTime(new Date(daily+'T08:00:00+09:00'));
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const plans=[
      {id:'manual-appointment',label:'時刻を変更する予定',plannerInk:'red',startMin:540,endMin:570,beforeBufferMin:15,afterBufferMin:10,memo:'元のメモ'},
      {id:'manual-task',label:'時刻を変更する緑タスク',plannerKind:'task',startMin:660,endMin:690,children:[{id:'manual-child',parentId:null,label:'元の子タスク',done:false}]}
    ];
    state.items=plans.map(p=>({label:p.label,elapsedMs:1234,running:false,startedAt:null,planId:p.id,completed:false,showOnMonthly:false,priority:false}));
    await context.addInitScript(({daily,plans,state})=>{
      if(localStorage.getItem('manual-plan-time-fixture'))return;
      localStorage.setItem('manual-plan-time-fixture','1');
      localStorage.setItem('todoStopwatch:profile:v1:guest:todoStopwatch:v6',JSON.stringify(state));
      localStorage.setItem('todoStopwatch:profile:v1:guest:todoStopwatch:plans:v1',JSON.stringify({[daily]:plans}));
      for(const k of ['dailyArrowPlans','weeklyArrowPlans'])localStorage.setItem('todoStopwatch:'+k+':v1','1');
      localStorage.setItem('todoStopwatch:weeklyWeekendVisible:v1','1');
    },{daily,plans,state});
    await page.reload();
    const read=()=>page.evaluate(d=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1'))[d],daily);
    const appointment=()=>read().then(ps=>ps.find(p=>p.id==='manual-appointment'));
    const task=()=>read().then(ps=>ps.find(p=>p.id==='manual-task'));
    const show=async(prefix,label)=>{
      const block=page.locator('#'+prefix+'WeekGrid .cal-plan-block[title='+JSON.stringify(label)+']');
      await block.locator('.plan-arrow-label').click();
      const detail=page.locator('#'+prefix+'Detail');
      await detail.locator('.cal-plan-time-editor').waitFor();
      return detail;
    };
    await switchTab(page,'daily');
    const detail=await show('calendar',plans[0].label);
    const editor=detail.locator('.cal-plan-time-editor');
    const start=editor.getByRole('textbox',{name:'開始時刻'});
    const end=editor.getByRole('textbox',{name:'終了時刻'});
    const duration=editor.getByRole('combobox',{name:'所要時間'});
    const apply=editor.getByRole('button',{name:'時刻を反映'});
    assert.equal(await start.inputValue(),'09:00');
    assert.equal(await end.inputValue(),'09:30');
    assert.equal(await duration.inputValue(),'30');
    const bounds=await editor.evaluate(e=>{
      const r=e.getBoundingClientRect(),left=e.parentElement.firstElementChild.getBoundingClientRect();
      return {left:r.left,right:r.right,leftRight:left.right,paired:Math.abs(e.children[0].getBoundingClientRect().top-e.children[1].getBoundingClientRect().top)<1,fields:[...e.querySelectorAll('input,select')].map(x=>({width:x.getBoundingClientRect().width,height:x.getBoundingClientRect().height,font:getComputedStyle(x).fontSize}))};
    });
    assert(bounds.left>=bounds.leftRight&&bounds.right<=width&&bounds.paired&&bounds.fields.every(f=>f.width>53&&f.height>=44&&parseFloat(f.font)>=16),JSON.stringify(bounds));
    const choices=await duration.locator('option').evaluateAll(os=>os.map(o=>o.value).filter(Boolean).map(Number));
    assert(choices.every((m,i)=>m===5*(i+1))&&choices.includes(65)&&choices.at(-1)===900);
    await duration.selectOption('65');
    assert.deepEqual([(await appointment()).startMin,(await appointment()).endMin],[540,605]);
    assert.equal(await detail.locator('.cal-plan-time-label').textContent(),'09:00〜10:05');
    await start.fill('0937');
    await end.fill('11:02');
    await apply.click();
    assert.deepEqual([(await appointment()).startMin,(await appointment()).endMin],[577,662]);
    assert.equal(await start.inputValue(),'09:37');
    assert.equal(await duration.inputValue(),'85');
    await end.fill('0938');
    await apply.click();
    assert.equal(await editor.getByRole('alert').isVisible(),true);
    assert.equal((await appointment()).endMin,662);
    await end.fill('2460');
    await apply.click();
    assert.equal((await appointment()).endMin,662);
    await start.fill('2350');
    await end.fill('2400');
    await apply.click();
    const midnight=await appointment();
    assert.deepEqual([midnight.startMin,midnight.endMin,midnight.memo,midnight.beforeBufferMin,midnight.afterBufferMin],[1430,1440,'元のメモ',15,undefined]);
    assert.equal(await end.inputValue(),'24:00');
    assert.deepEqual(await duration.locator('option').evaluateAll(os=>os.map(o=>o.value).filter(Boolean)),['5','10']);
    await detail.getByRole('button',{name:'メモ',exact:true}).click();
    assert.equal(await editor.count(),0);
    assert.equal(await detail.locator('.cal-plan-memo-textarea').inputValue(),'元のメモ');
    await detail.getByRole('button',{name:'子タスク',exact:true}).click();
    assert.equal(await editor.count(),0);
    assert.equal(await detail.locator('.cal-plan-children').isVisible(),true);
    await detail.getByRole('button',{name:'OFF',exact:true}).click();
    assert.equal(await editor.isVisible(),true);

    // Weekly uses the same controls; a green task keeps its child and timer.
    await switchTab(page,'weekly');
    const weekly=await show('weekly',plans[1].label);
    await weekly.getByRole('combobox',{name:'所要時間'}).selectOption('75');
    assert.deepEqual([(await task()).startMin,(await task()).endMin],[660,735]);
    await switchTab(page,'tasklist');
    await chip(page,plans[1].label).click();
    const modal=page.locator('#tasklistPlanDetailContent');
    await modal.locator('.cal-plan-time-editor').waitFor();
    await modal.getByRole('combobox',{name:'所要時間'}).selectOption('35');
    assert.deepEqual([(await task()).startMin,(await task()).endMin],[660,695]);
    assert.equal((await task()).children[0].label,'元の子タスク');
    assert.equal((await task()).plannerKind,'task');
    await page.locator('#tasklistPlanDetailCloseBtn').click();
    await page.reload();
    assert.deepEqual([(await appointment()).startMin,(await appointment()).endMin,(await task()).endMin],[1430,1440,695]);
    const saved=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    assert(saved.items.filter(i=>i.planId==='manual-task'||i.planId==='manual-appointment').every(i=>i.elapsedMs===1234&&!i.completed));
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
}
test('manual plan time and native five-minute duration on mobile, weekly and task detail',async()=>{await verifyManualPlanTimes(browser,320);});
test('WebKit manual plan time and native five-minute duration',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{await verifyManualPlanTimes(engine,390);}finally{await engine.close();}
});

async function verifySelectedPlanViewport(engine,width,height,scheme='light') {
  const {page,context,errors}=await open(width,height,true,scheme,[],engine);
  try {
    const {daily}=await todayInfo(page);
    const plan={id:'follow-plan',label:'選択中の夕方の予定',startMin:1095,endMin:1125,plannerKind:'task',
      children:Array.from({length:8},(_,i)=>({id:'follow-child-'+i,parentId:null,label:'子タスク'+i,done:false}))};
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    state.items=[{label:plan.label,elapsedMs:0,running:false,startedAt:null,planId:plan.id,completed:false,priority:false},
      {label:'今日中のタスク',elapsedMs:0,running:false,startedAt:null,planId:null,completed:false,priority:false}];
    await context.addInitScript(({daily,plan,state})=>{
      if(localStorage.getItem('plan-visibility-fixture'))return;
      localStorage.setItem('plan-visibility-fixture','1');
      const prefix='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(prefix+'v6',JSON.stringify(state));
      localStorage.setItem(prefix+'plans:v1',JSON.stringify({[daily]:[plan]}));
      localStorage.setItem(prefix+'calendarHourRange:v1',JSON.stringify({startMin:300,endMin:1380}));
      localStorage.setItem(prefix+'workHours:v1',JSON.stringify({enabled:true,startMin:480,endMin:1020}));
      for(const k of ['dailyArrowPlans','weeklyArrowPlans'])localStorage.setItem('todoStopwatch:'+k+':v1','1');
      localStorage.setItem('todoStopwatch:calendarTaskTrays:v1',JSON.stringify({daily:true,weekly:true,threeDay:true}));
      localStorage.setItem('todoStopwatch:weeklyWeekendVisible:v1','1');
    },{daily,plan,state});
    await page.reload();
    const assertShown=async prefix=>{
      // isVisible() alone can be true for a clipped, offscreen block.
      await page.waitForFunction(prefix=>{
        const body=document.getElementById(prefix+'WeekBody');
        const block=document.querySelector('#'+prefix+'WeekGrid .cal-plan-block.selected');
        if(!block||body.clientHeight<20)return false;
        const r=body.getBoundingClientRect(),b=block.getBoundingClientRect();
        const l=block.querySelector('.plan-arrow-label')?.getBoundingClientRect()||b;
        const top=r.top+body.clientTop,bottom=top+body.clientHeight;
        return Math.min(b.top,l.top)>=top-1.5&&Math.max(b.bottom,l.bottom)<=bottom+1.5;
      },prefix).catch(async error=>{
        const snapshot=await page.evaluate(prefix=>{
          const body=document.getElementById(prefix+'WeekBody');
          const detail=document.getElementById(prefix+'Detail');
          const block=document.querySelector('#'+prefix+'WeekGrid .cal-plan-block.selected');
          const rect=e=>e?.getBoundingClientRect().toJSON();
          return {prefix,scroll:body.scrollTop,clientHeight:body.clientHeight,scrollHeight:body.scrollHeight,body:rect(body),detail:rect(detail),detailMaxHeight:detail.style.maxHeight,block:rect(block),label:rect(block?.querySelector('.plan-arrow-label'))};
        },prefix);
        throw new Error(error.message+' '+JSON.stringify(snapshot),{cause:error});
      });
    };
    for(const [tab,prefix] of [['daily','calendar'],['threeday','weekly'],['weekly','weekly']]){
      await switchTab(page,tab);
      await page.locator('#'+prefix+'TodayBtn').tap();
      const body=page.locator('#'+prefix+'WeekBody'),grid=page.locator('#'+prefix+'WeekGrid');
      const block=grid.locator('.cal-plan-block[title="'+plan.label+'"]');
      const detail=page.locator('#'+prefix+'Detail');
      await block.waitFor();
      // Reproduce the recording: the selected plan is close to the bottom
      // of the original viewport, where removing trays clamps scrollTop.
      const original=await body.evaluate((e,gridId)=>{
        const b=document.querySelector('#'+gridId+' .cal-plan-block').getBoundingClientRect(),r=e.getBoundingClientRect();
        e.scrollTop+=b.bottom-(r.top+e.clientTop+e.clientHeight)+18;
        return e.scrollTop;
      },prefix+'WeekGrid');
      await block.locator('.plan-arrow-label').tap();
      await detail.locator('.cal-plan-time-editor').waitFor();
      await assertShown(prefix);
      if(process.env.SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'plan-visibility-'+tab+'-'+width+'.png')});
      const resize=async delta=>{
        const handle=detail.locator('.cal-plan-detail-resize-handle');
        const r=await handle.boundingBox();
        const x=r.x+r.width/2,y=r.y+r.height/2;
        await page.mouse.move(x,y);
        await page.mouse.down();
        await page.mouse.move(x,y+delta,{steps:5});
        await page.mouse.up();
        await assertShown(prefix);
      };
      const h1=await detail.evaluate(e=>e.clientHeight);
      await resize(60);
      assert((await detail.evaluate(e=>e.clientHeight))<h1-15);
      await resize(-60);
      await detail.getByRole('button',{name:'子タスク',exact:true}).tap();
      await assertShown(prefix);
      await detail.getByRole('button',{name:'メモ',exact:true}).tap();
      await assertShown(prefix);
      await detail.getByRole('button',{name:'OFF',exact:true}).tap();
      const editor=detail.locator('.cal-plan-time-editor');
      const setTime=async (start,end)=>{
        await editor.getByRole('textbox',{name:'開始時刻'}).fill(start);
        await editor.getByRole('textbox',{name:'終了時刻'}).fill(end);
        await editor.getByRole('button',{name:'時刻を反映'}).tap();
        await assertShown(prefix);
      };
      await setTime('22:30','22:55');
      await setTime('06:10','06:40');
      await setTime('18:15','18:45');
      // Tap empty timeline space (without Playwright's auto-scroll).
      const blank=await body.evaluate((e,gridId)=>{
        const r=e.getBoundingClientRect(), col=document.querySelector('#'+gridId+' .calendar-day-col').getBoundingClientRect();
        const x=col.left+col.width*.8;
        for(let y=r.top+10;y<r.bottom-10;y+=10)if(document.elementFromPoint(x,y)?.classList.contains('calendar-day-col'))return {x,y};
        return null;
      },prefix+'WeekGrid');
      assert(blank);
      await page.touchscreen.tap(blank.x,blank.y);
      await detail.waitFor({state:'hidden'});
      assert(Math.abs((await body.evaluate(e=>e.scrollTop))-original)<=1.5,JSON.stringify({tab,original,restored:await body.evaluate(e=>e.scrollTop)}));
      assert.equal(await grid.locator('.cal-plan-block.selected').count(),0);
    }
    // The task-list modal and the three calendar tabs cannot retain a
    // stale selection / restore ticket from a previous date range.
    await switchTab(page,'daily');
    await page.locator('#calendarWeekGrid .cal-plan-block[title="'+plan.label+'"]').locator('.plan-arrow-label').tap();
    await assertShown('calendar');
    await page.locator('#calendarPrevBtn').tap();
    assert.equal(await page.locator('#calendarDetail').isVisible(),false);
    assert.equal(await page.locator('#calendarWeekBody').evaluate(e=>e.classList.contains('plan-detail-open')),false);
    await switchTab(page,'threeday');
    assert.equal(await page.locator('#weeklyDetail').isVisible(),false);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('selected plan remains visible when editor opens, resizes, changes time and closes across all three views',async()=>{
  await verifySelectedPlanViewport(browser,390,710);
  await verifySelectedPlanViewport(browser,320,650,'dark');
});
test('WebKit selected plan remains visible through editor layout and time changes',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{await verifySelectedPlanViewport(engine,390,710);}finally{await engine.close();}
});

async function verifyWorkHours(engine,width,scheme='light') {
  const {page,context,errors}=await open(width,844,true,scheme,[],engine);
  try {
    const {daily}=await todayInfo(page);
    await page.clock.setFixedTime(new Date(daily+'T08:00:00+09:00'));
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    const plans=[
      {id:'work-outside',label:'勤務外の予定',startMin:420,endMin:480},
      {id:'work-early',label:'朝の予定',startMin:480,endMin:540,afterBufferMin:15},
      {id:'work-overlap',label:'重複予定',startMin:550,endMin:600,beforeBufferMin:5,afterBufferMin:10},
      {id:'work-green',label:'勤務中の緑タスク',startMin:660,endMin:690,plannerKind:'task'},
      {id:'work-late',label:'退社後までの予定',startMin:1005,endMin:1080,beforeBufferMin:10}
    ];
    state.items=plans.map(p=>({label:p.label,elapsedMs:0,running:false,startedAt:null,planId:p.id,completed:false,showOnMonthly:false,priority:false}));
    await context.addInitScript(({daily,plans,state})=>{
      if(localStorage.getItem('work-hours-fixture'))return;
      localStorage.setItem('work-hours-fixture','1');
      const prefix='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(prefix+'v6',JSON.stringify(state));
      localStorage.setItem(prefix+'plans:v1',JSON.stringify({[daily]:plans}));
      localStorage.setItem(prefix+'calendarHourRange:v1',JSON.stringify({startMin:435,endMin:1380}));
      for(const k of ['dailyArrowPlans','weeklyArrowPlans'])localStorage.setItem('todoStopwatch:'+k+':v1','1');
      localStorage.setItem('todoStopwatch:weeklyWeekendVisible:v1','1');
    },{daily,plans,state});
    await page.reload();
    const stored=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:workHours:v1')));
    const dayGrid=page.locator('#calendarWeekGrid'), dayHours=page.locator('#calendarHours'), weekGrid=page.locator('#weeklyWeekGrid');
    const dayFree=page.locator('#calendarWeekHeader .cdh-work-free');
    await switchTab(page,'daily');
    assert.equal(await dayFree.count(),0);
    assert.equal(await dayGrid.evaluate(e=>e.classList.contains('work-hours-visible')),false);
    const major=await dayHours.locator('.cal-hour-major').evaluateAll(es=>es.map(e=>[e.dateTime,e.style.top,getComputedStyle(e).fontWeight]));
    assert.deepEqual(major,[['12:00','190px','700'],['18:00','430px','700']]);
    const majorRule=await dayGrid.evaluate(e=>{
      const s=getComputedStyle(e,'::after');
      return [s.backgroundPositionY,s.backgroundSize,s.pointerEvents,s.backgroundImage];
    });
    assert.deepEqual(majorRule.slice(0,3),['-290px','100% 240px','none']);
    assert(majorRule[3].includes('2px'));
    await switchTab(page,'settings');
    await page.locator('#workHoursSettings > summary').click();
    const toggle=page.locator('#workHoursEnabled');
    assert.equal(await toggle.isChecked(),false);
    await toggle.check();
    assert.deepEqual(await stored(),{enabled:true,startMin:540,endMin:1080});
    await page.locator('#workHoursStartHour').selectOption('8');
    await page.locator('#workHoursStartMinute').selectOption('30');
    await page.locator('#workHoursEndHour').selectOption('17');
    await page.locator('#workHoursEndMinute').selectOption('30');
    assert.deepEqual(await stored(),{enabled:true,startMin:510,endMin:1050});
    await switchTab(page,'daily');
    assert.equal(await dayFree.locator('.cdh-work-range').textContent(),'08:30〜17:30');
    assert.equal(await dayFree.locator('.cdh-work-minutes').textContent(),'355分');
    const band=locator=>locator.evaluate(e=>{
      const s=getComputedStyle(e,'::before');
      return {top:s.top,height:s.height,pointer:s.pointerEvents,start:e.classList.contains('work-hours-start-visible'),end:e.classList.contains('work-hours-end-visible')};
    });
    const expectedBand={top:'50px',height:'360px',pointer:'none',start:true,end:true};
    assert.deepEqual(await band(dayGrid),expectedBand);
    assert.deepEqual(await band(dayHours),expectedBand);
    const plan=dayGrid.locator('.cal-plan-block[title="勤務中の緑タスク"]');
    await plan.locator('.plan-arrow-label').click();
    await page.locator('#calendarDetail').getByRole('combobox',{name:'所要時間'}).selectOption('45');
    assert.equal(await dayFree.locator('.cdh-work-minutes').textContent(),'340分');
    await switchTab(page,'weekly');
    const labels=page.locator('#weeklyWeekHeader .cdh-work-free');
    assert.equal(await labels.count(),7);
    const today=page.locator('#weeklyWeekHeader .calendar-day-header[data-date="'+daily+'"] .cdh-work-minutes');
    assert.equal(await today.textContent(),'340分');
    assert.equal((await labels.locator('.cdh-work-minutes').allTextContents()).filter(t=>t==='540分').length,6);
    assert.deepEqual(await band(weekGrid),expectedBand);
    const assertSingleLine=async()=>{
      const geometry=await labels.evaluateAll(es=>es.map(e=>{
        const r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect();
        const caption=e.querySelector('.cdh-work-caption'),minutes=e.querySelector('.cdh-work-minutes');
        const c=caption.getBoundingClientRect(),m=minutes.getBoundingClientRect();
        return {left:r.left,right:r.right,parentLeft:p.left,parentRight:p.right,width:e.clientWidth,scroll:e.scrollWidth,
          caption:caption.textContent,label:e.getAttribute('aria-label'),start:c.left,end:m.right,
          sameLine:Math.abs(c.top-m.top)<1.5,nowrap:getComputedStyle(e).flexWrap==='nowrap'};
      }));
      assert(geometry.every(r=>r.caption==='空'&&r.label.includes('空き')&&r.sameLine&&r.nowrap&&
        r.left>=r.parentLeft-.5&&r.right<=r.parentRight+.5&&r.start>=r.left-.5&&r.end<=r.right+.5&&r.scroll<=r.width+1),JSON.stringify(geometry));
    };
    await assertSingleLine();
    await page.locator('#weeklyWeekendVisibilityBtn').click();
    assert.equal(await labels.count(),5);
    await assertSingleLine();
    await page.locator('#weeklyWeekendVisibilityBtn').click();
    await page.reload();
    await page.locator('.tab-weekly.active').waitFor();
    assert.equal(await labels.count(),7);
    assert.deepEqual(await stored(),{enabled:true,startMin:510,endMin:1050});
    await switchTab(page,'settings');
    await page.getByText('表示時間帯',{exact:true}).click();
    await page.locator('#calendarHourRangeStartHour').selectOption('10');
    await page.locator('#calendarHourRangeEndHour').selectOption('16');
    await switchTab(page,'daily');
    assert.equal(await dayFree.locator('.cdh-work-minutes').textContent(),'340分');
    assert.deepEqual(await band(dayGrid),{top:'0px',height:'230px',pointer:'none',start:false,end:false});
    // Invalid endpoint edits do not write any broken range. 24:00 works.
    await switchTab(page,'settings');
    if(!await toggle.isVisible())await page.locator('#workHoursSettings > summary').click();
    await page.locator('#workHoursStartHour').selectOption('23');
    assert.equal(await page.locator('#workHoursError').isVisible(),true);
    assert.deepEqual(await stored(),{enabled:true,startMin:510,endMin:1050});
    await page.locator('#workHoursEndHour').selectOption('24');
    assert.equal(await page.locator('#workHoursEndMinute').isDisabled(),true);
    assert.deepEqual(await stored(),{enabled:true,startMin:1410,endMin:1440});
    await switchTab(page,'daily');
    assert.equal(await dayGrid.evaluate(e=>e.classList.contains('work-hours-visible')),false);
    assert.equal(await dayFree.locator('.cdh-work-minutes').textContent(),'30分');
    assert.equal(await dayFree.locator('.cdh-work-caption').textContent(),'空き');
    // Even the largest possible daily value must fit seven columns.
    await switchTab(page,'settings');
    if(!await toggle.isVisible())await page.locator('#workHoursSettings > summary').click();
    await page.locator('#workHoursStartHour').selectOption('0');
    await page.locator('#workHoursStartMinute').selectOption('0');
    await switchTab(page,'weekly');
    assert.equal((await labels.locator('.cdh-work-minutes').allTextContents()).filter(t=>t==='1440分').length,6);
    await assertSingleLine();
    await switchTab(page,'settings');
    if(!await toggle.isVisible())await page.locator('#workHoursSettings > summary').click();
    await toggle.uncheck();
    assert.deepEqual(await stored(),{enabled:false,startMin:0,endMin:1440});
    await switchTab(page,'daily');
    assert.equal(await dayFree.count(),0);
    assert.equal(await dayGrid.evaluate(e=>e.classList.contains('work-hours-visible')),false);
    assert.deepEqual(errors,[]);
  } finally {await context.close();}
}
test('work hours reserve bands, stronger clock lines and weekly free-time totals on narrow mobile',async()=>{await verifyWorkHours(browser,320);});
test('WebKit work hours reserve bands and live free-time totals in dark mode',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{await verifyWorkHours(engine,390,'dark');}finally{await engine.close();}
});

async function verifyDailyArrangement(engine, width) {
  const tasks = [
    {id:'side-root',label:'右側の親タスク',parentId:null,colorIdx:0},
    {id:'side-child',label:'右側の子タスク',parentId:'side-root'},
    ...Array.from({length:36},(_,i)=>({id:'side-'+i,label:'いつか '+String(i+1).padStart(2,'0'),parentId:null})),
    {id:'side-long',label:'長いタスク名でも読み取れるように複数行に折り返して表示します',parentId:null}
  ];
  const {page,context,errors}=await open(width,844,true,'light',tasks,engine);
  try {
    await switchTab(page,'daily');
    const toggle=page.locator('#calendarTaskVisibilityBtn');
    const layout=page.locator('#dailyLayoutToggleBtn');
    const stack=page.locator('#dailyTaskStack');
    const memoRow=page.locator('#dailyMemoRow');
    const short=page.locator('#briefingMemoInput');
    const note=page.locator('#dailyNotesInput');
    const weekBox=page.locator('#calendarThisWeekBox');
    const somedayBox=page.locator('#calendarUnplannedBox');
    const changeLayout=async()=>{
      await page.locator('#calendarMoreBtn').tap();
      await layout.tap();
      await page.locator('#calendarMorePanel').waitFor({state:'hidden'});
    };
    assert.equal(await toggle.textContent(),'タスク OFF');
    // Measure the exact same short task in the horizontal tray, before
    // moving its live DOM to the right side.
    await toggle.tap();
    const reference=await page.locator('#calendarUnplannedList [data-someday-id="side-0"]').evaluate(e=>({
      height:e.getBoundingClientRect().height,font:getComputedStyle(e).fontSize,paddingTop:getComputedStyle(e).paddingTop,
      paddingBottom:getComputedStyle(e).paddingBottom,lineHeight:getComputedStyle(e).lineHeight
    }));
    await toggle.tap();
    await short.fill('短いメモの保持');
    await note.fill('日次メモの保持');
    await note.blur();
    const before=await page.evaluate(()=>window.AppDataStorage.getItem('todoStopwatch:someday:v1'));
    await changeLayout();
    assert.equal(await toggle.textContent(),'メモ ON');
    assert.equal(await stack.isVisible(),true);
    assert.equal(await memoRow.isVisible(),true);
    assert.equal(await weekBox.isVisible(),true);
    assert.equal(await somedayBox.isVisible(),true);
    assert.equal(await page.locator('#dailyTaskStack > #calendarThisWeekBox').count(),1);
    assert.equal(await page.locator('#dailyTaskStack > #calendarUnplannedBox').count(),1);
    const density=await page.locator('#calendarUnplannedList').evaluate(el=>{
      const chips=[...el.querySelectorAll('.cal-unplanned-chip')];
      const short=chips[0], long=chips.find(e=>e.dataset.somedayId==='side-long');
      const label=long.querySelector('.cal-unplanned-chip-label');
      return {height:short.getBoundingClientRect().height,
        parentLabelHeight:short.querySelector('.cal-unplanned-chip-label').getBoundingClientRect().height,
        leafHeight:chips[1].getBoundingClientRect().height,
        font:getComputedStyle(chips[1]).fontSize,
        paddingTop:getComputedStyle(chips[1]).paddingTop,paddingBottom:getComputedStyle(chips[1]).paddingBottom,
        lineHeight:getComputedStyle(chips[1]).lineHeight,
        gap:parseFloat(getComputedStyle(el).rowGap),
        longHeight:long.getBoundingClientRect().height,
        labelWidth:label.clientWidth,labelScrollWidth:label.scrollWidth,
        badge:short.querySelector('.cal-child-count-badge').getBoundingClientRect().height};
    });
    // Match single-line height and typography to the horizontal task
    // while allowing long text (including parent titles) to wrap naturally.
    assert(Math.abs(density.leafHeight-reference.height)<=1.5,JSON.stringify({density,reference}));
    assert(density.height>=reference.height-1.5&&density.height<=density.parentLabelHeight+4,JSON.stringify({density,reference}));
    assert.equal(density.font,reference.font);
    assert.equal(density.paddingTop,reference.paddingTop);
    assert.equal(density.paddingBottom,reference.paddingBottom);
    assert.equal(density.lineHeight,reference.lineHeight);
    assert.equal(density.gap,5);
    assert(density.longHeight>density.height&&density.labelScrollWidth<=density.labelWidth+1&&density.badge>=14,JSON.stringify(density));

    const boxes=await page.evaluate(()=>{
      const r=id=>{const b=document.getElementById(id).getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,height:b.height};};
      return {time:r('calendarWeekBody'),stack:r('dailyTaskStack'),week:r('calendarThisWeekBox'),someday:r('calendarUnplannedBox'),memo:r('dailyMemoRow'),short:r('briefingMemoPanel'),note:r('dailyNotesPanel')};
    });
    assert(boxes.time.right<=boxes.stack.left+1,JSON.stringify(boxes));
    assert(boxes.week.bottom<=boxes.someday.top+1,JSON.stringify(boxes));
    assert(boxes.memo.top>=boxes.stack.bottom-1,JSON.stringify(boxes));
    assert(boxes.short.right<=boxes.note.left+1 && Math.abs(boxes.short.top-boxes.note.top)<1,JSON.stringify(boxes));
    const shortWidth=boxes.short.right-boxes.short.left, noteWidth=boxes.note.right-boxes.note.left;
    const ratio=shortWidth/(shortWidth+noteWidth);
    // Approximately 40:60, with a 120px minimum for the compact memo.
    assert(ratio>=.39&&ratio<=.44&&shortWidth>=119,JSON.stringify(boxes));
    assert(Math.abs(boxes.short.height-boxes.note.height)<1&&Math.abs(boxes.short.bottom-boxes.note.bottom)<1,JSON.stringify(boxes));
    assert(Math.abs(boxes.short.left-boxes.memo.left)<1&&Math.abs(boxes.note.right-boxes.memo.right)<1,JSON.stringify(boxes));

    assert.equal(await short.inputValue(),'短いメモの保持');
    assert.equal(await note.inputValue(),'日次メモの保持');
    const onHeight=await page.locator('#calendarWeekBody').evaluate(e=>e.clientHeight);
    await toggle.tap();
    assert.equal(await toggle.textContent(),'メモ OFF');
    assert.equal(await memoRow.isVisible(),false);
    assert.equal(await stack.isVisible(),true);
    assert(await page.locator('#calendarWeekBody').evaluate(e=>e.clientHeight)>onHeight+70);
    assert.equal(await page.evaluate(()=>window.AppDataStorage.getItem('todoStopwatch:someday:v1')),before);
    await page.reload();
    await page.locator('.tab-daily.active').waitFor();
    assert.equal(await toggle.textContent(),'メモ OFF');
    assert.equal(await stack.isVisible(),true);
    await toggle.tap();
    assert.equal(await short.inputValue(),'短いメモの保持');
    assert.equal(await note.inputValue(),'日次メモの保持');
    // Fixed memo switch is preserved as the actual original input and
    // the new width ratio is the same for either face of the memo.
    await page.locator('#briefingMemoReverseBtn').tap();
    await page.locator('#dailyMemoReverseBtn').tap();
    const fixedBoxes=await page.evaluate(()=>{
      const r=id=>{const b=document.getElementById(id).getBoundingClientRect();return {width:b.width,height:b.height,top:b.top,bottom:b.bottom};};
      return [r('fixedBriefingMemoPanel'),r('fixedMemoPanel')];
    });
    assert(Math.abs(fixedBoxes[0].width-shortWidth)<1&&Math.abs(fixedBoxes[1].width-noteWidth)<1,JSON.stringify(fixedBoxes));
    assert(Math.abs(fixedBoxes[0].height-fixedBoxes[1].height)<1&&Math.abs(fixedBoxes[0].top-fixedBoxes[1].top)<1,JSON.stringify(fixedBoxes));
    await page.locator('#briefingMemoReverseBtn').tap();
    await page.locator('#fixedMemoInput').fill('固定メモの保持');
    await page.locator('#dailyMemoReverseBtn').tap();
    assert.equal(await note.inputValue(),'日次メモの保持');
    const root=page.locator('#calendarUnplannedList [data-someday-id="side-root"]');
    await root.tap();
    await page.locator('#calendarSubtaskBox').waitFor();
    await page.locator('#calendarSubtaskBox .drilldown-close-btn').tap();
    await page.locator('#calendarSubtaskBox').waitFor({state:'hidden'});
    // Both groups can be browsed together by swiping directly on a chip.
    await stack.evaluate(e=>e.scrollTop=0);
    const swipeTarget=page.locator('#calendarUnplannedList [data-someday-id="side-2"]');
    await swipeTarget.scrollIntoViewIfNeeded();
    await page.waitForFunction(()=>{
      const el=document.querySelector('#calendarUnplannedList [data-someday-id="side-2"]');
      const r=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    });
    const swipe=await swipeTarget.boundingBox();
    const beforeSwipe=await stack.evaluate(e=>e.scrollTop);
    assert(await stack.evaluate(e=>e.scrollHeight-e.clientHeight)>100);
    await page.mouse.move(swipe.x+swipe.width/2,swipe.y+swipe.height/2);
    await page.mouse.down();
    for(let step=1;step<=10;step++){
      await page.mouse.move(swipe.x+swipe.width/2,swipe.y+swipe.height/2-step*10);
      await page.waitForTimeout(8);
    }
    await page.mouse.up();
    await page.waitForFunction(previous=>document.getElementById('dailyTaskStack').scrollTop>previous+30,beforeSwipe);
    // Stop momentum by tapping the top-level add control, then schedule a
    // visible "this week" item by moving horizontally into the time grid.
    await page.locator('#calendarThisWeekAddBtn').tap();
    await page.locator('#nameModalInput').fill('右側から予定へ');
    await page.locator('#nameModalOk').tap();
    const task=page.locator('#calendarThisWeekList .cal-unplanned-chip').filter({hasText:'右側から予定へ'});
    await task.waitFor();
    await task.scrollIntoViewIfNeeded();
    const r=await task.boundingBox();
    const time=await page.locator('#calendarWeekBody').boundingBox();
    const col=await page.locator('#calendarWeekGrid .calendar-day-col').boundingBox();
    const x=col.x+col.width/2, y=time.y+Math.min(95,time.height/2);
    await page.mouse.move(r.x+r.width/2,r.y+r.height/2);
    await page.mouse.down();
    await page.mouse.move(x,r.y+r.height/2,{steps:10});
    await page.mouse.move(x,y,{steps:10});
    await page.mouse.up();
    await page.locator('#calendarWeekGrid .cal-plan-block').filter({hasText:'右側から予定へ'}).waitFor();
    assert.equal(await task.count(),0);
    // Long press and vertical drag reorders within the same category.
    await stack.evaluate(e=>e.scrollTop=0);
    const first=page.locator('#calendarUnplannedList [data-someday-id="side-0"]');
    const second=page.locator('#calendarUnplannedList [data-someday-id="side-1"]');
    await first.scrollIntoViewIfNeeded();
    const a=await first.boundingBox(), b=await second.boundingBox();
    await page.mouse.move(a.x+a.width/2,a.y+a.height/2);
    await page.mouse.down();
    await page.waitForFunction(()=>document.querySelector('#calendarUnplannedList [data-someday-id="side-0"]').classList.contains('armed'));
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:10});
    await page.mouse.up();
    const reordered=await page.locator('#calendarUnplannedList [data-someday-id]').evaluateAll(nodes=>nodes.map(n=>n.dataset.somedayId));
    assert(reordered.indexOf('side-1')<reordered.indexOf('side-0'),JSON.stringify(reordered));
    // Week remains independent, and the previous daily task setting
    // is restored when the original arrangement comes back.
    await switchTab(page,'weekly');
    assert.equal(await page.locator('#weeklyTaskVisibilityBtn').textContent(),'タスク OFF');
    await switchTab(page,'daily');
    await changeLayout();
    assert.equal(await toggle.textContent(),'タスク OFF');
    assert.equal(await stack.isVisible(),false);
    assert.equal(await note.inputValue(),'日次メモの保持');
    assert.equal(await page.locator('.daily-right-col #briefingMemoInput').count(),1);
    await toggle.tap();
    assert.equal(await somedayBox.isVisible(),true);
    await changeLayout();
    await toggle.tap();
    await changeLayout();
    assert.equal(await toggle.textContent(),'タスク ON');
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('daily arrangement swaps real memo and task nodes, scrolls and schedules from the right',async()=>{await verifyDailyArrangement(browser,320);});
test('WebKit daily arrangement swaps real memo and task nodes, scrolls and schedules from the right',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch(); try{await verifyDailyArrangement(engine,390);}finally{await engine.close();}
});

async function verifySeparateThisWeekBranches(engine) {
  const {page,context,errors}=await open(390,844,true,'light',[],engine);
  try {
    const {weekly}=await todayInfo(page);
    const nodes=[
      {id:'leaf',label:'単独の子',parentId:null},
      {id:'a',label:'親グループ甲',parentId:null},
      {id:'b',label:'親乙',parentId:null},
      {id:'a1',label:'甲の長い名前の子',parentId:'a'},
      {id:'a2',label:'甲の子２',parentId:'a'},
      {id:'b1',label:'乙の子１',parentId:'b'},
      {id:'b2',label:'乙の子２',parentId:'b'},
      {id:'a21',label:'甲のひ孫',parentId:'a2'},
      {id:'b21',label:'乙のひ孫',parentId:'b2'},
    ];
    await page.evaluate(({weekly,nodes})=>window.AppDataStorage.setItem('todoStopwatch:thisWeekTasks:v1',JSON.stringify({
      [weekly]:[{label:'分岐テスト',memo:'',children:nodes}]
    })),{weekly,nodes});
    await page.reload();
    const verifyGrid=async(prefix)=>{
      const root=page.locator('#'+prefix+'ThisWeekList').getByText('分岐テスト',{exact:true});
      const drill=page.locator('#'+prefix+'ThisWeekDrilldown');
      if(!await drill.isVisible())await root.tap();
      const grid=drill.locator('.cal-thisweek-children-grid');
      await grid.waitFor();
      await grid.locator('.someday-branch-line').first().waitFor();
      const geom=await grid.evaluate(el=>{
        const center=id=>{const r=el.querySelector('[data-thisweek-node-id="'+id+'"]').getBoundingClientRect();return (r.left+r.right)/2;};
        const interval=ids=>{const xs=ids.map(center);return [Math.min(...xs),Math.max(...xs)];};
        return {
          a:interval(['a','a1','a2','a21']),b:interval(['b','b1','b2','b21']),
          centerA:center('a'),centerB:center('b'),
          childrenA:interval(['a1','a2']),childrenB:interval(['b1','b2']),
          lines:[...el.querySelectorAll('.someday-branch-line')].filter(e=>parseFloat(e.style.width)>2).map(e=>({left:parseFloat(e.style.left),right:parseFloat(e.style.left)+parseFloat(e.style.width),top:parseFloat(e.style.top)})),
          scrollable:el.parentElement.scrollWidth>el.parentElement.clientWidth,
        };
      });
      assert(geom.a[1]<geom.b[0],JSON.stringify(geom));
      assert(geom.centerA>=geom.childrenA[0] && geom.centerA<=geom.childrenA[1],JSON.stringify(geom));
      assert(geom.centerB>=geom.childrenB[0] && geom.centerB<=geom.childrenB[1],JSON.stringify(geom));
      const sameRow=geom.lines.filter(l=>Math.abs(l.top-geom.lines[0].top)<1).sort((a,b)=>a.left-b.left);
      assert.equal(sameRow.length,2,JSON.stringify(geom));
      assert(sameRow[0].right<sameRow[1].left,JSON.stringify(geom));
      if(geom.scrollable){
        const before=await grid.locator('[data-thisweek-node-id="a"]').boundingBox();
        await grid.evaluate(el=>{el.parentElement.scrollLeft=el.parentElement.scrollWidth;});
        await page.waitForFunction(prefix=>document.getElementById(prefix+'ThisWeekDrilldownList').scrollLeft>0,prefix);
        const after=await grid.locator('[data-thisweek-node-id="a"]').boundingBox();
        assert(after.x<before.x);
        assert.equal(await drill.isVisible(),true);
      }
      await drill.getByText('乙の子２',{exact:true}).tap();
      await modal(page).waitFor();await cancel(page);
    };
    await switchTab(page,'daily');
    if((await page.locator('#calendarTaskVisibilityBtn').textContent())==='タスク OFF')await page.locator('#calendarTaskVisibilityBtn').tap();
    await verifyGrid('calendar');
    await page.locator('#calendarMoreBtn').tap();
    await page.locator('#dailyLayoutToggleBtn').tap();
    const right=page.locator('#calendarThisWeekDrilldown .cal-thisweek-children-grid');
    if(!await right.isVisible())await page.locator('#calendarThisWeekList').getByText('分岐テスト',{exact:true}).tap();
    const order=await right.locator('[data-thisweek-node-id]').evaluateAll(els=>els.map(e=>[e.dataset.thisweekNodeId,e.getBoundingClientRect().x]));
    assert.deepEqual(order.map(a=>a[0]),['leaf','a','a1','a2','a21','b','b1','b2','b21']);
    assert(order[2][1]>order[1][1] && order[4][1]>order[3][1] && order[5][1]===order[1][1]);
    await switchTab(page,'weekly');
    if((await page.locator('#weeklyTaskVisibilityBtn').textContent())==='タスク OFF')await page.locator('#weeklyTaskVisibilityBtn').tap();
    await verifyGrid('weekly');
    const saved=await page.evaluate(week=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:thisWeekTasks:v1'))[week][0].children,weekly);
    assert.deepEqual(saved.map(n=>[n.id,n.parentId]),nodes.map(n=>[n.id,n.parentId]));
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('separate weekly task branches never overlap in daily or weekly trays',async()=>{await verifySeparateThisWeekBranches(browser);});
test('WebKit separate weekly task branches never overlap in daily or weekly trays',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifySeparateThisWeekBranches(engine);}finally{await engine.close();}
});

async function verifyAllTaskCategories(engine) {
  const tasks = [
    {id:'root',label:'いつかの親',parentId:null},
    {id:'a',label:'子Ａ',parentId:'root'},{id:'b',label:'子Ｂ',parentId:'root'},
    {id:'aa',label:'孫Ａ',parentId:'a'},{id:'bb',label:'孫Ｂ',parentId:'b'},
    {id:'aaa',label:'ひ孫Ａ',parentId:'aa'},{id:'bbb',label:'ひ孫Ｂ',parentId:'bb'},
    {id:'other',label:'別の親',parentId:null},{id:'otherchild',label:'別の子',parentId:'other'},
  ];
  const {page,context,errors}=await open(390,844,true,'light',tasks,engine);
  try {
    await switchTab(page,'daily');
    if(await page.locator('#calendarTaskVisibilityBtn').getAttribute('aria-pressed')!=='true') await page.locator('#calendarTaskVisibilityBtn').tap();
    const somedayPanel=page.locator('#calendarSubtaskBox');
    await page.locator('#calendarUnplannedList [data-someday-id="root"]').tap();
    await somedayPanel.waitFor();
    assert.equal(await somedayPanel.locator('[data-someday-id]').count(),6);
    for(const id of ['a','b','aa','bb','aaa','bbb'])assert.equal(await somedayPanel.locator('[data-someday-id="'+id+'"]').count(),1);
    await somedayPanel.locator('[data-someday-id="b"]').tap();
    await modal(page).waitFor(); await cancel(page);
    await somedayPanel.locator('.drilldown-close-btn').tap();
    const name=async label=>{
      await page.locator('#nameModalInput').fill(label);
      await page.locator('#nameModalOk').click();
      await page.locator('#nameModal').waitFor({state:'hidden'});
    };
    await page.locator('#calendarUnscheduledRow').getByRole('button',{name:'今日中のタスクを追加',exact:true}).tap();
    await name('今日の親');
    let root=page.locator('#calendarUnscheduledRow .cal-unscheduled-row').getByText('今日の親',{exact:true});
    const panel=page.locator('#calendarTodayDrilldown');
    async function addChild(target,label){
      await target.tap();await modal(page).waitFor();
      await page.locator('#somedayChoiceAddChildBtn').tap();
      await name(label);
      await panel.getByText(label,{exact:true}).waitFor();
    }
    await addChild(root,'今日の子Ａ');
    await addChild(root,'今日の子Ｂ');
    await addChild(panel.getByText('今日の子Ａ',{exact:true}),'今日の孫Ａ');
    await addChild(panel.getByText('今日の子Ｂ',{exact:true}),'今日の孫Ｂ');
    await addChild(panel.getByText('今日の孫Ａ',{exact:true}),'今日のひ孫Ａ');
    await addChild(panel.getByText('今日の孫Ｂ',{exact:true}),'今日のひ孫Ｂ');
    assert.equal(await panel.locator('[data-today-node-id]').count(),6);
    await panel.locator('.drilldown-close-btn').tap();
    await panel.waitFor({state:'hidden'});
    await root.tap();
    assert.equal(await panel.locator('[data-today-node-id]').count(),6);
    await page.reload();
    await switchTab(page,'daily');
    if(await page.locator('#calendarTaskVisibilityBtn').getAttribute('aria-pressed')!=='true') await page.locator('#calendarTaskVisibilityBtn').tap();
    await root.tap();
    await panel.waitFor();
    assert.equal(await panel.locator('[data-today-node-id]').count(),6);
    await switchTab(page,'weekly');
    if(await page.locator('#weeklyTaskVisibilityBtn').getAttribute('aria-pressed')!=='true') await page.locator('#weeklyTaskVisibilityBtn').tap();
    const wp=page.locator('#weeklyTodayDrilldown');
    if(!await wp.isVisible())await page.locator('#weeklyUnscheduledRow .cal-unscheduled-row').getByText('今日の親',{exact:true}).tap();
    await wp.waitFor();
    assert.equal(await wp.locator('[data-today-node-id]').count(),6);
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}
test('all task categories expand every branch and today supports child creation and reload',async()=>{await verifyAllTaskCategories(browser);});
test('WebKit all task categories expand every branch and today supports child creation and reload',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyAllTaskCategories(engine);}finally{await engine.close();}
});

async function verifySidePanelConnectors(engine,width) {
  const nodes=[
    {id:'a',label:'子Ａ',parentId:null},{id:'b',label:'子Ｂ',parentId:null},
    {id:'a1',label:'孫Ａ１',parentId:'a'},{id:'a2',label:'孫Ａ２',parentId:'a'},
    {id:'b1',label:'孫Ｂ１',parentId:'b'},{id:'b2',label:'孫Ｂ２',parentId:'b'},
    {id:'a21',label:'ひ孫Ａ',parentId:'a2'},{id:'b21',label:'ひ孫Ｂ',parentId:'b2'}
  ];
  const tasks=[{id:'root',label:'いつかの親',parentId:null},
    ...nodes.map(n=>({...n,parentId:n.parentId||'root'})),
    {id:'unrelated',label:'無関係な予定',parentId:null},
    ...Array.from({length:14},(_,i)=>({id:'scroll-'+i,label:'追加タスク '+(i+1),parentId:null}))];
  const {page,context,errors}=await open(width,700,true,'light',tasks,engine);
  try {
    const {weekly}=await todayInfo(page);
    await page.evaluate(({weekly,nodes})=>window.AppDataStorage.setItem('todoStopwatch:thisWeekTasks:v1',JSON.stringify({
      [weekly]:[{label:'今週の親',children:nodes},{label:'別のタスク'}]
    })),{weekly,nodes});
    await page.reload();
    await switchTab(page,'daily');
    await page.locator('#calendarMoreBtn').tap();
    await page.locator('#dailyLayoutToggleBtn').tap();
    const stack=page.locator('#dailyTaskStack');
    await stack.waitFor();
    async function verifyCategory(rootListId,panelId,attr,rootId,rootLabel) {
      const rootList=page.locator('#'+rootListId);
      const root=rootList.getByText(rootLabel,{exact:true});
      await root.scrollIntoViewIfNeeded();
      await root.tap();
      const panel=page.locator('#'+panelId);
      await panel.waitFor();
      const host=panel.locator('.daily-side-tree-lines');
      await host.locator('[data-branch-child="b21"]').waitFor();
      const measure=()=>panel.evaluate((el,{rootListId,attr,rootId})=>{
        const rootList=document.getElementById(rootListId);
        const rootNode=rootList.querySelector('['+attr+'="'+rootId+'"]');
        const r=e=>{const x=e.getBoundingClientRect();return {left:x.left,right:x.right,top:x.top,bottom:x.bottom,width:x.width,height:x.height};};
        const nodes=Object.fromEntries([...el.querySelectorAll('['+attr+']')].map(e=>[e.getAttribute(attr),r(e)]));
        nodes[rootId]=r(rootNode);
        const unrelated=[...rootList.querySelectorAll('.cal-unplanned-chip')].filter(e=>e!==rootNode).map(r);
        const lines=[...el.querySelectorAll('.daily-side-tree-lines .someday-branch-line')].map(e=>({
          ...r(e),parent:e.dataset.branchParent,kind:e.dataset.branchSegment,child:e.dataset.branchChild,
          visible:getComputedStyle(e).display!=='none',interactive:getComputedStyle(e).pointerEvents!=='none'
        }));
        return {nodes,unrelated,lines,scroll:document.getElementById('dailyTaskStack').scrollTop};
      },{rootListId,attr,rootId});
      const expected=Object.fromEntries(nodes.map(n=>[n.id,n.parentId||rootId]));
      const check=m=>{
        const childLines=m.lines.filter(l=>l.kind==='child');
        assert.equal(childLines.length,nodes.length,JSON.stringify(m));
        assert.deepEqual(Object.fromEntries(childLines.map(l=>[l.child,l.parent])),expected);
        assert(m.lines.every(l=>l.visible&&!l.interactive && l.width>0 && l.height>0),JSON.stringify(m.lines));
        for(const l of childLines){
          const rect=m.nodes[l.child];
          assert(Math.abs(l.right-rect.left)<1.6 && Math.abs((l.top+l.bottom)/2-(rect.top+rect.bottom)/2)<1.6,JSON.stringify({l,rect}));
        }
        const rootSpine=m.lines.find(l=>l.parent===rootId&&l.kind==='spine');
        assert(m.unrelated.every(r=>rootSpine.right<r.left),JSON.stringify({rootSpine,unrelated:m.unrelated}));
        const a=m.lines.find(l=>l.parent==='a'&&l.kind==='spine');
        const b=m.lines.find(l=>l.parent==='b'&&l.kind==='spine');
        assert(a.bottom<b.top && a.left>rootSpine.left && b.left>rootSpine.left,JSON.stringify({a,b,rootSpine}));
      };
      const before=await measure();check(before);
      // Single-line branches use the same compact natural height as their root.
      assert(Object.values(before.nodes).every(r=>r.height>0&&Math.abs(r.height-before.nodes[rootId].height)<=1.5),JSON.stringify(before.nodes));

      await stack.evaluate(e=>e.scrollTop=e.scrollHeight);
      await page.waitForFunction(previous=>document.getElementById('dailyTaskStack').scrollTop>previous,before.scroll);
      const after=await measure();check(after);
      assert(after.nodes[rootId].top<before.nodes[rootId].top);
      await panel.locator('.drilldown-close-btn').tap();
      await panel.waitFor({state:'hidden'});
      assert.equal(await host.isVisible(),false);
    }
    await verifyCategory('calendarThisWeekList','calendarThisWeekDrilldown','data-thisweek-node-id','__thisweek_root__','今週の親');
    await verifyCategory('calendarUnplannedList','calendarSubtaskBox','data-someday-id','root','いつかの親');
    // Moving the same trays back to the bottom removes the side overlays.
    await page.locator('#calendarMoreBtn').tap();
    await page.locator('#dailyLayoutToggleBtn').tap();
    await page.locator('#dailyTaskStack').waitFor({state:'hidden'});
    assert.equal(await page.locator('.daily-side-tree-lines:visible').count(),0);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('side task panel connects only actual parents and children while scrolling',async()=>{await verifySidePanelConnectors(browser,320);});
test('WebKit side task panel connects only actual parents and children while scrolling',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifySidePanelConnectors(engine,390);}finally{await engine.close();}
});

async function verifyMemoUndoAndTrayCounts(engine,width) {
  const tasks=[
    {id:'parent',label:'いつかの親',parentId:null},
    {id:'child',label:'子',parentId:'parent'},
    ...Array.from({length:11},(_,i)=>({id:'solo-'+i,label:'単独のタスク '+i,parentId:null}))
  ];
  const {page,context,errors}=await open(width,844,true,'light',tasks,engine);
  try {
    await switchTab(page,'daily');
    const toggle=page.locator('#calendarTaskVisibilityBtn');
    if(await toggle.getAttribute('aria-pressed')!=='true') await toggle.tap();
    const short=page.locator('#briefingMemoInput'), note=page.locator('#dailyNotesInput');
    const shortUndo=page.locator('#briefingMemoUndoBtn'), noteUndo=page.locator('#dailyMemoUndoBtn');
    const fixedShort=page.locator('#fixedBriefingMemoInput'), fixed=page.locator('#fixedMemoInput');
    // Rename only displayed labels, retaining the original four inputs,
    // storage keys and independent daily/fixed undo histories.
    for(const [field,name] of [[short,'日次メモ'],[note,'メモ'],[fixedShort,'固定メモ（小）'],[fixed,'固定メモ']]){
      assert.equal(await field.getAttribute('placeholder'),name);
      assert.equal(await field.getAttribute('aria-label'),name);
    }
    assert.equal(await page.locator('#briefingMemoReverseBtn').getAttribute('title'),'固定メモ（小）に切り替え');
    assert.equal(await page.locator('#dailyMemoReverseBtn').getAttribute('title'),'固定メモに切り替え');
    assert.equal(await shortUndo.getAttribute('aria-label'),'日次メモの入力を戻す');
    assert.equal(await noteUndo.getAttribute('aria-label'),'メモの入力を戻す');
    assert(await shortUndo.isDisabled()&&await noteUndo.isDisabled());
    await short.fill('短いメモ');await short.fill('');await note.fill('日次メモ');
    await shortUndo.tap();
    assert.equal(await short.inputValue(),'短いメモ');
    assert.equal(await note.inputValue(),'日次メモ');
    await shortUndo.tap();
    assert.equal(await short.inputValue(),'');assert(await shortUndo.isDisabled());
    await note.fill('更新後');
    await page.locator('#dailyMemoReverseBtn').tap();
    assert(await noteUndo.isDisabled());
    await fixed.fill('固定メモ');await fixed.fill('');
    await noteUndo.tap();assert.equal(await fixed.inputValue(),'固定メモ');
    await page.locator('#briefingMemoReverseBtn').tap();
    assert.equal(await page.locator('#briefingMemoReverseBtn').getAttribute('title'),'日次メモに切り替え');
    assert.equal(await page.locator('#dailyMemoReverseBtn').getAttribute('title'),'メモに切り替え');
    assert.equal(await shortUndo.getAttribute('aria-label'),'固定メモ（小）の入力を戻す');
    assert.equal(await noteUndo.getAttribute('aria-label'),'固定メモの入力を戻す');
    await fixedShort.fill('固定短文');await fixedShort.fill('');
    await shortUndo.tap();assert.equal(await fixedShort.inputValue(),'固定短文');
    await page.locator('#dailyMemoReverseBtn').tap();
    assert.equal(await note.inputValue(),'更新後');
    await noteUndo.tap();assert.equal(await note.inputValue(),'日次メモ');
    await page.locator('#calendarNextBtn').tap();
    assert(await noteUndo.isDisabled());assert.equal(await note.inputValue(),'');
    await note.fill('翌日');await page.locator('#calendarPrevBtn').tap();
    await noteUndo.tap();assert.equal(await note.inputValue(),'');
    await page.locator('#calendarNextBtn').tap();assert.equal(await note.inputValue(),'翌日');
    await page.locator('#calendarPrevBtn').tap();
    // Japanese composition restores the value before the whole conversion.
    await page.locator('#briefingMemoReverseBtn').tap();
    await short.fill('元の文');
    await short.focus();
    await short.dispatchEvent('compositionstart',{data:''});
    await short.evaluate(e=>{e.value='元の文か';e.dispatchEvent(new InputEvent('input',{data:'か',isComposing:true}));});
    assert(await shortUndo.isDisabled());
    await short.evaluate(e=>{e.value='元の文漢字';e.dispatchEvent(new InputEvent('input',{data:'漢字',isComposing:true}));});
    await short.dispatchEvent('compositionend',{data:'漢字'});
    await shortUndo.tap();assert.equal(await short.inputValue(),'元の文');
    const count=async id=>page.locator('#'+id+' .calendar-tray-count-label').getAttribute('data-count');
    const today='calendarUnscheduledRow', week='calendarThisWeekBox', someday='calendarUnplannedBox';
    assert.equal(await count(today),'0');assert.equal(await count(week),'0');assert.equal(await count(someday),'12');
    // The complete badge remains visible even when the chips scroll.
    const somedayList=page.locator('#calendarUnplannedList');
    assert(await somedayList.evaluate(e=>e.scrollWidth>e.clientWidth));
    await somedayList.evaluate(e=>e.scrollLeft=e.scrollWidth);
    assert.equal(await count(someday),'12');
    const badgeStyle=await page.locator('#'+someday+' .calendar-tray-count-label').evaluate(e=>({
      content:getComputedStyle(e,'::after').content,position:getComputedStyle(e,'::after').position,
      width:e.getBoundingClientRect().width
    }));
    assert.equal(badgeStyle.content,'"12"');assert(badgeStyle.width>20);
    const create=async (selector,label)=>{
      await page.locator(selector).tap();await page.locator('#nameModalInput').fill(label);await page.locator('#nameModalOk').tap();
      await page.locator('#nameModal').waitFor({state:'hidden'});
    };
    await create('#calendarUnscheduledRow .calendar-someday-add','今日のタスク');
    assert.equal(await count(today),'1');
    await create('#calendarThisWeekAddBtn','今週のタスク');
    assert.equal(await count(week),'1');
    await create('#calendarSomedayAddBtn','単独の追加');
    assert.equal(await count(someday),'13');
    await page.locator('#calendarUnplannedList [data-someday-id="parent"]').tap();
    await page.locator('#calendarSubtaskBox').waitFor();
    assert.equal(await count(someday),'13');
    await page.locator('#calendarSubtaskBox .drilldown-close-btn').tap();
    // The right-side memo buttons move with both memo sections; counts are
    // suppressed in the vertical task layout, per the requested scope.
    await page.locator('#calendarMoreBtn').tap();
    await page.locator('#dailyLayoutToggleBtn').tap();
    assert(await page.locator('#dailyMemoRow #briefingMemoUndoBtn').isVisible());
    assert(await page.locator('#dailyMemoRow #dailyMemoUndoBtn').isVisible());
    assert.equal(await page.locator('#'+someday+' .calendar-tray-count-label').evaluate(e=>getComputedStyle(e,'::after').content),'none');
    await short.fill('別配置の文');await shortUndo.tap();assert.equal(await short.inputValue(),'元の文');
    await page.locator('#calendarMoreBtn').tap();await page.locator('#dailyLayoutToggleBtn').tap();
    assert.equal(await count(someday),'13');
    await page.reload();await switchTab(page,'daily');
    assert.equal(await short.inputValue(),'元の文');
    assert(await shortUndo.isDisabled()&&await noteUndo.isDisabled());
    assert.equal(await count(someday),'13');
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('memo undo and daily category counts isolate documents and count all roots across layouts',async()=>{await verifyMemoUndoAndTrayCounts(browser,320);});
test('WebKit memo undo and daily category counts isolate documents and count all roots across layouts',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyMemoUndoAndTrayCounts(engine,390);}finally{await engine.close();}
});

async function verifyWeeklyCategoryCounts(engine,width,touch=true) {
  const someday=[{id:'parent-count',label:'いつかの親',parentId:null},
    {id:'child-count',label:'子タスク',parentId:'parent-count'},
    ...Array.from({length:11},(_,i)=>({id:'count-'+i,label:'単独タスク '+i,parentId:null}))];
  const {page,context,errors}=await open(width,844,touch,'light',someday,engine);
  try {
    const info=await todayInfo(page);
    const addDays=(date,n)=>{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
    const monday=addDays(info.weekly,7), dates=Array.from({length:7},(_,i)=>addDays(monday,i));
    const item=label=>({label,elapsedMs:0,running:false,startedAt:null,planId:null,priority:false,completed:false});
    const child={id:'nested',label:'子',parentId:null};
    const today=Object.fromEntries(dates.map((date,i)=>[date,Array.from({length:i===0?7:i===5?5:1},(_,j)=>item('当日中 '+i+'-'+j))]));
    today[dates[0]][0].children=[child];
    today[dates[0]].push({...item('完了済み'),completed:true});
    await page.evaluate(({today,monday,child})=>{
      window.AppDataStorage.setItem('todoStopwatch:drafts:v1',JSON.stringify(today));
      window.AppDataStorage.setItem('todoStopwatch:thisWeekTasks:v1',JSON.stringify({[monday]:[
        {label:'今週の親',children:[child]}, {label:'今週の単独'}, {label:'今週もう一つ'}]}));
    },{today,monday,child});
    await page.reload(); await switchTab(page,'weekly',touch);
    const click=async selector=>touch?page.locator(selector).tap():page.locator(selector).click();
    await click('#weeklyNextBtn');
    if(await page.locator('#weeklyTaskVisibilityBtn').getAttribute('aria-pressed')!=='true')await click('#weeklyTaskVisibilityBtn');
    const getBadge=id=>page.locator('#'+id+' .calendar-tray-count-label');
    const getCounts=async()=>Promise.all(['weeklyUnscheduledRow','weeklyThisWeekBox','weeklyUnplannedBox'].map(async id=>getBadge(id).getAttribute('data-count')));
    // 7+1+1+1+1+5+1=17 top-level visible unfinished day tasks; child and completed item excluded.
    assert.deepEqual(await getCounts(),['17','3','12']);
    const geom=()=>page.evaluate(()=>{
      const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width};};
      const row=document.getElementById('weeklyUnscheduledRow'), label=row.querySelector('.calendar-tray-count-label'), gutter=row.querySelector('.cal-unsched-gutter-label');
      const badge=getComputedStyle(label,'::after');
      return {label:rect(label),gutter:rect(gutter),badgeWidth:parseFloat(badge.width),badgeContent:badge.content,
        columns:[...row.querySelectorAll('.cal-unscheduled-day')].map(rect),
        grid:[...document.querySelectorAll('#weeklyWeekGrid .calendar-day-col')].map(rect)};
    });
    const check=async expected=>{
      const g=await geom();
      assert.equal(g.badgeContent,'"'+expected+'"');
      assert(g.label.left>=g.gutter.left-1&&g.label.right<=g.gutter.right+1&&g.badgeWidth<=g.gutter.width,JSON.stringify(g));
      assert(g.columns.every((c,i)=>Math.abs(c.left-g.grid[i].left)<=1.5&&Math.abs(c.right-g.grid[i].right)<=1.5),JSON.stringify(g));
    };
    await check(17);
    // Horizontal scroll does not change any root counts.
    await page.locator('#weeklyUnscheduledRow .cal-unscheduled-day').first().evaluate(e=>e.scrollLeft=e.scrollWidth);
    await page.locator('#weeklyUnplannedList').evaluate(e=>e.scrollLeft=e.scrollWidth);
    assert.deepEqual(await getCounts(),['17','3','12']);
    await click('#weeklyWeekendVisibilityBtn');assert.deepEqual(await getCounts(),['11','3','12']);await check(11);
    await click('#weeklyWeekendVisibilityBtn');assert.deepEqual(await getCounts(),['17','3','12']);await check(17);
    await click('#weeklyNextBtn');assert.deepEqual(await getCounts(),['0','0','12']);
    await click('#weeklyPrevBtn');assert.deepEqual(await getCounts(),['17','3','12']);
    const add=async (selector,label)=>{
      await click(selector);await page.locator('#nameModalInput').fill(label);await click('#nameModalOk');await page.locator('#nameModal').waitFor({state:'hidden'});
    };
    await add('#weeklyThisWeekAddBtn','週の追加');assert.deepEqual(await getCounts(),['17','4','12']);
    await add('#weeklySomedayAddBtn','いつか追加');assert.deepEqual(await getCounts(),['17','4','13']);
    await click('#weeklyUnplannedList [data-someday-id="parent-count"]');await page.locator('#weeklySubtaskBox').waitFor();
    assert.deepEqual(await getCounts(),['17','4','13']);
    await click('#weeklySubtaskBox .drilldown-close-btn');
    await click('#weeklyTaskVisibilityBtn');assert.equal(await page.locator('#weeklyUnscheduledRow').isVisible(),false);
    await click('#weeklyTaskVisibilityBtn');assert.deepEqual(await getCounts(),['17','4','13']);
    await page.reload();await page.locator('.tab-weekly.active').waitFor();
    assert.deepEqual(await getCounts(),['17','4','13']);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('weekly category counts include all top-level tasks in shown days and keep weekly gutter aligned',async()=>{await verifyWeeklyCategoryCounts(browser,320);});
test('WebKit weekly category counts include all top-level tasks in shown days and keep weekly gutter aligned',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyWeeklyCategoryCounts(engine,390);}finally{await engine.close();}
});


async function verifyTaskTrayBackgrounds(engine,width,scheme) {
  const {page,context,errors}=await open(width,844,true,scheme,[],engine);
  try {
    const daily=['calendarUnscheduledRow','calendarThisWeekBox','calendarUnplannedBox'];
    const weekly=['weeklyUnscheduledRow','weeklyThisWeekBox','weeklyUnplannedBox'];
    const monthly=['monthlyUnplannedBox'];
    const check=async(ids,counts)=>{
      // Compare against the resolved theme token, waiting for the existing
      // background transition. The colored category is independent of count.
      await page.waitForFunction(ids=>{
        const probe=document.createElement('span');
        probe.style.backgroundColor='var(--live-soft)';
        document.body.appendChild(probe);
        const tint=getComputedStyle(probe).backgroundColor;
        probe.remove();
        return ids.every(id=>{
          const el=document.getElementById(id);
          return el.getBoundingClientRect().height>0 && getComputedStyle(el).backgroundColor===tint;
        });
      },ids);
      if(counts)assert.deepEqual(await Promise.all(ids.map(id=>page.locator('#'+id+' .calendar-tray-count-label').getAttribute('data-count'))),counts);
    };
    const show=async(tab,prefix)=>{
      await switchTab(page,tab);
      if(prefix){
        const toggle=page.locator('#'+prefix+'TaskVisibilityBtn');
        if(await toggle.getAttribute('aria-pressed')!=='true')await toggle.tap();
        if(tab==='weekly'){
          const weekend=page.locator('#weeklyWeekendVisibilityBtn');
          if(await weekend.getAttribute('aria-pressed')!=='true')await weekend.tap();
        }
      }
    };
    const layout=async()=>{
      await page.locator('#calendarMoreBtn').tap();
      await page.locator('#dailyLayoutToggleBtn').tap();
      await page.locator('#calendarMorePanel').waitFor({state:'hidden'});
    };
    const add=async(selector,label)=>{
      await page.locator(selector).tap();
      await page.locator('#nameModalInput').fill(label);
      await page.locator('#nameModalOk').tap();
      await page.locator('#nameModal').waitFor({state:'hidden'});
    };
    await show('daily','calendar');await check(daily,['0','0','0']);
    await layout();await check(daily,['0','0','0']);await layout();
    await show('weekly','weekly');await check(weekly,['0','0','0']);
    await show('monthly');await check(monthly);
    await show('daily','calendar');
    await add('#calendarUnscheduledRow .calendar-someday-add','今日中の背景確認');
    await add('#calendarThisWeekAddBtn','今週中の背景確認');
    await add('#calendarSomedayAddBtn','いつかの背景確認');
    await check(daily,['1','1','1']);
    await layout();await check(daily,['1','1','1']);await layout();
    await show('weekly','weekly');await check(weekly,['1','1','1']);
    await show('monthly');await check(monthly);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('task category backgrounds stay tinted for zero and nonzero counts across calendar layouts',async()=>{
  await verifyTaskTrayBackgrounds(browser,320,'light');
  await verifyTaskTrayBackgrounds(browser,390,'dark');
});
test('WebKit task category backgrounds stay tinted for zero and nonzero counts across calendar layouts',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();
  try{await verifyTaskTrayBackgrounds(engine,390,'light');}finally{await engine.close();}
});

async function verifyThreeDayPage(engine,width,touch=true) {
  const tasks=[{id:'three-parent',label:'親タスク',parentId:null},{id:'three-child',label:'子タスク',parentId:'three-parent'},
    {id:'three-grand',label:'孫タスク',parentId:'three-child'},{id:'three-drag',label:'時間を確保',parentId:null}];
  const {page,context,errors}=await open(width,844,touch,'light',tasks,engine);
  try {
    const {daily,weekly}=await todayInfo(page);
    const addDays=(date,n)=>{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
    const week=addDays(weekly,7), saturday=addDays(week,5), sunday=addDays(week,6), monday=addDays(week,7);
    const dates=[saturday,sunday,monday], item=label=>({label,elapsedMs:0,running:false,startedAt:null,planId:null,showOnMonthly:false,priority:false,completed:false});
    await page.waitForFunction(()=>window.AppDataStorage.getItem("todoStopwatch:v6")!==null);
    await page.evaluate(({daily,week,saturday,monday,dates,items})=>{
      window.AppDataStorage.setItem('todoStopwatch:drafts:v1',JSON.stringify(Object.fromEntries(dates.map((date,i)=>[date,[items[i]]]))));
      window.AppDataStorage.setItem('todoStopwatch:plans:v1',JSON.stringify({[saturday]:[{id:'three-plan',label:'土曜の予定',startMin:480,endMin:540,plannerInk:'pencil'}]}));
      window.AppDataStorage.setItem('todoStopwatch:thisWeekTasks:v1',JSON.stringify({[week]:[{label:'初日の週のタスク'}],[monday]:[{label:'翌週のタスク'}]}));
      window.AppDataStorage.setItem('todoStopwatch:workHours:v1',JSON.stringify({enabled:true,startMin:480,endMin:1020}));
      localStorage.setItem('todoStopwatch:weeklyWeekendVisible:v1','0');
      localStorage.setItem('todoStopwatch:calendarTaskTrays:v1',JSON.stringify({weekly:false,daily:false,threeDay:true}));
      localStorage.setItem('todoStopwatch:lastPage:v1','6');
    },{daily,week,saturday,monday,dates,items:dates.map((_,i)=>item('当日タスク'+i))});
    await context.addInitScript(({daily,week,saturday})=>{
      if(localStorage.getItem('three-day-fixture-ready'))return;
      localStorage.setItem('three-day-fixture-ready','1');
      localStorage.setItem('todoStopwatch:viewMemory:v1',JSON.stringify({version:1,day:daily,daily,weekly:week,threeDay:saturday,month:daily.slice(0,7)+'-01',scroll:{}}));
    },{daily,week,saturday});
    await page.reload();
    await page.locator('.tab-threeday.active').waitFor();
    const click=async selector=>touch?page.locator(selector).tap():page.locator(selector).click();
    const grid=page.locator('#weeklyWeekGrid');
    const cols=grid.locator('.calendar-day-col'), headers=page.locator('#weeklyWeekHeader .calendar-day-header'), trays=page.locator('#weeklyUnscheduledRow .cal-unscheduled-day');
    const dateList=loc=>loc.evaluateAll(es=>es.map(e=>e.dataset.date));
    for(const loc of [cols,headers,trays])assert.deepEqual(await dateList(loc),dates);
    assert.equal(await page.locator('#weeklyWeekendVisibilityBtn').isVisible(),false);
    assert.equal(await page.locator('#pagesTrack > .page:not([inert]) textarea').count(),0);
    assert.equal(await page.locator('#weeklyThisWeekList').textContent(),'初日の週のタスク');
    assert.deepEqual(await headers.locator('.cdh-work-minutes').allTextContents(),['480分','540分','540分']);
    assert.equal(await page.locator('#weeklyUnscheduledRow .calendar-tray-count-label').getAttribute('data-count'),'3');
    assert.equal(await page.locator('#weeklyUnplannedBox .calendar-tray-count-label').getAttribute('data-count'),'2');
    const geo=await page.evaluate(()=>{
      const read=s=>Array.from(document.querySelectorAll(s)).filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width};});
      return {g:read('#weeklyWeekGrid .calendar-day-col'),h:read('#weeklyWeekHeader .calendar-day-header'),t:read('#weeklyUnscheduledRow .cal-unscheduled-day'),tabs:read('.tab-btn'),buttons:read('#weeklyCalendarView .calendar-header button')};
    });
    assert(geo.g.every((g,i)=>g.width>70&&Math.abs(g.left-geo.h[i].left)<1.5&&Math.abs(g.right-geo.t[i].right)<1.5),JSON.stringify(geo));
    assert(geo.tabs.every(t=>t.width>=36&&t.right<=width+1&&t.bottom-t.top>=44),JSON.stringify(geo.tabs));
    assert(geo.buttons.every(t=>t.right<=width+1&&t.left>=0&&t.width>=36),JSON.stringify(geo.buttons));
    await click('#weeklyUnplannedList [data-someday-id="three-parent"]');
    await page.locator('#weeklySubtaskBox').waitFor();
    assert.match(await page.locator('#weeklySubtaskBox').textContent(),/子タスク.*孫タスク/);
    await click('#weeklySubtaskBox .drilldown-close-btn');
    await click('#weeklyNextBtn');
    assert.deepEqual(await dateList(cols),[sunday,monday,addDays(monday,1)]);
    await click('#weeklyNextBtn');
    assert.equal(await page.locator('#weeklyThisWeekList').textContent(),'翌週のタスク');
    await click('#weeklyPrevBtn');await click('#weeklyPrevBtn');
    assert.deepEqual(await dateList(cols),dates);
    // A task dragged to the third day saves in that day's actual date, not the
    // first day or the Monday of the display week.
    await page.locator('#weeklyWeekBody').evaluate(e=>e.scrollTop=330);
    const source=page.locator('#weeklyUnplannedList [data-someday-id="three-drag"]');
    const box=await source.boundingBox();
    const target=await cols.nth(2).evaluate(e=>{const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+600*2/3};});
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x,y+Math.sign(target.y-y)*20,{steps:3});await page.mouse.move(target.x,target.y,{steps:8});
    await page.locator('#planDrawReadout').waitFor({state:'visible'});
    assert.equal(await grid.locator('.cal-plan-preview').evaluate(e=>e.parentElement.dataset.date),monday);
    await page.mouse.up();
    await page.locator('#planDrawReadout').waitFor({state:'hidden'});
    const saved=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1')));
    assert(saved[monday].some(p=>p.label==='時間を確保'&&p.startMin===600&&p.endMin===630));
    // Switching to weekly restores its original range and task/weekday settings.
    await switchTab(page,'weekly',touch);
    assert.equal(await cols.count(),5);
    assert.equal(await dateList(cols).then(d=>d[0]),week);
    assert.equal(await page.locator('#weeklyTaskVisibilityBtn').getAttribute('aria-pressed'),'false');
    assert.equal(await page.locator('#weeklyWeekendVisibilityBtn').getAttribute('aria-pressed'),'false');
    await switchTab(page,'threeday',touch);
    assert.deepEqual(await dateList(cols),dates);
    assert.equal(await page.locator('#weeklyTaskVisibilityBtn').getAttribute('aria-pressed'),'true');
    await click('#weeklyTaskVisibilityBtn');
    assert.equal(await page.locator('#weeklyUnscheduledRow').isVisible(),false);
    await page.reload();await page.locator('.tab-threeday.active').waitFor();
    assert.deepEqual(await dateList(cols),dates);
    assert.equal(await page.locator('#weeklyTaskVisibilityBtn').getAttribute('aria-pressed'),'false');
    await click('#weeklyTaskVisibilityBtn');
    // Printing is exactly three days, without diary memos.
    await page.evaluate(()=>{window.print=()=>{};});
    await click('#weeklyMoreBtn');await click('#weeklyPrintBtn');
    assert.equal(await page.locator('#printArea .print-week-col').count(),3);
    await click('#weeklyTodayBtn');
    assert.deepEqual(await dateList(cols),[daily,addDays(daily,1),addDays(daily,2)]);
    assert.equal((await readView(page)).weekly,week);
    // Tapping a column header opens its date in the normal daily page.
    await click('#weeklyWeekHeader .calendar-day-header:nth-child(3) .cdh-date');
    await page.locator('.tab-daily.active').waitFor();
    assert.equal(await page.locator('#calendarWeekGrid .calendar-day-col').getAttribute('data-date'),addDays(daily,1));
    assert.deepEqual(errors,[]);
  }finally {await context.close();}
}
test('three-day page aligns 3 consecutive dates, drag placement, print and independent preferences',async()=>{
  await verifyThreeDayPage(browser,320);
  await verifyThreeDayPage(browser,390);
});
test('WebKit three-day page aligns 3 consecutive dates, drag placement, print and independent preferences',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyThreeDayPage(engine,390);}finally{await engine.close();}
});

async function verifyMultiDateTitles(engine,width,scheme='light') {
  const {page,context,errors}=await open(width,844,true,scheme,[],engine);
  try {
    const {daily}=await todayInfo(page);
    const titles=[
      {id:'one-a',label:'別々の休み',start:'2026-12-07',end:'2026-12-07'},
      {id:'one-b',label:'別々の休み',start:'2026-12-08',end:'2026-12-08'},
      {id:'travel',label:'家族旅行',start:'2026-12-11',end:'2026-12-15'},
      {id:'meeting',label:'別の予定',start:'2026-12-12',end:'2026-12-13'},
      {id:'new-year',label:'年末年始',start:'2026-12-30',end:'2027-01-02'},
      ...Array.from({length:9},(_,i)=>({id:'dense-'+i,label:'重複'+i,start:'2026-12-21',end:'2026-12-22'}))
    ];
    await context.addInitScript(({daily,titles})=>{
      if(localStorage.getItem('multi-title-fixture'))return;
      localStorage.setItem('multi-title-fixture','1');
      const p='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(p+'dayTitles:v1',JSON.stringify(titles));
      localStorage.setItem(p+'calendarHourRange:v1',JSON.stringify({startMin:300,endMin:1380}));
      localStorage.setItem(p+'workHours:v1',JSON.stringify({enabled:true,startMin:480,endMin:1020}));
      localStorage.setItem('todoStopwatch:weeklyWeekendVisible:v1','1');
      localStorage.setItem('todoStopwatch:viewMemory:v1',JSON.stringify({version:1,day:daily,daily:'2026-12-11',weekly:'2026-12-07',threeDay:'2026-12-11',month:'2026-12-01',scroll:{}}));
      localStorage.setItem('todoStopwatch:lastPage:v1','2');
    },{daily,titles});
    await page.reload();
    await page.locator('.tab-monthly.active').waitFor();
    const month=page.locator('#monthlyWeeks'), weekly=page.locator('#weeklyWeekHeader');
    const band=(scope,id)=>scope.locator('.mc-title-span[data-day-title-id="'+id+'"]');
    const cell=(date)=>month.locator('.monthly-cell[data-date="'+date+'"]');
    const header=(date)=>weekly.locator('.calendar-day-header[data-date="'+date+'"]');
    const stored=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:dayTitles:v1')));
    const assertSpan=async(bar,first,last,startMore,endMore)=>{
      assert.equal(await bar.getAttribute('data-span-from'),await first.getAttribute('data-date'));
      assert.equal(await bar.getAttribute('data-span-to'),await last.getAttribute('data-date'));
      assert.equal(await bar.getAttribute('data-continues-start'),String(startMore));
      assert.equal(await bar.getAttribute('data-continues-end'),String(endMore));
      const [r,f,l]=await Promise.all([bar.boundingBox(),first.boundingBox(),last.boundingBox()]);
      assert(r&&f&&l&&Math.abs(r.x-f.x)<4&&Math.abs(r.x+r.width-l.x-l.width)<4,JSON.stringify({r,f,l}));
      assert(r.y>=f.y&&r.y+r.height<=f.y+f.height+.5,JSON.stringify({r,f}));
    };
    assert.equal(await band(month,'travel').count(),2);
    await assertSpan(band(month,'travel').nth(0),cell('2026-12-11'),cell('2026-12-13'),false,true);
    await assertSpan(band(month,'travel').nth(1),cell('2026-12-14'),cell('2026-12-15'),true,false);
    await assertSpan(band(month,'new-year'),cell('2026-12-30'),cell('2027-01-02'),false,false);
    assert.equal(await month.locator('[data-day-title-id="one-a"]').count(),1);
    assert.equal(await month.locator('[data-day-title-id="one-b"]').count(),1);
    assert.equal(await band(month,'one-a').count(),0);
    const trip=await band(month,'travel').first().boundingBox(),meeting=await band(month,'meeting').boundingBox();
    assert(meeting.y>=trip.y+trip.height,JSON.stringify({meeting,trip}));
    const addOverlapping=cell('2026-12-12').locator('.mc-day-title.empty');
    const addRect=await addOverlapping.boundingBox();
    assert(addRect.y>=meeting.y+meeting.height,JSON.stringify({meeting,addRect}));
    assert.equal(await page.locator('#monthlyEmptyHint').isVisible(),false);
    if(process.env.SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'multi-title-month-'+width+'.png')});
    // Edit from the far end of the continuous bar, not only its first date.
    await band(month,'travel').first().tap({position:{x:trip.width-7,y:trip.height/2}});
    await page.locator('#nameModal').waitFor();
    assert.equal(await page.locator('#dateRangeStartInput').inputValue(),'2026-12-11');
    assert.equal(await page.locator('#dateRangeEndInput').inputValue(),'2026-12-15');
    await page.locator('#nameModalInput').fill('旅行・変更');
    await page.locator('#nameModalOk').tap();
    assert.deepEqual((await stored()).find(t=>t.id==='travel'),{id:'travel',label:'旅行・変更',start:'2026-12-11',end:'2026-12-15'});
    assert.equal(await band(month,'travel').count(),2);
    await addOverlapping.tap();
    assert.equal(await page.locator('#dateRangeStartInput').inputValue(),'2026-12-12');
    await page.locator('#nameModalCancel').tap();
    // Dense rows show an overflow count and still let the user reach every title.
    const overflow=cell('2026-12-21').locator('.mc-title-overflow');
    assert.match(await overflow.innerText(),/^\+[3-9]$/);
    await overflow.tap();
    await page.locator('.tab-daily.active').waitFor();
    assert.equal(await page.locator('#calendarWeekHeader [data-day-title-id^="dense-"]').count(),9);
    await switchTab(page,'weekly');
    assert.equal(await weekly.locator('.calendar-day-header').count(),7);
    await assertSpan(band(weekly,'travel'),header('2026-12-11'),header('2026-12-13'),false,true);
    assert.equal(await band(weekly,'meeting').count(),1);
    // Diagnose touch compatibility events without relying on a synthetic
    // click; a real mobile tap must keep the date-range editor open.
    await page.evaluate(()=>{
      window.titleTapEvents=[];
      for(const type of ['pointerdown','pointerup','pointercancel','mousedown','mouseup','click']){
        document.addEventListener(type,e=>{
          if(window.titleTapEvents.length<40)window.titleTapEvents.push([type,String(e.target.className||e.target.id),e.detail,document.getElementById('nameModal').hidden]);
        },true);
      }
    });
    await band(weekly,'travel').tap();
    try { await page.locator('#nameModal').waitFor(); }
    catch(error) { throw new Error('Date-title tap did not keep editor open: '+JSON.stringify(await page.evaluate(()=>window.titleTapEvents)),{cause:error}); }
    assert.equal(await page.locator('#nameModalInput').inputValue(),'旅行・変更');
    await page.locator('#nameModalCancel').tap();
    assert.equal(await page.locator('.tab-weekly.active').count(),1);
    await page.locator('#weeklyWeekendVisibilityBtn').tap();
    assert.equal(await weekly.locator('.calendar-day-header').count(),5);
    await assertSpan(band(weekly,'travel'),header('2026-12-11'),header('2026-12-11'),false,true);
    assert.equal(await band(weekly,'meeting').count(),0);
    await page.locator('#weeklyWeekendVisibilityBtn').tap();
    await page.locator('#weeklyNextBtn').tap();
    await assertSpan(band(weekly,'travel'),header('2026-12-14'),header('2026-12-15'),true,false);
    await switchTab(page,'threeday');
    await assertSpan(band(weekly,'travel'),header('2026-12-11'),header('2026-12-13'),false,true);
    if(process.env.SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'multi-title-three-'+width+'.png')});
    // The existing long-press copy to a timed plan works from anywhere in the span.
    await page.locator('#weeklyWeekBody').evaluate(e=>e.scrollTop=120);
    const source=await band(weekly,'travel').boundingBox();
    const target=await page.locator('#weeklyWeekGrid .calendar-day-col[data-date="2026-12-12"]').evaluate(e=>{
      const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+(600-300)*2/3};
    });
    const x=source.x+source.width*.75,y=source.y+source.height/2;
    await page.mouse.move(x,y); await page.mouse.down();
    await band(weekly,'travel').locator('..').locator('.mc-title-span.armed').waitFor();
    await page.mouse.move(target.x,target.y,{steps:10});
    await page.locator('#weeklyWeekGrid .cal-plan-preview').waitFor();
    await page.mouse.up();
    const plans=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1')));
    assert(plans['2026-12-12'].some(p=>p.label==='旅行・変更'&&p.startMin===600),JSON.stringify(plans));
    assert.equal((await stored()).find(t=>t.id==='travel').end,'2026-12-15');
    await page.reload();await page.locator('.tab-threeday.active').waitFor();
    await assertSpan(band(weekly,'travel'),header('2026-12-11'),header('2026-12-13'),false,true);
    assert.deepEqual(errors,[]);
  } finally{await context.close();}
}
test('multi-date titles are continuous across month, week and 3-day rows with editing and copy',async()=>{
  await verifyMultiDateTitles(browser,390);
  await verifyMultiDateTitles(browser,320,'dark');
});
test('WebKit multi-date titles are continuous across month, week and 3-day rows',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyMultiDateTitles(engine,390);}finally{await engine.close();}
});

async function verifyMonthlyDensity(engine,width,height,scheme) {
  const {page,context,errors}=await open(width,height,true,scheme,[],engine);
  try {
    const {daily}=await todayInfo(page);
    // Select a future six-week month to exercise the tightest row height.
    const d=new Date(daily+'T12:00:00Z');d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+1);
    while((d.getUTCDay()+6)%7+new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate()<=35)d.setUTCMonth(d.getUTCMonth()+1);
    const month=d.toISOString().slice(0,10), dense=month.slice(0,7)+'-11', events=month.slice(0,7)+'-12';
    const title=(i,date)=>({id:'compact-title-'+i,label:'長い日付タイトルの例'+i,start:date,end:date});
    const item=(i,show=true)=>({label:'長い予定名の例'+i,elapsedMs:0,running:false,startedAt:null,planId:null,showOnMonthly:show,priority:false,completed:false});
    await context.addInitScript(({daily,month,dense,events,titles,items})=>{
      if(localStorage.getItem('month-density-fixture'))return;
      localStorage.setItem('month-density-fixture','1');
      const p='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(p+'dayTitles:v1',JSON.stringify(titles));
      localStorage.setItem(p+'drafts:v1',JSON.stringify({[dense]:items,[events]:items}));
      localStorage.setItem('todoStopwatch:viewMemory:v1',JSON.stringify({version:1,day:daily,daily:dense,weekly:dense,threeDay:dense,month,scroll:{}}));
      localStorage.setItem('todoStopwatch:lastPage:v1','2');
    },{daily,month,dense,events,titles:Array.from({length:9},(_,i)=>title(i,dense)),items:[...Array.from({length:12},(_,i)=>item(i)),item('非表示',false)]});
    await page.reload();
    await page.locator('.tab-monthly.active').waitFor();
    await page.waitForFunction(()=>{
      const p=document.querySelector('#pagesTrack > .page:not([inert])').getBoundingClientRect();
      const v=document.getElementById('pages').getBoundingClientRect();
      return Math.abs(p.left-v.left)<1&&Math.abs(p.width-v.width)<1;
    });
    await page.waitForFunction(()=>document.querySelectorAll('#monthlyWeeks .monthly-week-row').length===6);
    const cell=date=>page.locator('#monthlyWeeks .monthly-cell[data-date="'+date+'"]');
    await cell(events).locator('.mc-event-more').waitFor();
    const inspect=loc=>loc.evaluate(e=>{
      const r=e.getBoundingClientRect();
      const nodes=[...e.querySelectorAll('.mc-date,.mc-title-track,.mc-title-controls,.mc-event')];
      const items=nodes.map(n=>{const b=n.getBoundingClientRect();return {className:n.className,top:b.top-r.top,bottom:b.bottom-r.top,height:b.height,font:parseFloat(getComputedStyle(n).fontSize),wrap:getComputedStyle(n).whiteSpace};});
      const overflow=sel=>Number(e.querySelector(sel)?.textContent.replace('+','')||0);
      return {height:r.height,items,events:e.querySelectorAll('.mc-event:not(.mc-event-more)').length,eventMore:overflow('.mc-event-more'),titles:e.querySelectorAll('.mc-title-track [data-day-title-id]').length,titleMore:overflow('.mc-title-overflow')};
    });
    const a=await inspect(cell(dense)),b=await inspect(cell(events));
    for(const result of [a,b]){
      assert.equal(result.items[0].height,22);
      assert(result.items.every(i=>i.top>=0&&i.bottom<=result.height+.5),JSON.stringify(result));
      assert(result.items.every((i,j)=>!j||i.top>=result.items[j-1].bottom-.5),JSON.stringify(result));
      assert(result.items.filter(i=>i.className.startsWith('mc-event')).every(i=>i.font>=7.5&&i.font<=9&&i.height===9&&i.wrap==='nowrap'),JSON.stringify(result));
    }
    assert.equal(a.titles+a.titleMore+a.events+a.eventMore,21,JSON.stringify(a));
    assert.equal(b.events+b.eventMore,12,JSON.stringify(b));
    const oldCapacity=Math.floor((b.height-8-22-2-19-2+1)/12);
    assert(b.events+1>oldCapacity,JSON.stringify({b,oldCapacity}));
    assert(!await cell(events).getByText('長い予定名の例非表示').count());
    assert(await cell(dense).locator('.mc-day-title.empty').isVisible());
    if(process.env.SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'monthly-density-'+width+'.png')});
    console.log('Monthly density',width,JSON.stringify({rowHeight:b.height,events:b.events,oldCapacity,titleCount:a.titles,eventCount:a.events}));
    await cell(dense).locator('.mc-title-overflow').tap();
    await page.locator('.tab-daily.active').waitFor();
    assert.equal(await page.locator('#calendarWeekHeader [data-day-title-id^="compact-title-"]').count(),9);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('monthly density fits compact one-line labels and accessible overflow in six-week grids',async()=>{
  await verifyMonthlyDensity(browser,390,844,'light');
  await verifyMonthlyDensity(browser,320,650,'dark');
});
test('WebKit monthly density fits compact labels in six-week grids',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyMonthlyDensity(engine,390,844,'light');}finally{await engine.close();}
});

async function verifyScheduledTaskMarker(engine,width=390,scheme='light') {
  const {page,context,errors}=await open(width,844,true,scheme,[],engine);
  try {
    const {daily,weekly}=await todayInfo(page);
    const d=new Date(weekly+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+7);
    const date=d.toISOString().slice(0,10);
    const specs=[
      {label:'普通の予定',task:false},
      {label:'緑の通常予定',plannerInk:'green',task:false},
      {label:'子なし',plannerKind:'task',task:true},
      {label:'田中さんに資料を送付する',plannerKind:'task',plannerInk:'red',task:true},
      {label:'旧いつか',somedayParentId:null,task:true},
      {label:'授業',fromTimetable:true,task:false},
      {label:'子つき予定',children:[{id:'child',label:'確認',parentId:null}],task:false}
    ];
    const plans=specs.map(({task,...p},i)=>({id:'marker-'+i,startMin:360+120*i,endMin:450+120*i,...p}));
    const fixture={ [date]:plans };
    await context.addInitScript(({daily,date,fixture})=>{
      if(localStorage.getItem('task-marker-fixture'))return;
      localStorage.setItem('task-marker-fixture','1');
      const p='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(p+'plans:v1',JSON.stringify(fixture));
      localStorage.setItem(p+'calendarHourRange:v1',JSON.stringify({startMin:300,endMin:1380}));
      localStorage.setItem('todoStopwatch:weeklyWeekendVisible:v1','1');
      localStorage.setItem('todoStopwatch:viewMemory:v1',JSON.stringify({version:1,day:daily,daily:date,weekly:date,threeDay:date,month:date.slice(0,7)+'-01',scroll:{}}));
      for(const k of ['dailyArrowPlans','weeklyArrowPlans','dailySmartPlanTitles','smartPlanTitles'])localStorage.setItem('todoStopwatch:'+k+':v1','0');
    },{daily,date,fixture});
    await page.reload();
    const saved=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1')));
    const before=await saved();
    const check=async (tab,smart,arrow)=>{
      await switchTab(page,tab);
      const grid=page.locator(tab==='daily'?'#calendarWeekGrid':'#weeklyWeekGrid');
      const blocks=grid.locator('.calendar-day-col[data-date="'+date+'"] .cal-plan-block');
      assert.equal(await blocks.count(),specs.length,tab);
      assert.equal(await blocks.filter({has:page.locator('.plan-duration-arrow')}).count(),arrow?specs.length:0);
      for(let i=0;i<specs.length;i++){
        const p=specs[i],block=blocks.nth(i);
        const label=block.locator(smart?'.smart-plan-primary':'.cal-plan-name');
        const visible=await label.textContent();
        assert.equal(visible.startsWith('◦'),p.task,JSON.stringify({tab,smart,arrow,label:p.label,visible}));
        assert(!visible.startsWith('◦◦'));
        if(!smart)assert.equal(visible,(p.task?'◦':'')+p.label);
        if(smart||arrow)assert.equal(await block.getAttribute('title'),p.label);
      }
      assert.deepEqual(await saved(),before);
    };
    const setModes=async(smart,arrow)=>{
      await switchTab(page,'settings');
      if(!await page.locator('#smartPlanTitlesToggle').isVisible())await page.getByText('表示設定',{exact:true}).tap();
      for(const id of ['smartPlanTitlesToggle','dailySmartPlanTitlesToggle'])await page.locator('#'+id).setChecked(smart);
      for(const id of ['weeklyArrowPlansToggle','dailyArrowPlansToggle'])await page.locator('#'+id).setChecked(arrow);
    };
    for(const [smart,arrow] of [[false,false],[false,true],[true,true],[true,false]]){
      await setModes(smart,arrow);
      for(const tab of ['daily','threeday','weekly'])await check(tab,smart,arrow);
    }
    await page.reload();
    await page.locator('.tab-weekly.active').waitFor();
    await check('weekly',true,false);
    assert.deepEqual((await saved())[date].map(p=>p.label),specs.map(p=>p.label));
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}

test('scheduled task markers distinguish task origin in daily, three-day and weekly plain/smart/arrow titles',async()=>{
  await verifyScheduledTaskMarker(browser,390);
  await verifyScheduledTaskMarker(browser,320,'dark');
});
test('WebKit scheduled task markers distinguish task origin in all three calendar views',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyScheduledTaskMarker(engine);}finally{await engine.close();}
});

async function verifyDateMarks(engine, width=390, scheme='light') {
  const {page,context,errors}=await open(width,844,true,scheme,[],engine);
  try {
    const {daily}=await todayInfo(page);
    const addDays=(date,n)=>{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
    const yesterday=addDays(daily,-1), tomorrow=addDays(daily,1);
    await context.addInitScript(()=>{
      if(localStorage.getItem('date-mark-work-hours-fixture'))return;
      localStorage.setItem('date-mark-work-hours-fixture','1');
      localStorage.setItem('todoStopwatch:profile:v1:guest:todoStopwatch:workHours:v1',JSON.stringify({enabled:true,startMin:480,endMin:1020}));
      localStorage.setItem('todoStopwatch:weeklyWeekendVisible:v1','1');
    });
    await page.reload();
    await page.locator('.tab-tasklist.active').waitFor();
    const cell=date=>page.locator('#monthlyWeeks .monthly-cell[data-date="'+date+'"]');
    const header=date=>page.locator('#weeklyWeekHeader .calendar-day-header[data-date="'+date+'"] .cdh-date');
    const summary=date=>page.locator('#weeklyWeekHeader .calendar-day-header[data-date="'+date+'"] .cdh-date-summary');
    const popup=page.locator('#dateMarkModal');
    const choose=async mark=>{
      await popup.waitFor();
      await popup.locator('button[data-mark-choice="'+mark+'"]').tap();
      await popup.waitFor({state:'hidden'});
    };
    const saved=()=>page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:dayMarks:v1')));
    const assertElapsed=async(el,yes)=>{
      assert.equal(await el.evaluate(e=>e.classList.contains('date-elapsed')),yes);
      const slash=await el.evaluate(e=>{
        const style=getComputedStyle(e,'::after');
        return {content:style.content,background:style.backgroundImage,pointer:style.pointerEvents};
      });
      if(yes) {
        assert.equal(slash.content,'""');
        assert.match(slash.background,/linear-gradient/);
        assert.equal(slash.pointer,'none');
      } else assert.match(slash.content,/^(none|normal)$/);
    };
    const assertCleanTimeline=async prefix=>{
      const columns=page.locator('#'+prefix+'WeekGrid .calendar-day-col');
      assert(await columns.count()>0);
      assert(await columns.evaluateAll(es=>es.every(e=>!e.classList.contains('date-elapsed')&&/^(none|normal)$/.test(getComputedStyle(e,'::after').content))));
    };
    const assertSummaryBounds=async date=>{
      const e=summary(date);
      assert.equal(await e.locator('.cdh-work-free').count(),1);
      const bounds=await e.evaluate(el=>{
        const r=el.getBoundingClientRect(),n=el.nextElementSibling?.getBoundingClientRect();
        const c=el.lastElementChild?.getBoundingClientRect();
        return {top:r.top,bottom:r.bottom,last:c?.bottom,next:n?.top};
      });
      assert(bounds.last<=bounds.bottom+.5&&bounds.next>=bounds.bottom-.5,JSON.stringify(bounds));
    };
    const assertToday=async el=>{
      assert.equal(await el.evaluate(e=>e.classList.contains('date-is-today')),true);
      assert.match(await el.evaluate(e=>getComputedStyle(e).textDecorationLine),/underline/);
      assert.equal(await el.evaluate(e=>getComputedStyle(e).backgroundColor),'rgba(0, 0, 0, 0)');
    };
    await switchTab(page,'monthly');
    await page.locator('#monthlyTodayBtn').tap();
    const todayNumeral=cell(daily).locator('.mc-date');
    await assertToday(todayNumeral);
    await assertElapsed(cell(daily),false);
    if(await cell(yesterday).count()) await assertElapsed(cell(yesterday),true);
    if(await cell(tomorrow).count()) await assertElapsed(cell(tomorrow),false);
    // Show the dialog before release, vibrate when supported, and keep it
    // open without accepting the original finger as a dialog-option tap.
    const cdp=engine===browser?await context.newCDPSession(page):null;
    const vibrates=[];
    await page.exposeFunction('recordDateMarkVibrate',ms=>vibrates.push(ms));
    await page.evaluate(()=>Object.defineProperty(navigator,'vibrate',{configurable:true,value:ms=>window.recordDateMarkVibrate(ms)}));
    const point=async target=>{
      // Raw pointer coordinates do not get Playwright's normal actionability
      // checks. The active tab changes before its animated page is in place.
      await page.waitForFunction(() => {
        const p=document.querySelector('#pagesTrack > .page:not([inert])').getBoundingClientRect();
        const v=document.getElementById('pages').getBoundingClientRect();
        return Math.abs(p.left-v.left)<1 && Math.abs(p.width-v.width)<1;
      });
      await target.scrollIntoViewIfNeeded();
      const r=await target.boundingBox();
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    };
    const down=async p=>{
      if(cdp) await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p]});
      else {await page.mouse.move(p.x,p.y);await page.mouse.down();}
    };
    const move=async p=>{
      if(cdp) await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[p]});
      else await page.mouse.move(p.x,p.y);
    };
    const up=async()=>{
      if(cdp) await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      else await page.mouse.up();
    };
    const hold=async(target, linger=0)=>{
      await down(await point(target));
      await popup.waitFor({timeout:1800});
      assert.equal(await popup.evaluate(e=>e.classList.contains('date-mark-hold-active')),true);
      assert(await popup.locator('button').evaluateAll(els=>els.every(e=>getComputedStyle(e).pointerEvents==='none')),
        'the visible options cannot receive the original press');
      const selectable=await popup.locator('*').evaluateAll(els=>els.flatMap(e=>{
        const style=getComputedStyle(e);
        const standard=style.getPropertyValue('user-select');
        const webkit=style.getPropertyValue('-webkit-user-select');
        // Safari versions expose the prefixed property in computed style.
        return standard==='none'||webkit==='none'?[]:[{tag:e.tagName,cls:e.className,standard,webkit}];
      }));
      assert.deepEqual(selectable,[],'all picker text must be nonselectable');
      if(linger) await page.waitForTimeout(linger);
      assert.equal(await popup.isVisible(),true,'visible while finger is held down');
      await up();
      await page.waitForTimeout(100);
      assert.equal(await popup.isVisible(),true,'release must not dismiss or choose');
      assert.equal(await popup.evaluate(e=>e.classList.contains('date-mark-hold-active')),false);
      assert(await popup.locator('button').evaluateAll(els=>els.every(e=>getComputedStyle(e).pointerEvents!=='none')),
        'options are tappable after release');
    };
    await todayNumeral.scrollIntoViewIfNeeded();
    // Swiping from a date numeral before the hold threshold must cancel it.
    const start=await point(todayNumeral);
    await down(start);
    await move({x:start.x+(start.x>width/2?-95:95),y:start.y});
    await page.waitForTimeout(600);
    assert.equal(await popup.isVisible(),false,'moving before hold threshold cancels the editor');
    await up();
    await page.locator('#monthlyTodayBtn').tap();
    await hold(todayNumeral,1000);
    // WebKit's platform copy menu itself cannot be captured by a desktop
    // browser. Verify both defenses against native selection on its labels.
    const selectionProbe=await popup.locator('[data-mark-choice="holiday"]').evaluate(e=>{
      const selectStart = new Event('selectstart',{cancelable:true,bubbles:true});
      const menu = new MouseEvent('contextmenu',{cancelable:true,bubbles:true});
      const prevented = !e.dispatchEvent(selectStart) && !e.dispatchEvent(menu);
      const range=document.createRange();
      range.selectNodeContents(e);
      const selection=getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      // Some engines immediately refuse selection in user-select:none.
      document.dispatchEvent(new Event('selectionchange'));
      return {prevented,remaining:getSelection().toString()};
    });
    assert.equal(selectionProbe.prevented,true);
    assert.equal(selectionProbe.remaining,'');
    const cancelSelection=await popup.locator('#dateMarkCancel').evaluate(e=>{
      const r=document.createRange();r.selectNodeContents(e);
      const s=getSelection();s.removeAllRanges();s.addRange(r);
      document.dispatchEvent(new Event('selectionchange'));return s.toString();
    });
    assert.equal(cancelSelection,'','selection on Cancel also cleared');
    assert(vibrates.includes(20),'hold triggers short feedback when vibration is supported');
    await choose('holiday');
    assert.equal(await page.locator('.tab-monthly.active').count(),1);
    assert.equal(await todayNumeral.getAttribute('data-day-mark'),'holiday');
    assert.deepEqual(await saved(),{[daily]:'holiday'});
    await assertToday(todayNumeral);
    assert.equal(await todayNumeral.evaluate(e=>getComputedStyle(e).borderTopLeftRadius),'50%');
    if(process.env.SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'date-marks-month-'+width+'.png')});
    // Short tap still opens daily; its own date button edits the same record.
    await todayNumeral.tap();
    await page.locator('.tab-daily.active').waitFor();
    const dateButton=page.locator('#calendarWeekLabel .daily-date-number');
    await assertToday(dateButton);
    assert.equal(await dateButton.getAttribute('data-day-mark'),'holiday');
    const memoProbe=await page.locator('#briefingMemoInput').evaluate(e=>{
      const old=e.value;
      e.value='メモの文字選択';
      e.focus();
      e.setSelectionRange(0,3);
      document.dispatchEvent(new Event('selectionchange'));
      const selected=e.value.slice(e.selectionStart,e.selectionEnd);
      e.value=old;e.blur();
      return selected;
    });
    assert.equal(memoProbe,'メモの','normal memo text selection remains available');
    await hold(dateButton); await choose('paidLeave');
    assert.deepEqual(await saved(),{[daily]:'paidLeave'});
    assert.equal(await dateButton.getAttribute('data-day-mark'),'paidLeave');
    assert.equal(await dateButton.evaluate(e=>getComputedStyle(e).borderTopLeftRadius),'2px');
    await page.locator('#calendarPrevBtn').tap();
    await assertElapsed(page.locator('#calendarWeekLabel'),true);
    await assertCleanTimeline('calendar');
    assert.equal(await dateButton.getAttribute('data-day-mark'),'');
    if(process.env.SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'header-slash-daily-'+width+'.png')});
    await page.locator('#calendarTodayBtn').tap();
    await assertElapsed(page.locator('#calendarWeekLabel'),false);
    await assertCleanTimeline('calendar');
    await switchTab(page,'weekly');
    await page.locator('#weeklyTodayBtn').tap();
    await assertToday(header(daily));
    assert.equal(await header(daily).getAttribute('data-day-mark'),'paidLeave');
    await hold(header(daily));
    await popup.locator('#dateMarkCancel').tap();
    await assertElapsed(summary(daily),false);
    await assertCleanTimeline('weekly');
    // Check a past date even when today is Monday, or when weekends are off.
    if(!await summary(yesterday).count()) await page.locator('#weeklyPrevBtn').tap();
    assert(await summary(yesterday).count());
    await assertElapsed(summary(yesterday),true);
    await assertSummaryBounds(yesterday);
    if(process.env.SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'date-marks-week-'+width+'.png')});
    await switchTab(page,'threeday');
    await page.locator('#weeklyTodayBtn').tap();
    await assertToday(header(daily));
    assert.equal(await header(daily).getAttribute('data-day-mark'),'paidLeave');
    await hold(header(daily));
    await popup.locator('#dateMarkCancel').tap();
    await assertElapsed(summary(tomorrow),false);
    await assertCleanTimeline('weekly');
    await page.locator('#weeklyPrevBtn').tap();
    await assertElapsed(summary(yesterday),true);
    await assertSummaryBounds(yesterday);
    await assertCleanTimeline('weekly');
    await page.locator('#weeklyTodayBtn').tap();
    await page.reload();
    await page.locator('.tab-threeday.active').waitFor();
    assert.equal(await header(daily).getAttribute('data-day-mark'),'paidLeave');
    await switchTab(page,'daily');
    await page.locator('#calendarTodayBtn').tap();
    await page.locator('#calendarMoreBtn').tap();
    await page.locator('#calendarDateMarkBtn').tap();
    assert.equal(await popup.locator('[data-mark-choice="paidLeave"]').getAttribute('aria-pressed'),'true');
    await choose('');
    assert.deepEqual(await saved(),{});
    assert.equal(await dateButton.getAttribute('data-day-mark'),'');
    await assertToday(dateButton);
    await switchTab(page,'monthly');
    assert.equal(await todayNumeral.getAttribute('data-day-mark'),'');
    assert.deepEqual(errors,[]);
  }finally { await context.close(); }
}
test('date marks preserve date navigation, cross-view persistence and automatic elapsed cell slashes',async()=>{
  await verifyDateMarks(browser);
  await verifyDateMarks(browser,320,'dark');
});
test('WebKit date marks preserve date navigation and past-day slashes',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyDateMarks(engine);}finally{await engine.close();}
});

async function verifyTaskWorkflow(engine, width=390, scheme='light') {
  const {page,context,errors}=await open(width,844,true,scheme,[{id:'workflow-source',parentId:null,label:'見積回答'}],engine);
  try {
    await page.clock.setFixedTime(new Date('2027-01-01T08:00:00+09:00'));
    const {daily,weekly}=await todayInfo(page);
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    state.day=daily;
    const item=(label,extra={})=>({label,elapsedMs:0,running:false,startedAt:null,planId:null,completed:false,priority:false,showOnMonthly:false,...extra});
    state.items=[item('時間枠の元',{planId:'workflow-plan',showOnMonthly:true}),item('今日中の元'),item('繰越の元',{priority:true,carryoverFrom:'2026-12-31'})];
    const plan={id:'workflow-plan',label:'時間枠の元',startMin:600,endMin:630,plannerKind:'task'};
    const week=[{label:'週の元',children:[{id:'flow-child',label:'週の子',parentId:null,done:false}]}];
    await context.addInitScript(({daily,weekly,state,plan,week})=>{
      if(localStorage.getItem('workflow-fixture'))return;
      localStorage.setItem('workflow-fixture','1');
      const p='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(p+'v6',JSON.stringify(state));
      localStorage.setItem(p+'plans:v1',JSON.stringify({[daily]:[plan]}));
      localStorage.setItem(p+'thisWeekTasks:v1',JSON.stringify({[weekly]:week}));
      localStorage.setItem(p+'calendarHourRange:v1',JSON.stringify({startMin:300,endMin:1380}));
      for(const k of ['dailyArrowPlans','weeklyArrowPlans'])localStorage.setItem('todoStopwatch:'+k+':v1','1');
    },{daily,weekly,state,plan,week});
    await page.reload();
    const read=key=>page.evaluate(k=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:'+k)||'null'),key);
    const choose=async(label,action)=>{
      await chip(page,label).tap();
      await modal(page).waitFor();
      await page.locator('#somedayChoice'+action+'Btn').tap();
    };
    const edit=async(names,waiting=false)=>{
      const editor=page.locator('#taskWorkflowModal');
      await editor.waitFor();
      if(waiting)await editor.locator('#taskWorkflowWaiting').check();
      for(let i=0;i<names.length;i++){
        if(i)await editor.locator('#taskWorkflowAdd').tap();
        await editor.getByRole('textbox',{name:'次タスク '+(i+1),exact:true}).fill(names[i].label);
        if(names[i].waiting)await editor.locator('.task-workflow-step').nth(i).getByRole('checkbox').check();
      }
      await editor.locator('#taskWorkflowSave').tap();
      await editor.waitFor({state:'hidden'});
    };
    const marked=async(label,waiting,next,count=next?1:0)=>{
      const c=chip(page,label);
      await c.waitFor();
      assert.equal(await c.evaluate(el=>el.classList.contains('task-flow-waiting')),waiting,label);
      assert.equal(await c.evaluate(el=>el.classList.contains('task-flow-next')),next,label);
      const badge=c.locator('.task-flow-count-badge');
      assert.equal(await badge.count(),next?1:0,label);
      if(next){
        assert.equal(await badge.getAttribute('data-count'),String(count),label);
        // WebKit serializes adjacent generated strings separately; Chromium
        // combines them into one string. Both render the same arrow and count.
        const content=await badge.evaluate(e=>getComputedStyle(e,'::before').content);
        assert.equal(content.replace(/"\s+"/g,''),'"→'+count+'"');
      }
      assert.equal(await c.locator('.cal-unplanned-chip-label').textContent(),label);
    };
    await choose('見積回答','Workflow');
    await edit([{label:'見積確認'},{label:'稟議作成',waiting:true}],true);
    await marked('見積回答',true,true,2);
    assert.equal(await chip(page,'見積確認').count(),0);
    assert.equal(await chip(page,'稟議作成').count(),0);
    if(process.env.SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'workflow-tasklist-'+width+'.png')});
    await page.reload();await marked('見積回答',true,true,2);
    await choose('見積回答','Waiting');await marked('見積回答',false,true,2);
    await choose('見積回答','Complete');await marked('見積確認',false,true);
    assert.equal((await read('someday:v1')).filter(t=>t.label==='見積確認').length,1);
    await choose('見積回答','Complete');await marked('見積回答',false,true,2);
    assert.equal(await chip(page,'見積確認').count(),0);
    await choose('見積回答','Complete');await choose('見積確認','Complete');await marked('稟議作成',true,false);
    assert.equal((await read('someday:v1')).filter(t=>t.label==='稟議作成').length,1);
    // The old completion cannot erase a later completed/changed successor.
    await choose('見積回答','Complete');
    await page.locator('#nameModal').waitFor();await page.locator('#nameModalOk').tap();
    await marked('稟議作成',true,false);
    // A child workflow remains a sibling in the same family and supports undo.
    await choose('週の子','Workflow');await edit([{label:'週の次の子'}]);
    await choose('週の子','Complete');await marked('週の次の子',false,false);
    const weekRows=(await read('thisWeekTasks:v1'))[weekly];
    assert.equal(weekRows[0].children.find(c=>c.label==='週の次の子').parentId,null);
    await choose('週の子','Complete');assert.equal(await chip(page,'週の次の子').count(),0);
    // Weekly and daily completions inherit their category & preserve prior card.
    await choose('週の子','Complete');
    await choose('週の次の子','Complete');
    await choose('週の元','Workflow');await edit([{label:'週の次',waiting:true}]);
    await choose('週の元','Complete');await marked('週の次',true,false);
    await choose('週の元','Complete');await marked('週の元',false,true);
    await choose('今日中の元','Workflow');await edit([{label:'今日中の次'}]);
    await choose('今日中の元','Complete');await marked('今日中の次',false,false);
    await choose('今日中の元','Complete');await marked('今日中の元',false,true);
    await choose('繰越の元','Workflow');await edit([{label:'繰越の次'}]);
    await choose('繰越の元','Complete');await marked('繰越の次',false,false);
    assert.equal((await read('v6')).items.find(t=>t.label==='繰越の次').priority,true);
    // Scheduled task from task page: successor replaces the slot, not a
    // duplicate block; history and manual completion undo survive reload.
    await chip(page,'時間枠の元').tap();
    const detail=page.locator('#tasklistPlanDetailContent');
    await detail.locator('.cal-plan-workflow').tap();
    await edit([{label:'時間枠の次',waiting:true},{label:'時間枠の最後'}]);
    await detail.locator('.cal-plan-complete').tap();
    await detail.locator('.cal-plan-name-input').waitFor();
    assert.equal(await detail.locator('.cal-plan-name-input').inputValue(),'時間枠の次');
    await page.locator('#tasklistPlanDetailCloseBtn').tap();
    await marked('時間枠の次',true,true);
    const savedPlans=(await read('plans:v1'))[daily];
    assert.deepEqual(savedPlans.map(p=>[p.label,p.startMin,p.endMin]),[['時間枠の次',600,630]]);
    assert.equal((await read('v6')).items.find(t=>t.label==='時間枠の元').completed,true);
    for(const [tab,prefix] of [['daily','calendar'],['threeday','weekly'],['weekly','weekly']]){
      await switchTab(page,tab);await page.locator('#'+prefix+'TodayBtn').tap();
      const block=page.locator('#'+prefix+'WeekGrid .cal-plan-block[title="時間枠の次"]');
      await block.waitFor();
      const label=block.locator('.plan-arrow-label');
      assert.equal(await label.evaluate(e=>e.classList.contains('task-flow-waiting')&&e.classList.contains('task-flow-next')),true);
      assert.equal(await label.locator('.task-flow-count-badge').getAttribute('data-count'),'1');
      assert.equal(await label.evaluate(e=>getComputedStyle(e).boxShadow),'none');
      if(process.env.SCREENSHOT_DIR&&tab==='daily')await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'workflow-daily-'+width+'.png')});
    }
    await switchTab(page,'monthly');await page.locator('.mc-event.task-flow-waiting.task-flow-next').filter({hasText:'時間枠の次'}).waitFor();
    await switchTab(page,'tasklist');await page.reload();
    await choose('時間枠の元','Complete');await marked('時間枠の元',false,true,2);
    assert.deepEqual((await read('plans:v1'))[daily].map(p=>[p.label,p.startMin,p.endMin]),[['時間枠の元',600,630]]);
    assert.equal(await chip(page,'時間枠の次').count(),0);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('task workflow waiting, dormant steps, completion, exact plan slot and safe undo across views',async()=>{
  await verifyTaskWorkflow(browser,390);
});
test('WebKit task workflow waiting, completion and safe undo',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{
  const engine=await webkit.launch();try{await verifyTaskWorkflow(engine,320,'dark');}finally{await engine.close();}
});

async function verifyWorkflowCountBadge(engine,width=390,scheme='light'){
  const {page,context,errors}=await open(width,844,true,scheme,[],engine);
  try{
    await page.clock.setFixedTime(new Date('2027-01-01T08:00:00+09:00'));
    const {daily}=await todayInfo(page);
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem('todoStopwatch:v6'));
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    state.day=daily;
    const flow=(id,count,waiting=false)=>({id,waiting,next:Array.from({length:count},(_,i)=>({id:id+'-'+i,label:'次'+i,waiting:false}))});
    const plans=[
      {id:'next-only',label:'見積確認',startMin:600,endMin:630,plannerKind:'task',flow:flow('next-only-flow',2)},
      {id:'both-counts',label:'稟議作成',startMin:630,endMin:660,plannerKind:'task',flow:flow('both-flow',3),children:[{id:'c1',label:'子1',parentId:null,done:false},{id:'c2',label:'子2',parentId:null,done:false}]},
      {id:'child-only',label:'子だけ',startMin:660,endMin:690,plannerKind:'task',children:[{id:'c3',label:'子3',parentId:null,done:false}]},
      {id:'waiting-next',label:'回答待ち',startMin:720,endMin:750,plannerKind:'task',flow:flow('wait-flow',1,true)}
    ];
    state.items=plans.map(p=>({label:p.label,planId:p.id,completed:false,priority:false,showOnMonthly:true,elapsedMs:0,running:false,startedAt:null}));
    state.items.push({label:'今日中の次',planId:null,completed:false,priority:false,showOnMonthly:false,elapsedMs:0,running:false,startedAt:null,flow:flow('dayflow',2)});
    await context.addInitScript(({state,daily,plans})=>{
      if(localStorage.getItem('flow-count-badge-fixture'))return;
      localStorage.setItem('flow-count-badge-fixture','1');
      const prefix='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(prefix+'v6',JSON.stringify(state));
      localStorage.setItem(prefix+'plans:v1',JSON.stringify({[daily]:plans}));
      localStorage.setItem(prefix+'calendarHourRange:v1',JSON.stringify({startMin:300,endMin:1380}));
      for(const k of ['dailyArrowPlans','weeklyArrowPlans','dailySmartPlanTitles','smartPlanTitles'])localStorage.setItem('todoStopwatch:'+k+':v1','1');
      localStorage.setItem('todoStopwatch:calendarTaskTrays:v1',JSON.stringify({daily:true,weekly:true,threeDay:true}));
      localStorage.setItem('todoStopwatch:weeklyWeekendVisible:v1','1');
    },{state,daily,plans});
    await page.reload();
    for(const [label,count,children] of [['見積確認',2,0],['稟議作成',3,2],['子だけ',0,1],['今日中の次',2,0]]){
      const card=chip(page,label);await card.waitFor();
      const b=card.locator('.task-flow-count-badge');
      assert.equal(await b.count(),count?1:0,label);
      if(count) {
        assert.equal(await b.getAttribute('data-count'),String(count),label);
        assert.equal(await card.locator(':scope > .task-flow-counts > .task-flow-count-badge').count(),1,label);
        const marks=await card.evaluate(e=>{
          const g=e.querySelector('.task-flow-counts'),c=g.querySelector('.cal-child-count-badge'),b=g.querySelector('.task-flow-count-badge');
          return {group:g.getBoundingClientRect().toJSON(),badge:b.getBoundingClientRect().toJSON(),child:c?.getBoundingClientRect().toJSON(),card:e.getBoundingClientRect().toJSON()};
        });
        assert(marks.badge.right>=marks.card.right-12,JSON.stringify({label,marks}));
        if(children)assert(marks.child.right<=marks.badge.left,JSON.stringify({label,marks}));
      }
      assert.equal(await card.locator('.cal-child-count-badge').count(),children?1:0,label);
      assert.equal(await card.locator('.cal-unplanned-chip-label').textContent(),label);
    }
    for(const [tab,prefix] of [['daily','calendar'],['threeday','weekly'],['weekly','weekly']]){
      await switchTab(page,tab);
      await page.locator('#'+prefix+'TodayBtn').tap();
      for(const [label,count,children] of [['見積確認',2,0],['稟議作成',3,2],['子だけ',0,1],['回答待ち',1,0]]){
        const block=page.locator('#'+prefix+'WeekGrid .cal-plan-block[title="'+label+'"]');
        await block.waitFor();
        const b=block.locator('.task-flow-count-badge');
        assert.equal(await b.count(),count?1:0,label);
        const child=block.locator('.cal-child-count-badge');
        assert.equal(await child.count(),children?1:0,label);
        if(!count)continue;
        assert.equal(await b.getAttribute('data-count'),String(count),label);
        const geometry=await block.evaluate(e=>{
          const host=e.querySelector('.plan-arrow-label'),badge=e.querySelector('.task-flow-count-badge'),child=e.querySelector('.cal-child-count-badge');
          const rect=el=>el?.getBoundingClientRect().toJSON();
          return {block:rect(e),label:rect(host),badge:rect(badge),child:rect(child),group:rect(host.querySelector('.task-flow-counts')),shadow:getComputedStyle(host).boxShadow,title:rect(host.querySelector('.cal-plan-block-title')),time:rect(host.querySelector('.cal-plan-time'))};
        });
        const {block:r,label:host,badge,child:cr,title}=geometry;
        assert.equal(geometry.shadow,'none');
        // Existing adjacent-plan packing may intentionally displace a label;
        // the badge must remain within that allocated label and must never
        // paint beyond the real slot when the label starts at the real time.
        assert(badge.width>0&&badge.height>0&&badge.left>=host.left-.5&&badge.right<=host.right+.5&&badge.top>=host.top-.5&&badge.bottom<=host.bottom+.5,JSON.stringify({tab,label,geometry}));
        assert(badge.right>=host.right-3,JSON.stringify({tab,label,geometry}));
        if(Math.abs(host.top-r.top)<.5)assert(badge.bottom<=r.bottom+.5,JSON.stringify({tab,label,geometry}));
        if(cr)assert(cr.right<=badge.left+.5&&Math.abs((cr.top+cr.bottom)/2-(badge.top+badge.bottom)/2)<1,JSON.stringify({tab,label,geometry}));
        assert(title.top>=geometry.group.bottom-.5||title.right<=geometry.group.left+.5,JSON.stringify({tab,label,geometry}));
      }
      if(process.env.SCREENSHOT_DIR){
        const body=page.locator('#'+prefix+'WeekBody');
        await body.evaluate(e=>{e.scrollTop=140;});
        await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'workflow-count-'+tab+'-'+width+'.png')});
      }
    }
    await switchTab(page,'monthly');
    const row=page.locator('.mc-event').filter({hasText:'稟議作成'});
    assert.equal(await row.locator('.task-flow-count-badge').getAttribute('data-count'),'3');
    assert.equal(await row.evaluate(e=>getComputedStyle(e).boxShadow),'none');
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('task workflow count badges stay in 30-minute slots and coexist with child counts',async()=>{await verifyWorkflowCountBadge(browser,390);await verifyWorkflowCountBadge(browser,320,'dark');});
test('WebKit task workflow count badges stay in 30-minute slots and coexist with child counts',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{const engine=await webkit.launch();try{await verifyWorkflowCountBadge(engine,390);await verifyWorkflowCountBadge(engine,320,'dark');}finally{await engine.close();}});

async function verifyUnlimitedTaskHierarchy(engine, width=390, scheme='light'){
  const somedayDeep=Array.from({length:9},(_,i)=>({id:'deep-s'+i,label:'いつか階層'+i,parentId:i?'deep-s'+(i-1):null}));
  const {page,context,errors}=await open(width,844,true,scheme,somedayDeep,engine);
  try{
    const {daily,weekly}=await todayInfo(page);
    await page.waitForFunction(()=>!!window.AppDataStorage.getItem("todoStopwatch:v6"));
    const state=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    state.day=daily;
    const rows=Array.from({length:6},(_,i)=>({id:'deep-p'+i,label:'予定階層'+(i+1),parentId:i?'deep-p'+(i-1):null,done:false}));
    const plan={id:'deep-plan',label:'深い親予定',startMin:600,endMin:630,plannerKind:'task',blockDisplay:'children',children:rows,flow:{id:'deep-flow',waiting:false,next:[{id:'deep-next',label:'次の予定',waiting:false}]}};
    const plain={id:'plain-plan',label:'通常の親タスク',startMin:660,endMin:690,plannerKind:'task',children:[{id:'plain-child',label:'未完了の子',parentId:null,done:false}]};
    const item=(label,extra={})=>({label,elapsedMs:0,running:false,startedAt:null,planId:null,completed:false,priority:false,showOnMonthly:false,...extra});
    state.items=[item(plan.label,{planId:plan.id}),item(plain.label,{planId:plain.id}),item('今日中の親',{children:[{id:'t-child',label:'今日中の子',parentId:null,done:false}]})];
    await context.addInitScript(({daily,weekly,state,plan,plain})=>{
      if(localStorage.getItem('deep-fixture'))return;
      localStorage.setItem('deep-fixture','1');
      const p='todoStopwatch:profile:v1:guest:todoStopwatch:';
      localStorage.setItem(p+'v6',JSON.stringify(state));
      localStorage.setItem(p+'plans:v1',JSON.stringify({[daily]:[plan,plain]}));
      localStorage.setItem(p+'thisWeekTasks:v1',JSON.stringify({[weekly]:[{label:'今週中の親',children:[{id:'w-child',label:'今週中の子',parentId:null,done:false}]}]}));
    },{daily,weekly,state,plan,plain});
    await page.reload();
    const read=key=>page.evaluate(k=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:'+k)||'null'),key);
    const choose=async(locator,action)=>{
      await locator.scrollIntoViewIfNeeded();
      await locator.tap();
      await modal(page).waitFor();
      await page.locator('#somedayChoice'+action+'Btn').tap();
    };
    const blocked=async(count)=>{
      await page.locator('#nameModal').waitFor();
      assert.match(await page.locator('#nameModalTitle').textContent(),new RegExp('未完了の子タスクが'+count+'件'));
      assert.equal(await page.locator('#nameModalCancel').isVisible(),false);
      await page.locator('#nameModalOk').tap();
      await page.locator('#nameModal').waitFor({state:'hidden'});
    };
    const deepFamily=list(page).locator('.tasklist-family-tree-compact').filter({hasText:'いつか階層0'});
    assert.equal(await deepFamily.locator('button.cal-unplanned-chip').count(),9);
    const bounds=await deepFamily.locator('button.cal-unplanned-chip').evaluateAll(els=>els.map(e=>{const r=e.getBoundingClientRect();return [r.left,r.right,r.width,r.height];}));
    assert(bounds.every(([l,r,w,h])=>l>=0&&r<=width&&w>=160&&h>=28),JSON.stringify(bounds));
    assert(bounds.slice(5).every(b=>b[0]===bounds[4][0]));
    if(process.env.SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'deep-tasklist-'+width+'.png')});
    await choose(chip(page,'いつか階層0'),'Complete');await blocked(8);
    await choose(chip(page,'今週中の親'),'Complete');await blocked(1);
    await choose(chip(page,'今日中の親'),'Complete');await blocked(1);
    await choose(chip(page,'いつか階層8'),'AddChild');
    await page.locator('#nameModalInput').fill('いつか階層9');
    await page.locator('#nameModalOk').tap();
    await chip(page,'いつか階層9').waitFor();
    assert.equal((await read('someday:v1')).find(t=>t.label==='いつか階層9').parentId,'deep-s8');
    await chip(page,'通常の親タスク').tap();
    const detail=page.locator('#tasklistPlanDetailContent');
    await detail.locator('.cal-plan-complete').tap();await blocked(1);
    assert.equal((await read('v6')).items.find(t=>t.planId===plain.id).completed,false);
    await page.locator('#tasklistPlanDetailCloseBtn').tap();
    // Use the actual daily schedule editor for the parent with a successor.
    await switchTab(page,'daily'); await page.locator('#calendarTodayBtn').tap();
    await page.locator('#calendarWeekGrid .cal-plan-block').filter({hasText:'深い親予定'}).tap();
    const calendarDetail=page.locator('#calendarDetail');
    await calendarDetail.locator('.cal-plan-complete').tap();await blocked(6);
    assert.equal((await read('plans:v1'))[daily].some(p=>p.label==='次の予定'),false);
    assert.equal(await calendarDetail.locator('.cal-plan-child-col').count(),6);
    await choose(calendarDetail.locator('[data-plan-child-id="deep-p0"]'),'Complete');await blocked(5);
    // Complete from deepest to root in the scrollable plan detail.
    for(let i=5;i>=0;i--){
      await choose(calendarDetail.locator('[data-plan-child-id="deep-p'+i+'"]'),'Complete');
      await page.waitForFunction(({daily,i})=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1'))[daily].find(p=>p.id==='deep-plan').children[i].done,{daily,i});
    }
    await calendarDetail.locator('.cal-plan-complete').tap();
    await page.waitForFunction(daily=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:plans:v1'))[daily].some(p=>p.label==='次の予定'),daily);
    const after=(await read('plans:v1'))[daily];
    assert.deepEqual(after.find(p=>p.label==='次の予定') && [after.find(p=>p.label==='次の予定').startMin,after.find(p=>p.label==='次の予定').endMin],[600,630]);
    assert.equal(after.some(p=>p.id===plan.id),false);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
}
test('unlimited task hierarchy, compact deep trees and guarded parent completion in schedule and lists',async()=>{await verifyUnlimitedTaskHierarchy(browser);});
test('WebKit unlimited task hierarchy and guarded parent completion',{skip:process.env.SINGLETASK_TEST_WEBKIT!=='1'},async()=>{const engine=await webkit.launch();try{await verifyUnlimitedTaskHierarchy(engine,320,'dark');}finally{await engine.close();}});
