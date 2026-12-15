import {
  LANDING_SERVICES,
  SERVICE_APP_PATHS,
  serviceFromPathname,
  serviceLoginPath,
  serviceRegisterPath,
  type AppToolPath,
  type InternalDocPath,
  type LandingService,
} from "./landing-routes";

export {
  LANDING_SERVICES,
  SERVICE_APP_PATHS,
  serviceFromPathname,
  serviceLoginPath,
  serviceRegisterPath,
  type AppToolPath,
  type InternalDocPath,
  type LandingService,
};

export type StoryStageByService = {
  li1: "qr-swap" | "schedule" | "inventory";
  banner: "sale-window" | "circle-broadcast" | "locale-switch";
  logset: "single-url" | "draft-schedule" | "multilang";
  clip: "pinpoint" | "dedupe" | "ai-triage";
};

export type StoryStage<S extends LandingService = LandingService> = StoryStageByService[S];

export type CreatorPain = {
  readonly moment: string;
  readonly question: string;
  readonly detail: string;
  readonly before: string;
};

export type CreatorResolution = {
  readonly answer: string;
  readonly mechanism: string;
  readonly after: string;
};

export type CreatorEpisode<Stage extends string = string> = {
  readonly id: Stage;
  readonly shortLabel: string;
  readonly pain: CreatorPain;
  readonly resolution: CreatorResolution;
};

export type NonEmptyTuple3<T> = readonly [T, T, T];

export type NocodeStep = {
  readonly title: string;
  readonly detail: string;
  readonly subitems?: readonly string[];
  readonly guideLink?: {
    readonly label: string;
    readonly to: InternalDocPath;
  };
};

export type DeveloperCodeSnippet = {
  readonly id: string;
  readonly label: string;
  readonly code: string;
};

export type DeveloperDocLink = {
  readonly label: string;
  readonly to: InternalDocPath;
};

export type FaqSegment =
  | string
  | { readonly kind: "status"; readonly label: string }
  | { readonly kind: "doc"; readonly label: string; readonly to: InternalDocPath };

export type FaqEntry = {
  readonly question: string;
  readonly answer: string | readonly [FaqSegment, ...FaqSegment[]];
};

export type DeveloperSpec = {
  readonly lead: string;
  readonly specs: readonly string[];
  readonly snippets?: readonly DeveloperCodeSnippet[];
  readonly docs: readonly [DeveloperDocLink, ...DeveloperDocLink[]];
  readonly faq?: readonly FaqEntry[];
};

export type PrivacyGuaranteeIcon = "redact" | "nosave" | "pause" | "purge";

export type PrivacyGuarantee = {
  readonly icon: PrivacyGuaranteeIcon;
  readonly title: string;
  readonly detail: string;
};

export type ServiceDomain<S extends LandingService = LandingService> = {
  readonly id: S;
  readonly appPath: AppToolPath;
  readonly titleSummary: string;
  readonly phaseLabel: string;
  readonly rootJumpLabel: string;
  readonly hero: {
    readonly painPrompt: string;
    readonly headlineTop: string;
    readonly headlineSub: string;
    readonly lead: string;
  };
  readonly episodes: NonEmptyTuple3<CreatorEpisode<StoryStage<S>>>;
  readonly privacyGuarantees?: readonly PrivacyGuarantee[];
  readonly nocodeSteps: NonEmptyTuple3<NocodeStep>;
  readonly developerSpec: DeveloperSpec;
  readonly faq: readonly FaqEntry[];
  readonly ctaTitle: string;
};

export type ServiceDomainRegistry = {
  readonly [S in LandingService]: ServiceDomain<S>;
};

export const CREATOR_SERVICES: ServiceDomainRegistry = {
  li1: {
    id: "li1",
    appPath: SERVICE_APP_PATHS.li1,
    titleSummary: "固定 URL・QR コードの行き先差し替え",
    phaseLabel: "告知・頒布",
    rootJumpLabel: "刷った QR・配った URL の先を変えたい",
    hero: {
      painPrompt: "印刷した QR コードや拡散済みの URL、あとから飛び先を変えられず困っていませんか？",
      headlineTop: "刷った QR も、配った URL も、",
      headlineSub: "あとから行き先を変えられる。",
      lead: "短い固定 URL（links.releasekit.example.com/...）と QR コードを発行し、飛び先の URL だけを管理画面からいつでも差し替え・日時指定で予約切替できます。",
    },
    episodes: [
      {
        id: "qr-swap",
        shortLabel: "刷った QR の差し替え",
        pain: {
          moment: "イベント頒布・チラシ印刷のあと",
          question: "チラシや同人誌に刷った QR コードの飛び先を、頒布後に変えたくても刷り直せない",
          detail: "入稿時はティザーサイトの URL で印刷したけれど、公開後に BOOTH や特設ページへ直接つなぎたくなっても、配り終えた紙や拡散された SNS 投稿は書き換えられません。",
          before: "URL が変わるたびに印刷物の刷り直しや各所の貼り替えが発生",
        },
        resolution: {
          answer: "最初から固定 URL（links.releasekit.example.com/...）と QR を配れば、行き先だけをあとから書き換えられる",
          mechanism: "管理画面から PNG（1,024px）・SVG の QR コードをそのまま保存して印刷に使えます。公開後は管理画面で飛び先 URL を変更して保存するだけで、通常 5 分以内に新しいページへ切り替わります。",
          after: "一度刷ったチラシ・同人誌の QR を、公開後もずっと使い回せる",
        },
      },
      {
        id: "schedule",
        shortLabel: "公開・セールの予約切替",
        pain: {
          moment: "新作公開やセールの開始・終了時刻",
          question: "事前告知・配信開始・セールで URL が違い、開始や終了の時刻に手作業で貼り替えている",
          detail: "0 時の配信開始やセール終了のタイミングに合わせて PC の前で待機し、SNS の固定ポストや紹介ページのリンクを急いで書き換える手間が毎回かかります。",
          before: "開始・終了時刻に合わせて手動でリンクを貼り替え、戻し忘れも起きる",
        },
        resolution: {
          answer: "切替日時と終了後の戻り先まで予約しておけば、指定時刻に自動で行き先が変わる",
          mechanism: "1 本の固定 URL に対して「いつ・どの URL へ切り替えるか」と「終了日時に元の URL へ戻すか」を事前に予約できます。指定時刻から通常 5 分以内に自動で反映されます。",
          after: "発売時刻やセール終了時刻の手作業ゼロで、案内漏れや戻し忘れを防げる",
        },
      },
      {
        id: "inventory",
        shortLabel: "設置先の整理と一時停止",
        pain: {
          moment: "複数サイト・ゲーム内メニューへの設置後",
          question: "どの URL をどこに貼ったか分からなくなり、一時非公開にしたいときすぐ止められない",
          detail: "X、BOOTH、ふりーむ、ゲームのタイトル画面の「URL を開く」など設置場所が増えるほど管理が散らばり、リンク切れや誤誘導に気づきにくくなります。",
          before: "スプレッドシートやメモ帳を探し回り、ゲームのリンクは更新まで止められない",
        },
        resolution: {
          answer: "作品ごとに設置メモつきで一覧整理でき、一時停止も過去設定の確認も管理画面で完結",
          mechanism: "作品単位で固定リンクをまとめ、用途メモや作品名から言葉で検索できます。公開を一時停止したいときも 1 クリックで転送を止められ、変更履歴から以前の行き先もいつでも確認できます。",
          after: "どこに貼ったリンクかすぐ分かり、ゲーム本体を触らず転送を制御できる",
        },
      },
    ],
    nocodeSteps: [
      {
        title: "固定 URL と QR コードを作る",
        detail: "作品を選んで最初の飛び先 URL を入れると、links.releasekit.example.com/... の固定 URL と印刷用 QR コード（PNG / SVG）がすぐ発行されます。",
      },
      {
        title: "チラシ・配布ページ・ゲーム内に貼る",
        detail: "SNS・BOOTH・同人誌の奥付や、RPGツクール・ティラノの「URL を開く」コマンドに固定 URL を貼り付けます。",
        guideLink: { label: "ゲーム・サイトへの設置ガイドを見る", to: "/docs/links/embed-guide" },
      },
      {
        title: "公開やセールの時期に行き先だけ変える",
        detail: "管理画面で飛び先 URL を差し替えるか予約日時を入れるだけです。印刷物やゲーム本体を作り直す必要はありません。",
      },
    ],
    developerSpec: {
      lead: "ゲームや Web アプリから固定 URL 経由で転送・データ取得を行う場合の技術仕様です。",
      specs: [
        "HTTP 302 リダイレクトで転送し、ブラウザからの fetch 読み込みにも対応します（CORS 対応）。",
        "流入計測用のクエリパラメータを引き継ぐ設定を、リンク単位でオンにできます。",
        "プロフィール画面の「開発者向けメニューを表示」をオンにすると、API 連携および Remote MCP からリンク作成・切替を自動化できます。",
      ],
      docs: [
        { label: "埋め込み・HTTP 応答仕様を見る", to: "/docs/links/embed-guide#response" },
        { label: "リンクの MCP 連携仕様を見る", to: "/docs/integrations/li1-mcp" },
      ],
    },
    faq: [
      {
        question: "印刷に使える解像度の QR コードも作れますか？",
        answer: "はい。管理画面の各リンクから PNG（1,024px）または拡大しても劣化しない SVG 形式でそのままダウンロードできます。固定 URL が変わらないため、一度印刷した QR コードをずっと使えます。",
      },
      {
        question: "作った固定 URL に有効期限や件数制限はありますか？",
        answer: "有効期限はありません。リンクを削除しない限り使い続けられます。1 つのサークルで 10,000 件まで無料で作成できます。",
      },
      {
        question: "行き先を変えたら、どのくらいで切り替わりますか？",
        answer: "保存後、通常 5 分以内（多くの場合はすぐ）に切り替わります。日時指定の予約切替も、指定時刻から通常 5 分以内に反映されます。",
      },
      {
        question: "クリック数は記録されますか？",
        answer: "リンクはプレイヤーのアクセス記録を残さない設計のため、クリック数は計測していません。流入を測りたい場合は「クエリ（計測用パラメータ）を引き継ぐ」をオンにして、飛び先サイトの解析機能で計測できます。",
      },
      {
        question: "万が一サービスが終了するとき、配った固定 URL はどうなりますか？",
        answer: "サービスを終了する場合は終了日の 3 か月以上前に告知し、終了日まで転送を継続します。登録したリンク一覧はいつでも CSV 形式で書き出せます。",
      },
    ],
    ctaTitle: "一度配った URL と QR コードの行き先を、公開後もずっと変えられます。",
  },

  banner: {
    id: "banner",
    appPath: SERVICE_APP_PATHS.banner,
    titleSummary: "再ビルドなしのゲーム内告知バナー",
    phaseLabel: "配信・セール",
    rootJumpLabel: "セールのたびに再ビルドしたくない",
    hero: {
      painPrompt: "セールや新作告知のたびに、画像を入れ替えてゲームを再ビルドしていませんか？",
      headlineTop: "セールや新作の告知に、",
      headlineSub: "ゲームの再ビルドはいらない。",
      lead: "タイトル画面やホーム画面に出す告知バナーを、管理画面からいつでも差し替え・期間予約できます。終了日時が来れば自動で消えるため、戻し忘れもありません。",
    },
    episodes: [
      {
        id: "sale-window",
        shortLabel: "セール告知の期間予約",
        pain: {
          moment: "季節セール・イベント出展のたび",
          question: "セールやイベントのたびに告知画像を差し替えて、ゲーム本体をビルドし直している",
          detail: "たった数日間のセールバナーを出すためにプロジェクトを開き、画像を差し替えて ZIP を書き出し、各配布サイトへ再アップロードし、終了後にまた元へ戻す作業が発生します。",
          before: "セール開始と終了の 2 回、ゲーム本体の再ビルドと再配布が必要",
        },
        resolution: {
          answer: "管理画面に画像と表示期間を登録するだけで、ゲーム本体の更新なしで自動表示・自動終了",
          mechanism: "最初の 1 回だけ配信 URL をゲームに組み込めば、あとは管理画面で画像や動画を上げて開始・終了日時を指定するだけです。保存と同時に配信キャッシュが更新され、期間が終われば自動で非表示になります。",
          after: "再ビルド 0 回でセール告知を予約でき、終了後の消し忘れも起きない",
        },
      },
      {
        id: "circle-broadcast",
        shortLabel: "過去作への一括告知",
        pain: {
          moment: "新作や続編を公開したとき",
          question: "新作が出たことを、すでに遊ばれている公開済みの過去作にもまとめて知らせたい",
          detail: "過去作のタイトル画面こそ一番の告知場所なのに、数年前に公開した複数の作品を 1 本ずつ開いて新作バナーを組み込み直すのは現実的ではありません。",
          before: "過去作の更新コストが高く、既存プレイヤーへ新作を届けられない",
        },
        resolution: {
          answer: "「サークル共通バナー」を 1 件登録すれば、公開済みの全作品へまとめて新作告知を出せる",
          mechanism: "作品別のバナーに加えて、同じサークルの作品すべてに配信されるサークル共通バナーを設定できます。クリック時の飛び先には「リンク」で作った固定 URL もそのまま選べます。",
          after: "1 回のバナー登録で、過去作すべてのタイトル画面から新作へ誘導できる",
        },
      },
      {
        id: "locale-switch",
        shortLabel: "言語別のバナー出し分け",
        pain: {
          moment: "日本語版・海外版の同時運用",
          question: "日本語と英語など、プレイヤーの言語に合わせて別々の告知画像を出したい",
          detail: "日本語の文字が入ったバナーをそのまま海外プレイヤーに出すと内容が伝わらず、かといって言語ごとに別ビルドや別配信先を用意すると運用が倍になります。",
          before: "言語ごとにビルドを分けるか、文字なしの画像で妥協するしかない",
        },
        resolution: {
          answer: "1 つのバナー枠に言語別の画像を登録するだけで、最大 20 言語まで自動で出し分けられる",
          mechanism: "作品に登録した言語ごとに画像や動画を差し替えられます。個別画像を設定していない言語のプレイヤーには、基準言語のバナーをそのまま表示するフォールバックも選べます。",
          after: "1 つのゲームビルドのまま、国内外のプレイヤーへ伝わる告知を出せる",
        },
      },
    ],
    nocodeSteps: [
      {
        title: "管理画面でバナー画像と表示期間を登録する",
        detail: "表示したい画像（または動画）、クリック時の飛び先 URL、表示期間と優先度を登録します。",
      },
      {
        title: "配信 URL をゲームに組み込む（最初の 1 回だけ）",
        detail: "管理画面ツールバーの「配信 URL」または「ガイド」内「かんたん導入・共有」から導入案内をコピーします。スクリプト担当へそのまま渡せる共有文も 1 クリックでコピーできます。",
      },
      {
        title: "あとは管理画面から差し替えるだけ",
        detail: "一度組み込めば、今後のセール告知や新作案内の追加・一時停止にゲームの再ビルドや再配布は一切いりません。",
      },
    ],
    developerSpec: {
      lead: "組み込みは最初の 1 回だけです。ゲーム起動時に固定 URL から公開 JSON を取得して描画すれば、並び順と期間判定はすべて配信側で処理されます。",
      snippets: [
        {
          id: "unity",
          label: "Unity（C#）",
          code: `IEnumerator LoadBanners() {
  using var req = UnityWebRequest.Get(
    "https://banner.releasekit.example.com/public/v1/works/{作品ID}/banners.json?locale=ja");
  yield return req.SendWebRequest();
  if (req.result != UnityWebRequest.Result.Success) yield break;
  var list = JsonUtility.FromJson<BannerList>(req.downloadHandler.text);
  foreach (var b in list.banners) Show(b.mediaType, b.mediaUrl, b.destinationUrl);
}

[Serializable] class BannerList { public Banner[] banners; }
[Serializable] class Banner { public string mediaType, mediaUrl, destinationUrl; }`,
        },
        {
          id: "js",
          label: "JavaScript",
          code: `const res = await fetch(
  "https://banner.releasekit.example.com/public/v1/works/{作品ID}/banners.json?locale=ja"
);
const { banners } = await res.json();
for (const banner of banners) {
  show(banner.mediaType, banner.mediaUrl, banner.destinationUrl);
}`,
        },
      ],
      specs: [
        "{作品 ID} 入りの配信 URL は、バナー管理画面ツールバーの「配信 URL」または「ガイド（かんたん導入・共有）」からコピーできます。",
        "HTTP で JSON を取得できれば、RPGツクール・ティラノ・Unity・Godot・Web など環境を選びません。",
        "CDN キャッシュから高速配信し、CORS にも対応しています。オフライン時は前回取得分を残す実装を推奨します。",
      ],
      docs: [
        { label: "バナー公開 JSON の仕様を見る", to: "/docs/integrations/banner-public-json" },
        { label: "外部連携・Remote MCP ガイドを見る", to: "/docs/integrations" },
      ],
    },
    faq: [
      {
        question: "自分でコードを書けなくても運用できますか？",
        answer: "はい。ゲーム画面にバナー枠を表示する最初の 1 回だけ設定すれば、そのあとの画像差し替え・期間予約・一時停止はすべて管理画面だけで完結します。スクリプト担当に依頼する場合も、管理画面の「ガイド（かんたん導入・共有）」から案内文を 1 クリックでコピーして渡せます。",
      },
      {
        question: "何言語までバナーを出し分けられますか？",
        answer: "作品に登録した言語（最大 20 言語）ごとに画像や動画を出し分けられます。未設定の言語では基準言語のバナーを表示することもできます。",
      },
      {
        question: "バナーを差し替えたら、どのくらいでゲーム内に反映されますか？",
        answer: "管理画面で保存すると同時に配信キャッシュを更新するため、通常はすぐに反映されます（ブラウザ環境では最大 60 秒キャッシュされます）。",
      },
      {
        question: "表示期間はどのタイムゾーンで入力しますか？",
        answer: "管理画面を開いているブラウザの時刻（日本国内なら日本時間）でそのまま開始・終了日時を入力できます。",
      },
      {
        question: "公開直後にたくさんのプレイヤーが同時起動しても重くなりませんか？",
        answer: "バナー情報とメディアはキャッシュサーバー（CDN）から配信されるため、アクセスが集中しても安定して表示できます。",
      },
    ],
    ctaTitle: "ゲームの再ビルドなしで、セールも新作もすぐ知らせられます。",
  },

  logset: {
    id: "logset",
    appPath: SERVICE_APP_PATHS.logset,
    titleSummary: "下書きから公開できる更新履歴ページ",
    phaseLabel: "アップデート",
    rootJumpLabel: "更新履歴を何箇所も書き直したくない",
    hero: {
      painPrompt: "アップデートのたびに、BOOTH・ふりーむ・SNS へ同じ修正内容を書き直していませんか？",
      headlineTop: "更新履歴は、1 回書くだけで",
      headlineSub: "そのまま読める公開ページになる。",
      lead: "修正中のメモを下書きに書き溜めて、公開ボタンを押すだけ。プレイヤーが PC やスマホのブラウザでそのまま読める更新履歴ページが自動で作られます。",
    },
    episodes: [
      {
        id: "single-url",
        shortLabel: "1 回書いて各所へ共有",
        pain: {
          moment: "アップデートファイルを配布するたび",
          question: "BOOTH・ふりーむ・PLiCy・SNS・同梱テキストへ、同じ更新履歴を毎回書き直している",
          detail: "サイトごとに文字数や書式が違うためコピペと整形を繰り返し、あとから記載漏れに気づくと全サイトの文章を修正して回る羽目になります。",
          before: "配布サイトの数だけ同じパッチノートを転記し、追記のたびに全箇所を修正",
        },
        resolution: {
          answer: "管理画面で 1 回書けば公開ページが自動生成され、各サイトには URL を 1 本貼るだけで済む",
          mechanism: "PC・スマホ・ダークモードで見やすい更新履歴ページが自動で作られます。各配布ページや RPGツクール・ティラノの「URL を開く」コマンドには公開ページの URL（または固定リンク links.releasekit.example.com）を一度貼っておくだけです。",
          after: "次回のアプデからは管理画面で 1 回公開するだけで、すべての案内先が最新になる",
        },
      },
      {
        id: "draft-schedule",
        shortLabel: "下書き保存と予約公開",
        pain: {
          moment: "次のアップデートに向けた修正作業中",
          question: "直した箇所のメモが散らばり、配布時刻に合わせて手作業で告知文を公開している",
          detail: "数日かけて複数のバグを直していると「何を直したか」のメモがチャットやテキストに散逸し、ファイル公開の瞬間に急いでパッチノートを清書することになります。",
          before: "修正メモが散らばって書き漏れが起き、配布時刻に手動で公開作業が発生",
        },
        resolution: {
          answer: "直したその場で「下書き」に書き溜めておき、配布日時に合わせて自動で予約公開できる",
          mechanism: "「下書き」「今すぐ公開」「日時指定」の 3 段階で管理できます。下書きや予約中の記事は公開時刻になるまでプレイヤー向けのページには一切表示されないため、安心して準備できます。",
          after: "修正のたびに下書きへ追記するだけで、配布時刻ぴったりにパッチノートが公開される",
        },
      },
      {
        id: "multilang",
        shortLabel: "多言語の更新履歴",
        pain: {
          moment: "海外プレイヤーも遊ぶ作品の更新時",
          question: "日本語と英語で更新履歴を出したいが、言語ごとに別ページを作るとリンクが増えて管理できない",
          detail: "1 つのページに複数言語を縦に並べると長くなって読みづらく、別ページに分けるとゲーム内や配布ページのリンクも言語数だけ増やす必要があります。",
          before: "1 ページが縦に長大になるか、言語別 URL の管理が増えて更新漏れが起きる",
        },
        resolution: {
          answer: "1 つの公開 URL のまま最大 20 言語を登録でき、プレイヤーが手元で言語を切り替えて読める",
          mechanism: "同じバージョン記事の中に言語別の本文を並べて保存できます。公開ページ上に言語切替がつくため、案内する URL は 1 本のままで世界中のプレイヤーに届けられます。",
          after: "URL は 1 本のまま、日本語・英語など各言語のプレイヤーが読みやすい形で案内できる",
        },
      },
    ],
    nocodeSteps: [
      {
        title: "バージョン番号と更新内容を下書きする",
        detail: "修正した内容を「下書き」で保存しておき、配布準備が整ったら「今すぐ公開」または「日時指定」を選びます。",
      },
      {
        title: "自動生成された公開ページの URL をコピーする",
        detail: "管理画面の「公開 URL」から、PC・スマホ対応の公開ページ URL をコピーします。短い固定 URL もワンクリックで作れます。",
        guideLink: { label: "公開ページの使い方ガイドを見る", to: "/docs/changelogs/guide" },
      },
      {
        title: "配布ページやゲームのメニューに 1 回貼る",
        detail: "BOOTH・ふりーむ・SNS やゲーム内の「更新履歴を見る（URL を開く）」に一度貼っておけば、以後は記事を追加するだけで届きます。",
      },
    ],
    developerSpec: {
      lead: "ゲーム内の独自ウィンドウへ更新履歴を直接描画したい場合は、公開 JSON エンドポイントから取得できます。",
      snippets: [
        {
          id: "unity",
          label: "Unity（C#）",
          code: `IEnumerator LoadChangelog() {
  using var req = UnityWebRequest.Get("https://logset.releasekit.example.com/o/{公開ID}.json");
  yield return req.SendWebRequest();
  if (req.result != UnityWebRequest.Result.Success) yield break;
  var log = JsonConvert.DeserializeObject<Changelog>(req.downloadHandler.text);
  foreach (var e in log.entries) {
    var text = e.localizations.GetValueOrDefault(lang) ?? e.localizations[log.primaryLocale];
    Show(e.version, e.publishedAt, text.content);
  }
}`,
        },
        {
          id: "js",
          label: "JavaScript",
          code: `const res = await fetch("https://logset.releasekit.example.com/o/{公開ID}.json");
const { primaryLocale, entries } = await res.json();
for (const entry of entries) {
  const text = entry.localizations[lang] ?? entry.localizations[primaryLocale];
  show(entry.version, entry.publishedAt, text.content);
}`,
        },
      ],
      specs: [
        "下書きおよび公開日時前の予約記事は、公開時刻まで JSON レスポンスに含まれません。",
        "channel や platform クエリでの絞り込みと CORS に対応し、CDN キャッシュから配信されます。",
        "ETag 条件付き取得やレスポンス形式の詳細は更新履歴ガイドの開発者向けセクションで確認できます。",
      ],
      docs: [
        { label: "公開 JSON の読み込み仕様を見る", to: "/docs/changelogs/guide#developer" },
        { label: "外部連携・Remote MCP ガイドを見る", to: "/docs/integrations" },
      ],
    },
    faq: [
      {
        question: "プログラミングなしでプレイヤーに更新履歴を見せられますか？",
        answer: "はい。記事を公開するとブラウザでそのまま読める公開ページが作られるため、その URL を配布ページ・SNS・ゲームのメニューに貼るだけで使えます。",
      },
      {
        question: "書きかけの下書きがプレイヤーに見えてしまうことはありませんか？",
        answer: "ありません。「下書き」や公開日時前の「日時指定」で保存した記事は、公開されるまで公開ページにもデータ配信にも一切出ません。",
      },
      {
        question: "公開・編集した内容はどのくらいでページに反映されますか？",
        answer: "保存するとすぐに公開ページへ反映されます。日時指定で予約した更新履歴も、指定日時になると自動で公開されます。",
      },
      {
        question: "X や Steam ニュースへ自動投稿する機能はありますか？",
        answer: "外部サービスへの自動投稿は行いません。公開ページの URL を 1 本貼ってご案内いただく形になります。",
      },
      {
        question: "何言語まで同じ記事に登録できますか？",
        answer: "作品ごとに最大 20 言語まで登録でき、公開ページ上でプレイヤーが言語を切り替えて閲覧できます。",
      },
    ],
    ctaTitle: "更新履歴を 1 回書くだけで、どの配布先にもすぐ届けられます。",
  },

  clip: {
    id: "clip",
    appPath: SERVICE_APP_PATHS.clip,
    titleSummary: "ゲームエラーの自動収集と原因整理",
    phaseLabel: "公開後の不具合対応",
    rootJumpLabel: "「画面が止まった」の原因を特定したい",
    hero: {
      painPrompt: "「途中で画面が止まった」と報告をもらっても、どの場面か分からず再現できずにいませんか？",
      headlineTop: "「止まった」の発生場所を、",
      headlineSub: "AI おまかせ導入で自動収集。",
      lead: "セットアップ画面の「AI に導入をまかせる」から普段の AI を開くだけ。RPGツクール・ティラノから Unity・Godot・Web まで、発生箇所と直前の操作履歴が自動で届きます。",
    },
    episodes: [
      {
        id: "pinpoint",
        shortLabel: "発生場所と操作の特定",
        pain: {
          moment: "プレイヤーから不具合報告が届いたとき",
          question: "「第 3 章で画面が止まった」と報告をもらっても、手元で再現できず原因が追えない",
          detail: "感想フォームや SNS で報告をもらっても、どのマップの何番イベントか、どのシナリオファイルやスクリプトの何行目か、直前にどの選択肢を選んだかまではプレイヤーも覚えていません。",
          before: "プレイヤーへ何度も状況を聞き返し、何時間もかけて手探りで再現を試す",
        },
        resolution: {
          answer: "エラー発生時のマップ名・イベント ID・シナリオ行番号や直前の操作履歴（最大 30 件）が自動で届く",
          mechanism: "RPGツクール MZ / MV のマップ・イベント情報やティラノの .ks ファイル名・行番号、Unity・Godot・Web の発生箇所を直前の進行ステップと一緒に自動記録します。",
          after: "エラー一覧を開くだけで「どのファイルの何行目・どのイベントか」をすぐ特定できる",
        },
      },
      {
        id: "dedupe",
        shortLabel: "重複集約と優先度判断",
        pain: {
          moment: "公開直後に報告が重なったとき",
          question: "不具合の連絡がいくつも届いて、同じ原因なのかどれから直すべきか判断できない",
          detail: "1 人しか踏まない珍しいバグなのか、多くのプレイヤーが進行不能になっている致命的なバグなのかが見分けられず、修正の優先順位をつけられません。",
          before: "バラバラに届く報告を 1 件ずつ読み比べ、影響範囲が分からないまま対応に追われる",
        },
        resolution: {
          answer: "同じ原因のエラーを自動で 1 件に集約し、発生回数・影響端末数・バージョン別に整理できる",
          mechanism: "同じ箇所で起きたエラーは自動でまとまり、何回・何台の端末・どのゲームバージョンで発生したかがひと目で分かります。修正版を出したあとに最新バージョンで再発していないかも追跡できます。",
          after: "影響の大きい進行不能バグから迷わず着手でき、修正版で直ったかもバージョン別に確認できる",
        },
      },
      {
        id: "ai-triage",
        shortLabel: "AI おまかせ導入と原因相談",
        pain: {
          moment: "導入設定とエラー原因の調査",
          question: "エラー収集の導入手順が難しそうで、英語のエラー文が届いてもどう直せばいいか迷う",
          detail: "制作ツールごとの設定やキーの扱いを自分で調べるのはハードルが高く、ローカルパス混入の不安や英語エラー文の解読で手が止まりがちです。",
          before: "導入時の設定調査に悩み、届いたエラー文字列の解読にも時間がかかる",
        },
        resolution: {
          answer: "「AI に導入をまかせる」で 1 クリック導入でき、PC パスを自動伏字化したエラーも AI 相談用にすぐコピーできる",
          mechanism: "管理画面から ChatGPT・Claude・Gemini を入力済みプロンプトで開けば、ツクール・ティラノ用プラグイン配置や各エンジン設定から疎通確認まで案内・自動設定します。PC のユーザー名パスや IP は送信前に [USER]・[IP] へ自動置換されます。",
          after: "コード編集で迷わず安全に導入でき、発生箇所つきの整形コピーで原因調査まで一気に進む",
        },
      },
    ],
    privacyGuarantees: [
      {
        icon: "redact",
        title: "PC ユーザー名パスと IP アドレスは送信前に自動伏字化",
        detail: "ファイルパスや通信情報に含まれる値は [USER]・[IP] に置換してから送信します。",
      },
      {
        icon: "nosave",
        title: "プレイヤー名やセーブデータは一切収集しない",
        detail: "収集するのはエラー内容・発生箇所・直前の進行ログ（最大 30 件）のみです。",
      },
      {
        icon: "pause",
        title: "エラー受付の停止・再開は管理画面からいつでも切替可能",
        detail: "公開終了した作品やテスト期間外は、ゲームを更新せず管理画面側で受付を止められます。",
      },
      {
        icon: "purge",
        title: "解決済み・不要になったエラー履歴はいつでも削除可能",
        detail: "作品単位・エラー単位で保持データを管理画面から削除できます。",
      },
    ],
    nocodeSteps: [
      {
        title: "セットアップ画面で「AI に導入をまかせる」を開く",
        detail: "作品を選んで ChatGPT・Claude・Gemini のボタンを押すか、導入用プロンプトを 1 クリックでコピーします。起動リンクに秘密のキーは含まれません。",
      },
      {
        title: "AI の案内に沿って作品へ導入・疎通確認する",
        detail: "お使いの制作ツールに合わせて、プラグインの配置や初期設定・テスト送信まで AI が順番に進めます。",
        subitems: [
          "RPGツクール MZ / MV・ティラノ: 配布プラグインの配置と有効化を案内・自動設定します。",
          "Unity・Unreal・Godot・Web: 各エンジン向けの公式 SDK 設定と疎通確認まで進めます。",
        ],
      },
      {
        title: "エラー一覧で発生場所と直前の操作履歴を確認する",
        detail: "エラーが起きると原因別に自動でまとまり、発生箇所と直前の操作を確認できます。AI 相談用のコピーで修正案の検討にもすぐ使えます。",
      },
    ],
    developerSpec: {
      lead: "プロフィール画面の「開発者向けメニューを表示」またはセットアップ画面の「開発者向け設定」を開くと、DSN・シンボル管理や AI コーディングツール連携を利用できます。",
      specs: [
        "接続用 DSN キーやシンボルアップロード用トークンの確認・再発行、サンプルエラー送信をセットアップ画面から行えます。",
        "Claude Code や Codex などの AI ツールからエラー一覧・発生場所・直前の操作履歴を直接参照し、ステータス更新まで行える Remote MCP（https://account.releasekit.example.com/mcp）に対応しています。",
      ],
      docs: [
        { label: "外部連携・Remote MCP ガイドを見る", to: "/docs/integrations" },
        { label: "Codex・AI 連携の手順を見る", to: "/docs/integrations/codex-mcp" },
      ],
      faq: [
        {
          question: "Claude Code や Codex から直接エラー一覧を確認してステータスを更新できますか？",
          answer: [
            "はい。プロフィール画面で「開発者向けメニューを表示」をオンにするか、Remote MCP を接続すると、エラー詳細・発生場所・操作履歴の取得や解決ステータスの更新を直接行えます。接続手順は",
            { kind: "doc", label: "開発者向け連携ガイド", to: "/docs/integrations" },
            "にまとめています。",
          ],
        },
      ],
    },
    faq: [
      {
        question: "対応しているゲームエンジンや制作ツールは何ですか？",
        answer: "RPGツクール MZ / MV、ティラノビルダー・ティラノスクリプト、Unity、Unreal Engine、Godot、Web ゲームに対応しています。",
      },
      {
        question: "導入するときに自分で設定コードを書く必要はありますか？",
        answer: "セットアップ画面の「AI に導入をまかせる」から普段お使いの AI（ChatGPT・Claude・Gemini 等）を開くだけで、制作ツールに合わせたプラグイン配置や設定手順の案内から疎通確認まで迷わず進められます。",
      },
      {
        question: "プレイヤーの個人情報やセーブデータは送信されませんか？",
        answer: "プレイヤー名やセーブデータは収集しません。エラー文字列に含まれる PC のユーザー名パスや IP アドレスも、送信前に自動で [USER]・[IP] に伏せられます。",
      },
      {
        question: "エラー件数が増えても無料で使えますか？",
        answer: "はい。料金や機能制限はなく、すべての機能を無料で利用できます。管理画面からいつでも受付停止や履歴削除も行えます。",
      },
    ],
    ctaTitle: "AI おまかせ導入で、再現できない不具合に悩む時間を減らせます。",
  },
};

export type FoundationStory = {
  readonly id: "single-login" | "work-scope" | "solo-to-circle" | "role-permissions";
  readonly pain: string;
  readonly resolutionTitle: string;
  readonly resolutionDetail: string;
};

export const ROOT_FOUNDATION_STORIES: readonly [
  FoundationStory,
  FoundationStory,
  FoundationStory,
  FoundationStory,
] = [
  {
    id: "single-login",
    pain: "ツールごとに別アカウントを作り、毎回ログインし直すのが面倒",
    resolutionTitle: "1 つのアカウントで 4 ツールすべてがつながる",
    resolutionDetail: "「リンク」で作った固定 URL を、「バナー」の飛び先や「更新履歴」の案内リンクとして再ログインなしでそのまま選べます。",
  },
  {
    id: "work-scope",
    pain: "複数作品を並行運用すると、別作品の URL や告知を触り間違えそう",
    resolutionTitle: "作品を選ぶだけで、全ツールの画面が同じ作品に切り替わる",
    resolutionDetail: "いま選んだ作品のリンク・バナー・更新履歴・エラー監視がそろって開くため、過去作と新作の取り違えが起きません。",
  },
  {
    id: "solo-to-circle",
    pain: "1 人で作り始めた作品に、途中から広報担当やテスターが加わった",
    resolutionTitle: "個人制作からそのままサークル共同運用へ広げられる",
    resolutionDetail: "作品データを作り直すことなくメンバーを招待でき、作品数やメンバー数が増えてもすべての機能を無料で使い続けられます。",
  },
  {
    id: "role-permissions",
    pain: "手伝ってくれるメンバーに、作品削除や不要な設定まで渡すのは不安",
    resolutionTitle: "バナー担当・告知担当・テスターなど役割ごとに操作範囲を分けられる",
    resolutionDetail: "サークル単位・サービス単位で権限を絞れるため、必要な作業だけを安心して分担できます。",
  },
];

export const ROOT_FAQ: readonly FaqEntry[] = [
  {
    question: "無料でどこまで使えますか？あとから料金がかかることはありますか？",
    answer: "リンク・バナー・更新履歴・エラー監視のすべての機能を無料で使えます。作品をいくつ登録しても、サークルにメンバーを招待しても無料です。",
  },
  {
    question: "プログラミングができなくても導入できますか？",
    answer: "はい。リンクは固定 URL や QR コードを貼るだけ、更新履歴は自動生成される公開ページの URL を貼るだけで使えます。バナーの初回組み込みは担当者へ渡せる案内文を 1 クリックでコピーでき、エラー監視も「AI に導入をまかせる」から制作ツールに合わせた手順で導入できます。",
  },
  {
    question: "4 つのサービスを全部使わないといけませんか？",
    answer: "いいえ。今困っている課題に合わせて、リンクだけ・エラー監視だけのように 1 つのツールからすぐ使い始められます。あとから同じ作品でほかのツールを追加することもできます。",
  },
  {
    question: "どのゲームエンジンや配布サイトで使えますか？",
    answer: "リンクと更新履歴は URL や QR コードを貼れるすべての配布サイト（BOOTH・ふりーむ・PLiCy・SNS・チラシなど）やゲームエンジンで使えます。バナーとエラー監視は RPGツクール MZ / MV・ティラノ・Unity・Godot・Web など幅広い制作環境に対応しています。",
  },
  {
    question: "障害やメンテナンスの情報はどこで確認できますか？",
    answer: [
      { kind: "status", label: "稼働状況ページ" },
      "でアカウントと 4 つのサービスの状態を確認できます。管理画面のメンテナンス中でも、配信済みのバナーや更新履歴はキャッシュからそのまま表示されます。",
    ],
  },
];

export const SHARED_SERVICE_FAQ: readonly FaqEntry[] = [
  {
    question: "1 人で制作していても使えますか？メンバーや作品が増えると料金はかかりますか？",
    answer: "1 人からそのまま無料で使えます。作品をいくつ登録しても、あとからサークルメンバーを招待して権限を分けても料金はかかりません。",
  },
  {
    question: "障害やメンテナンス時の稼働状況はどこで確認できますか？",
    answer: [
      { kind: "status", label: "稼働状況ページ" },
      "で現在の状態やお知らせを確認できます。",
    ],
  },
];

export function flagshipEpisode<S extends LandingService>(service: S): CreatorEpisode<StoryStage<S>> {
  return CREATOR_SERVICES[service].episodes[0];
}

export function resolveStoryStage<S extends LandingService>(service: S, hash: string): {
  stage: StoryStage<S>;
  fromHash: boolean;
} {
  const episodes = CREATOR_SERVICES[service].episodes;
  if (hash.startsWith("#episode-")) {
    const raw = hash.slice("#episode-".length);
    const byId = episodes.find((ep) => ep.id === raw);
    if (byId) return { stage: byId.id, fromHash: true };
  }
  return { stage: episodes[0].id, fromHash: false };
}
