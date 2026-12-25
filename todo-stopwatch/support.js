// Static request templates only. No SDK, storage, account lookup or network
// request. Clipboard writes happen only in response to a user's click.
(() => {
  "use strict";
  const type = document.getElementById("supportType");
  const template = document.getElementById("supportTemplate");
  const button = document.getElementById("supportCopy");
  const status = document.getElementById("copyStatus");
  const examples = Object.freeze({
    sync: ["ログイン・同期", "使用端末・ブラウザ：\n発生した日時：\n起きていること：\n試した操作："],
    bug: ["操作方法・不具合", "使用端末・ブラウザ：\n発生した日時：\n画面・操作：\n期待した動作：\n実際の動作："],
    data: ["情報の確認・訂正・利用停止", "希望する対応：\n対象となる情報の種類：\n確認してほしいこと："],
    delete: ["アカウント・クラウドデータの削除", "希望する削除範囲：\nアカウント自体の削除も希望するか：\n必要な記録を保存済みか：\n\n運営者からの本人確認と削除範囲の確認を希望します。"],
    other: ["その他", "お問い合わせ内容："]
  });
  function update() {
    const example = examples[type.value] || examples.other;
    template.value = "【シングルへのお問い合わせ】\n相談内容：" + example[0] +
      "\n\n" + example[1] + "\n\n※パスワードや認証コードは記載しないでください。";
    status.textContent = "";
  }
  type.addEventListener("change", update);
  button.addEventListener("click", async () => {
    const value = template.value;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      status.textContent = "コピーしました。送信は行われていません。";
    } catch {
      template.focus();
      template.select();
      status.textContent = "自動コピーできませんでした。文面を選択して手動でコピーしてください。";
    }
  });
  update();
})();
