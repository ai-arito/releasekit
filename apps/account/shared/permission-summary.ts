import type { Permission } from "./permissions";

const PERMISSION_SUMMARY_SECTIONS: readonly { subject: string; items: readonly (readonly [permission: Permission, verb: string])[] }[] = [
  { subject: "サークル情報", items: [["circle.view", "見る"], ["circle.manage", "設定を変える"], ["circle.delete", "削除する"]] },
  { subject: "メンバー", items: [["member.view", "一覧を見る"], ["member.invite", "招待する"], ["member.manage", "役割を変える・外す"], ["permission.manage", "権限グループを管理する"]] },
  { subject: "作品", items: [["work.view", "見る"], ["work.create", "作る"], ["work.update", "編集する"], ["work.delete", "削除する"]] },
  { subject: "固定リンク", items: [["link.view", "見る"], ["link.create", "作る"], ["link.update", "編集する"], ["link.delete", "削除する"]] },
  { subject: "バナー", items: [["banner.view", "見る"], ["banner.create", "作る"], ["banner.update", "編集する"], ["banner.delete", "削除する"]] },
  { subject: "更新履歴", items: [["logset.view", "見る"], ["logset.create", "作る"], ["logset.update", "編集する"], ["logset.delete", "削除する"]] },
  {
    subject: "クリップ",
    items: [
      ["clip.view", "エラーを見る"],
      ["clip.manage", "エラー・プラグインを管理する"],
    ],
  },
  { subject: "外部連携", items: [["integration.manage", "管理する"]] },
];

export function permissionSummaryLines(permissions: Iterable<string>): string[] {
  const granted = new Set(permissions);
  return PERMISSION_SUMMARY_SECTIONS.flatMap(({ subject, items }) => {
    const verbs = items.filter(([permission]) => granted.has(permission)).map(([, verb]) => verb);
    return verbs.length > 0 ? [`${subject}：${verbs.join("・")}`] : [];
  });
}

export const ADMIN_ROLE_SUMMARY = "サークルの削除を除く、すべての操作ができます。";
