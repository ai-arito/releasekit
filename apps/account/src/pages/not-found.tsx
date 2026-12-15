import { Heading } from '@astryxdesign/core/Heading';
import { ActionLink } from '../components/ui';


import { AuthLayout } from "../components/auth-layout";

export function NotFoundPage() {
  return (
    <AuthLayout state>
      <p className="num auth-code" aria-hidden="true">404</p>
      <Heading level={1}>ページが見つかりません</Heading>
      <ActionLink variant={"secondary"} size={"lg"} block={true} to="/">トップへ戻る</ActionLink>
    </AuthLayout>
  );
}
