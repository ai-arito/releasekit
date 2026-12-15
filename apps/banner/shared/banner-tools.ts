export const BANNER_TOOL_NAMES = [
  "list_works",
  "list_circles",
  "list_banners",
  "list_circle_banners",
  "create_banner",
  "create_circle_banner",
  "update_banner",
  "delete_banner",
  "get_public_url",
  "get_note",
  "update_note",
] as const;

export type BannerToolName = (typeof BANNER_TOOL_NAMES)[number];
export const BANNER_TOOL_USAGE_SCOPE = "circle" as const;

export const BANNER_TOOL_CATALOG = {
  list_works: {
    title: "作品一覧",
    description: "account.aritoでバナー閲覧を許可されている作品と公開JSON URLを取得します。管理画面で発行済みのli1固定URLがあれば言語ごとにli1Linkで返します。",
  },
  list_circles: {
    title: "サークル一覧",
    description: "account.aritoでバナー閲覧を許可されているサークルを取得します。",
  },
  list_banners: {
    title: "バナー一覧",
    description: "指定した作品に登録されている作品別バナーを取得します。workIdを省略すると、サークル共通バナーを含む閲覧可能なすべてのバナーを取得します。各バナーの管理名（name）と一時停止（paused）も返します。",
  },
  list_circle_banners: {
    title: "サークル共通バナー一覧",
    description: "指定したサークルの対象作品（除外作品を除く）に表示される共通バナーを取得します。各バナーの管理名（name）と一時停止（paused）も返します。",
  },
  create_banner: {
    title: "バナーを作成",
    description: "指定した作品へ、言語固有または基準言語と連動する表示内容を持つバナーを作成します。管理名と、一時停止した状態での作成も指定できます。",
  },
  create_circle_banner: {
    title: "サークル共通バナーを作成",
    description: "指定したサークルの対象作品（除外作品を除く）に表示される、言語別または基準言語連動のバナーを作成します。管理名・一時停止・excludedWorkIdsによる作品除外を指定できます。除外以外の作品と新しく作る作品は対象です。",
  },
  update_banner: {
    title: "バナーを更新",
    description: "登録済みバナーの言語別表示内容、基準言語との連動、管理名、一時停止・再開、表示順、表示期間、共通バナーのexcludedWorkIdsを更新します。取得時のupdatedAtをexpectedUpdatedAtに指定します。",
  },
  delete_banner: {
    title: "バナーを削除",
    description: "登録済みバナーを削除し、公開キャッシュの更新を確認します。メディアの物理削除は定期処理で再試行されます。取得時のupdatedAtをexpectedUpdatedAtに指定します。保存済み・公開キャッシュ更新待ちのエラーでは同じIDと版で再試行でき、確認済みの削除結果は削除後30日間保持されます。",
  },
  get_public_url: {
    title: "公開JSON URLを取得",
    description: "指定した作品と言語の固定公開JSON URLを取得します。管理画面で発行済みのli1固定URLがあればli1FixedUrlで返します（未発行ならnull）。",
  },
  get_note: {
    title: "メモを取得",
    description: "作品またはサークル共通のメモを取得します。workIdを省略するとサークル共通のメモを返します。メモがなければnullを返します。",
  },
  update_note: {
    title: "メモを保存",
    description: "作品またはサークル共通のメモを保存します。workIdを省略するとサークル共通のメモを保存します。本文が空ならメモを削除します。取得したupdatedAtをexpectedUpdatedAtに指定します。",
  },
} as const satisfies Record<BannerToolName, {
  title: string;
  description: string;
}>;
