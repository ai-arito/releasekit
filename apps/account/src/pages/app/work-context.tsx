import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { Checkbox, PermissionNotice, Surface, Tag, Input, UploadProgress } from '@service-arito/ui';
import { Image as ImageIcon, PencilSimple, Plus, Trash } from "@phosphor-icons/react";
import { useAccountNavigation, useCircleNavigation } from "../../context/navigation-context";
import { WorkServiceCards } from "../../components/work-summaries";
import { useNavigationGuard, useUnsavedChanges } from "@service-arito/ui";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useOutletContext, useParams } from "react-router-dom";
import { Avatar, Button, ConfirmModal, Field, FormModal, LoadErrorNotice, LoadingScreen, Notice, Section } from "../../components/ui";
import { ImageUpload, useStagedImage } from "../../components/image-upload";
import { useAccount } from "../../context/account-context";
import { useToast } from "../../context/toast-context";
import type { CircleOutletContext } from "../../layouts/circle-layout";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { roleLabel } from "../../lib/format";
import type { Work } from "../../lib/types";
import { MAX_WORK_LOCALES, WORK_LANGUAGE_OPTIONS, workLanguageLabel } from "../../../shared/work-languages";
import { resolveWorkLocales, workLocaleDisplayName as languageName } from "../../components/work-locales-modal";

const LANGUAGES_ANCHOR = "languages";

export function WorkContextPage() {
  const { circle } = useOutletContext<CircleOutletContext>();
  const { href, returnTo, context } = useAccountNavigation();
  const { work: selectedWork } = useCircleNavigation();
  const { refresh } = useAccount();
  const location = useLocation();
  const { workId } = useParams();
  const preloadedWork = context?.circleId === circle.id && selectedWork?.id === workId ? selectedWork : null;
  const initialLang = resolveWorkLocales(preloadedWork?.languageSettings);
  const [work, setWork] = useState<Work | null>(preloadedWork);
  const [error, setError] = useState<string | null>(null);
  const [locales, setLocales] = useState<string[]>(initialLang.locales);
  const [primaryLocale, setPrimaryLocale] = useState(initialLang.primaryLocale);
  const [addOpen, setAddOpen] = useState(false);
  const [localeChoices, setLocaleChoices] = useState<string[]>([]);
  const [localeError, setLocaleError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [languagesSaved, setLanguagesSaved] = useState(false);
  const landOnLanguages = returnTo?.service === "logset" || location.hash === `#${LANGUAGES_ANCHOR}`;
  const landed = useRef(false);
  const [busy, setBusy] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [name, setName] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);
  const stagedIcon = useStagedImage();
  const { showToast } = useToast();
  const { confirm } = useNavigationGuard();
  const navigate = useNavigate();
  const savedLang = resolveWorkLocales(work?.languageSettings);
  useUnsavedChanges(Boolean(work && (JSON.stringify(locales) !== JSON.stringify(savedLang.locales) || primaryLocale !== savedLang.primaryLocale)));
  useUnsavedChanges(Boolean(work && editOpen && (name !== work.name || stagedIcon.image)));
  const canUpdate = circle.permissions.includes("work.update");
  const canDelete = circle.permissions.includes("work.delete");

  async function load() {
    if (!workId) return;
    try {
      const next = await api<Work>(`/circles/${circle.id}/works/${workId}`);
      const nextLang = resolveWorkLocales(next.languageSettings);
      setWork(next);
      setLocales(nextLang.locales);
      setPrimaryLocale(nextLang.primaryLocale);
      setError(null);
    }
    catch (caught) { setError(errorMessage(caught)); }
  }
  useEffect(() => {
    landed.current = false;
    setLanguagesSaved(false);
    setSaveError(null);
    setError(null);
    if (preloadedWork) {
      const nextLang = resolveWorkLocales(preloadedWork.languageSettings);
      setWork(preloadedWork);
      setLocales(nextLang.locales);
      setPrimaryLocale(nextLang.primaryLocale);
    } else {
      setWork(null);
      void load();
    }
  }, [circle.id, workId]);
  useEffect(() => {
    if (!work || !landOnLanguages || landed.current) return;
    landed.current = true;
    const section = document.getElementById(LANGUAGES_ANCHOR);
    if (!section) return;
    section.scrollIntoView({ block: "start" });
    section.focus({ preventScroll: true });
  }, [work, landOnLanguages]);

  function openEditor() {
    if (!work) return;
    setName(work.name); stagedIcon.clear(); setDialogError(null); setEditOpen(true);
  }
  const closeEditor = () => confirm(() => { stagedIcon.clear(); setEditOpen(false); });
  function openDelete() {
    setEditOpen(false); setDialogError(null); setDeleteConfirm(""); setDeleteOpen(true);
  }
  function closeDelete() {
    setDeleteOpen(false); setDeleteConfirm(""); setDialogError(null); setEditOpen(true);
  }

  async function saveWork() {
    if (!work) return;
    setBusy(true); setDialogError(null);
    try {
      let saved = work;
      if (stagedIcon.image) {
        const icon = stagedIcon.image;
        const result = await api<{ iconUrl: string }>(`/circles/${circle.id}/works/${work.id}/icon`, { method: "PUT", headers: { "Content-Type": icon.type }, body: icon });
        saved = { ...saved, iconUrl: result.iconUrl };
        setWork(saved);
        stagedIcon.clear();
      }
      await api(`/circles/${circle.id}/works/${work.id}`, { method: "PUT", ...jsonBody({ name }) });
      setWork({ ...saved, name });
      setEditOpen(false);
      showToast("保存しました。");
      await refresh();
    } catch (caught) { setDialogError(errorMessage(caught)); } finally { setBusy(false); }
  }

  async function removeWork() {
    if (!work) return;
    setBusy(true); setDialogError(null);
    try {
      await api(`/circles/${circle.id}/works/${work.id}`, { method: "DELETE", ...jsonBody({ confirmName: deleteConfirm }) });
      setDeleteOpen(false);
      showToast(`${work.name}を削除しました。`);
      await refresh();
      navigate(`/app/circles/${circle.id}/works`, { replace: true });
    } catch (caught) { setDialogError(errorMessage(caught)); } finally { setBusy(false); }
  }

  function openLocalePicker() {
    setLocaleChoices([]); setLocaleError(null); setAddOpen(true);
  }

  function toggleLocaleChoice(locale: string, checked: boolean) {
    setLocaleChoices((current) => checked ? [...current, locale] : current.filter((item) => item !== locale));
    setLocaleError(null);
  }

  function addLocales() {
    if (localeChoices.length === 0) {
      setLocaleError("追加する言語を選んでください。");
      return;
    }
    if (locales.length + localeChoices.length > MAX_WORK_LOCALES) {
      setLocaleError(`使用する言語は${MAX_WORK_LOCALES}件まで設定できます。あと${MAX_WORK_LOCALES - locales.length}件選べます。`);
      return;
    }
    const added = WORK_LANGUAGE_OPTIONS.map((option) => option.locale).filter((locale) => localeChoices.includes(locale));
    setLocales((current) => [...current, ...added]);
    setPrimaryLocale((current) => current || added[0] || "");
    setLanguagesSaved(false);
    setAddOpen(false);
  }

  function removeLocale(locale: string) {
    const next = locales.filter((item) => item !== locale);
    setLocales(next);
    setLanguagesSaved(false);
    if (primaryLocale === locale) setPrimaryLocale(next[0] ?? "");
  }

  async function saveLanguages() {
    if (!workId || locales.length === 0 || !primaryLocale) {
      setSaveError("使用する言語を1つ以上選んでください。");
      return;
    }
    setBusy(true);
    setSaveError(null);
    try {
      const result = await api<{ languageSettings: Work["languageSettings"]; updatedAt: number }>(
        `/circles/${circle.id}/works/${workId}/languages`,
        { method: "PUT", ...jsonBody({ primaryLocale, locales }) },
      );
      setWork((current) => current ? {
        ...current,
        languageSettings: result.languageSettings,
        updatedAt: result.updatedAt,
      } : current);
      setLanguagesSaved(true);
      showToast("作品の言語設定を保存しました。");
      await refresh();
    } catch (caught) {
      setSaveError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  if (error) return <LoadErrorNotice message={error} onRetry={() => void load()} />;
  if (!work) return <LoadingScreen label="作品を読み込んでいます" />;

  const languagesDirty = JSON.stringify(locales) !== JSON.stringify(savedLang.locales) || primaryLocale !== savedLang.primaryLocale;
  const canSaveLanguages = languagesDirty || !work.languageSettings;
  const addableLanguages = WORK_LANGUAGE_OPTIONS.filter((option) => !locales.includes(option.locale));

  return (
    <>
      <div className="page-head work-identity">
        <Avatar name={work.name} src={work.iconUrl} size="lg" square />
        <div className="page-head__title"><Heading level={1}>{work.name}</Heading></div>
        {canUpdate && <div className="page-head__actions"><Button variant="secondary" onClick={openEditor}><PencilSimple size={16} aria-hidden="true" />編集</Button></div>}
      </div>
      {!canUpdate && (
        <PermissionNotice
          variant="inline"
          missingAction="作品の編集・言語設定の変更"
          circleName={circle.name}
          roleLabel={roleLabel(circle.role)}
          manageHref={circle.permissions.includes("permission.manage") ? href(`/app/circles/${circle.id}/permissions`) : undefined}
        />
      )}
      <Section title="サービス">
        <WorkServiceCards circle={circle} work={work} />
      </Section>
      <Section id={LANGUAGES_ANCHOR} title="言語" count={`${locales.length} / ${MAX_WORK_LOCALES}`} className={landOnLanguages ? "work-languages work-languages--landed" : "work-languages"}
        action={canUpdate ? <Button variant="secondary" size="sm" onClick={openLocalePicker} disabled={addableLanguages.length === 0 || locales.length >= MAX_WORK_LOCALES}><Plus size={16} aria-hidden="true" />言語を追加</Button> : undefined}>
        {saveError && <Notice announce tone="danger">{saveError}</Notice>}
        {returnTo && languagesSaved && !languagesDirty && <Notice tone="success">
          <span className="work-languages__saved">言語設定を保存しました。<a className="link" href={returnTo.href}>{returnTo.name}（{returnTo.productName}）へ戻る</a></span>
        </Notice>}
        {locales.length > 0
          ? <Surface padding={0} className="panel panel--clip" role="list" aria-label="使用する言語">
            {locales.map((locale) => (
              <div key={locale} className="row" role="listitem">
                <span className="row__main">
                  <Text as="span" type="body"><span className="row__title">{languageName(locale)}{primaryLocale === locale && <Tag tone="accent">基準</Tag>}</span></Text>
                  {workLanguageLabel(locale) === null && <Text as="span" type="supporting"><span className="row__sub">選べる言語の一覧にないため、保存する前に外してください。</span></Text>}
                </span>
                {canUpdate && <span className="row__end">
                  {primaryLocale !== locale && <Button variant="ghost" size="sm" onClick={() => { setPrimaryLocale(locale); setLanguagesSaved(false); }}>基準にする</Button>}
                  {(locales.length > 1 || workLanguageLabel(locale) === null) && <Button variant="ghost" size="sm" onClick={() => removeLocale(locale)} aria-label={`${languageName(locale)}を外す`}>外す</Button>}
                </span>}
              </div>
            ))}
          </Surface>
          : <Text as="p" type="supporting" className="muted">未設定</Text>}
        <Text as="p" type="supporting" className="section__note">バナーは登録した言語だけで使えます。基準言語は更新履歴のすべてのエントリに必要で、更新履歴で使っている言語は外せません。</Text>
        {canUpdate && <div className="section__foot"><Button busy={busy} disabled={!canSaveLanguages} onClick={() => void saveLanguages()}>保存</Button></div>}
      </Section>
      <FormModal open={addOpen} onClose={() => setAddOpen(false)} title="言語を追加" submitLabel={<><Plus size={16} aria-hidden="true" />{localeChoices.length > 0 ? `${localeChoices.length}件を追加` : "追加"}</>} submitDisabled={localeChoices.length === 0} onSubmit={addLocales}>
        <p className="field__hint">追加は未保存です。作品の「言語」で保存すると反映されます。</p>
        <fieldset className="locale-options">
          <legend className="vh">追加する言語</legend>
          {addableLanguages.map((option) => (
            <Checkbox className="check" key={option.locale}  checked={localeChoices.includes(option.locale)} onChange={(event) => toggleLocaleChoice(option.locale, event.target.checked)}>

              <span className="check__text">{option.label}</span>
            </Checkbox>
          ))}
        </fieldset>
        {localeError && <span className="field__error" role="alert">{localeError}</span>}
      </FormModal>
      <FormModal open={editOpen} onClose={closeEditor} title="作品を編集" submitLabel="保存" busy={busy} onSubmit={() => void saveWork()}>
        {dialogError && <Notice announce tone="danger">{dialogError}</Notice>}
        <div className="avatar-editor"><Avatar name={work.name} src={stagedIcon.previewUrl ?? work.iconUrl} size="xl" square /><ImageUpload disabled={busy} onError={setDialogError} onCrop={stagedIcon.stage}><ImageIcon size={16} aria-hidden="true" />アイコンを変更</ImageUpload></div>
        {busy && stagedIcon.image && <UploadProgress label="作品アイコンをアップロード中" />}
        <Field label="作品名"><Input className="input" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></Field>
        {canDelete && <><hr className="work-delete-rule" />
          <Button type="button" variant="danger" className="work-delete" onClick={openDelete}>作品を削除</Button></>}
      </FormModal>
      <ConfirmModal open={deleteOpen} onClose={closeDelete} title={`${work.name}を削除しますか？`} confirmLabel="削除" danger busy={busy} disabled={deleteConfirm !== work.name} error={dialogError} onConfirm={() => void removeWork()}>
        <ul className="impacts"><li><Trash size={16} aria-hidden="true" /><span>この作品のリンク・バナー・更新履歴・クリップのデータも削除され、元に戻せません。</span></li></ul>
        <Field label="確認のため作品名を入力">
          <Input className="input" value={deleteConfirm} onChange={(event) => setDeleteConfirm(event.target.value)} autoComplete="off" />
        </Field>
      </ConfirmModal>
    </>
  );
}
