import { SERVICE_APP_PATHS, type AppToolPath, type InternalDocPath, type LandingService } from "./landing-routes";

type StoryStageByService = {
  li1: "qr-swap" | "schedule" | "inventory";
  banner: "sale-window" | "circle-broadcast" | "locale-switch";
  logset: "single-url" | "draft-schedule" | "multilang";
  clip: "pinpoint" | "dedupe" | "ai-triage";
};

export type StoryStage<S extends LandingService = LandingService> = StoryStageByService[S];

export type CreatorPain = {
  readonly moment: string;
  readonly question: string;
};

export type CreatorResolution = {
  readonly answer: string;
  readonly mechanism: string;
};

export type CreatorEpisode<Stage extends string = string> = {
  readonly id: Stage;
  readonly shortLabel: string;
  readonly pain: CreatorPain;
  readonly resolution: CreatorResolution;
};

type NonEmptyTuple3<T> = readonly [T, T, T];

export type NocodeStep = {
  readonly title: string;
  readonly detail: string;
  readonly subitems?: readonly string[];
  readonly guideLink?: {
    readonly label: string;
    readonly to: InternalDocPath;
  };
};

export type FaqSegment =
  | string
  | { readonly kind: "status"; readonly label: string }
  | { readonly kind: "doc"; readonly label: string; readonly to: InternalDocPath };

export type FaqEntry = {
  readonly question: string;
  readonly answer: string | readonly [FaqSegment, ...FaqSegment[]];
};

export type PrivacyGuaranteeIcon = "redact" | "nosave" | "pause" | "purge";

export type PrivacyGuarantee = {
  readonly icon: PrivacyGuaranteeIcon;
  readonly title: string;
  readonly detail: string;
};

type ServiceDomain<S extends LandingService = LandingService> = {
  readonly id: S;
  readonly appPath: AppToolPath;
  readonly titleSummary: string;
  readonly phaseLabel: string;
  readonly hero: {
    readonly headlineTop: string;
    readonly headlineSub: string;
    readonly lead: string;
  };
  readonly episodes: NonEmptyTuple3<CreatorEpisode<StoryStage<S>>>;
  readonly privacyGuarantees?: readonly PrivacyGuarantee[];
  readonly nocodeSteps: NonEmptyTuple3<NocodeStep>;
  readonly faq: readonly FaqEntry[];
  readonly ctaTitle: string;
};

type ServiceDomainRegistry = {
  readonly [S in LandingService]: ServiceDomain<S>;
};

export const CREATOR_SERVICES: ServiceDomainRegistry = {
  li1: {
    id: "li1",
    appPath: SERVICE_APP_PATHS.li1,
    titleSummary: "固定 URL・QR コードの行き先差し替え",
    phaseLabel: "告知・頒布",
    hero: {
      headlineTop: "刷ったチラシの",
      headlineSub: "QR はそのまま。",
      lead: "チラシ用の高画質 QR コードをそのまま保存。体験版から製品版へ案内を切り替える日は、管理画面でリンク先だけを変更します。",
    },
    episodes: [
      {
        id: "qr-swap",
        shortLabel: "刷った QR の差し替え",
        pain: {
          moment: "イベント頒布・チラシ印刷のあと",
          question: "チラシや同人誌に刷った QR コードの飛び先を、頒布後に変えたくても刷り直せない",
        },
        resolution: {
          answer: "最初から固定 URL（links.releasekit.example.com/...）と QR を配れば、行き先だけをあとから書き換えられる",
          mechanism: "管理画面から印刷にそのまま使える高画質 QR コードを保存できます。公開後は管理画面で飛び先 URL を変更して保存するだけで、通常 5 分以内に新しいページへ切り替わります。",
        },
      },
      {
        id: "schedule",
        shortLabel: "公開・セールの予約切替",
        pain: {
          moment: "新作公開やセールの開始・終了時刻",
          question: "事前告知・配信開始・セールで URL が違い、開始や終了の時刻に手作業で貼り替えている",
        },
        resolution: {
          answer: "切替日時と終了後の戻り先まで予約しておけば、指定時刻に自動で行き先が変わる",
          mechanism: "1 本の固定 URL に対して「いつ・どの URL へ切り替えるか」と「終了日時に元の URL へ戻すか」を事前に予約できます。指定時刻から通常 5 分以内に自動で反映されます。",
        },
      },
      {
        id: "inventory",
        shortLabel: "設置先の整理と一時停止",
        pain: {
          moment: "複数サイト・ゲーム内メニューへの設置後",
          question: "どの URL をどこに貼ったか分からなくなり、一時非公開にしたいときすぐ止められない",
        },
        resolution: {
          answer: "作品ごとに設置メモつきで一覧整理でき、一時停止も過去設定の確認も管理画面で完結",
          mechanism: "作品単位で固定リンクをまとめ、用途メモや作品名から言葉で検索できます。公開を一時停止したいときも 1 クリックで転送を止められ、変更履歴から以前の行き先もいつでも確認できます。",
        },
      },
    ],
    nocodeSteps: [
      {
        title: "固定 URL と QR コードを作る",
        detail: "作品を選んで最初の飛び先 URL を入れると、links.releasekit.example.com/... の固定 URL と印刷用 QR コードがすぐ発行されます。",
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
    faq: [
      {
        question: "印刷に使える高画質の QR コードも作れますか？",
        answer: "はい。管理画面の各リンクからチラシや同人誌にそのまま使える高画質 QR コードをダウンロードできます。固定 URL が変わらないため、一度印刷した QR コードをずっと使えます。",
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
        answer: "リンクはプレイヤーのアクセス記録を残さない設計のため、クリック数は計測していません。アクセス元を調べたい場合は、飛び先ページ側のアクセス解析で計測できる引き継ぎ設定をオンにできます。",
      },
      {
        question: "万が一サービスが終了するとき、配った固定 URL はどうなりますか？",
        answer: "サービスを終了する場合は終了日の 3 か月以上前に告知し、終了日まで転送を継続します。登録したリンク一覧はいつでも一覧ファイルとして書き出せます。",
      },
    ],
    ctaTitle: "一度配った URL と QR コードの行き先を、公開後もずっと変えられます。",
  },

  banner: {
    id: "banner",
    appPath: SERVICE_APP_PATHS.banner,
    titleSummary: "ゲーム本体を出し直さないゲーム内告知バナー",
    phaseLabel: "配信・セール",
    hero: {
      headlineTop: "ゲーム内のセールを",
      headlineSub: "日時指定で告知。",
      lead: "最初に告知枠を入れておけば、次からは画像と表示期間を登録するだけ。終了時刻に告知が消えるので、ゲーム本体を出し直す必要はありません。",
    },
    episodes: [
      {
        id: "sale-window",
        shortLabel: "セール告知の期間予約",
        pain: {
          moment: "季節セール・イベント出展のたび",
          question: "セールやイベントのたびに告知画像を差し替えて、ゲーム本体を作り直して配り直している",
        },
        resolution: {
          answer: "管理画面に画像と表示期間を登録するだけで、ゲーム本体の更新なしで自動表示・自動終了",
          mechanism: "最初の 1 回だけバナー枠をゲームに入れておけば、あとは管理画面で画像や動画を上げて開始・終了日時を指定するだけです。保存と同時に配信内容が更新され、期間が終われば自動で非表示になります。",
        },
      },
      {
        id: "circle-broadcast",
        shortLabel: "過去作への一括告知",
        pain: {
          moment: "新作や続編を公開したとき",
          question: "新作が出たことを、すでに遊ばれている公開済みの過去作にもまとめて知らせたい",
        },
        resolution: {
          answer: "「サークル共通バナー」を 1 件登録すれば、公開済みの全作品へまとめて新作告知を出せる",
          mechanism: "作品別のバナーに加えて、同じサークルの作品すべてに配信されるサークル共通バナーを設定できます。クリック時の飛び先には「リンク」で作った固定 URL もそのまま選べます。",
        },
      },
      {
        id: "locale-switch",
        shortLabel: "言語別のバナー出し分け",
        pain: {
          moment: "日本語版・海外版の同時運用",
          question: "日本語と英語など、プレイヤーの言語に合わせて別々の告知画像を出したい",
        },
        resolution: {
          answer: "1 つのバナー枠に言語別の画像を登録するだけで、最大 20 言語まで自動で出し分けられる",
          mechanism: "作品に登録した言語ごとに画像や動画を差し替えられます。個別画像を設定していない言語のプレイヤーには、基準言語のバナーをそのまま表示するフォールバックも選べます。",
        },
      },
    ],
    nocodeSteps: [
      {
        title: "管理画面でバナー画像と表示期間を登録する",
        detail: "表示したい画像（または動画）、クリック時の飛び先 URL、表示期間と優先度を登録します。",
      },
      {
        title: "バナー枠をゲームに入れる（最初の 1 回だけ）",
        detail: "管理画面の「ガイド」内「かんたん導入・共有」から導入案内をコピーします。設定を頼むメンバーへそのまま渡せる共有文も 1 クリックでコピーできます。",
      },
      {
        title: "あとは管理画面から差し替えるだけ",
        detail: "一度入れておけば、今後のセール告知や新作案内の追加・一時停止にゲーム本体の出し直しは一切いりません。",
      },
    ],
    faq: [
      {
        question: "自分でコードを書けなくても運用できますか？",
        answer: "はい。ゲーム画面にバナー枠を表示する最初の 1 回だけ設定すれば、そのあとの画像差し替え・期間予約・一時停止はすべて管理画面だけで完結します。設定を頼むメンバーへ渡す案内文も、管理画面から 1 クリックでコピーできます。",
      },
      {
        question: "何言語までバナーを出し分けられますか？",
        answer: "作品に登録した言語（最大 20 言語）ごとに画像や動画を出し分けられます。未設定の言語では基準言語のバナーを表示することもできます。",
      },
      {
        question: "バナーを差し替えたら、どのくらいでゲーム内に反映されますか？",
        answer: "管理画面で保存するとすぐに配信内容が更新されます（ブラウザ版では最大 1 分ほどで新しい画像に切り替わります）。",
      },
      {
        question: "表示期間はどのタイムゾーンで入力しますか？",
        answer: "管理画面を開いているブラウザの時刻（日本国内なら日本時間）でそのまま開始・終了日時を入力できます。",
      },
      {
        question: "公開直後にたくさんのプレイヤーが同時起動しても重くなりませんか？",
        answer: "バナー画像や動画はアクセス集中に強い配信の仕組みで届くため、公開直後に多くのプレイヤーが起動しても安定して表示できます。",
      },
    ],
    ctaTitle: "ゲーム本体を出し直さずに、セールも新作もすぐ知らせられます。",
  },

  logset: {
    id: "logset",
    appPath: SERVICE_APP_PATHS.logset,
    titleSummary: "下書きから公開できる更新履歴ページ",
    phaseLabel: "アップデート",
    hero: {
      headlineTop: "更新履歴は",
      headlineSub: "1 回書いて共有。",
      lead: "修正メモを下書きに残し、配布日に公開。BOOTH や SNS には同じ更新履歴ページの URL を貼れます。",
    },
    episodes: [
      {
        id: "single-url",
        shortLabel: "1 回書いて各所へ共有",
        pain: {
          moment: "アップデートファイルを配布するたび",
          question: "BOOTH・ふりーむ・PLiCy・SNS・同梱テキストへ、同じ更新履歴を毎回書き直している",
        },
        resolution: {
          answer: "管理画面で 1 回書けば公開ページが自動生成され、各サイトには URL を 1 本貼るだけで済む",
          mechanism: "PC・スマホ・ダークモードで見やすい更新履歴ページが自動で作られます。各配布ページや RPGツクール・ティラノの「URL を開く」コマンドには公開ページの URL（または固定リンク links.releasekit.example.com）を一度貼っておくだけです。",
        },
      },
      {
        id: "draft-schedule",
        shortLabel: "下書き保存と予約公開",
        pain: {
          moment: "次のアップデートに向けた修正作業中",
          question: "直した箇所のメモが散らばり、配布時刻に合わせて手作業で告知文を公開している",
        },
        resolution: {
          answer: "直したその場で「下書き」に書き溜めておき、配布日時に合わせて自動で予約公開できる",
          mechanism: "「下書き」「今すぐ公開」「日時指定」の 3 段階で管理できます。下書きや予約中の記事は公開時刻になるまでプレイヤー向けのページには一切表示されないため、安心して準備できます。",
        },
      },
      {
        id: "multilang",
        shortLabel: "多言語の更新履歴",
        pain: {
          moment: "海外プレイヤーも遊ぶ作品の更新時",
          question: "日本語と英語で更新履歴を出したいが、言語ごとに別ページを作るとリンクが増えて管理できない",
        },
        resolution: {
          answer: "1 つの公開 URL のまま最大 20 言語を登録でき、プレイヤーが手元で言語を切り替えて読める",
          mechanism: "同じバージョン記事の中に言語別の本文を並べて保存できます。公開ページ上に言語切替がつくため、案内する URL は 1 本のままで世界中のプレイヤーに届けられます。",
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
    faq: [
      {
        question: "プログラミングなしでプレイヤーに更新履歴を見せられますか？",
        answer: "はい。記事を公開するとブラウザでそのまま読める公開ページが作られるため、その URL を配布ページ・SNS・ゲームのメニューに貼るだけで使えます。",
      },
      {
        question: "書きかけの下書きがプレイヤーに見えてしまうことはありませんか？",
        answer: "ありません。「下書き」や公開日時前の「日時指定」で保存した記事は、公開時刻になるまでプレイヤー向けのページには一切表示されません。",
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
    hero: {
      headlineTop: "止まる直前の操作を",
      headlineSub: "エラーと一緒に。",
      lead: "RPGツクール、ティラノビルダー・ティラノスクリプト、Unity、Unreal Engine、Godot、ブラウザゲームに対応。止まった場所と直前の操作を記録し、パソコンのユーザー名などの個人情報は送信前に自動で伏せます。",
    },
    episodes: [
      {
        id: "pinpoint",
        shortLabel: "発生場所と操作の特定",
        pain: {
          moment: "プレイヤーから不具合報告が届いたとき",
          question: "「第 3 章で画面が止まった」と報告をもらっても、手元で再現できず原因が追えない",
        },
        resolution: {
          answer: "エラー発生時のマップ名・イベント番号・シーン箇所と直前の操作履歴（最大 30 件）が自動で届く",
          mechanism: "RPGツクール MZ / MV のマップやイベント情報、ティラノビルダー・ティラノスクリプトのシーン箇所などを、直前の進行ステップと一緒に自動記録します。",
        },
      },
      {
        id: "dedupe",
        shortLabel: "重複集約と優先度判断",
        pain: {
          moment: "公開直後に報告が重なったとき",
          question: "不具合の連絡がいくつも届いて、同じ原因なのかどれから直すべきか判断できない",
        },
        resolution: {
          answer: "同じ原因のエラーを自動で 1 件に集約し、発生回数・影響端末数・バージョン別に整理できる",
          mechanism: "同じ箇所で起きたエラーは自動でまとまり、何回・何台の端末・どのゲームバージョンで発生したかがひと目で分かります。修正版を出したあとに最新バージョンで再発していないかも追跡できます。",
        },
      },
      {
        id: "ai-triage",
        shortLabel: "AI おまかせ導入と原因相談",
        pain: {
          moment: "導入設定とエラー原因の調査",
          question: "エラー収集の導入手順が難しそうで、英語のエラー文が届いてもどう直せばいいか迷う",
        },
        resolution: {
          answer: "「AI に導入をまかせる」で 1 クリック導入でき、個人情報を自動で伏せたレポートも AI 相談用にすぐコピーできる",
          mechanism: "管理画面から ChatGPT・Claude・Gemini を入力済みプロンプトで開けば、ツクール・ティラノ用プラグインの入れ方から動作確認まで順番に案内します。パソコンのユーザー名などの個人情報は送信前に自動で伏字になります。",
        },
      },
    ],
    privacyGuarantees: [
      {
        icon: "redact",
        title: "パソコンのユーザー名などの個人情報は送信前に自動伏字化",
        detail: "エラー内容にプレイヤーのパソコン名や通信元の情報が含まれていても、送信前に自動で伏字にしてから届けます。",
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
        detail: "作品を選んで ChatGPT・Claude・Gemini のボタンを押すか、導入用プロンプトを 1 クリックでコピーします。",
      },
      {
        title: "AI の案内に沿って作品へ導入・動作確認する",
        detail: "お使いの制作ツールに合わせて、プラグインの入れ方や初期設定・テスト送信まで AI が順番に進めます。",
        subitems: [
          "RPGツクール MZ / MV・ティラノ: 配布プラグインを入れてオンにするだけで始められます。",
          "Unity・Unreal・Godot・ブラウザゲーム: お使いの制作ツールに合わせた導入手順と動作確認まで案内します。",
        ],
      },
      {
        title: "エラー一覧で発生場所と直前の操作履歴を確認する",
        detail: "エラーが起きると原因別に自動でまとまり、発生箇所と直前の操作を確認できます。AI 相談用のコピーで修正案の検討にもすぐ使えます。",
      },
    ],
    faq: [
      {
        question: "対応しているゲームエンジンや制作ツールは何ですか？",
        answer: "RPGツクール MZ / MV、ティラノビルダー・ティラノスクリプト、Unity、Unreal Engine、Godot、ブラウザゲームに対応しています。",
      },
      {
        question: "導入するときに自分でコードを書く必要はありますか？",
        answer: "いいえ。セットアップ画面の「AI に導入をまかせる」から普段お使いの AI（ChatGPT・Claude・Gemini 等）を開くだけで、制作ツールに合わせたプラグインの入れ方から動作確認まで迷わず進められます。",
      },
      {
        question: "プレイヤーの個人情報やセーブデータは送信されませんか？",
        answer: "プレイヤー名やセーブデータは収集しません。エラー内容に含まれるパソコンのユーザー名などの個人情報も、送信前に自動で伏字になります。",
      },
      {
        question: "エラー件数が増えても無料で使えますか？",
        answer: "はい。料金や機能制限はなく、すべての機能を無料で利用できます。管理画面からいつでも受付停止や履歴削除も行えます。",
      },
    ],
    ctaTitle: "作品にエラー監視を追加する",
  },
};

export const ROOT_FAQ: readonly FaqEntry[] = [
  { question: "エラー監視だけで始められますか？", answer: "はい。必要になった時点で同じ作品にほかのツールを追加できます。" },
  { question: "対応する制作ツールは？", answer: "RPGツクール MZ・MV、ティラノビルダー・ティラノスクリプト、Unity、Godot、ブラウザゲームなどに対応しています。" },
  { question: "プレイヤーの個人情報は残りませんか？", answer: "パソコンのユーザー名などの個人情報は送信前に自動で伏字になるため、手元には残りません。" },
  { question: "印刷済みの QR を貼り直す必要は？", answer: "ReleaseKit の短縮リンクなら、管理画面で転送先を変更するだけです。" },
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
