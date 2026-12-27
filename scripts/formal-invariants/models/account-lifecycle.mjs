// Epoch numbers identify distinct deletion_requested_at values.
const action = (name, label, enabled, step) => ({ name, label, enabled, step });
const active = s => s.subject === "circle" && !s.pending && !s.purged;
const young = s => s.age < 30;
const actions = [
  action("request", "削除申請", s => active(s) && s.epoch < 2, s => ({
    ...s, epoch: s.epoch + 1, pending: true, age: 0,
  })),
  action("claim", "配送対象を取得", s => s.purged && !!s.event && s.delivery === "ready", s => ({ ...s, delivery: "claimed" })),
  action("deliver", "Banner の削除バッチ", s => s.delivery === "claimed", s => ({
    ...s, delivery: "applied", banner: false, early: young(s),
  })),
  action("ack", "配送済みを記録", s => s.delivery === "applied", s => ({ ...s, delivery: "done" })),
  action("restore", "復元", s => s.subject === "circle" && s.pending && young(s), s => ({ ...s, pending: false })),
  action("create", "復元後にバナーを作成", s => active(s) && !s.banner, s => ({ ...s, banner: true })),
  action("clock", "次の時刻区分", s => s.pending && young(s), s => ({ ...s, age: s.age ? 30 : 29 })),
  action("purge", "期限を確認して物理削除", s => s.pending && !young(s), s => ({
    ...s, pending: false, purged: true, event: s.subject === "circle" ? s.epoch : 0, delivery: "ready",
  })),
];
export const model = {
  id: "I1-circle-deletion-grace", domain: "account", title: "復元猶予と削除通知",
  codeRefs: [
    "apps/account/worker/core/circle-management.ts:37-49",
    "apps/account/worker/core/service-deletion-notifications.ts:39-55",
    "apps/account/worker/core/service-deletion-notifications.ts:91-100",
    "apps/account/worker/core/service-deletion-notifications.ts:129-164",
    "apps/account/migrations/0071_service_deletion_notifications_clip.sql:3-20",
    "apps/account/worker/routes/account.ts:911-932",
    "apps/account/worker/routes/circles.ts:132-145",
    "apps/account/worker/core/deletion.ts:6-19",
    "apps/account/worker/core/deletion.ts:25-75",
    "apps/account/worker/core/deletion.ts:171-214",
    "packages/banner-core/src/account-deletions.ts:51-94",
    "packages/banner-core/src/banner-mutations.ts:368-379",
  ],
  assumptions: [
    "1サークル、最大2回の申請。復元・作成の権限と上限確認は成功。時刻は申請直後、29日、30日。",
    "ユーザーは申請済み1件から開始。共通の期限条件を投影し、時刻の進行は外部入力とする。ユーザー固有の削除副作用は扱わない。",
    "Banner 1件の有無のみ。配送は成功、リトライ・通知履歴の清掃・他サービスは除外。",
  ],
  bounds: { maxStates: 2000 },
  initialStates: () => [
    { subject: "circle", epoch: 0, pending: false, age: 0, purged: false, banner: true, event: 0, delivery: "ready", early: false },
    { subject: "circle", epoch: 1, pending: false, age: 0, purged: false, banner: false, event: 1, delivery: "done", early: false },
    { subject: "user", epoch: 1, pending: true, age: 0, purged: false, banner: false, event: 0, delivery: "ready", early: false },
  ],
  actions,
  invariants: [
    { id: "I1.retention", name: "Accountの物理削除は30日以降", harm: "期限内に復元できなくなる。", check: s => !s.purged || s.age >= 30 },
    { id: "I1.grace", name: "猶予中はバナーを削除しない", harm: "復元してもバナーが戻らない。", check: s => !s.early },
    { id: "I1.generation", name: "再申請でも今回の通知が登録される", harm: "今回の申請に対応する通知が残らない。",
      check: s => s.subject !== "circle" || !s.purged || s.event === s.epoch },
    { id: "I1.orphan", name: "再作成したバナーに旧配送済み記録を使わない", harm: "以前の配送済み通知により再作成したバナーが残る。",
      check: s => !(s.purged && s.banner && s.delivery === "done") },
  ],
  mutants: [{ name: "期限条件を除去", targetInvariantId: "I1.retention",
    actions: actions.map(a => a.name === "purge" ? { ...a, enabled: s => s.pending } : a) },
    { name: "申請時に登録して即時配送", targetInvariantId: "I1.grace",
      actions: actions.map(a => a.name === "request" ? { ...a, step: s => ({ ...a.step(s), event: s.epoch + 1 }) }
        : a.name === "claim" ? { ...a, enabled: s => !!s.event && s.delivery === "ready" } : a) },
    { name: "旧世代の通知を保持", targetInvariantId: "I1.generation",
      actions: actions.map(a => a.name === "purge" ? { ...a, step: s => ({ ...a.step(s), event: s.event || s.epoch }) } : a) },
    { name: "配送済み状態を保持", targetInvariantId: "I1.orphan",
      actions: actions.map(a => a.name === "purge" ? { ...a, step: s => ({ ...a.step(s), delivery: s.delivery }) } : a) },
  ],
  stateLabel: s => s.subject + " 申請" + s.epoch + " 通知" + s.event + " " + s.delivery + " " + s.age + "日 " + (s.banner ? "有" : "無"),
};
export default model;
