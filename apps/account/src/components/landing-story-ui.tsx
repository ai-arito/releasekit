import { Heading } from "@astryxdesign/core/Heading";
import { ArrowDown, ArrowRight, CheckCircle, Question, SignIn } from "@phosphor-icons/react";
import { buttonClass } from "@service-arito/ui";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { CreatorPain, CreatorResolution } from "../lib/creator-stories";

export type LpTabOption = {
  readonly id: string;
  readonly label: string;
  readonly panelId: string;
  readonly prefix?: ReactNode;
};

export function LpTabs({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: readonly LpTabOption[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % options.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + options.length) % options.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = options.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const target = options[nextIndex]!;
    onChange(target.id);
    buttonRefs.current[nextIndex]?.focus();
  }

  return (
    <div className={className ? `lp-tablist ${className}` : "lp-tablist"} role="tablist" aria-label={label}>
      {options.map((option, index) => {
        const selected = option.id === value;
        return (
          <button
            key={option.id}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            id={`${option.panelId}-tab`}
            type="button"
            role="tab"
            className={`lp-tab${selected ? " is-selected" : ""}`}
            aria-selected={selected}
            aria-controls={option.panelId}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {option.prefix}
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function StoryPairBlock({
  pain,
  resolution,
  headingLevel = 3,
}: {
  pain: CreatorPain;
  resolution: CreatorResolution;
  headingLevel?: 3 | 4;
}) {
  return (
    <div className="lp-pair">
      <div className="lp-pair__pane lp-pair__pane--pain">
        <span className="lp-kicker lp-kicker--pain">
          <Question size={15} weight="bold" aria-hidden="true" />
          これを課題に感じてない？
        </span>
        <Heading level={headingLevel} className="lp-pair__title">{pain.question}</Heading>
        <p className="lp-pair__body">{pain.detail}</p>
        <p className="lp-pair__delta">
          <span className="lp-delta-badge">これまでは</span>
          <span>{pain.before}</span>
        </p>
      </div>

      <div className="lp-pair__bridge" aria-hidden="true">
        <ArrowRight className="lp-bridge-icon lp-bridge-icon--h" size={18} />
        <ArrowDown className="lp-bridge-icon lp-bridge-icon--v" size={18} />
      </div>

      <div className="lp-pair__pane lp-pair__pane--solve">
        <span className="lp-kicker lp-kicker--solve">
          <CheckCircle size={15} weight="bold" aria-hidden="true" />
          これで解決できるよ！
        </span>
        <Heading level={headingLevel} className="lp-pair__answer">{resolution.answer}</Heading>
        <p className="lp-pair__body">{resolution.mechanism}</p>
        <p className="lp-pair__delta lp-pair__delta--solve">
          <span className="lp-delta-badge lp-delta-badge--solve">これからは</span>
          <span>{resolution.after}</span>
        </p>
      </div>
    </div>
  );
}

export function LandingCallToAction({
  title,
  registerTo = "/register",
  loginTo = "/login",
  primaryLabel = "無料で始める",
}: {
  title: string;
  registerTo?: string;
  loginTo?: string;
  primaryLabel?: string;
}) {
  return (
    <section className="lp-cta" aria-labelledby="lp-cta-title">
      <Heading level={2} id="lp-cta-title">{title}</Heading>
      <p className="lp-cta__note">すべての機能を無料で利用できます。作品数やメンバー数の上限による課金はありません。</p>
      <div className="lp-actions">
        <Link className={buttonClass({ variant: "secondary", size: "lg" })} to={registerTo}>
          {primaryLabel}
          <ArrowRight size={18} aria-hidden="true" />
        </Link>
        <Link className={buttonClass({ variant: "ghost", size: "lg" })} to={loginTo}>
          <SignIn size={18} aria-hidden="true" />
          ログイン
        </Link>
      </div>
    </section>
  );
}
