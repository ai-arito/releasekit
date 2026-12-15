import type { ReactNode } from "react";

export const LEGAL_SERVICES = ["account", "banner", "li1", "logset", "clip"] as const;
export type LegalService = (typeof LEGAL_SERVICES)[number];

export const LEGAL_UPDATED = "2026年11月30日";
export const ACCOUNT_PRIVACY_UPDATED = "2026年11月30日";
export const LEGAL_EFFECTIVE = "2026年9月25日";
export const OPERATOR = import.meta.env.VITE_LEGAL_OPERATOR?.trim() || "ReleaseKit Operator";
export const BRAND = "ReleaseKit";
export const LEGAL_CONTACT = import.meta.env.VITE_LEGAL_CONTACT?.trim() || "support@releasekit.app";
export const STATUS_PAGE_URL = import.meta.env.VITE_STATUS_PAGE_URL?.trim() || "https://status.releasekit.app";

export type LegalSection = { heading: string; body: ReactNode };
export type LegalDocument = { lead: ReactNode; sections: LegalSection[] };

type ServiceProfile = {
  name: string;
  summary: string;
  features: string[];
  content: string;
  publicContent?: string;
  extraTerms: LegalSection[];
  prohibited: string[];
  collected: ReactNode[];
  purposes: string[];
  processors: string[];
  externalSends: ExternalSend[];
  retention: string[];
};

type ExternalSend = { recipient: string; data: string; purpose: string };

const GOOGLE_ANALYTICS: ExternalSend = {
  recipient: "Google LLC（Google アナリティクス）",
  data: "閲覧したページ、参照元、端末・ブラウザの情報、IPアドレス、Cookie の識別子、ページ上の操作（スクロール、リンクのクリックなど）",
  purpose: "利用状況の分析、本サービスの改善",
};

const SENTRY: ExternalSend = {
  recipient: "Functional Software, Inc.（Sentry）",
  data: "発生したエラーの内容、閲覧していたページ、端末・ブラウザの情報、IPアドレス、利用者ID・表示名・メールアドレス。エラーが起きたときと「不具合の報告・ご意見」を開いたときは、その直前の画面の表示と操作の記録（入力欄の内容は伏せます）。「不具合の報告・ご意見」から送信したときは、その本文と、利用者が追加したときは画面のスクリーンショット",
  purpose: "不具合の検知と修正、不具合の報告・ご意見の受け付け",
};

const ACCOUNT_DATA = "ログインに使う ReleaseKit から受け取る、利用者ID、メールアドレス、表示名、アイコン画像と、所属するサークル・作品・権限";

const FEEDBACK = "「不具合の報告・ご意見」から送信された本文、送信した利用者の表示名とメールアドレス、送信したページのURL、ブラウザの種類、送信の直前の画面の表示と操作の記録（入力欄の内容は伏せます）、利用者が追加したときは画面のスクリーンショット";

const ACCOUNT_FEEDBACK = "「不具合の報告・ご意見」から送信された本文、送信した利用者の表示名とメールアドレス、送信したページのURL、ブラウザの種類、送信の直前の画面の表示と操作の記録（表示テキストと入力欄の内容は伏せ、画像・動画などの媒体は記録しません）、利用者が追加したときは画面のスクリーンショット";

const ACCOUNT_SENTRY: ExternalSend = {
  ...SENTRY,
  recipient: "Functional Software, Inc.（Sentry、米国）",
  data: "発生したエラーの内容、閲覧していたページ、端末・ブラウザの情報、IPアドレス、利用者ID・表示名・メールアドレス。エラーが起きたときと「不具合の報告・ご意見」を送信したときは、その直前の画面の表示と操作の記録（表示テキストと入力欄の内容は伏せ、画像・動画などの媒体は記録しません）。「不具合の報告・ご意見」から送信したときは、その本文と、利用者が追加したときは画面のスクリーンショット。これらの情報は米国のSentryサーバーへ送信します",
};

const SERVICES: Record<LegalService, ServiceProfile> = {
  account: {
    name: BRAND,
    summary: "ReleaseKit の各機能で共通に使うアカウントと、サークル・作品・権限を管理するサービス",
    features: [
      "アカウントの登録とログイン（パスキー、メールアドレス、Google・Discord・GitHub のアカウント）",
      "サークル、メンバー、招待、権限、作品の管理",
      "リンク・バナー・更新履歴・エラー監視へのログイン",
      "利用者が許可した外部のアプリケーションからの API・MCP による操作",
    ],
    content: "利用者が本サービスに入力またはアップロードした、プロフィール、アイコン画像、サークル・作品の情報、権限の設定などをいいます。",
    extraTerms: [
      {
        heading: "サークルの管理",
        body: (
          <ul>
            <li>サークルの管理者は、メンバーの招待・削除、権限の付与、作品と連携の管理について責任を負います。</li>
            <li>サークルのメンバーの権限で行われた姉妹サービスでの操作は、そのサークルでの操作として扱います。</li>
          </ul>
        ),
      },
      {
        heading: "外部のアプリケーションとの連携",
        body: (
          <ul>
            <li>利用者は、許可の画面に表示された範囲で、外部のアプリケーションに利用者またはサークルとしての操作を許可できます。許可はアカウントまたはサークルの設定からいつでも取り消せます。</li>
            <li>許可した外部のアプリケーションが行った操作は、許可した利用者による操作とみなします。外部のアプリケーションの動作と、その提供者による情報の取り扱いについて、運営者は責任を負いません。</li>
          </ul>
        ),
      },
      {
        heading: "アカウントの削除",
        body: <p>利用者は、アカウントの設定からアカウントを削除できます。削除すると、姉妹サービスにもログインできなくなります。削除によって影響を受けるサークルや作品は、削除の手続きの画面に表示します。</p>,
      },
    ],
    prohibited: [
      "他人のメールアドレスや外部のアカウントを使って登録・ログインする行為、アカウントを第三者に譲渡・貸与する行為",
      "本人の同意なくメールアドレスをサークルに招待する行為",
    ],
    collected: [
      <><strong>アカウントの情報</strong>：メールアドレス、表示名、アイコン画像、画面の表示設定</>,
      <><strong>ログインの情報</strong>：パスキーの公開鍵と名前、ログインに使った外部のアカウント（Google・Discord・GitHub）の識別子とメールアドレス、ログイン中の端末とセッション（IPアドレス、ブラウザ・端末の種類、日時）</>,
      <><strong>サークルと作品の情報</strong>：サークル、メンバー、招待したメールアドレス、権限、作品、アイコン画像</>,
      <><strong>連携の情報</strong>：利用者が許可した外部のアプリケーションと許可の範囲、API・MCP の利用の記録</>,
      <><strong>操作の記録</strong>：ログイン、設定の変更、サークルでの操作とその日時</>,
      <><strong>不具合の報告・ご意見</strong>：{ACCOUNT_FEEDBACK}</>,
    ],
    purposes: [
      "本人確認とログイン、姉妹サービスへのログイン",
      "サークルの権限の判定、姉妹サービスへのサークル・作品・権限の提供",
      "ログインの確認、招待、メールアドレスの変更など、重要なお知らせのメールでの送信",
      "新しいブラウザからのログインを検知し、ログイン通知メールを送信すること",
      "不正なログインや不正利用の防止、障害の検知と対応",
      "問い合わせ、不具合の報告・ご意見への対応",
      "利用状況の分析、本サービスの改善",
    ],
    processors: [
      "Cloudflare, Inc.（米国）：本サービスの配信、データと画像の保存、メールの送信",
      "Cloudflare Workers AI（Cloudflare, Inc.、米国）：画面の移動先を探す補助のため、利用者が入力した文を送信します",
    ],
    externalSends: [GOOGLE_ANALYTICS, ACCOUNT_SENTRY],
    retention: [
      "アカウントの情報は、アカウントを削除するまで保存します。削除の手続きのあと、所定の期間をおいて削除します。",
      "ログイン通知用のブラウザ識別情報（CookieのSHA-256ハッシュ）は、最後のログイン成功から180日間保存し、期限後に削除します。",
      "不正利用の調査のため、ログインと操作の記録は必要な期間保存します。",
    ],
  },
  banner: {
    name: "バナー",
    summary: "サークル共通または作品ごとのバナー（画像・動画と遷移先URL）を管理し、固定URLのJSONとして配信するサービス",
    features: [
      "言語別の画像・動画と遷移先URL、優先度、表示期間の管理",
      "表示期間内のバナーを返す固定URLのJSONと、画像・動画の配信",
    ],
    content: "利用者が本サービスに入力またはアップロードした、画像、動画、遷移先URL、表示期間などのバナーの情報をいいます。",
    publicContent: "公開JSONと、そこから参照する画像・動画は、URLを知っている誰でも取得できます。",
    extraTerms: [],
    prohibited: [
      "詐欺、フィッシング、マルウェアの配布などを目的とするページを遷移先にする行為",
    ],
    collected: [
      <><strong>アカウントの情報</strong>：{ACCOUNT_DATA}</>,
      <><strong>登録内容</strong>：アップロードされた画像・動画、遷移先URL、優先度、表示期間</>,
      <><strong>不具合の報告・ご意見</strong>：{FEEDBACK}</>,
      <><strong>接続の情報</strong>：IPアドレス、ブラウザ・端末の種類、アクセスした日時とページ。公開JSONの取得では、過度な取得を防ぐためにIPアドレスを使います。</>,
    ],
    purposes: [
      "本サービスの提供（ログイン、バナーの管理、公開JSONと画像・動画の配信）",
      "不正利用の防止、障害の検知と対応",
      "問い合わせ、不具合の報告・ご意見への対応",
      "利用状況の分析、本サービスの改善",
    ],
    processors: [
      "Cloudflare, Inc.（米国）：本サービスの配信、データ・画像・動画の保存",
    ],
    externalSends: [GOOGLE_ANALYTICS, SENTRY],
    retention: [
      "バナーを削除すると、その画像・動画も削除します。サークルを削除すると、そのサークルのバナーをすべて削除します。",
    ],
  },
  li1: {
    name: "リンク",
    summary: "links.releasekit.example.com の固定URLを発行し、URLを変えずに遷移先だけを更新できるサービス",
    features: [
      "links.releasekit.example.com の固定URLの発行と、遷移先の変更・削除",
      "固定URLにアクセスした方の遷移先への転送",
      "登録したリンクを探すAIの補助",
    ],
    content: "利用者が本サービスに入力した、遷移先URL、メモなどのリンクの情報をいいます。",
    publicContent: "発行した固定URLは誰でもアクセスでき、アクセスした方は遷移先に転送されます。",
    extraTerms: [
      {
        heading: "リンクの無効化",
        body: <p>運営者は、遷移先が本規約の禁止事項にあたる、またはそのおそれがあると判断した場合、事前に通知することなく、その固定URLによる転送を止めることができます。</p>,
      },
      {
        heading: "本サービスを終了するときの固定URL",
        body: <p>運営者は、本サービスを終了するときは、終了日の3か月以上前に本サービス上で告知します。告知から終了日までは、利用者はリンクの一覧をCSVで書き出せます。終了日をもって、固定URLによる転送も終了します。</p>,
      },
    ],
    prohibited: [
      "詐欺、フィッシング、マルウェアの配布、スパムなどを目的とするページへ転送する行為",
      "遷移先を偽ってアクセスした方を誤解させる目的で固定URLを使う行為",
    ],
    collected: [
      <><strong>アカウントの情報</strong>：{ACCOUNT_DATA}</>,
      <><strong>登録内容</strong>：遷移先URL、メモ、転送の設定</>,
      <><strong>操作の記録</strong>：リンクの作成・変更・削除と、その日時・操作した利用者</>,
      <><strong>不具合の報告・ご意見</strong>：{FEEDBACK}</>,
      <><strong>接続の情報</strong>：IPアドレス、ブラウザ・端末の種類、アクセスした日時とページ。固定URLへのアクセスでは、過度なアクセスを防ぐためにIPアドレスを使い、アクセスの記録は保存しません。</>,
    ],
    purposes: [
      "本サービスの提供（ログイン、リンクの管理、固定URLの転送、リンクを探す補助）",
      "不正利用の防止、障害の検知と対応",
      "問い合わせ、不具合の報告・ご意見への対応",
      "利用状況の分析、本サービスの改善",
    ],
    processors: [
      "Cloudflare, Inc.（米国）：本サービスの配信、データの保存",
      "Cloudflare Workers AI（Cloudflare, Inc.、米国）：リンクを探す補助のため、利用者が入力した文と、候補のリンクの遷移先のホスト・パスとメモを送信します",
    ],
    externalSends: [
      GOOGLE_ANALYTICS,
      SENTRY,
      {
        recipient: "Cloudflare, Inc.（Cloudflare Web Analytics）",
        data: "閲覧したページ、参照元、端末・ブラウザの情報、ページの表示速度",
        purpose: "利用状況と表示速度の分析",
      },
    ],
    retention: [
      "リンクを削除すると、そのリンクの情報も削除します。操作の記録は、不正利用の調査のため必要な期間保存します。",
    ],
  },
  logset: {
    name: "更新履歴",
    summary: "作品ごとの更新履歴を管理し、固定URLのJSONとして公開するサービス",
    features: [
      "作品ごとの更新履歴の作成・変更・削除と、項目の設定",
      "更新履歴を返す固定URLのJSONの公開と、その公開先に転送する固定リンクの発行",
    ],
    content: "利用者が本サービスに入力した、更新履歴の本文、タイトル、種別、公開日などの情報をいいます。",
    publicContent: "公開JSONは、URLを知っている誰でも取得できます。",
    extraTerms: [],
    prohibited: [],
    collected: [
      <><strong>アカウントの情報</strong>：{ACCOUNT_DATA}</>,
      <><strong>登録内容</strong>：更新履歴の本文、タイトル、種別、対象プラットフォーム、公開日、出力の設定</>,
      <><strong>不具合の報告・ご意見</strong>：{FEEDBACK}</>,
      <><strong>接続の情報</strong>：IPアドレス、ブラウザ・端末の種類、アクセスした日時とページ</>,
    ],
    purposes: [
      "本サービスの提供（ログイン、更新履歴の管理、公開JSONの配信、リンク機能による固定リンクの発行）",
      "不正利用の防止、障害の検知と対応",
      "問い合わせ、不具合の報告・ご意見への対応",
      "利用状況の分析、本サービスの改善",
    ],
    processors: [
      "Cloudflare, Inc.（米国）：本サービスの配信、データの保存",
    ],
    externalSends: [GOOGLE_ANALYTICS, SENTRY],
    retention: [
      "更新履歴を削除すると、その内容も削除します。作品やサークルを削除すると、その更新履歴をすべて削除します。",
    ],
  },
  clip: {
    name: "エラー監視",
    summary: "ゲーム作品（RPGツクール MZ/MV・ティラノスクリプト等）で発生したスクリプトエラーを公式プラグインや SDK 経由で自動収集・集約し、対応状況の管理や AI 向け構造化データの出力ができるサービス",
    features: [
      "RPGツクール MZ/MV・ティラノスクリプト向け公式プラグインの生成・導入によるスクリプトエラーの自動収集",
      "発生したエラーの自動集約、発生状況の確認、対応状況の管理",
      "AI による原因調査・修正に使いやすい構造化データの出力、および API・MCP による参照",
    ],
    content: "利用者の作品に組み込まれたプラグイン等から送信されたエラー情報（エラーメッセージ、スタックトレース、発生時の環境情報を含みます）と、利用者が入力した設定や対応状況をいいます。",
    extraTerms: [
      {
        heading: "作品から送信されるエラー情報",
        body: (
          <ul>
            <li>エラー情報には、作品を実行した第三者の端末・ブラウザの環境情報などが含まれることがあります。運営者は、利用者の委託を受けて、本サービスの提供に必要な範囲でこれを取り扱います。</li>
            <li>利用者は、公式プラグイン等を作品に組み込んで公開する前に、エラー情報を収集する旨の告知など法令で必要な手続きを行うものとし、プレイヤーの氏名や連絡先などの個人情報をエラー情報へ含めないよう適切に設定するものとします。</li>
          </ul>
        ),
      },
      {
        heading: "収集量の上限と対応状況",
        body: (
          <ul>
            <li>エラー情報の収集量には、画面に表示する上限があります。上限を超えた送信は、上限が戻るまで受け付けない場合があります。</li>
            <li>自動集約や出力された構造化データは、不具合の修正を補助するためのものであり、原因の特定や修正の正確さを運営者は保証しません。</li>
          </ul>
        ),
      },
    ],
    prohibited: [
      "権限のない作品や第三者のアプリケーションからエラー情報を無断で送信・収集する行為",
      "エラー調査に不要な個人情報（氏名、連絡先、決済情報等）を意図的にエラー情報へ含めて送信する行為",
    ],
    collected: [
      <><strong>アカウントの情報</strong>：{ACCOUNT_DATA}</>,
      <><strong>エラー情報</strong>：エラーメッセージ、スタックトレース、作品のバージョン、実行環境（OS・ブラウザ・ゲームエンジン種別等）、発生日時、集約用の識別情報</>,
      <><strong>設定と対応状況</strong>：プラグイン設定、通知・外部連携の設定、エラーの対応状況・メモ</>,
      <><strong>不具合の報告・ご意見</strong>：{FEEDBACK}</>,
      <><strong>接続の情報</strong>：IPアドレス、ブラウザ・端末の種類、アクセスした日時とページ</>,
    ],
    purposes: [
      "本サービスの提供（ログイン、エラー情報の自動収集・集約、対応状況の管理、構造化データの出力）",
      "不正利用の防止、障害の検知と対応",
      "問い合わせ、不具合の報告・ご意見への対応",
      "利用状況の分析、本サービスの改善",
    ],
    processors: [
      "Cloudflare, Inc.（米国）：本サービスの配信、エラー情報および設定データの保存",
    ],
    externalSends: [GOOGLE_ANALYTICS, SENTRY],
    retention: [
      "エラー情報や作品を削除すると、関連する収集データと対応状況を削除します。サークルを削除すると、そのサークルのエラー監視データを削除します。",
    ],
  },
};

export function legalServiceName(service: LegalService): string {
  return SERVICES[service].name;
}

export function isLegalService(value: string | undefined): value is LegalService {
  return (LEGAL_SERVICES as readonly string[]).includes(value ?? "");
}

const Mail = () => <a href={`mailto:${LEGAL_CONTACT}`}>{LEGAL_CONTACT}</a>;

function pricingArticle(service: LegalService): LegalSection {
  if (service !== "account") {
    return {
      heading: "利用料金",
      body: <p>現在、本サービスのすべての機能を無料で提供しており、利用料金はかかりません。将来有料の機能やプランを提供する場合は、事前に本サービスおよび <a href="/terms">ReleaseKit の利用規約</a> にて告知します。</p>,
    };
  }
  return {
    heading: "利用料金",
    body: (
      <ul>
        <li>現在、ReleaseKit（リンク・バナー・更新履歴・エラー監視）のすべての機能を無料で提供しており、課金は発生しません。</li>
        <li>将来有料の機能やプランを導入する場合は、料金・提供条件および適用開始日を、適用開始の30日以上前に本サービス上で告知します。</li>
      </ul>
    ),
  };
}

export function termsDocument(service: LegalService): LegalDocument {
  const profile = SERVICES[service];
  const articles: LegalSection[] = [
    {
      heading: "適用",
      body: (
        <ul>
          <li>この利用規約（以下「本規約」）は、{OPERATOR}（以下「運営者」）が提供する「{service === "account" ? BRAND : `${BRAND} の${profile.name}`}」（以下「本サービス」）の利用条件を定めるものです。利用者は、本規約に同意したうえで本サービスを利用するものとします。</li>
          {service !== "account" && <li>本サービスには ReleaseKit のアカウントでログインします。本サービスの利用には、本規約とあわせて <a href="/terms">ReleaseKit の利用規約</a>が適用されます。両者の内容が異なる場合は、本サービスについては本規約が優先します。</li>}
        </ul>
      ),
    },
    {
      heading: "定義",
      body: (
        <ul>
          <li>「利用者」とは、本サービスを利用するすべての方をいいます。</li>
          <li>「サークル」とは、ReleaseKit で作成する、複数の利用者で作品や権限を管理する単位をいいます。</li>
          <li>「登録内容」とは、{profile.content}</li>
        </ul>
      ),
    },
    {
      heading: "サービスの内容",
      body: (
        <>
          <p>本サービスは、{profile.summary}です。主に次の機能を提供します。</p>
          <ul>{profile.features.map((feature) => <li key={feature}>{feature}</li>)}</ul>
        </>
      ),
    },
    {
      heading: "アカウントと権限",
      body: (
        <ul>
          <li>利用者は、自己の責任でアカウントとログインの手段を管理し、第三者に利用させてはなりません。アカウントでなされた操作は、その利用者によるものとみなします。</li>
          <li>サークルでの操作は、ReleaseKit でそのサークルから与えられた権限の範囲で行えます。</li>
        </ul>
      ),
    },
    pricingArticle(service),
    {
      heading: "登録内容の取り扱い",
      body: (
        <ul>
          <li>登録内容の権利は、利用者または正当な権利者に帰属します。運営者は、本サービスを提供するために必要な範囲で登録内容を保存・処理します。</li>
          <li>利用者は、登録内容を本サービスで扱うために必要な権利を持っていることを保証します。登録内容が第三者の権利を侵害していた場合、その責任は利用者が負います。</li>
          {profile.publicContent && <li>{profile.publicContent}公開してよい内容だけを登録してください。</li>}
        </ul>
      ),
    },
    ...profile.extraTerms,
    {
      heading: "禁止事項",
      body: (
        <>
          <p>利用者は、次の行為をしてはなりません。</p>
          <ul>
            <li>法令または公序良俗に反する行為</li>
            <li>第三者の著作権、商標権、肖像権、プライバシーその他の権利を侵害する行為</li>
            {profile.prohibited.map((item) => <li key={item}>{item}</li>)}
            <li>本サービスや運営者のサーバー・ネットワークに過度の負荷をかける行為、不正にアクセスする行為、本サービスの制限を回避する行為</li>
            <li>その他、運営者が不適切と判断する行為</li>
          </ul>
        </>
      ),
    },
    {
      heading: "利用の制限",
      body: <p>運営者は、利用者が本規約に違反した場合、またはそのおそれがあると判断した場合、事前に通知することなく、登録内容の非公開化・削除、機能の制限、アカウントの利用停止などの措置をとることができます。</p>,
    },
    {
      heading: "サービスの変更・停止・終了",
      body: <p>運営者は、保守、障害、法令対応その他の理由により、本サービスの内容を変更し、または提供を一時的に停止することがあります。本サービスを終了するときは、相当の期間をおいて本サービス上で告知します。</p>,
    },
    {
      heading: "免責",
      body: (
        <ul>
          <li>運営者は、本サービスが利用者の特定の目的に適合すること、常に利用できること、不具合がないこと、登録内容が失われないことを保証しません。</li>
          <li>運営者は、本サービスに関して利用者に生じた損害について、運営者の故意または重大な過失による場合を除き、責任を負いません。ただし、消費者契約法その他の法令によりこの免責が認められない場合は、この限りではありません。</li>
        </ul>
      ),
    },
    {
      heading: "規約の変更",
      body: <p>運営者は、必要に応じて本規約を変更できます。変更するときは、変更後の内容と効力が生じる日を、本サービス上で相当の期間をおいて告知します。効力が生じた日以降に本サービスを利用した場合、変更に同意したものとみなします。</p>,
    },
    {
      heading: "準拠法・管轄",
      body: <p>本規約は日本法に従って解釈します。本サービスに関して紛争が生じた場合は、運営者の住所地を管轄する地方裁判所を第一審の専属的合意管轄裁判所とします。</p>,
    },
  ];
  return {
    lead: <>「{profile.name}」の利用条件を定めます。</>,
    sections: [
      ...articles.map((article, index) => ({ heading: `第${index + 1}条（${article.heading}）`, body: article.body })),
      { heading: "お問い合わせ", body: <p>本規約に関するお問い合わせは <Mail /> までご連絡ください。</p> },
      { heading: "附則", body: <p>本規約は、{LEGAL_EFFECTIVE}から施行します。</p> },
    ],
  };
}

export function privacyDocument(service: LegalService): LegalDocument {
  const profile = SERVICES[service];
  const sections: LegalSection[] = [
    {
      heading: "取得する情報",
      body: (
        <ul>
          {profile.collected.map((item, index) => <li key={index}>{item}</li>)}
          <li>
            <strong>Cookie</strong>：
            {service === "account"
              ? "ログイン状態を保つCookieと、新しいログインを通知するためにブラウザを記憶するCookie（最後のログイン成功から180日間。ログアウト後も保持しますが、ログイン状態は延長しません。Cookieを削除した場合や別のブラウザでは、新しいブラウザとして通知します）"
              : "ログイン状態を保つためのCookie"}
            {profile.externalSends.length > 0 && "と、下記「外部送信」の事業者が使うCookie"}
          </li>
        </ul>
      ),
    },
    {
      heading: "利用目的",
      body: <ul>{profile.purposes.map((purpose) => <li key={purpose}>{purpose}</li>)}</ul>,
    },
    {
      heading: "処理を委託する事業者",
      body: (
        <>
          <p>運営者は、利用目的の達成に必要な範囲で、次の事業者に情報の取り扱いを委託します。これらの事業者は米国にあり、情報は米国その他の国のサーバーで処理されることがあります。</p>
          <ul>
            {profile.processors.map((processor) => <li key={processor}>{processor}</li>)}
            {profile.externalSends.length > 0 && <li>下記「外部送信」の事業者</li>}
          </ul>
        </>
      ),
    },
    {
      heading: "第三者への提供",
      body: (
        <p>
          運営者は、法令で認められる場合、または本人の同意がある場合を除き、個人情報を第三者に提供しません。
          {service !== "account" && "ログインと権限の確認のため、ReleaseKit（運営者が提供するサービス）との間で必要な情報をやり取りします。"}
          {service === "clip" && "利用者が指定した宛先への配信は、利用者の指示によるものです。"}
        </p>
      ),
    },
    {
      heading: "保存期間と安全管理",
      body: (
        <ul>
          {profile.retention.map((item) => <li key={item}>{item}</li>)}
          <li>情報は利用目的に必要な期間保存し、不要になったものは削除します。</li>
          <li>運営者は、通信の暗号化、アクセスできる者の限定など、情報の漏えいを防ぐための措置を講じます。</li>
        </ul>
      ),
    },
    {
      heading: "外部送信（利用者の端末から外部の事業者への情報の送信）",
      body: profile.externalSends.length === 0
        ? <p>本サービスのページには、利用者の端末から外部の事業者へ情報を送信するプログラムを組み込んでいません。</p>
        : (
          <>
            <p>本サービスのページでは、次の事業者のプログラムにより、利用者の端末から情報が送信されることがあります。</p>
            <div className="legal-page__table">
              <table role="table">
                <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">送信先</th><th scope="col" role="columnheader">送信する情報</th><th scope="col" role="columnheader">目的</th></tr></thead>
                <tbody role="rowgroup">
                  {profile.externalSends.map((send) => <tr key={send.recipient} role="row"><td role="cell" data-label="送信先">{send.recipient}</td><td role="cell" data-label="送信する情報">{send.data}</td><td role="cell" data-label="目的">{send.purpose}</td></tr>)}
                </tbody>
              </table>
            </div>
            {profile.externalSends.includes(GOOGLE_ANALYTICS) && <p>Google アナリティクスによる送信は、<a href="https://tools.google.com/dlpage/gaoptout" target="_blank" rel="noopener noreferrer">Google アナリティクス オプトアウト アドオン</a>で止められます。</p>}
            <p>各事業者の情報の取り扱いは、それぞれのプライバシーポリシーをご確認ください。</p>
          </>
        ),
    },
    {
      heading: "開示・訂正・削除などの請求",
      body: <p>利用者は、運営者が保有する自己の個人情報について、利用目的の通知、開示、訂正、追加、削除、利用の停止、第三者への提供の停止を請求できます。<Mail /> までご連絡ください。ご本人であることを確認したうえで、法令に従い遅滞なく対応します。{service === "clip" && "エラー情報に含まれる第三者の情報についての請求は、そのエラー情報を取り込んだ利用者と協力して対応します。"}</p>,
    },
    {
      heading: "改定",
      body: <p>運営者は、必要に応じて本ポリシーを改定します。重要な変更は、本サービス上でお知らせします。</p>,
    },
  ];
  return {
    lead: <>{OPERATOR}（以下「運営者」）は、「{profile.name}」（以下「本サービス」）における利用者の情報を、次のとおり取り扱います。</>,
    sections: [
      ...sections.map((section, index) => ({ heading: `${index + 1}. ${section.heading}`, body: section.body })),
      {
        heading: "個人情報取扱事業者・お問い合わせ",
        body: (
          <ul>
            <li>個人情報取扱事業者：{OPERATOR}（個人で「{BRAND}」の名称で本サービスを運営しています）</li>
            <li>代表者：{OPERATOR}</li>
            <li>住所：請求があった場合は、遅滞なく開示します。</li>
            <li>連絡先：<Mail /></li>
          </ul>
        ),
      },
      { heading: "附則", body: <p>本ポリシーは、{LEGAL_EFFECTIVE}から施行します。</p> },
    ],
  };
}
