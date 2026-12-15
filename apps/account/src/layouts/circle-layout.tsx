import { useCircleNavigation } from "../context/navigation-context";
import { Outlet, useLocation, useParams } from "react-router-dom";
import { LoadingScreen, PageScopeContext } from "../components/ui";
import type { CircleDetail } from "../lib/types";

export type CircleOutletContext = { circle: CircleDetail };

export function CircleLayout() {
  const { known: circle } = useCircleNavigation();
  const { circleId } = useParams();
  const workPage = /\/works\/[^/]+\/?$/.test(useLocation().pathname);
  if (!circle || circle.id !== circleId) return <LoadingScreen label="サークルを読み込んでいます" />;
  return (
    <PageScopeContext.Provider value={workPage ? null : circle.name}>
      <Outlet key={circle.id} context={{ circle } satisfies CircleOutletContext} />
    </PageScopeContext.Provider>
  );
}
