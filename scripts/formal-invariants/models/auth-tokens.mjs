// Count successful row changes, not downstream HTTP responses.
const tokens = ["passkey", "email", "invitation"];
const consume = tokens.map(name => ({
  name, label: name + " 消費", enabled: s => s[name] === 0 && (name !== "invitation" || s.allowed === true),
  step: s => ({ ...s, [name]: s[name] + 1 }),
}));
const domain = { name: "domain", label: "招待のドメイン照合", enabled: s => s.allowed === null,
  step: s => ({ ...s, allowed: s.matches }) };
const actions = [domain, ...consume];
export const model = {
  id: "I4-auth-tokens", domain: "account", title: "単回消費の行更新と招待判定",
  codeRefs: ["apps/account/worker/core/challenges.ts:1-11", "apps/account/worker/routes/auth.ts:1108-1120",
    "apps/account/worker/routes/invitations.ts:104-113", "apps/account/worker/routes/invitations.ts:217-260",
    "apps/account/migrations/0018_remove_circle_work_slugs.sql:110-127"],
  assumptions: ["各1行、有効期限内。成功するSQLまたはバッチを投影し、変更0件・中断は自己遷移として省略。",
    "招待はmax_uses=1、メールあり、許可リストは空でなく判定中は固定。後続の副作用は対象外。"],
  bounds: { maxStates: 64 },
  initialStates: () => [false, true].map(matches => ({ matches, allowed: null, passkey: 0, email: 0, invitation: 0 })),
  actions,
  invariants: [
    ...tokens.map(name => ({ id: "I4." + name, name: name + " の消費は最大1回",
      harm: "同じ申請が複数回処理される。", check: s => s[name] <= 1 })),
    { id: "I4.domain", name: "許可ドメインとの一致が必要", harm: "参加条件が適用されない。", check: s => !s.allowed || s.matches },
  ],
  mutants: [
    ...tokens.map(name => ({ name: name + " 消費済み条件なし", targetInvariantId: "I4." + name,
      actions: actions.map(a => a.name !== name ? a : { ...a,
        enabled: s => s[name] < 2 && (name !== "invitation" || s.allowed === true) }) })),
    { name: "ドメイン判定なし", targetInvariantId: "I4.domain",
      actions: [{ ...domain, step: s => ({ ...s, allowed: true }) }, ...consume] },
  ],
};
export default model;
