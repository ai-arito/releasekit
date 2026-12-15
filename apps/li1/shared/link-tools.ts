export const LINK_TOOL_NAMES = ["list_links", "create_link", "update_link", "update_link_memo", "update_link_work", "delete_link"] as const;
export type LinkToolName = (typeof LINK_TOOL_NAMES)[number];
export const LINK_TOOL_USAGE_SCOPE = "circle" as const;

export const LINK_TOOL_CATALOG = {
  list_links: {
    title: "固定リンクを一覧表示",
    description: "本人が閲覧を許可されたサークルの固定リンク、現在のリンク先、メモ、紐付けた作品を取得します。運営者が転送を止めたリンクはsuspendedが、利用者が一時停止したリンクはpausedがtrueです。日時を指定したリンク先の切替はscheduleにあります。サークル・作品・文字列で絞り込めます。",
    readOnly: true,
  },
  create_link: {
    title: "固定リンクを作成",
    description: "指定したサークルに、変更可能なリンク先を持つ固定URLを作成します。そのサークルの作品に紐付けることもできます。",
    readOnly: false,
  },
  update_link: {
    title: "リンク先を更新",
    description: "固定URLを変えずに、指定したリンクの遷移先URLまたはクエリ引き継ぎ設定を更新します。応答のpreviousDestinationUrlで変更前のリンク先に戻せます。",
    readOnly: false,
  },
  update_link_memo: {
    title: "固定リンクのメモを更新",
    description: "指定した固定リンクの管理用メモを更新します。固定URLとリンク先URLは変更しません。",
    readOnly: false,
  },
  update_link_work: {
    title: "固定リンクの作品を変更",
    description: "指定した固定リンクを紐付ける作品を変更します。workIdにnullを指定すると紐付けを外します。固定URLとリンク先URLは変更しません。",
    readOnly: false,
  },
  delete_link: {
    title: "固定リンクを削除",
    description: "指定した固定URLとリンク先の設定を削除します。削除後は固定URLを利用できません。",
    readOnly: false,
  },
} as const satisfies Record<LinkToolName, {
  title: string;
  description: string;
  readOnly: boolean;
}>;
