import type { WorkServiceSummary } from "@service-arito/brand/contracts";
export const USER = { name: "有村 葵", email: "aoi@kitamado.jp" };
export const CIRCLES = [
  { id: "c1", name: "北窓スタジオ", roleLabel: "オーナー" },
  { id: "c2", name: "夜更かし同好会", roleLabel: "管理者" },
];
export const WORKS = [
  {
    id: "w1",
    circleId: "c1",
    name: "灯台守のレシピ",
    pub: "2f9c41e0",
    detail: "ja · en",
  },
  {
    id: "w2",
    circleId: "c1",
    name: "ネオン市場",
    pub: "8b1d07c3",
    detail: "ja",
  },
  {
    id: "w3",
    circleId: "c2",
    name: "ほしぞら日誌",
    pub: "c47a92f5",
    detail: "ja · en · zh-Hant",
  },
] as const;
export const VERSIONS = {
  account: "2.4.0",
  li1: "1.12.0",
  banner: "1.8.1",
  logset: "1.5.0",
  clip: "2.0.0",
} as const;
const count = (value: number) => ({ value, precision: "exact" as const });
function summary(
  links: number,
  live: number,
  scheduled: number,
  latest: string,
  next: string | null,
  attention: number,
  unresolved: number,
): WorkServiceSummary {
  return {
    li1: { status: "ready", value: { links: count(links) } },
    banner: {
      status: "ready",
      value: { live: count(live), scheduled: count(scheduled) },
    },
    logset: {
      status: "ready",
      value: {
        latest: { version: latest, publishedAt: 1790240400000 },
        next: next ? { version: next, publishedAt: 1791421200000 } : null,
      },
    },
    clip: {
      status: "ready",
      value: { attention: count(attention), unresolved: count(unresolved) },
    },
  };
}
export const SUMMARIES = {
  w1: summary(5, 2, 1, "1.3.2", "1.4.0", 3, 5),
  w2: summary(2, 0, 0, "0.9.2", null, 0, 1),
  w3: summary(3, 1, 0, "2.1.0", null, 4, 9),
};
export const LINKS = [
  {
    code: "Bn7xQ2a",
    memo: "バナー公開JSON（ja）",
    destination:
      "banner.releasekit.example.com/public/v1/works/2f9c41e0…/banners.json?locale=ja",
    source: "banner",
    workId: "w1",
  },
  {
    code: "Lg4mP9e",
    memo: "更新履歴の公開JSON",
    destination: "logset.releasekit.example.com/o/iGwtGbBe.json",
    source: "logset",
    workId: "w1",
  },
  {
    code: "Ab3dEf1",
    memo: "Steam ストアページ",
    destination: "store.steampowered.com/app/2840110",
    source: "manual",
    workId: "w1",
    query: true,
  },
  {
    code: "Kp8sT2v",
    memo: "体験版のダウンロード",
    destination: "kitamado.itch.io/toudaimori-demo",
    source: "manual",
    workId: "w1",
  },
  {
    code: "Hs2wE7k",
    memo: "公式サイトのお知らせ",
    destination: "kitamado.jp/news/2026-09-28",
    source: "manual",
    workId: "w1",
  },
  {
    code: "Xz1cV6n",
    memo: "",
    destination: "kitamado.jp/recruit",
    source: "manual",
    workId: null,
  },
  {
    code: "Qm5rW3h",
    memo: "ネオン市場 告知ポスト",
    destination: "x.com/kitamado_st/status/1834410022",
    source: "manual",
    workId: "w2",
  },
  {
    code: "Rt9yU0p",
    memo: "旧キャンペーン",
    destination: "campaign.example.net/neon-spring",
    source: "manual",
    workId: "w2",
    suspended: true,
  },
  {
    code: "Yo4kN8d",
    memo: "ほしぞら日誌 体験版",
    destination: "yofukashi.booth.pm/items/6120034",
    source: "manual",
    workId: "w3",
  },
  {
    code: "Pq7cZ1m",
    memo: "更新履歴の公開JSON",
    destination: "logset.releasekit.example.com/o/Hk2sPq9w.json",
    source: "logset",
    workId: "w3",
  },
  {
    code: "Jw3fR6t",
    memo: "Discord 招待",
    destination: "discord.gg/yofukashi",
    source: "manual",
    workId: "w3",
    query: true,
  },
];
export const BANNERS = [
  {
    id: "b1",
    workId: "w1",
    destination: "store.steampowered.com/app/2840110",
    status: "公開中",
    locales: ["ja", "en"],
    linked: true,
    priority: 1,
    period: "9月1日 〜 10月31日",
    label: "灯台守のレシピ",
    caption: "STEAMで配信中",
  },
  {
    id: "b2",
    workId: "w1",
    destination: "kitamado.jp/toudaimori/soundtrack",
    status: "公開予約",
    locales: ["ja", "en"],
    linked: false,
    priority: 2,
    period: "10月15日 0:00 〜",
    label: "Original Soundtrack",
    caption: "灯台守のレシピ",
  },
  {
    id: "b3",
    workId: "w1",
    destination: "kitamado.itch.io/toudaimori-demo",
    status: "公開中",
    locales: ["ja"],
    linked: false,
    priority: 3,
    period: "期間指定なし",
    label: "DEMO",
    caption: "灯台守のレシピ",
  },
  {
    id: "b4",
    workId: "w1",
    destination: "kitamado.jp/news/summer-sale",
    status: "終了",
    locales: ["ja", "en"],
    linked: true,
    priority: 5,
    period: "7月1日 〜 8月31日",
    label: "Summer Sale",
    caption: "灯台守のレシピ",
  },
  {
    id: "b5",
    workId: null,
    destination: "kitamado.jp",
    status: "公開中",
    locales: ["ja"],
    linked: false,
    priority: 9,
    period: "期間指定なし",
    label: "北窓スタジオ",
    caption: "",
  },
  {
    id: "b6",
    workId: "w3",
    destination: "yofukashi.booth.pm/items/6120034",
    status: "公開中",
    locales: ["ja", "en", "zh-Hant"],
    linked: true,
    priority: 1,
    period: "9月20日 〜 10月20日",
    label: "ほしぞら日誌",
    caption: "",
  },
];
const ENTRIES_RAW = {
  w1: [
    {
      v: "1.4.0",
      date: "2026年10月8日 10:00",
      sched: 1,
      type: "機能追加",
      channel: "安定版",
      title: "港の市場を追加",
      body: "新しいエリア「港の市場」を追加しました。市場では季節ごとに仕入れられる食材が変わります。",
      platforms: "Windows・macOS",
      locales: "JA EN",
    },
    {
      v: "1.3.2",
      date: "2026年9月24日 18:00",
      type: "不具合修正",
      channel: "安定版",
      title: "",
      body: "灯台の明かりを点けた直後にセーブすると、次の起動時に明かりが消えている問題を修正しました。",
      platforms: "Windows・macOS",
      locales: "JA EN",
    },
    {
      v: "1.3.0",
      date: "2026年9月2日 12:00",
      type: "機能追加",
      channel: "安定版",
      title: "レシピ帳を食材名で検索",
      body: "レシピ帳を食材名で検索できるようにしました。",
      platforms: "Windows・macOS・Steam Deck",
      locales: "JA EN",
    },
  ],
  w2: [
    {
      v: "0.9.2",
      date: "2026年8月30日 20:00",
      type: "不具合修正",
      channel: "ベータ",
      title: "",
      body: "夜の市場でBGMが重なって再生される問題を修正しました。",
      platforms: "Windows",
      locales: "JA",
    },
  ],
  w3: [
    {
      v: "2.1.0",
      date: "2026年9月27日 21:00",
      type: "機能追加",
      channel: "",
      title: "星座図鑑",
      body: "観測した星座を図鑑で見返せるようになりました。",
      platforms: "iOS・Android",
      locales: "JA EN ZH-HANT",
    },
    {
      v: "2.0.3",
      date: "2026年9月10日 21:00",
      type: "不具合修正",
      channel: "",
      title: "",
      body: "通知の時刻が端末の時間帯とずれる問題を修正しました。",
      platforms: "iOS・Android",
      locales: "JA EN",
    },
  ],
} as const;
export const ENTRIES = Object.entries(ENTRIES_RAW).flatMap(
  ([workId, entries]) =>
    entries.map((e) => ({
      workId,
      version: e.v,
      date: e.date,
      type: e.type,
      channel: e.channel,
      title: e.title,
      body: e.body,
      platforms: e.platforms,
      locales: e.locales,
      scheduled: "sched" in e && Boolean(e.sched),
    })),
);
export const LOGSET_OUTPUTS = {
  w1: ["logset.releasekit.example.com/o/iGwtGbBe.json", "Lg4mP9e"],
  w2: ["logset.releasekit.example.com/o/Mn3vXc8q.json", ""],
  w3: ["logset.releasekit.example.com/o/Hk2sPq9w.json", "Pq7cZ1m"],
} as const;

const CLIPS_RAW = {
  w1: [
    {
      kind: "unclassified",
      src: "Google Forms",
      at: "2026/10/1 21:14",
      sub: "解析前 · 話題 0",
      state: "解析前・待機中",
      tone: "neutral",
      excerpt: "タイトル画面から先に進めません。Windows 11 の Steam 版です。",
    },
    {
      kind: "aggregation",
      src: "Discord",
      at: "2026/10/1 18:02",
      sub: "要望 · 話題 1 · 集約先の候補 2件",
      state: "集約先を選択",
      tone: "accent",
      excerpt: "港の市場でも釣りができるようにしてほしいです。",
    },
    {
      kind: "failure",
      src: "API",
      at: "2026/9/30 9:41",
      sub: "不具合 · 話題 1",
      state: "AI停止・停止中",
      tone: "warn",
      excerpt: "セーブしたあとに灯台の明かりが消えている（v1.3.1）。",
    },
  ],
  w2: [],
  w3: [
    {
      kind: "unclassified",
      src: "Email",
      at: "2026/10/2 8:10",
      sub: "解析前 · 話題 0",
      state: "解析前・待機中",
      tone: "neutral",
      excerpt: "星座図鑑の英語訳で、オリオン座の説明が途中で切れています。",
    },
    {
      kind: "aggregation",
      src: "Google Forms",
      at: "2026/10/1 23:40",
      sub: "要望 · 話題 2 · 集約先の候補 1件",
      state: "集約先を選択",
      tone: "accent",
      excerpt: "ウィジェットで今夜見える星を出してほしい。",
    },
    {
      kind: "excluded",
      src: "Discord",
      at: "2026/10/1 12:03",
      sub: "スパムの可能性",
      state: "対象外の確認",
      tone: "neutral",
      excerpt: "格安でフォロワーを増やせます。詳しくはDMで。",
    },
    {
      kind: "failure",
      src: "Sentry",
      at: "2026/9/29 22:15",
      sub: "不具合 · 話題 1",
      state: "取得に失敗",
      tone: "warn",
      excerpt: "Android 15 で起動直後に落ちる（StarMapView）。",
    },
  ],
} as const;
export const CLIPS = Object.entries(CLIPS_RAW).flatMap(([workId, clips]) =>
  clips.map((c) => ({
    workId,
    kind: c.kind,
    source: c.src,
    date: c.at,
    detail: c.sub,
    state: c.state,
    tone: c.tone === "warn" ? ("warning" as const) : c.tone,
    excerpt: c.excerpt,
  })),
);

export const FAQ = [
  {
    svc: "account",
    q: "ログインはどのくらい保たれますか？",
    a: "最後に使ってから30日間有効です。li1・banner・logset・clip を使っても延長されます。使い続けていても、ログインから180日たつともう一度ログインが必要です。",
  },
  {
    svc: "account",
    q: "ほかのサービスでも同じサークル・作品が選ばれているのはなぜですか？",
    a: "作業対象（サークルと作品）はすべてのサービスで共有されます。どのサービスで切り替えても、次に開いたサービスに引き継がれます。",
  },
  {
    svc: "li1",
    q: "リンク先を変えると、固定URLも変わりますか？",
    a: "変わりません。links.releasekit.example.com/コード のまま、転送先だけが変わります。変更から通常1分ほどは、以前の転送先が返ることがあります。",
  },
  {
    svc: "li1",
    q: "「運営者が停止中」と表示されたリンクは？",
    a: "リンク先が利用規約の禁止事項にあたるため、運営者が転送を止めています。編集しても再開しません。support@releasekit.app へお問い合わせください。",
  },
  {
    svc: "banner",
    q: "保存したバナーが公開JSONに出るまでの時間は？",
    a: "保存したときに配信のキャッシュを消すため、通常はすぐに反映されます。ブラウザーには最大60秒キャッシュされます。",
  },
  {
    svc: "banner",
    q: "点線の枠の言語は何ですか？",
    a: "その言語では、作品の基準言語と同じ画像と遷移先を表示します。",
  },
  {
    svc: "logset",
    q: "公開予約した更新履歴はいつ公開されますか？",
    a: "公開日時を過ぎた最初の取得で公開JSONに含まれます。それまでは管理画面に「公開予約」と表示されます。",
  },
  {
    svc: "clip",
    q: "AIが止まっている間、受付はどうなりますか？",
    a: "受付・原文の保存・手動の分類は続けられます。AIによる自動の分類と集約だけが止まります。",
  },
] as const;

export const GUIDES = [
  {
    label: "外部連携（API・MCP）",
    url: "account.releasekit.example.com/docs/integrations/setup.md",
  },
  { label: "バナーの公開JSON", url: "banner.releasekit.example.com/docs/public-json.md" },
  {
    label: "更新履歴の公開JSON",
    url: "logset.releasekit.example.com/docs/public-json.md",
  },
] as const;
