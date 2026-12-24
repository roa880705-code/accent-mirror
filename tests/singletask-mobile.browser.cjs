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

async function open(width, height=844, touch=true, colorScheme='light') {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch:touch, isMobile:touch, colorScheme, timezoneId:'Asia/Tokyo' });
  await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await context.addInitScript(data => {
    if (!localStorage.getItem('mobile-fixture-initialized')) {
      localStorage.setItem('mobile-fixture-initialized','1');
      localStorage.setItem('todoStopwatch:profile:v1:guest:todoStopwatch:someday:v1',JSON.stringify(data));
      localStorage.setItem('todoStopwatch:lastPage:v1','1');
    }
  },family);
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
