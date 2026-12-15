import { Heading } from "@astryxdesign/core/Heading";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { ServiceId } from "@service-arito/brand";
import { Modal } from "./modal.js";
import { Button } from "./primitives.js";
import { Tag } from "./content.js";

export type OnboardingStep = {
  title: string;
  description?: string;
  /** カード上部（約 60%）に表示する軽量な CSS / インライン SVG ミニ UI 図解（装飾扱い・aria-hidden="true"）。 */
  visual?: ReactNode;
  badge?: string;
  icon?: ReactNode;
};

export type OnboardingTourProps = {
  service: ServiceId;
  steps: readonly OnboardingStep[];
  /** 既定: `arito:onboarding:v1:${service}` */
  storageKey?: string;
  /** 外部からの再表示トリガー（アカウントメニューの「使い方ツアーを見る」など） */
  open?: boolean;
  onClose?: () => void;
  /** 初回自動起動の有効化（既定 true）。未ログイン・読み込み中は false を渡す。 */
  autoOpen?: boolean;
  /** モーダルタイトル（既定「はじめかたガイド」） */
  title?: string;
};

export function onboardingStorageKey(service: ServiceId): string {
  return `arito:onboarding:v1:${service}`;
}

function readCompleted(key: string): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeCompleted(key: string): void {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    /* ignore storage failures */
  }
}

export function OnboardingTour({
  service,
  steps,
  storageKey,
  open = false,
  onClose,
  autoOpen = true,
  title = "はじめかたガイド",
}: OnboardingTourProps) {
  const key = storageKey ?? onboardingStorageKey(service);
  const [autoVisible, setAutoVisible] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);

  useEffect(() => {
    if (!autoOpen || steps.length === 0) return;
    if (!readCompleted(key)) {
      setAutoVisible(true);
    }
  }, [autoOpen, key, steps.length]);

  const isOpen = (open || autoVisible) && steps.length > 0;

  useEffect(() => {
    if (isOpen) {
      setStepIndex(0);
    }
  }, [isOpen]);

  const finish = useCallback(() => {
    writeCompleted(key);
    setAutoVisible(false);
    onClose?.();
  }, [key, onClose]);

  if (!isOpen) return null;

  const clampedIndex = Math.min(stepIndex, steps.length - 1);
  const step = steps[clampedIndex]!;
  const isFirst = clampedIndex === 0;
  const isLast = clampedIndex === steps.length - 1;

  return (
    <Modal
      open={isOpen}
      onClose={finish}
      title={title}
      size="default"
      className="onboarding-modal"
      footer={
        <>
          <Button variant="ghost" className="modal__foot-start" onClick={finish}>
            スキップ
          </Button>
          {!isFirst && (
            <Button
              variant="secondary"
              onClick={() => setStepIndex((current) => Math.max(0, current - 1))}
            >
              戻る
            </Button>
          )}
          {isLast ? (
            <Button onClick={finish}>はじめる</Button>
          ) : (
            <Button
              onClick={() =>
                setStepIndex((current) => Math.min(steps.length - 1, current + 1))
              }
            >
              次へ
            </Button>
          )}
        </>
      }
    >
      <div className="onboarding-tour" data-onboarding-tour={service}>
        <div className={`onboarding-tour__card${step.visual ? " onboarding-tour__card--visual" : ""}`}>
          {step.visual && (
            <div className="onboarding-tour__visual" aria-hidden="true">
              {step.visual}
            </div>
          )}
          <div className="onboarding-tour__body">
            {!step.visual && (step.icon || step.badge) && (
              <div className="onboarding-tour__meta">
                {step.icon && (
                  <span className="onboarding-tour__icon" aria-hidden="true">
                    {step.icon}
                  </span>
                )}
                {step.badge && <Tag tone="outline">{step.badge}</Tag>}
              </div>
            )}
            <Heading level={3} className="onboarding-tour__title">
              {step.title}
            </Heading>
            {step.description && <p className="onboarding-tour__desc">{step.description}</p>}
          </div>
        </div>
        <div
          className="onboarding-tour__progress"
          role="group"
          aria-label={`ステップ ${clampedIndex + 1} / ${steps.length}`}
        >
          <div className="onboarding-tour__dots" aria-hidden="true">
            {steps.map((_, index) => (
              <span
                key={index}
                className={`onboarding-tour__dot${index === clampedIndex ? " is-current" : index < clampedIndex ? " is-done" : ""}`}
              />
            ))}
          </div>
          <span className="onboarding-tour__count num">
            {clampedIndex + 1} / {steps.length}
          </span>
        </div>
      </div>
    </Modal>
  );
}
