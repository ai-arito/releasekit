// Equality is an input. No cryptographic primitives are modeled.
const verify = { name: "verify", label: "照合結果を判定", enabled: s => s.valid === null,
  step: s => ({ ...s, valid: s.equal }) };
const consume = { name: "consume", label: "認可コードの使用済み更新", enabled: s => s.valid === true && !s.used,
  step: s => ({ ...s, used: s.used + 1 }) };
const rotate = { name: "rotate", label: "シークレット更新バッチ", enabled: s => !s.rotated,
  step: s => ({ ...s, rotated: true, tokenLive: false, familyLive: false }) };
export const model = {
  id: "I5-oauth-integrations", domain: "account", title: "連携コード消費と既存資格の失効",
  codeRefs: ["apps/account/worker/routes/integration-access.ts:135-159",
    "apps/account/worker/core/integration-refresh.ts:51-85", "apps/account/worker/core/circle-integrations.ts:434-456"],
  assumptions: ["有効な認可コード1件。PKCEは比較結果のみ。使用済み行の変更件数を対象とする。",
    "別の有効な連携で更新前から存在するトークンと更新ファミリー各1件。発行処理との競合は対象外。"],
  bounds: { maxStates: 32 },
  initialStates: () => [true, false].map(equal => ({ equal, valid: null, used: 0, rotated: false, tokenLive: true, familyLive: true })),
  actions: [verify, consume, rotate],
  invariants: [
    { id: "I5.code", name: "コード消費は最大1回", harm: "認可が重複処理される。", check: s => s.used <= 1 },
    { id: "I5.pkce", name: "照合不一致を拒否", harm: "コード照合の条件が適用されない。", check: s => !s.valid || s.equal },
    { id: "I5.rotation", name: "更新時に既存の両資格を失効", harm: "旧資格が残る。",
      check: s => !s.rotated || (!s.tokenLive && !s.familyLive) },
  ],
  mutants: [
    { name: "未使用条件なし", targetInvariantId: "I5.code",
      actions: [verify, { ...consume, enabled: s => s.valid === true && s.used < 2 }, rotate] },
    { name: "照合判定なし", targetInvariantId: "I5.pkce",
      actions: [{ ...verify, step: s => ({ ...s, valid: true }) }, consume, rotate] },
    { name: "ファミリー失効なし", targetInvariantId: "I5.rotation",
      actions: [verify, consume, { ...rotate, step: s => ({ ...s, rotated: true, tokenLive: false }) }] },
  ],
};
export default model;
