import { Compass } from "@phosphor-icons/react";
import { Link } from "react-router-dom";
import { buttonClass } from "@service-arito/ui";
import { StatusLayout } from "../components/status-layout";

export function NotFoundPage() {
  return <StatusLayout icon={<Compass size={26} />} title="ページが見つかりません">
    <Link className={buttonClass({ variant: "secondary", size: "lg", block: true })} to="/app">更新履歴へ戻る</Link>
  </StatusLayout>;
}
