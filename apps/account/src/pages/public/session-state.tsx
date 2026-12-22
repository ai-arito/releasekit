import { explicitOverviewReturnPath } from "../../../shared/account-types";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Button, ExpiredScreen, SignedOutScreen } from "@service-arito/ui";
import { ArrowClockwise } from "@phosphor-icons/react";
import { parseAuthReturnPath } from "../../../shared/auth-return-path";
import { useFeedback } from "../../components/feedback-button";
export function SessionStatePage({ expired = false }: { expired?: boolean }) {
  const navigate = useNavigate(); const [search] = useSearchParams();
  const feedback = useFeedback(null);
  const rawNext = expired ? search.get("next") : null;
  const parsedNext = rawNext !== null ? parseAuthReturnPath(rawNext) : null;
  const next = parsedNext !== null ? explicitOverviewReturnPath(parsedNext) : null;
  const props = { service: "account" as const, termsHref: "/terms", privacyHref: "/privacy", supportHref: "/app/support?from=account", onFeedback: feedback.show, onPrimary: () => navigate(next ? `/login?next=${encodeURIComponent(next)}` : "/login") };
  return <>{expired ? <ExpiredScreen {...props} secondary={<Button variant="secondary" size="lg" block onClick={() => navigate(next ?? "/app", { replace: true })}><ArrowClockwise size={18} aria-hidden="true" />再試行</Button>} /> : <SignedOutScreen {...props} />}{feedback.dialog}</>;
}
