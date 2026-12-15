import { useNavigate, useSearchParams } from "react-router-dom";
import { Button, ExpiredScreen, SignedOutScreen } from "@service-arito/ui";
import { ArrowClockwise } from "@phosphor-icons/react";
import { authReturnPath } from "../../lib/auth-return";
import { useFeedback } from "../../components/feedback-button";
export function SessionStatePage({ expired = false }: { expired?: boolean }) {
  const navigate = useNavigate(); const [search] = useSearchParams();
  const feedback = useFeedback(null);
  const props = { service: "account" as const, termsHref: "/terms", privacyHref: "/privacy", supportHref: "/app/support?from=account", onFeedback: feedback.show, onPrimary: () => navigate(expired ? `/login?next=${encodeURIComponent(authReturnPath(search.get("next")))}` : "/login") };
  return <>{expired ? <ExpiredScreen {...props} secondary={<Button variant="secondary" size="lg" block onClick={() => navigate(authReturnPath(search.get("next")), { replace: true })}><ArrowClockwise size={18} aria-hidden="true" />再試行</Button>} /> : <SignedOutScreen {...props} />}{feedback.dialog}</>;
}
