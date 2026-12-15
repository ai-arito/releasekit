import { Banner } from '@astryxdesign/core/Banner';
import { Avatar as AstryxAvatar } from '@astryxdesign/core/Avatar';
import { Children, isValidElement, type ButtonHTMLAttributes, type MouseEventHandler, type ReactNode } from "react";
import { Button as AstryxButton } from "@astryxdesign/core/Button";
import { IconButton as AstryxIconButton } from "@astryxdesign/core/IconButton";
import {
  getService,
  type ServiceIconName,
  type ServiceId,
} from "@service-arito/brand";
import outlines from "@service-arito/brand/icon-outlines.json" with { type: "json" };

/** Service mark drawn from the shared outline set (960-unit, y-up). */
export function ServiceGlyph({
  icon,
  size = 22,
}: {
  icon: ServiceIconName;
  size?: number;
}) {
  return (
    <svg
      className="service-glyph"
      width={size}
      height={size}
      viewBox="0 0 960 960"
      fill="currentColor"
      aria-hidden="true"
    >
      <path transform="matrix(1 0 0 -1 0 960)" d={outlines[icon].path} />
    </svg>
  );
}
export function Brand({
  service,
  compact = false,
  label,
  href,
  onClick,
}: {
  service: ServiceId;
  compact?: boolean;
  label?: string;
  href?: string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
}) {
  const item = getService(service);
  const customLabel = label?.trim() || undefined;
  const name = customLabel ?? (service === "account" ? item.productName : item.name);
  const content = (
    <>
      <ServiceGlyph icon={item.icon} />
      {!compact && <span>{name}</span>}
    </>
  );
  const props = {
    className: `brand${compact ? " brand--compact" : ""}`,
    "aria-label": compact ? name : undefined,
    title: customLabel,
  };
  return href ? (
    <a {...props} href={href} onClick={onClick}>
      {content}
    </a>
  ) : (
    <span {...props}>{content}</span>
  );
}
export type ButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "danger"
  | "danger-solid";
export type ButtonSize = "sm" | "md" | "lg";
/** Class list for a button-styled element (also for links that look like buttons). */
export function buttonClass({
  variant = "primary",
  size = "md",
  block = false,
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
} = {}): string {
  return `btn btn--${variant}${size === "md" ? "" : ` btn--${size}`}${block ? " btn--block" : ""}`;
}
export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  busy?: boolean;
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  /** Align the content to the start edge (menu rows). */
  start?: boolean;
  href?: string;
  target?: string;
  rel?: string;
};
function buttonLabel(children: ReactNode): string {
  return Children.toArray(children).map((child) => {
    if (typeof child === "string" || typeof child === "number") return String(child);
    if (!isValidElement<{ children?: ReactNode; "aria-hidden"?: boolean | "true" | "false" }>(child)) return "";
    if (child.props["aria-hidden"] === true || child.props["aria-hidden"] === "true") return "";
    return buttonLabel(child.props.children);
  }).join("");
}
const ASTRYX_BUTTON_VARIANT = {
  primary: "primary",
  secondary: "secondary",
  ghost: "ghost",
  danger: "ghost",
  "danger-solid": "destructive",
} as const;
/**
 * Primary: the one action to move forward. Secondary: alternatives, and every cancel.
 * Ghost: light actions in rows and toolbars. Danger: the entry to an irreversible action.
 * Danger-solid: only the confirm button of a confirmation dialog.
 */
export function Button({
  children,
  busy = false,
  disabled,
  className,
  style,
  variant = "primary",
  size = "md",
  block = false,
  start = false,
  ...props
}: ButtonProps) {
  return (
    <AstryxButton
      type="button"
      {...props}
      label={props["aria-label"] ?? buttonLabel(children)}
      variant={ASTRYX_BUTTON_VARIANT[variant]}
      size={size}
      style={{ height: `var(${size === "sm" ? "--ctl-h-sm" : size === "lg" ? "--ctl-h-lg" : "--ctl-h"})`, ...(block ? { width: "100%" } : {}), ...(start ? { justifyContent: "flex-start", textAlign: "start" } : {}), ...style }}
      className={`${buttonClass({ variant, size, block })}${className ? ` ${className}` : ""}`}
      isDisabled={disabled}
      isLoading={busy}
    >
      <span className="button-content">{children}</span>
    </AstryxButton>
  );
}
export type NoticeTone = "info" | "success" | "warning" | "danger";
/**
 * info: a request to check something or a step to take. warning: leaving it causes a loss.
 * success: done. danger: failures only. The text is always body colour; actions are text buttons.
 */
export function Notice({
  announce = false,
  children,
  tone = "info",
  title,
  icon,
  actions,
}: {
  announce?: boolean;
  children?: ReactNode;
  tone?: NoticeTone;
  title?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
}) {
  return <Banner status={tone === 'danger' ? 'error' : tone} title={title} description={children} icon={icon} endContent={actions} role={announce ? (tone === 'danger' ? 'alert' : 'status') : undefined} />;
}

export type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  ref?: React.Ref<HTMLButtonElement>;
  outlined?: boolean;
};
/** Icon-only action; the tap target is always --hit. */
export function IconButton({
  label,
  outlined = false,
  className,
  style,
  children,
  disabled,
  ...props
}: IconButtonProps) {
  return (
    <AstryxIconButton
      type="button"
      {...props}
      label={label}
      icon={children}
      isDisabled={disabled}
      variant={outlined ? "secondary" : "ghost"}
      style={{ width: "var(--hit)", height: "var(--hit)", ...style }}
      className={`icon-btn${outlined ? " icon-btn--outlined" : ""}${className ? ` ${className}` : ""}`}
    />
  );
}
export type AvatarSize = "sm" | "md" | "lg" | "xl";
/**
 * Two-letter initials. Latin names take the capitalised first letters of the first two words
 * (Kai Tanaka → KT) or the first two letters of a single word (Noa → No); other names take the
 * first two characters with spaces removed (宮下 彩 → 宮下).
 */
export function avatarInitials(name: string): string {
  const normalized = name.normalize("NFKC").trim();
  const words = normalized.split(/\s+/);
  if (/^[A-Za-z0-9]/.test(normalized) && words.length > 1)
    return `${[...words[0]!][0]}${[...words[1]!][0]}`.toUpperCase();
  return [...normalized.replace(/\s+/g, "")].slice(0, 2).join("");
}
/** Tone 1–8 from the display name: NFKC, then FNV-1a 32-bit, modulo 8. The same name gets the same tone everywhere. */
export function avatarTone(name: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(name.normalize("NFKC"))) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash % 8) + 1;
}
/** People are round; circles and works use `square` (25%). An image always replaces the initials. */
export function Avatar({
  name,
  src,
  size = "sm",
  square = false,
}: {
  name: string;
  src?: string | null;
  size?: AvatarSize;
  square?: boolean;
}) {
  return <AstryxAvatar aria-hidden="true" tooltip={false} name={[...avatarInitials(name)].join(' ')} src={src ?? undefined} alt="" size={({ sm: 32, md: 40, lg: 60, xl: 96 } as const)[size]} className={`avatar avatar--${size}`} style={{ width: `var(--avatar-${size})`, height: `var(--avatar-${size})` }} shape={square ? 'rounded' : 'circle'} />;
}

/** An icon in the same box as an avatar (e.g. 「サークル全体」), so text in lists starts at the same position. */
export function AvatarIcon({
  icon,
  size = "sm",
}: {
  icon: ReactNode;
  size?: AvatarSize;
  square?: boolean;
}) {
  return (
    <span className={`avatar-icon avatar--${size}`} aria-hidden="true">{icon}</span>
  );
}
