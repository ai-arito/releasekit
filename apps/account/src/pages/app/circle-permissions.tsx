import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { Checkbox } from '@service-arito/ui';
import { Switch } from '@service-arito/ui';
import { Surface, Tag, Input, PermissionNotice } from '@service-arito/ui';
import { CaretRight, MagnifyingGlass, Plus, ShieldCheck, Trash } from "@phosphor-icons/react";
import { AvatarIcon } from "@service-arito/ui";
import { useDeferredValue, useEffect, useId, useState } from "react";
import { useOutletContext } from "react-router-dom";
import { Button, ConfirmModal, EmptyState, Field, FormModal, LoadErrorNotice, Notice, PageHeader, Select, SkeletonCards } from "../../components/ui";
import type { CircleOutletContext } from "../../layouts/circle-layout";
import { api, errorMessage, jsonBody } from "../../lib/api";
import { useToast } from "../../context/toast-context";
import { roleLabel } from "../../lib/format";
import { isPermission, isVisiblePermission } from "../../../shared/permissions";
import {
  expandPermissionSelection,
  permissionDescription,
  permissionKeys,
  permissionGroupPresets,
  permissionLabel,
  permissionSections,
  requiredPermissionsFor,
  type PermissionSection,
} from "../../lib/permissions";
import type { PermissionGroup } from "../../lib/types";

const permissionHints: Readonly<Partial<Record<string, string>>> = {
  "circle.delete": "サークルの関連データも削除",
  "work.delete": "作品の関連データも削除",
  "clip.view": "エラーとプラグインの閲覧",
  "clip.manage": "エラー対応状況・プラグインの管理",
};

function selectedCount(section: PermissionSection, permissions: readonly string[]): number {
  return section.items.filter(([key]) => permissions.includes(key)).length;
}

export function CirclePermissionsPage() {
  const { circle } = useOutletContext<CircleOutletContext>();
  const [groups, setGroups] = useState<PermissionGroup[] | null>(null);
  const [editing, setEditing] = useState<PermissionGroup | "new" | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [permissions, setPermissions] = useState<string[]>([]);
  const [isDefault, setIsDefault] = useState(false);
  const [preset, setPreset] = useState("");
  const [activeSectionId, setActiveSectionId] = useState("all");
  const [permissionQuery, setPermissionQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const deferredQuery = useDeferredValue(permissionQuery.trim().toLocaleLowerCase("ja"));
  const { showToast } = useToast();
  const canManage = circle.permissions.includes("permission.manage");
  const idPrefix = useId();

  async function load() {
    try {
      setGroups(await api<PermissionGroup[]>(`/circles/${circle.id}/permission-groups`));
      setLoadError(null);
    } catch (caught) {
      setLoadError(errorMessage(caught));
    }
  }

  useEffect(() => { void load(); }, [circle.id]);

  function open(group?: PermissionGroup) {
    setEditing(group ?? "new");
    setName(group?.name ?? "");
    setDescription(group?.description ?? "");
    setPermissions(expandPermissionSelection(group?.permissions ?? []));
    setIsDefault(group?.default ?? false);
    setPreset("");
    setActiveSectionId("all");
    setPermissionQuery("");
    setDialogError(null);
    setDeleteConfirmOpen(false);
  }

  function applyPreset(key: string) {
    setPreset(key);
    const selected = permissionGroupPresets.find((item) => item.key === key);
    if (!selected) return;
    setPermissions(expandPermissionSelection(selected.permissions));
    if (!name) setName(selected.label);
  }

  async function save() {
    setBusy(true);
    setDialogError(null);
    try {
      const body = { name, description, permissions: expandPermissionSelection(permissions), default: isDefault };
      if (editing === "new") await api(`/circles/${circle.id}/permission-groups`, { method: "POST", ...jsonBody(body) });
      else if (editing) await api(`/circles/${circle.id}/permission-groups/${editing.id}`, { method: "PUT", ...jsonBody(body) });
      await load();
      setEditing(null);
      showToast(editing === "new" ? "権限グループを作成しました。" : "保存しました。");
    } catch (caught) {
      setDialogError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!editing || editing === "new") return;
    setBusy(true);
    try {
      await api(`/circles/${circle.id}/permission-groups/${editing.id}`, { method: "DELETE" });
      await load();
      setDeleteConfirmOpen(false);
      setEditing(null);
      showToast(`${editing.name}を削除しました。`);
    } catch (caught) {
      setDeleteConfirmOpen(false);
      setDialogError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  function requiredBy(permission: string): string[] {
    return permissions.filter((selected) => selected !== permission && requiredPermissionsFor(selected).includes(permission));
  }

  function togglePermission(permission: string, checked: boolean) {
    if (!checked && requiredBy(permission).length > 0) return;
    setPermissions((current) => checked
      ? expandPermissionSelection([...current, permission])
      : current.filter((item) => item !== permission));
  }

  function selectAll(section: PermissionSection) {
    setPermissions((current) => expandPermissionSelection([...current, ...section.items.map(([key]) => key)]));
  }

  function removeAll(section: PermissionSection) {
    const sectionKeys: ReadonlySet<string> = new Set(section.items.map(([key]) => key));
    setPermissions((current) => expandPermissionSelection(current.filter((permission) => !sectionKeys.has(permission))));
  }

  function selectSection(sectionId: string) {
    setActiveSectionId(sectionId);
    setPermissionQuery("");
  }

  const filteredSections = deferredQuery
    ? permissionSections
      .map((section) => ({
        ...section,
        items: section.items.filter(([key, label]) => [section.title, label, permissionDescription(key)]
          .some((value) => value.toLocaleLowerCase("ja").includes(deferredQuery))),
      }))
      .filter((section) => section.items.length > 0)
    : activeSectionId === "all"
      ? permissionSections
      : permissionSections.filter((section) => section.id === activeSectionId);

  const createButton = canManage ? <Button onClick={() => open()}><Plus size={16} aria-hidden="true" />権限グループを作成</Button> : undefined;
  if (!groups) {
    return <><PageHeader title="権限" action={createButton} />{loadError ? <LoadErrorNotice message={loadError} onRetry={() => void load()} /> : <SkeletonCards />}</>;
  }

  const editingGroup = editing && editing !== "new" ? editing : null;
  const visibleSelectedTotal = permissionKeys.filter((key) => permissions.includes(key)).length;
  return (
    <>
      <PageHeader title="権限" action={groups.length > 0 ? createButton : undefined} />
      {!canManage && <PermissionNotice missingAction="権限グループの管理" circleName={circle.name} roleLabel={roleLabel(circle.role)} />}
      {loadError && <LoadErrorNotice message={loadError} onRetry={() => void load()} />}
      <section className="section" aria-labelledby="permission-groups-title">
        <div className="section__head"><Heading level={2} id="permission-groups-title">権限グループ</Heading><span className="section__count">{groups.length}件</span></div>
        {groups.length === 0
          ? <EmptyState icon={<ShieldCheck size={24} />} label="権限グループはありません" action={createButton} />
          : <Surface padding={0} className="panel panel--clip">{groups.map((group) => {
            const visibleCount = group.permissions.filter((p) => isPermission(p) && isVisiblePermission(p)).length;
            const content = <>
              <AvatarIcon icon={<ShieldCheck size={16} />} size="md" />
              <span className="row__main">
                <Text as="span" type="body"><span className="row__title">{group.name}{group.system && <Tag tone="neutral">システム</Tag>}{group.default && <Tag tone="outline">標準</Tag>}</span></Text>
                <Text as="span" type="supporting"><span className="row__sub">{visibleCount}件の権限</span></Text>
              </span>
            </>;
            return canManage
              ? <button key={group.id} type="button" className="row row--button" onClick={() => open(group)}>{content}<CaretRight className="row__caret" size={16} aria-hidden="true" /></button>
              : <div key={group.id} className="row">{content}</div>;
          })}</Surface>}
        <Text as="p" type="supporting" className="section__note">オーナー・管理者の権限は、権限グループの設定に左右されません。</Text>
      </section>
      <FormModal open={Boolean(editing)} onClose={() => setEditing(null)} title={editing === "new" ? "権限グループを作成" : "権限グループを編集"} description={circle.name}
        size="lg" tall className="perm-modal" submitLabel={editing === "new" ? "作成" : "保存"} busy={busy} onSubmit={() => void save()}
        footerStart={editingGroup && !editingGroup.system ? <Button variant="danger" disabled={busy} onClick={() => { setDialogError(null); setDeleteConfirmOpen(true); }}>グループを削除</Button> : undefined}>
        <div className="perm-modal__details">
          {dialogError && <Notice announce tone="danger">{dialogError}</Notice>}
          <div className="perm__fields">
            {editing === "new"
              ? <Field label="ひな形">
                <Select label="ひな形" value={preset} onChange={applyPreset}>
                  <option value="">使わない</option>
                  {permissionGroupPresets.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                </Select>
              </Field>
              : editingGroup?.system && <div className="field"><span className="field__label">種類</span><span className="tags perm-modal__kind"><Tag tone="neutral">システム</Tag></span></div>}
            <Field label="グループ名"><Input className="input" required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} /></Field>
            <Field label="説明" optional><Input className="input" maxLength={300} value={description} onChange={(event) => setDescription(event.target.value)} /></Field>
          </div>
          <Switch label="参加時に自動で付ける" value={isDefault} onChange={setIsDefault} />
        </div>
        <div className="perm">
          <nav className="perm__nav" aria-label="権限カテゴリ">
            <button type="button" className={`perm__navitem${activeSectionId === "all" ? " is-current" : ""}`} aria-current={activeSectionId === "all" ? "true" : undefined} onClick={() => selectSection("all")}>すべて<span className="perm__count">{visibleSelectedTotal} / {permissionKeys.length}</span></button>
            {permissionSections.map((section) => <button type="button" key={section.id} className={`perm__navitem${activeSectionId === section.id ? " is-current" : ""}`} aria-current={activeSectionId === section.id ? "true" : undefined} onClick={() => selectSection(section.id)}>{section.title}<span className="perm__count">{selectedCount(section, permissions)} / {section.items.length}</span></button>)}
          </nav>
          <div className="perm__main">
            <div className="perm__search">
              <span className="input-icon"><MagnifyingGlass size={16} aria-hidden="true" /><Input className="input" type="search" value={permissionQuery} onChange={(event) => setPermissionQuery(event.target.value)} placeholder="権限を検索" aria-label="権限を検索" /></span>
            </div>
            {filteredSections.length === 0
              ? <p className="perm__empty" role="status">「{permissionQuery.trim()}」に一致する権限はありません。</p>
              : filteredSections.map((section) => {
                const count = selectedCount(section, permissions);
                const fullSection = permissionSections.find((item) => item.id === section.id) ?? section;
                return (
                  <section className="perm__group" key={section.id} aria-labelledby={`${idPrefix}-${section.id}`}>
                    <div className="perm__grouphead">
                      <Heading level={3} id={`${idPrefix}-${section.id}`}>{section.title}</Heading>
                      <span className="section__count">{selectedCount(fullSection, permissions)} / {fullSection.items.length} を許可</span>
                      {!deferredQuery && <span className="perm__groupactions">
                        <Button variant="ghost" size="sm" disabled={count === section.items.length} onClick={() => selectAll(section)}>すべて許可</Button>
                        <Button variant="ghost" size="sm" disabled={count === 0} onClick={() => removeAll(section)}>すべて外す</Button>
                      </span>}
                    </div>
                    <fieldset className="perm__items">
                      <legend className="vh">{section.title}の権限</legend>
                      {section.items.map(([key, label]) => {
                        const dependencies = requiredBy(key);
                        const requiredNote = dependencies.length > 0 ? `${dependencies.slice(0, 2).map(permissionLabel).join("、")}${dependencies.length > 2 ? `ほか${dependencies.length - 2}件` : ""}に必要です` : null;
                        const noteId = `${idPrefix}-${key}-note`;
                        return <Checkbox className={`check${dependencies.length > 0 ? " is-locked" : ""}`} title={permissionHints[key]} key={key}  aria-label={label} aria-describedby={requiredNote ? noteId : undefined} checked={permissions.includes(key)} disabled={dependencies.length > 0} onChange={(event) => togglePermission(key, event.target.checked)}>

                          <span className="check__text" aria-hidden="true">{label}{requiredNote && <span className="check__sub" id={noteId}>{requiredNote}</span>}</span>
                        </Checkbox>;
                      })}
                    </fieldset>
                  </section>
                );
              })}
          </div>
        </div>
      </FormModal>
      <ConfirmModal open={deleteConfirmOpen} onClose={() => setDeleteConfirmOpen(false)} title={`${editingGroup?.name ?? "権限グループ"}を削除しますか？`} confirmLabel="削除" danger busy={busy} onConfirm={() => void remove()}>
        <ul className="impacts">
          <li><ShieldCheck size={16} aria-hidden="true" /><span>割り当て済みのメンバーと招待から、このグループの権限がなくなります。</span></li>
          <li><Trash size={16} aria-hidden="true" /><span>削除したグループは元に戻せません。</span></li>
        </ul>
      </ConfirmModal>
    </>
  );
}
