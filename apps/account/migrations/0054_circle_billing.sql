-- サークルのプランをStripeの月額サブスクリプションで契約できるようにする（worker/core/billing.ts）。
-- circle_billing はサークルとStripeの顧客・サブスクリプションの対応と、最後にStripeから読んだ契約の状態。
-- サブスクリプションのないサークル（free のまま、または運営が設定したプラン）は行がないか、stripe_subscription_id が NULL。
-- stripe_events は処理済みのWebhookイベントで、同じイベントの再送を二重に処理しないために使う。

CREATE TABLE circle_billing (
  circle_id TEXT PRIMARY KEY REFERENCES circles(id) ON DELETE CASCADE,
  stripe_customer_id TEXT NOT NULL UNIQUE,
  stripe_subscription_id TEXT UNIQUE,
  -- Stripeのサブスクリプションの status（active・trialing・past_due・canceled など）。サブスクリプションがなければ NULL。
  subscription_status TEXT,
  price_id TEXT,
  -- 契約中の価格に対応するプラン。サークルに今効いているプランは circle_entitlements.plan_key。
  plan_key TEXT CHECK (plan_key IS NULL OR plan_key IN ('indie', 'studio')),
  current_period_end INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0, 1)),
  updated_at INTEGER NOT NULL,
  CHECK ((stripe_subscription_id IS NULL) = (subscription_status IS NULL))
);

CREATE TABLE stripe_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

CREATE INDEX stripe_events_received_idx ON stripe_events(received_at);
