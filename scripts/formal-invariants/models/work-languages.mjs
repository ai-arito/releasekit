// Synced at 60e9f7c5. A prepared Banner write and an Account edit use separate databases.
const actions = [
  { name: "validate", label: "Banner 利用言語を照会", enabled: s => s.checked === null,
    step: s => ({ ...s, checked: !s.english }) },
  { name: "publish", label: "準備済みの英語版を保存", enabled: s => !s.english && !s.committed,
    step: s => ({ ...s, english: true }) },
  { name: "commit", label: "Account で日本語のみに変更", enabled: s => s.checked === true && !s.committed,
    step: s => ({ ...s, committed: true, syncEnglish: false }) },
];
export const model = {
  id: "I2-work-languages", domain: "account", title: "作品言語とバナーの整合性",
  codeRefs: ["apps/account/worker/core/work-language-sync.ts:126-163",
    "apps/account/worker/core/work-language-sync.ts:261-310", "apps/account/worker/core/work-language-sync.ts:396-410",
    "packages/banner-core/src/work-languages.ts:45-75", "packages/banner-core/src/banners.ts:1051-1094",
    "packages/banner-core/src/banners.ts:1150-1161", "packages/logset-core/src/changelogs.ts:679-688"],
  assumptions: ["主言語ja、追加言語en。作品1件、変更1件、準備済みバナー1件。Logset出力なし。",
    "Bannerの照会後の同期判定を照会結果として記録。認可・時限確認は成功。Accountコミット直後まで。"],
  bounds: { maxStates: 32 },
  initialStates: () => [{ checked: null, english: false, committed: false, syncEnglish: true }],
  actions,
  invariants: [
    { id: "I2.locale", name: "使用中の言語を除外しない", harm: "保存済みの英語バナーと作品の言語が一致しなくなる。",
      check: s => !(s.committed && s.english) },
    { id: "I2.validation", name: "検証時に使用中なら更新しない", harm: "保存前に検出した不整合が残る。",
      check: s => s.checked !== false || !s.committed },
    { id: "I2.head", name: "作品と同期行の言語が一致する", harm: "配信する設定が保存内容と異なる。",
      check: s => s.syncEnglish === !s.committed },
  ],
  mutants: [
    { name: "検証結果を無視", targetInvariantId: "I2.validation",
      actions: actions.map(a => a.name === "commit" ? { ...a, enabled: s => s.checked !== null && !s.committed } : a) },
    { name: "同期行の変更を欠落", targetInvariantId: "I2.head",
      actions: actions.map(a => a.name === "commit" ? { ...a, step: s => ({ ...s, committed: true }) } : a) },
  ],
  stateLabel: s => "検証 " + s.checked + " 英語版 " + s.english + " 更新 " + s.committed,
};
export default model;
