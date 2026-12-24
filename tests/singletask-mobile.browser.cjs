// Run with Node.js, Playwright and Chromium: node --test tests/singletask-mobile.browser.cjs
// Uses a loopback-only server and synthetic tasks. All external traffic is blocked.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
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
    const files = {'/':'index.html','/style.css':'style.css','/script.js':'script.js','/sync.js':'sync.js'};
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

async function open(width, height=844, touch=true, colorScheme='light', tasks=family) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch:touch, isMobile:touch, colorScheme, timezoneId:'Asia/Tokyo' });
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
      assert(rects.every(r=>r.x>=0 && r.right<=width && r.h>=44 && r.w>=170 && r.scroll<=r.client+1),JSON.stringify(rects));
      assert(rects[0].x<rects[1].x && rects[1].x<rects[2].x && rects[2].x<rects[3].x && rects[1].x===rects[4].x);
      const tabs=await page.locator('.tab-btn').evaluateAll(els=>els.map(e=>({h:e.getBoundingClientRect().height,w:e.getBoundingClientRect().width})));
      assert(tabs.every(t=>t.h>=44 && t.w>=36));
      assert.equal(await list(page).getByRole('button',{name:'いつかを追加'}).locator('.tasklist-add-label').isVisible(),true);
      assert.deepEqual(errors,[]);
      if(process.env.SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.SCREENSHOT_DIR,'mobile-'+width+'.png')});
    } finally { await context.close(); }
  });
}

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
    await chip(page,'新しい独立タスク').waitFor({state:'detached'});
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
      for(const klass of ['settings','tasklist','monthly','weekly','daily','task']){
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
      await page.locator('.tab-'+tab).tap();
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

async function switchTab(page, tab) {
  await page.locator('.tab-'+tab).tap();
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
      const before=await readView(page);
      const header=page.locator('#pagesTrack > .page:not([inert]) .calendar-header');
      const sizes=await header.locator('button').evaluateAll(els=>els.map(e=>{
        const r=e.getBoundingClientRect();return {x:r.left,y:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};
      }));
      assert(sizes.every(r=>r.x>=0&&r.r<=320&&r.h>=34&&r.w>=36),JSON.stringify(sizes));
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
    const before=await page.locator('#calendarPriorityBox').evaluate(e=>e.getBoundingClientRect().height);
    assert(before<=36,before);
    await page.locator('#calendarPriorityAddBtn').tap();
    await page.locator('#nameModalInput').fill('今日の重要タスク');
    await page.locator('#nameModalOk').tap();
    await page.locator('#calendarPriorityList').getByText('今日の重要タスク',{exact:true}).waitFor();
    assert(await page.locator('#calendarPriorityBox').evaluate(e=>e.getBoundingClientRect().height)>before);
    // Empty rows remain real, usable drop destinations, with working add buttons.
    assert(await page.locator('#calendarUnscheduledRow').evaluate(e=>e.getBoundingClientRect().height)>=32);
    await switchTab(page,'weekly');
    assert(await page.locator('#weeklyUnscheduledRow').evaluate(e=>e.getBoundingClientRect().height)>=39);
    assert.deepEqual(errors,[]);
  }finally{await context.close();}
});

test('running timer strip tracks independent regular and interruption timers, survives reload, stops the correct timer',async()=>{
  const {page,context,errors}=await open(390,740,true,'dark',[]);
  try{
    const bar=page.locator('#activeTimerBar');
    await bar.waitFor({state:'hidden'});
    await switchTab(page,'task');
    await page.locator('#list .add-row').tap();
    await page.locator('#list .row-input').fill('資料を作る');
    await page.locator('#list .row-toggle').tap();
    await bar.getByRole('button',{name:'資料を作るの計測を停止'}).waitFor();
    await page.locator('#sideworkCircle').tap();
    assert.equal(await bar.locator('.active-timer-row').count(),2);
    const first=await bar.locator('.active-timer-time').first().textContent();
    await page.waitForFunction(time=>document.querySelector('.active-timer-time').textContent!==time,first);
    for(const tab of ['settings','tasklist','monthly','weekly','daily']){
      await switchTab(page,tab);
      assert.equal(await bar.locator('.active-timer-row').count(),2);
      assert(await bar.evaluate(e=>{const r=e.getBoundingClientRect();return r.top>=0&&r.bottom<innerHeight&&r.left>=0&&r.right<=innerWidth}));
    }
    await page.reload();
    await page.locator('.tab-daily.active').waitFor();
    assert.equal(await bar.locator('.active-timer-row').count(),2);
    await bar.getByRole('button',{name:'資料を作るの計測を停止'}).tap();
    assert.equal(await bar.locator('.active-timer-row').count(),1);
    assert.equal(await page.locator('.tab-daily.active').count(),1);
    const saved=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    assert.equal(saved.items[0].running,false);
    assert.equal(saved.sidework.running,true);
    assert(saved.segments.some(s=>s.label==='資料を作る'));
    await bar.getByRole('button',{name:'割込の計測中のログを開く'}).tap();
    await page.locator('.tab-task.active').waitFor();
    // A live timer can be stopped while viewing a historical date; no draft timer changes.
    const date=await todayInfo(page);
    const past=await page.evaluate(()=>{const d=new Date();d.setDate(d.getDate()-1);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')});
    await page.locator('#dayPicker').fill(past);
    await bar.getByRole('button',{name:'割込の計測を停止'}).tap();
    await bar.waitFor({state:'hidden'});
    assert.equal(await page.locator('#dayPicker').inputValue(),past);
    const end=await page.evaluate(()=>JSON.parse(window.AppDataStorage.getItem('todoStopwatch:v6')));
    assert.equal(end.day,date.daily);
    assert.equal(end.sidework.running,false);
    assert(end.segments.some(s=>s.label==='割込'));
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
