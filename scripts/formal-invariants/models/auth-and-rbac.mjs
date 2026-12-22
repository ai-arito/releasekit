// Local postconditions only. Each read uses the current committed snapshot.
const actions = [
  { name: "revoke", label: "全失効の最終バッチ", enabled: s => !s.revoked,
    step: s => ({ ...s, revoked: true, grantRevoked: true }) },
  { name: "resolve", label: "セッション照会", enabled: s => s.revoked && !s.read,
    step: s => ({ ...s, read: true, accepted: !s.revoked }) },
  { name: "remove", label: "管理者の削除とトリガー", enabled: s => s.admins > 1,
    step: s => ({ ...s, admins: s.admins - 1 }) },
  { name: "screen", label: "開発者専用画面の表示判定", enabled: s => s.visible === null,
    step: s => ({ ...s, visible: s.developerMode }) },
];
const mutant = (name, targetInvariantId, action, change) => ({
  name, targetInvariantId, actions: actions.map(a => a.name === action ? { ...a, ...change } : a),
});
export const model = {
  id: "I3-auth-and-rbac", domain: "account", title: "セッション・管理者・設定画面の局所条件",
  codeRefs: ["apps/account/worker/core/deletion.ts:220-228", "apps/account/worker/core/auth.ts:92-103",
    "apps/account/migrations/0018_remove_circle_work_slugs.sql:129-143",
    "apps/account/shared/settings-navigation.ts:122-132", "apps/account/worker/core/intent-navigation.ts:56-72"],
  assumptions: ["有効期間内の既存セッションと連携許可が各1件。失効完了後の読取のみ。処理中の要求は除外。",
    "稼働中の同一サークル、管理者2名。ownerとadminの合計でありowner単独の保証ではない。削除SQLのみ。",
    "非表示指定のない開発者専用アカウント画面。ナビゲーションの表示判定に限定。"],
  bounds: { maxStates: 64 },
  initialStates: () => [true, false].map(developerMode => ({ developerMode, visible: null, admins: 2,
    revoked: false, grantRevoked: false, read: false, accepted: false })),
  actions,
  invariants: [
    { id: "I3.session", name: "失効後の照会は不成立", harm: "失効操作が反映されない。", check: s => !s.accepted },
    { id: "I3.grant", name: "全失効時に連携許可も失効", harm: "連携許可が残る。", check: s => !s.revoked || s.grantRevoked },
    { id: "I3.admin", name: "管理者が残る", harm: "管理を継続できない。", check: s => s.admins >= 1 },
    { id: "I3.screen", name: "通常モードでは非表示", harm: "対象外の画面が表示される。", check: s => s.developerMode || !s.visible },
  ],
  mutants: [
    mutant("失効判定なし", "I3.session", "resolve", { step: s => ({ ...s, read: true, accepted: true }) }),
    mutant("連携の更新なし", "I3.grant", "revoke", { step: s => ({ ...s, revoked: true }) }),
    mutant("人数条件なし", "I3.admin", "remove", { enabled: s => s.admins > 0 }),
    mutant("モード条件なし", "I3.screen", "screen", { step: s => ({ ...s, visible: true }) }),
  ],
};
export default model;
