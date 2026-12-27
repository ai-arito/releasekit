// A prepared Banner write and an Account edit use separate databases.
const actions = [
  { name: "validate", label: "使用言語を確認し英語の保存を停止", enabled: s => s.checked === null,
    step: s => ({ ...s, checked: !s.english, fenced: !s.english }) },
  { name: "publish", label: "準備済みの英語版を保存", enabled: s => !s.english && !s.fenced,
    step: s => ({ ...s, english: true }) },
  { name: "commit", label: "Account で日本語のみに変更", enabled: s => s.checked === true && !s.committed,
    step: s => ({ ...s, committed: true, syncEnglish: false }) },
];
export const model = {
  id: "I2-work-languages", domain: "account", title: "作品言語とバナーの整合性",
  codeRefs: ["apps/account/worker/core/work-language-sync.ts:126-163",
    "apps/account/worker/core/work-language-sync.ts:261-310", "apps/account/worker/core/work-language-sync.ts:396-428",
    "packages/banner-core/src/work-languages.ts:184-254", "packages/banner-core/src/banner-mutations.ts:272-319",
    "packages/banner-core/src/banner-mutations.ts:357-368", "packages/logset-core/src/changelogs.ts:679-688"],
  assumptions: ["主言語ja、追加言語en。作品1件、変更1件、準備済みバナー1件。Logset出力なし。",
    "検証と絞り込みは同一バッチ。認可・時限確認は成功。Accountコミット後の保存も対象。"],
  bounds: { maxStates: 32 },
  initialStates: () => [{ fenced: false, checked: null, english: false, committed: false, syncEnglish: true }],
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
    { name: "保存時の言語制限を欠落", targetInvariantId: "I2.locale",
      actions: actions.map(a => a.name === "publish" ? { ...a, enabled: s => !s.english } : a) },
    { name: "検証時の絞り込みを欠落", targetInvariantId: "I2.locale",
      actions: actions.map(a => a.name === "validate" ? { ...a, step: s => ({ ...s, checked: !s.english }) } : a) },
    { name: "検証結果を無視", targetInvariantId: "I2.validation",
      actions: actions.map(a => a.name === "commit" ? { ...a, enabled: s => s.checked !== null && !s.committed } : a) },
    { name: "同期行の変更を欠落", targetInvariantId: "I2.head",
      actions: actions.map(a => a.name === "commit" ? { ...a, step: s => ({ ...s, committed: true }) } : a) },
  ],
  stateLabel: s => "検証 " + s.checked + " 英語版 " + s.english + " 更新 " + s.committed,
};
export default model;
