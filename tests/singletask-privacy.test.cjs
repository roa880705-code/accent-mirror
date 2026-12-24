const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const app=path.join(__dirname,'..','todo-stopwatch');
const privacy=fs.readFileSync(path.join(app,'privacy.html'),'utf8');
const index=fs.readFileSync(path.join(app,'index.html'),'utf8');
const sync=fs.readFileSync(path.join(app,'sync.js'),'utf8');

test('privacy notice is a clearly labeled standalone draft without executable tracking or login dependency',()=>{
  assert.match(privacy,/<html lang="ja">/);
  assert.match(privacy,/noindex,nofollow/);
  assert.match(privacy,/現在の公開版の運用を示すものではありません/);
  assert.doesNotMatch(privacy,/<script\b|<iframe\b|<form\b|<img\b|<link\b|<style[^>]*>[^<]*url\(/i);
  assert.match(privacy,/href="\.\/"/);
  assert.match(privacy,/運営者の表示名：はち手帳/);
  assert.match(privacy,/https:\/\/note\.com\/tachitecho\/n\/n955de4e77ca3/);
  assert.match(privacy,/https:\/\/note\.com\/tachitecho\/message/);
  assert.match(privacy,/公開コメントには個人情報を記載しないでください/);
});

test('notice is accessible on first use and agrees with disabled collection and separate profiles',()=>{
  assert.match(index,/<section id="accountGate"[\s\S]*?href="\.\/privacy\.html"[\s\S]*?<\/section>/);
  assert.match(index,/class="settings-privacy-link" href="\.\/privacy\.html"/);
  assert.match(privacy,/未ログイン時のデータはアカウントへ自動移行しません/);
  assert.match(privacy,/ログアウトだけでは保存済みデータは削除されません/);
  assert.match(privacy,/アカウントやクラウドデータの一括削除は、現在のアプリ画面から直接実行できません/);
  assert.match(privacy,/新しい利用統計の収集は、開発版では停止/);
  assert.match(privacy,/一般利用者による読み取り・書き込みを停止しました/);
  assert.match(privacy,/既存の記録は削除しておらず/);
  assert.match(sync,/const USAGE_STATS_ENABLED = false;/);
});
