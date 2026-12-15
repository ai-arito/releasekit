import { Brand, buttonClass, ServiceGlyph } from "@service-arito/ui";
import { getService } from "@service-arito/brand";
import type { ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { LEGAL_CONTACT, OPERATOR, STATUS_PAGE_URL } from "../pages/public/legal-documents";
import {
  LANDING_SERVICES,
  serviceFromPathname,
  serviceLoginPath,
  serviceRegisterPath,
  type LandingService,
} from "../lib/landing-routes";
import { FeedbackButton } from "./feedback-button";
import { ChangelogButton } from "./changelog-button";

export { LANDING_SERVICES, type LandingService };

export function LandingLayout({
  children,
  showServiceStrip = false,
}: {
  children: ReactNode;
  showServiceStrip?: boolean;
}) {
  const { pathname } = useLocation();
  const currentService = serviceFromPathname(pathname);
  const loginTo = currentService ? serviceLoginPath(currentService) : "/login";
  const registerTo = currentService ? serviceRegisterPath(currentService) : "/register";

  return (
    <div className="lp">
      <a className="skip-link" href="#lp-main">本文へ移動</a>
      <header className="lp-header">
        <Link to="/" aria-label={getService("account").productName}><Brand service="account" /></Link>
        <nav className="lp-header__services" aria-label="サービス">
          {LANDING_SERVICES.map((id) => {
            const service = getService(id);
            return (
              <NavLink key={id} to={`/${id}`}>
                <ServiceGlyph icon={service.icon} size={16} />
                {service.name}
              </NavLink>
            );
          })}
        </nav>
        <nav className="lp-header__action" aria-label="アカウント">
          <Link className={buttonClass({ variant: "ghost" })} to={loginTo}>ログイン</Link>
          <Link className={buttonClass({ variant: "secondary" })} to={registerTo}>無料で始める</Link>
        </nav>
      </header>
      <main id="lp-main" className="lp-main" tabIndex={-1}>
        {showServiceStrip && (
          <nav className="lp-service-strip" aria-label="サービス切り替え">
            <NavLink to="/" end>すべて</NavLink>
            {LANDING_SERVICES.map((id) => {
              const service = getService(id);
              return (
                <NavLink key={id} to={`/${id}`}>
                  <ServiceGlyph icon={service.icon} size={15} />
                  {service.name}
                </NavLink>
              );
            })}
          </nav>
        )}
        {children}
      </main>
      <footer className="lp-footer">
        <span>運営: {OPERATOR}</span>
        <a href={`mailto:${LEGAL_CONTACT}`}>お問い合わせ</a>
        <a href={STATUS_PAGE_URL}>稼働状況</a>
        <Link to="/terms">利用規約</Link>
        <Link to="/privacy">プライバシー</Link>
        <Link to="/tokushoho">特定商取引法に基づく表記</Link>
        <FeedbackButton reporter={null} />
        <ChangelogButton />
      </footer>
    </div>
  );
}
