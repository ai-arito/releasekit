import { Text } from '@astryxdesign/core/Text';
import { Checkbox, PermissionNotice, Surface, Tag } from '@service-arito/ui';
import { Plus } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { MAX_WORK_LOCALES, WORK_LANGUAGE_OPTIONS, workLanguageLabel } from "../../shared/work-languages";
import { useAccount } from "../context/account-context";
import { useAccountNavigation } from "../context/navigation-context";
import { useToast } from "../context/toast-context";
import { api, errorMessage, jsonBody } from "../lib/api";
import type { Work } from "../lib/types";
import { Button, FormModal, Modal, Notice } from "./ui";

const languageNames = new Intl.DisplayNames(["ja"], { type: "language" });

export function workLocaleDisplayName(locale: string): string {
  return workLanguageLabel(locale) ?? languageNames.of(locale) ?? locale;
}

export function resolveWorkLocales(
  settings: Work["languageSettings"] | null | undefined,
): { locales: string[]; primaryLocale: string } {
  if (settings && settings.locales.length > 0) {
    return { locales: settings.locales, primaryLocale: settings.primaryLocale || settings.locales[0]! };
  }
  return { locales: ["ja"], primaryLocale: "ja" };
}

export type WorkLocalesModalProps = {
  open: boolean;
  onClose: () => void;
  circleId: string;
  circleName?: string;
  roleLabelText?: string;
  workId: string;
  workName?: string;
  initialSettings?: Work["languageSettings"] | null;
  canUpdate: boolean;
  canManagePermissions?: boolean;
  onSaved?: (settings: NonNullable<Work["languageSettings"]>) => void | Promise<void>;
};

export function WorkLocalesModal({
  open,
  onClose,
  circleId,
  circleName,
  roleLabelText,
  workId,
  workName,
  initialSettings,
  canUpdate,
  canManagePermissions = false,
  onSaved,
}: WorkLocalesModalProps) {
  const { refresh } = useAccount();
  const { href } = useAccountNavigation();
  const { showToast } = useToast();
  const resolved = resolveWorkLocales(initialSettings);
  const [locales, setLocales] = useState<string[]>(resolved.locales);
  const [primaryLocale, setPrimaryLocale] = useState<string>(resolved.primaryLocale);
  const [loadedSettings, setLoadedSettings] = useState<Work["languageSettings"] | null>(initialSettings ?? null);
  const [loading, setLoading] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [choices, setChoices] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPickerOpen(false);
    setChoices([]);
    if (initialSettings && initialSettings.locales.length > 0) {
      const next = resolveWorkLocales(initialSettings);
      setLoadedSettings(initialSettings);
      setLocales(next.locales);
      setPrimaryLocale(next.primaryLocale);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void api<Work>(`/circles/${circleId}/works/${workId}`)
      .then((work) => {
        if (cancelled) return;
        const next = resolveWorkLocales(work.languageSettings);
        setLoadedSettings(work.languageSettings);
        setLocales(next.locales);
        setPrimaryLocale(next.primaryLocale);
      })
      .catch((caught) => {
        if (!cancelled) setError(errorMessage(caught));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, circleId, workId, initialSettings]);

  const saved = resolveWorkLocales(loadedSettings);
  const dirty = JSON.stringify(locales) !== JSON.stringify(saved.locales) || primaryLocale !== saved.primaryLocale;
  const addable = WORK_LANGUAGE_OPTIONS.filter((option) => !locales.includes(option.locale));

  function toggleChoice(locale: string, checked: boolean) {
    setChoices((current) => (checked ? [...current, locale] : current.filter((item) => item !== locale)));
    setError(null);
  }

  function applyChoices() {
    if (choices.length === 0) return;
    if (locales.length + choices.length > MAX_WORK_LOCALES) {
      setError(`使用する言語は${MAX_WORK_LOCALES}件まで設定できます。`);
      return;
    }
    const ordered = WORK_LANGUAGE_OPTIONS.map((option) => option.locale).filter((locale) => choices.includes(locale));
    setLocales((current) => [...current, ...ordered]);
    setPrimaryLocale((current) => current || ordered[0] || "ja");
    setChoices([]);
    setPickerOpen(false);
  }

  function removeLocale(locale: string) {
    const next = locales.filter((item) => item !== locale);
    setLocales(next);
    if (primaryLocale === locale) setPrimaryLocale(next[0] ?? "ja");
  }

  async function save() {
    if (locales.length === 0 || !primaryLocale) {
      setError("使用する言語を1つ以上選んでください。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ languageSettings: NonNullable<Work["languageSettings"]>; updatedAt: number }>(
        `/circles/${circleId}/works/${workId}/languages`,
        { method: "PUT", ...jsonBody({ primaryLocale, locales }) },
      );
      setLoadedSettings(result.languageSettings);
      showToast("作品の言語設定を保存しました。");
      await refresh();
      await onSaved?.(result.languageSettings);
      onClose();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (!canUpdate) {
    return (
      <Modal
        open={open}
        onClose={onClose}
        title="対応言語"
        description={workName}
        footer={<Button variant="secondary" onClick={onClose}>閉じる</Button>}
      >
        <div className="dialog-form">
          {circleName && (
            <PermissionNotice
              variant="inline"
              missingAction="作品の言語設定の変更"
              circleName={circleName}
              roleLabel={roleLabelText}
              manageHref={canManagePermissions ? href(`/app/circles/${circleId}/permissions`) : undefined}
            />
          )}
          <Surface padding={0} className="panel panel--clip" role="list" aria-label="使用する言語">
            {locales.map((locale) => (
              <div key={locale} className="row" role="listitem">
                <span className="row__main">
                  <Text as="span" type="body">
                    <span className="row__title">
                      {workLocaleDisplayName(locale)}
                      {primaryLocale === locale && <Tag tone="accent">基準</Tag>}
                    </span>
                  </Text>
                </span>
              </div>
            ))}
          </Surface>
        </div>
      </Modal>
    );
  }

  return (
    <FormModal
      open={open}
      onClose={onClose}
      title="対応言語"
      description={workName}
      submitLabel="保存"
      busy={busy}
      submitDisabled={loading || (!dirty && Boolean(loadedSettings))}
      onSubmit={() => void save()}
    >
      {error && <Notice announce tone="danger">{error}</Notice>}
      <div className="work-locales-modal__head">
        <Text as="span" type="supporting" className="num">{`${locales.length} / ${MAX_WORK_LOCALES}`}</Text>
        {!pickerOpen && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={loading || addable.length === 0 || locales.length >= MAX_WORK_LOCALES}
            onClick={() => { setChoices([]); setPickerOpen(true); }}
          >
            <Plus size={15} aria-hidden="true" />言語を追加
          </Button>
        )}
      </div>
      {pickerOpen && (
        <Surface padding={3} className="panel work-locales-modal__picker">
          <fieldset className="locale-options">
            <legend className="vh">追加する言語</legend>
            {addable.map((option) => (
              <Checkbox
                className="check"
                key={option.locale}
                checked={choices.includes(option.locale)}
                onChange={(event) => toggleChoice(option.locale, event.target.checked)}
              >
                <span className="check__text">{option.label}</span>
              </Checkbox>
            ))}
          </fieldset>
          <div className="work-locales-modal__picker-foot">
            <Button type="button" variant="ghost" size="sm" onClick={() => setPickerOpen(false)}>キャンセル</Button>
            <Button type="button" variant="secondary" size="sm" disabled={choices.length === 0} onClick={applyChoices}>
              {choices.length > 0 ? `${choices.length}件を追加` : "追加"}
            </Button>
          </div>
        </Surface>
      )}
      <Surface padding={0} className="panel panel--clip" role="list" aria-label="使用する言語">
        {locales.map((locale) => (
          <div key={locale} className="row" role="listitem">
            <span className="row__main">
              <Text as="span" type="body">
                <span className="row__title">
                  {workLocaleDisplayName(locale)}
                  {primaryLocale === locale && <Tag tone="accent">基準</Tag>}
                </span>
              </Text>
            </span>
            <span className="row__end">
              {primaryLocale !== locale && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setPrimaryLocale(locale)}>
                  基準にする
                </Button>
              )}
              {(locales.length > 1 || workLanguageLabel(locale) === null) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => removeLocale(locale)}
                  aria-label={`${workLocaleDisplayName(locale)}を外す`}
                >
                  外す
                </Button>
              )}
            </span>
          </div>
        ))}
      </Surface>
      <Text as="p" type="supporting" className="field__hint">
        バナーと更新履歴で共通して使われます。更新履歴で使用中の言語は外せません。
      </Text>
    </FormModal>
  );
}
