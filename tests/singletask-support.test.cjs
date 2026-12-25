const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const app=path.join(__dirname,'..','todo-stopwatch');
const html=fs.readFileSync(path.join(app,'support.html'),'utf8');
const script=fs.readFileSync(path.join(app,'support.js'),'utf8');
const index=fs.readFileSync(path.join(app,'index.html'),'utf8');
const privacy=fs.readFileSync(path.join(app,'privacy.html'),'utf8');
function harness(writeText) {
  const elements=Object.fromEntries(['supportType','supportTemplate','supportCopy','copyStatus'].map(id=>[id,{
    value:id==='supportType'?'sync':'',textContent:'',listeners:{},addEventListener(name,f){this.listeners[name]=f;},
    focus(){this.focused=true;},select(){this.selected=true;}
  }]));
  const navigator=writeText?{clipboard:{writeText}}:{};
  vm.runInNewContext(script,{document:{getElementById(id){return elements[id];}},navigator});
  return elements;
}
test('support offers separate public/private links without auto-submitting; all three paths link to it',()=>{
  assert.match(html,/noindex,nofollow/);
  assert.match(html,/id="publicContact"[^>]*href="https:\/\/note\.com\/tachitecho\/n\/n955de4e77ca3" target="_blank" rel="noopener noreferrer"/);
  assert.match(html,/id="privateContact"[^>]*href="https:\/\/note\.com\/tachitecho\/message" target="_blank" rel="noopener noreferrer"/);
  assert.match(html,/個別の情報を含む相談は公開コメントに書かず/);
  assert.doesNotMatch(html,/お問い合わせ窓口は準備中です/);
  assert.match(html,/ここで作成した文面は送信されず、アカウントやデータも削除されません/);
  assert.doesNotMatch(html,/<form\b|mailto:|<iframe\b|<script[^>]*src="https?:/i);
  assert.match(index,/<section id="accountGate"[\s\S]*?href="\.\/support\.html"[\s\S]*?<\/section>/);
  assert.match(index,/class="settings-support-link" href="\.\/support\.html"/);
  assert.match(privacy,/href="\.\/support\.html"/);
});
test('template choices and copy use only local predefined text, not an account or stored data',async()=>{
  const copied=[];
  const e=harness(async text=>copied.push(text));
  assert.match(e.supportTemplate.value,/ログイン・同期/);
  assert.deepEqual(copied,[]);
  e.supportType.value='delete';
  e.supportType.listeners.change();
  assert.match(e.supportTemplate.value,/希望する削除範囲/);
  assert.match(e.supportTemplate.value,/本人確認/);
  assert.deepEqual(copied,[]);
  await e.supportCopy.listeners.click();
  assert.deepEqual(copied,[e.supportTemplate.value]);
  assert.match(e.copyStatus.textContent,/送信は行われていません/);
  e.supportType.value='bug';
  e.supportType.listeners.change();
  assert.match(e.supportTemplate.value,/実際の動作/);
  assert.equal(e.copyStatus.textContent,'');
});
test('clipboard failure selects the template instead of pretending it was copied',async()=>{
  const e=harness(async()=>{throw Error('fixture denied');});
  await e.supportCopy.listeners.click();
  assert.equal(e.supportTemplate.focused,true);
  assert.equal(e.supportTemplate.selected,true);
  assert.match(e.copyStatus.textContent,/自動コピーできませんでした/);
  const absent=harness();
  await absent.supportCopy.listeners.click();
  assert.equal(absent.supportTemplate.selected,true);
});
