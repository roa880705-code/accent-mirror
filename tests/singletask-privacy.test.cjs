const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const app=path.join(__dirname,'..','todo-stopwatch');
const privacy=fs.readFileSync(path.join(app,'privacy.html'),'utf8');
const index=fs.readFileSync(path.join(app,'index.html'),'utf8');
const sync=fs.readFileSync(path.join(app,'sync.js'),'utf8');

test('privacy notice is a dated standalone privacy notice without executable tracking or login dependency',()=>{
  assert.match(privacy,/<html lang="ja">/);
  assert.doesNotMatch(privacy,/noindex,nofollow|プライバシーポリシー（案）|適用日未確定/);
  assert.match(privacy,/制定日：2026年12月25日（一般公開版への掲載時から適用）/);
  assert.doesNotMatch(index,/プライバシーポリシー（案）/);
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
  assert.match(privacy,/旧版で端末内だけに保存されたデータは[^<]*自動移行しません/);
  assert.match(index,/id="legacyDataNotice"[^>]*>[^<]*以前のデータが見つからない場合は、ブラウザのデータを消さずに<a href="\.\/support\.html">お問い合わせ<\/a>/);
  assert.match(privacy,/アカウントやクラウドデータの一括削除は、現在のアプリ画面から直接実行できません/);
  assert.match(privacy,/アプリ独自の利用統計[^<]*新規収集は停止しています/);
  assert.match(privacy,/一般利用者による読み取り・書き込みを停止しました/);
  assert.match(privacy,/既存の記録は削除しておらず/);
  assert.match(privacy,/オーストラリア（シドニー）/);
  assert.match(privacy,/非公開のお問い合わせからご請求いただければ遅滞なく回答します/);
  assert.match(privacy,/Googleカレンダー、Gmailなどのデータへのアクセスは要求しません/);
  assert.match(privacy,/アプリから予定やタスクをnoteへ自動送信することはありません/);
  assert.match(sync,/const USAGE_STATS_ENABLED = false;/);
});
