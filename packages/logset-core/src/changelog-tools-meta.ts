export const CHANGELOG_TOOL_NAMES = [
  "list_changelog_outputs",
  "configure_changelog_output",
  "delete_changelog_output",
  "list_changelog_entries",
  "create_changelog_entry",
  "update_changelog_entry",
  "delete_changelog_entry",
] as const;

export type ChangelogToolName = (typeof CHANGELOG_TOOL_NAMES)[number];
export const CHANGELOG_TOOL_USAGE_SCOPE = "circle" as const;

export const CHANGELOG_TOOL_CATALOG = {
  list_changelog_outputs: {
    title: "更新履歴出力を一覧表示",
    description: "本人が閲覧を許可された作品の更新履歴出力、公開HTML URL、公開JSON URL、発行済みのli1 URLを更新順に最大100件取得します。続きはoffset（0、100、200…）、作品の絞り込みはworkIdで指定します。",
    readOnly: true,
    destructive: false,
  },
  configure_changelog_output: {
    title: "更新履歴の項目を設定",
    description: "指定した作品で使用する更新種別と任意項目を設定します。公開ページがない場合は作成します。作品の言語はアカウント（作品設定）の設定を使用します。",
    readOnly: false,
    destructive: false,
  },
  delete_changelog_output: {
    title: "更新履歴出力を削除",
    description: "更新履歴出力と、その出力に含まれる更新履歴を削除します。発行済みのli1リンクは削除されず、存在しなくなった公開URLを指したまま残ります。結果の remainingLi1Url にそのURLを返すため、不要なら li1_delete_link で削除してください。同じ作品で出力を作り直すと公開URLは新しくなります。",
    readOnly: false,
    destructive: true,
  },
  list_changelog_entries: {
    title: "更新履歴を一覧表示",
    description: "指定した更新履歴出力に含まれる更新履歴を100件ずつ取得します。hasMore が true の場合は offset を100増やして次のページを取得します。下書き（status: 'draft'）および公開日時が未来の予約中の更新履歴も含みます。",
    readOnly: true,
    destructive: false,
  },
  create_changelog_entry: {
    title: "更新履歴を追加",
    description: "指定した更新履歴出力に、バージョンと言語別の更新内容を追加します。status を 'draft' にすると下書きとして保存され公開ページ・公開JSONには含まれません。status 省略時（'published'）は公開日時が現在以前なら即時公開、未来なら予約公開となります。",
    readOnly: false,
    destructive: false,
  },
  update_changelog_entry: {
    title: "更新履歴を編集",
    description: "既存の更新履歴のバージョン、言語別の更新内容、任意項目、公開状態（status: 'draft' | 'published'）、公開日時を更新します。下書きに戻すか公開日時を未来にすると公開ページ・公開JSONから外れます。",
    readOnly: false,
    destructive: false,
  },
  delete_changelog_entry: {
    title: "更新履歴を削除",
    description: "指定した更新履歴を削除します。",
    readOnly: false,
    destructive: true,
  },
} as const satisfies Record<ChangelogToolName, {
  title: string;
  description: string;
  readOnly: boolean;
  destructive: boolean;
}>;
