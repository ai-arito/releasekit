import { pageTitle } from "@service-arito/brand";
import { Heading } from "@astryxdesign/core/Heading";
import { Notice, Tag } from "@service-arito/ui";
import { useEffect, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { LandingLayout } from "../../components/landing-layout";
import { LEGAL_CONTACT, LEGAL_UPDATED, OPERATOR } from "./legal-documents";
import "../../styles/docs.css";

const ROWS: { label: string; value: ReactNode }[] = [
  { label: "運営事業者", value: OPERATOR },
  { label: "運営統括責任者", value: OPERATOR },
  { label: "所在地", value: "請求があった場合は、遅滞なく開示します。" },
  { label: "電話番号", value: "請求があった場合は、遅滞なく開示します。" },
  { label: "メールアドレス", value: <a href={`mailto:${LEGAL_CONTACT}`}>{LEGAL_CONTACT}</a> },
  {
    label: "利用料金・販売価格",
    value: "現在、ReleaseKit（リンク・バナー・更新履歴・エラー監視）のすべての機能を無料で提供しており、課金は発生しません。",
  },
  {
    label: "サービス利用に必要な費用",
    value: "本サービスを利用するためのインターネット接続料金・通信料金は、利用者の負担となります。",
  },
  {
    label: "支払方法・支払時期",
    value: "現在、有料プランの提供および課金は行っていません。将来有料プランを提供する場合は、事前に本サービスおよび本ページにて告知します。",
  },
  {
    label: "役務の提供時期",
    value: "アカウント登録が完了した時点から、すべての機能を無料でご利用いただけます。",
  },
  {
    label: "解約・返品・返金",
    value: "現在、課金は発生していないため、支払い・解約・返金の手続きは不要です。アカウントやサークルの削除は管理画面からいつでも申請できます。",
  },
  {
    label: "動作環境",
    value: "最新版の Google Chrome、Safari、Microsoft Edge、Firefox のいずれか。パスキーでログインする場合は、パスキーに対応した端末とブラウザが必要です。",
  },
];

export function CommercialTransactionsPage() {
  useEffect(() => {
    document.title = pageTitle("account", "特定商取引法に基づく表記");
  }, []);

  return (
    <LandingLayout>
      <div className="docs-layout docs-layout--single">
        <article className="docs-article">
          <div className="docs-legal-nav">
            <nav className="docs-tabs" aria-label="法務ドキュメントの種別">
              <Link to="/terms">利用規約</Link>
              <Link to="/privacy">プライバシーポリシー</Link>
              <Link to="/tokushoho" aria-current="page">特定商取引法に基づく表記</Link>
            </nav>
          </div>

          <header className="docs-article__header">
            <Heading level={1}>特定商取引法に基づく表記</Heading>
            <div className="docs-article__meta">
              <Tag tone="outline">最終更新日：{LEGAL_UPDATED}</Tag>
              <Tag tone="success">全機能無料提供中・課金なし</Tag>
            </div>
          </header>

          <Notice tone="info">
            現在、ReleaseKit（リンク・バナー・更新履歴・エラー監視） のすべての機能は無料で提供しており、有料プランや課金は一切ありません。
          </Notice>

          <div className="docs-body">
            <div className="docs-table docs-table--kv">
              <table role="table" aria-label="特定商取引法に基づく表記">
                <tbody role="rowgroup">
                  {ROWS.map((row) => (
                    <tr key={row.label} role="row">
                      <th scope="row" role="rowheader">{row.label}</th>
                      <td role="cell">{row.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <footer className="docs-article__footer">
            <Link className="link" to="/terms">利用規約を読む</Link>
            <Link className="link" to="/privacy">プライバシーポリシーを読む</Link>
          </footer>
        </article>
      </div>
    </LandingLayout>
  );
}
