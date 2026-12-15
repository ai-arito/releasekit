import type { Bindings, AuthenticationMethod, OAuthProvider } from "../types";

export type LoginNotificationInput = {
  email: string;
  authenticationMethod: AuthenticationMethod;
  userAgent: string;
  ipAddress: string;
  occurredAt: number;
};

const authenticationMethodLabels: Record<AuthenticationMethod, string> = {
  passkey: "パスキー",
  google: "Google",
  discord: "Discord",
  github: "GitHub",
  email: "メールのログインリンク",
};

const emailSubjects = {
  registration: "メールアドレスを確認してください",
  emailChange: "新しいメールアドレスを確認してください",
  emailChangeNotice: "メールアドレス変更の申請がありました",
  emailChanged: "メールアドレスが変更されました",
  emailChangeReverted: "メールアドレスを元に戻しました",
  emailChangeRevertedFromOld: "メールアドレスが変更前のアドレスに戻されました",
  emailChangeRestored: "メールアドレスの変更をやり直しました",
  passkeyAddCode: "パスキー追加の確認コード",
  login: "ログイン通知",
  passkeyAdded: "パスキーが追加されました",
  identityLinked: "外部アカウントが連携されました",
  emailLogin: "ログインリンク",
  accountDeletionRequested: "アカウントの削除を申請しました",
  accountRestored: "アカウントの削除を取り消しました",
} as const;

const loginDateFormatter = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function withParticle(name: string, particle: string): string {
  return /[\x21-\x7e]$/u.test(name) ? `${name} ${particle}` : `${name}${particle}`;
}

function formatDateTime(timestamp: number): string {
  const parts: Record<string, string> = {};
  for (const part of loginDateFormatter.formatToParts(new Date(timestamp))) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}:${parts.second}（日本時間）`;
}

type EmailRow = { label: string; value: string };

type EmailContent = {
  title: string;
  preheader: string;
  rows: ReadonlyArray<EmailRow>;
  action: { label: string; url: string };
  warning?: string;
  note?: string;
};

const fontFamily = "Inter,system-ui,sans-serif";

const mailColors = {
  bg: "#f0f0f0",
  surface: "#ffffff",
  surface2: "#f5f5f5",
  ink: "#111111",
  ink2: "#4d4d4d",
  rule: "#e2e2e2",
  ring: "#d4d4d4",
  buttonBg: "#111111",
  buttonFg: "#ffffff",
} as const;

function renderRows(rows: ReadonlyArray<EmailRow>): string {
  const body = rows.map((row, index) => {
    const border = index === 0 ? "" : `border-top:1px solid ${mailColors.rule};`;
    return `<tr><td width="104" style="width:104px;padding:12px 12px 12px 16px;color:${mailColors.ink2};font-family:${fontFamily};font-size:13px;line-height:1.5;vertical-align:top;${border}">${escapeHtml(row.label)}</td><td style="padding:12px 16px 12px 0;color:${mailColors.ink};font-family:${fontFamily};font-size:13px;font-weight:500;line-height:1.5;word-break:break-word;vertical-align:top;${border}">${escapeHtml(row.value).replaceAll("\n", "<br>")}</td></tr>`;
  }).join("");
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;border:1px solid ${mailColors.ring};border-radius:8px;border-collapse:separate;border-spacing:0;">${body}</table>`;
}

function renderEmailHtml(content: EmailContent): string {
  const block = (html: string) => `<tr><td style="padding:24px 0 0;">${html}</td></tr>`;
  const actionHtml = `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="border-collapse:separate;"><tr><td bgcolor="${mailColors.buttonBg}" style="background:${mailColors.buttonBg};border-radius:8px;"><a href="${escapeHtml(content.action.url)}" style="display:inline-block;padding:0 20px;color:${mailColors.buttonFg};font-family:${fontFamily};font-size:14px;font-weight:600;line-height:40px;text-decoration:none;">${escapeHtml(content.action.label)}</a></td></tr></table>`;
  const warningHtml = content.warning
    ? block(`<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${mailColors.surface2}" style="width:100%;background:${mailColors.surface2};border:1px solid ${mailColors.ring};border-radius:12px;border-collapse:separate;"><tr><td width="16" style="width:16px;padding:13px 0 12px 16px;vertical-align:top;"><div style="width:14px;height:14px;border:1px solid ${mailColors.ink};border-radius:50%;color:${mailColors.ink};font-family:${fontFamily};font-size:10px;font-weight:700;line-height:14px;text-align:center;">!</div></td><td style="padding:12px 16px 12px 12px;color:${mailColors.ink};font-family:${fontFamily};font-size:13px;line-height:1.6;">${escapeHtml(content.warning)}</td></tr></table>`)
    : "";
  const noteHtml = content.note
    ? block(`<p style="margin:0;color:${mailColors.ink2};font-family:${fontFamily};font-size:12px;line-height:1.6;">${escapeHtml(content.note)}</p>`)
    : "";
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${escapeHtml(content.title)} | account.arito</title>
</head>
<body style="margin:0;padding:0;background:${mailColors.bg};color:${mailColors.ink};font-family:${fontFamily};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(content.preheader)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${mailColors.bg}" style="width:100%;background:${mailColors.bg};">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${mailColors.surface}" style="width:100%;max-width:536px;background:${mailColors.surface};border:1px solid ${mailColors.ring};border-radius:12px;border-collapse:separate;">
          <tr>
            <td style="padding:32px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;">
                <tr><td style="color:${mailColors.ink};font-family:${fontFamily};font-size:16px;font-weight:600;line-height:1.4;">account<span style="color:${mailColors.ink2};font-weight:500;">.arito</span></td></tr>
                ${block(`<h1 style="margin:0;color:${mailColors.ink};font-family:${fontFamily};font-size:24px;font-weight:600;line-height:1.35;">${escapeHtml(content.title)}</h1>`)}
                ${block(renderRows(content.rows))}
                ${block(actionHtml)}
                ${warningHtml}
                ${noteHtml}
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function renderEmailText(content: EmailContent): string {
  const rows = content.rows.map((row) => `${row.label}: ${row.value}`).join("\n");
  const trailing = [content.warning, content.note].filter((value) => value !== undefined).join("\n");
  return `${content.title}

${rows}

${content.action.label}:
${content.action.url}${trailing ? `\n\n${trailing}` : ""}`;
}

function renderEmail(content: EmailContent): { html: string; text: string } {
  return { html: renderEmailHtml(content), text: renderEmailText(content) };
}

function operatingSystemName(userAgent: string): string {
  if (/iPad/u.test(userAgent)) return "iPadOS";
  if (/iPhone|iPod/u.test(userAgent)) return "iOS";
  if (/Android/u.test(userAgent)) return "Android";
  if (/CrOS/u.test(userAgent)) return "ChromeOS";
  if (/Macintosh|Mac OS X/u.test(userAgent)) return "macOS";
  if (/Windows/u.test(userAgent)) return "Windows";
  if (/Linux/u.test(userAgent)) return "Linux";
  return "不明なOS";
}

const browserMatchers: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: "Microsoft Edge", pattern: /Edg(?:A|iOS)?\/(\d+)/u },
  { name: "Opera", pattern: /OPR\/(\d+)/u },
  { name: "Samsung Internet", pattern: /SamsungBrowser\/(\d+)/u },
  { name: "Google Chrome", pattern: /(?:Chrome|CriOS)\/(\d+)/u },
  { name: "Firefox", pattern: /(?:Firefox|FxiOS)\/(\d+)/u },
  { name: "Safari", pattern: /Version\/(\d+).+Safari\//u },
];

export function browserName(userAgent: string): string | null {
  return browserMatchers.find(({ pattern }) => pattern.test(userAgent))?.name ?? null;
}

export function formatBrowserSummary(userAgent: string): string {
  const browser = browserMatchers.find(({ pattern }) => pattern.test(userAgent));
  const version = browser?.pattern.exec(userAgent)?.[1];
  const browserName = browser && version ? `${browser.name} ${version}` : "不明なブラウザ";
  return `${browserName} (${operatingSystemName(userAgent)})`;
}

export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  const local = email.slice(0, at);
  if (local.length <= 3) return `${local.slice(0, 1)}***${email.slice(at)}`;
  return `${local.slice(0, local.length <= 6 ? 2 : 3)}***${local.slice(-1)}${email.slice(at)}`;
}

export function renderLoginNotificationEmail(
  input: LoginNotificationInput,
  securitySettingsUrl: string,
): { html: string; text: string } {
  return renderEmail({
    title: "ログイン通知",
    preheader: `${input.email} へのログインがありました。`,
    rows: [
      { label: "日時", value: formatDateTime(input.occurredAt) },
      { label: "認証方法", value: authenticationMethodLabels[input.authenticationMethod] },
      { label: "ブラウザ", value: formatBrowserSummary(input.userAgent) },
      { label: "IP アドレス", value: input.ipAddress },
    ],
    action: { label: "端末を確認", url: securitySettingsUrl },
    warning: "心当たりがなければ、「端末を確認」からその端末をログアウトしてください。",
  });
}

export type SecurityChangeNotificationInput = {
  email: string;
  change:
    | { kind: "passkey_added"; passkeyName: string; addedWithEmailCode: boolean }
    | { kind: "identity_linked"; provider: OAuthProvider; providerEmail: string };
  userAgent: string;
  ipAddress: string;
  occurredAt: number;
};

export function renderSecurityChangeNotificationEmail(
  input: SecurityChangeNotificationInput,
  securitySettingsUrl: string,
): { html: string; text: string; title: string } {
  const change = input.change.kind === "passkey_added"
    ? {
      title: emailSubjects.passkeyAdded,
      preheader: `${input.email} に新しいパスキーが追加されました。`,
      rows: [
        { label: "パスキー名", value: input.change.passkeyName },
        { label: "本人確認", value: input.change.addedWithEmailCode ? "メールの確認コード" : "登録済みのパスキー" },
      ],
      warning: input.change.addedWithEmailCode
        ? "メールの確認コードで本人確認して追加されました。心当たりがなければ、登録済みのパスキーでログインし、このパスキーを削除してください。"
        : "心当たりがなければ、追加された方法を削除してください。",
    }
    : {
      title: emailSubjects.identityLinked,
      preheader: `${input.email} に ${authenticationMethodLabels[input.change.provider]} アカウントが連携されました。`,
      rows: [
        { label: "連携先", value: authenticationMethodLabels[input.change.provider] },
        { label: "アカウント", value: input.change.providerEmail },
      ],
      warning: "心当たりがなければ、連携を解除してください。",
    };
  const content = renderEmail({
    title: change.title,
    preheader: change.preheader,
    rows: [
      { label: "日時", value: formatDateTime(input.occurredAt) },
      ...change.rows,
      { label: "ブラウザ", value: formatBrowserSummary(input.userAgent) },
      { label: "IP アドレス", value: input.ipAddress },
    ],
    action: { label: "ログイン方法を確認", url: securitySettingsUrl },
    warning: change.warning,
  });
  return { ...content, title: change.title };
}

export function renderRegistrationEmail(email: string, url: string): { html: string; text: string } {
  return renderEmail({
    title: "メールアドレスを確認",
    preheader: "メールアドレスを確認して、account.arito の登録を続けてください。",
    rows: [
      { label: "メール", value: email },
      { label: "有効期限", value: "30分" },
    ],
    action: { label: "メールアドレスを確認", url },
    note: "心当たりがなければ破棄してください。",
  });
}

export function renderEmailLoginEmail(email: string, url: string, serviceName: string | null): { html: string; text: string } {
  return renderEmail({
    title: "ログインリンク",
    preheader: `${withParticle(serviceName ?? "account.arito", "にログインするためのリンクです。")}`,
    rows: [
      ...(serviceName ? [{ label: "ログイン先", value: serviceName }] : []),
      { label: "メール", value: email },
      { label: "有効期限", value: "15分・1回のみ" },
    ],
    action: { label: "ログイン", url },
    note: "心当たりがなければ破棄してください。",
  });
}

export function renderEmailChangeEmail(email: string, url: string): { html: string; text: string } {
  return renderEmail({
    title: "新しいメールアドレスを確認",
    preheader: `${email} へのメールアドレス変更を確認してください。`,
    rows: [
      { label: "新しいアドレス", value: email },
      { label: "有効期限", value: "30分" },
    ],
    action: { label: "変更を確認", url },
    note: "心当たりがなければ破棄してください。現在のアドレスは変わりません。",
  });
}

export const EMAIL_CHANGE_REVERT_DAYS = 7;

const supportContact = "account.arito のページ下部の「不具合の報告・ご意見」";

export function renderEmailChangeNoticeEmail(
  currentEmail: string,
  newEmail: string,
  cancelUrl: string,
): { html: string; text: string } {
  return renderEmail({
    title: "メールアドレス変更の申請",
    preheader: `${currentEmail} から ${newEmail} への変更が申請されました。`,
    rows: [
      { label: "新しいアドレス", value: newEmail },
      { label: "確定するまで", value: "新しいアドレスで30分以内に確認されると、変更が確定します" },
    ],
    action: { label: "変更を取り消す", url: cancelUrl },
    warning: `心当たりがなければ、このリンクから取り消してください。変更が確定したあとも${EMAIL_CHANGE_REVERT_DAYS}日間は、同じリンクから元のアドレスに戻せます。取り消す・戻すと、すべての端末からログアウトします。`,
  });
}

export type EmailChangedNotificationInput = {
  oldEmail: string;
  newEmail: string;
  occurredAt: number;
  revertExpiresAt: number;
};

export function renderEmailChangedEmail(input: EmailChangedNotificationInput, revertUrl: string): { html: string; text: string } {
  return renderEmail({
    title: emailSubjects.emailChanged,
    preheader: `account.arito のメールアドレスが ${maskEmail(input.newEmail)} に変更されました。`,
    rows: [
      { label: "日時", value: formatDateTime(input.occurredAt) },
      { label: "変更前", value: input.oldEmail },
      { label: "変更後", value: maskEmail(input.newEmail) },
      { label: "元に戻せる期限", value: formatDateTime(input.revertExpiresAt) },
    ],
    action: { label: "元のアドレスに戻す", url: revertUrl },
    warning: `心当たりがなければ、期限までにこのリンクから元のアドレスに戻してください。戻すと、すべての端末からログアウトします。そのあと、登録済みのパスキーでログインし、心当たりのないパスキーがあれば削除してください。戻してから${EMAIL_CHANGE_REVERT_DAYS}日間は、メールの確認コードでパスキーを追加できません。パスキーでログインできる端末がないときは、${supportContact}からご連絡ください。`,
  });
}

export type EmailChangeRevertedNotificationInput = {
  restoredEmail: string;
  removedEmail: string;
  occurredAt: number;
  restoreExpiresAt: number;
};

export function renderEmailChangeRevertedEmail(input: EmailChangeRevertedNotificationInput, loginUrl: string): { html: string; text: string } {
  return renderEmail({
    title: emailSubjects.emailChangeReverted,
    preheader: `account.arito のメールアドレスを ${maskEmail(input.restoredEmail)} に戻しました。`,
    rows: [
      { label: "日時", value: formatDateTime(input.occurredAt) },
      { label: "戻したアドレス", value: maskEmail(input.restoredEmail) },
      { label: "外したアドレス", value: maskEmail(input.removedEmail) },
    ],
    action: { label: "ログイン", url: loginUrl },
    warning: `変更前のアドレスに届いたリンクから、メールアドレスを元に戻しました。すべての端末からログアウトしています。安全のため、これから${EMAIL_CHANGE_REVERT_DAYS}日間は、メールの確認コードでパスキーを追加できません。心当たりがなければ、${supportContact}からご連絡ください。`,
  });
}

export function renderEmailChangeRevertedFromOldEmail(input: EmailChangeRevertedNotificationInput, restoreUrl: string): { html: string; text: string } {
  return renderEmail({
    title: emailSubjects.emailChangeRevertedFromOld,
    preheader: `account.arito のメールアドレスが、変更前の ${maskEmail(input.restoredEmail)} に戻されました。`,
    rows: [
      { label: "日時", value: formatDateTime(input.occurredAt) },
      { label: "戻されたアドレス", value: maskEmail(input.restoredEmail) },
      { label: "外されたアドレス", value: input.removedEmail },
      { label: "戻し直せる期限", value: formatDateTime(input.restoreExpiresAt) },
    ],
    action: { label: "パスキーで確認して戻し直す", url: restoreUrl },
    warning: `変更前のアドレスに届いたリンクから、メールアドレスが元に戻され、すべての端末からログアウトしました。あなたが戻したのでなければ、変更前のアドレスを第三者が使っているおそれがあります。期限までにこのリンクを開き、登録済みのパスキーで本人確認すると、このアドレスに戻し直せます。戻し直した変更は、変更前のアドレスからは元に戻せません。パスキーがないときは、${supportContact}からご連絡ください。`,
  });
}

export type EmailChangeRestoredNotificationInput = {
  restoredEmail: string;
  removedEmail: string;
  occurredAt: number;
};

export function renderEmailChangeRestoredEmail(input: EmailChangeRestoredNotificationInput, securitySettingsUrl: string): { html: string; text: string } {
  return renderEmail({
    title: emailSubjects.emailChangeRestored,
    preheader: `account.arito のメールアドレスを ${maskEmail(input.restoredEmail)} に戻し直しました。`,
    rows: [
      { label: "日時", value: formatDateTime(input.occurredAt) },
      { label: "戻し直したアドレス", value: maskEmail(input.restoredEmail) },
      { label: "外したアドレス", value: maskEmail(input.removedEmail) },
    ],
    action: { label: "ログイン方法を確認", url: securitySettingsUrl },
    warning: `元に戻されたメールアドレスの変更を、登録済みのパスキーで本人確認してやり直しました。この変更は、変更前のアドレスからは元に戻せません。ほかの端末からログアウトし、AI やアプリへの許可を取り消しています。心当たりがなければ、${supportContact}からご連絡ください。`,
  });
}

export type PasskeyAddCodeEmailInput = {
  email: string;
  code: string;
  userAgent: string;
  ipAddress: string;
  occurredAt: number;
};

export const PASSKEY_ADD_CODE_TTL_MINUTES = 10;

export function renderPasskeyAddCodeEmail(input: PasskeyAddCodeEmailInput, securitySettingsUrl: string): { html: string; text: string } {
  return renderEmail({
    title: emailSubjects.passkeyAddCode,
    preheader: `パスキーを追加するための確認コードは ${input.code} です。`,
    rows: [
      { label: "確認コード", value: input.code },
      { label: "有効期限", value: `${PASSKEY_ADD_CODE_TTL_MINUTES}分` },
      { label: "日時", value: formatDateTime(input.occurredAt) },
      { label: "ブラウザ", value: formatBrowserSummary(input.userAgent) },
      { label: "IP アドレス", value: input.ipAddress },
    ],
    action: { label: "端末を確認", url: securitySettingsUrl },
    warning: "このコードを誰にも伝えないでください。心当たりがなければ、コードは入力せず、ログイン中の端末を確認してください。",
  });
}

export type AccountDeletionNotificationInput = {
  email: string;
  userAgent: string;
  ipAddress: string;
  occurredAt: number;
};

export function renderAccountDeletionRequestedEmail(
  input: AccountDeletionNotificationInput & { deletesAt: number },
  loginUrl: string,
): { html: string; text: string } {
  return renderEmail({
    title: emailSubjects.accountDeletionRequested,
    preheader: `${formatDateTime(input.deletesAt)}にアカウントを削除します。それまでにログインすると取り消せます。`,
    rows: [
      { label: "申請日時", value: formatDateTime(input.occurredAt) },
      { label: "削除予定", value: formatDateTime(input.deletesAt) },
      { label: "ブラウザ", value: formatBrowserSummary(input.userAgent) },
      { label: "IP アドレス", value: input.ipAddress },
    ],
    action: { label: "ログインして取り消す", url: loginUrl },
    warning: "削除予定日時までにログインし、表示される画面で「削除を取り消してログイン」を押すと、アカウントを元に戻せます。心当たりがなければ、すぐにログインして取り消してください。",
  });
}

export function renderAccountRestoredEmail(
  input: AccountDeletionNotificationInput & { authenticationMethod: AuthenticationMethod },
  securitySettingsUrl: string,
): { html: string; text: string } {
  return renderEmail({
    title: emailSubjects.accountRestored,
    preheader: `${input.email} の削除申請を取り消し、ログインしました。`,
    rows: [
      { label: "日時", value: formatDateTime(input.occurredAt) },
      { label: "認証方法", value: authenticationMethodLabels[input.authenticationMethod] },
      { label: "ブラウザ", value: formatBrowserSummary(input.userAgent) },
      { label: "IP アドレス", value: input.ipAddress },
    ],
    action: { label: "端末を確認", url: securitySettingsUrl },
    warning: "心当たりがなければ、「端末を確認」からその端末をログアウトし、パスキーを確認してください。",
  });
}

export type InvitationEmailInput = {
  to: string;
  circleName: string;
  inviterName: string;
  url: string;
  expiresAt: number | null;
  grantLines: readonly string[];
};

export function renderInvitationEmail(input: InvitationEmailInput): { html: string; text: string } {
  return renderEmail({
    title: `${input.circleName}への招待`,
    preheader: `${input.inviterName}さんから、account.arito のサークル「${input.circleName}」へ招待されています。`,
    rows: [
      { label: "サークル", value: input.circleName },
      { label: "招待した人", value: `${input.inviterName}さん` },
      { label: "できること", value: input.grantLines.length > 1 ? input.grantLines.map((line) => `・${line}`).join("\n") : input.grantLines.join("") },
      { label: "有効期限", value: input.expiresAt === null ? "無期限" : formatDateTime(input.expiresAt) },
    ],
    action: { label: "招待を確認", url: input.url },
    note: "account.arito は、サークルと作品、メンバーの権限をまとめて管理するためのアカウントです。招待を確認する画面で、参加するかどうかを選べます。心当たりがなければ、このメールは破棄してください。",
  });
}

async function send(env: Bindings, input: { to: string; subject: string; html: string; text: string }): Promise<void> {
  await env.EMAIL.send({
    to: input.to,
    from: { email: env.EMAIL_FROM, name: "account.arito" },
    subject: input.subject,
    html: input.html,
    text: input.text,
  });
}

export async function sendRegistrationEmail(env: Bindings, email: string, url: string): Promise<void> {
  const content = renderRegistrationEmail(email, url);
  await send(env, {
    to: email,
    subject: `${emailSubjects.registration} | account.arito`,
    html: content.html,
    text: content.text,
  });
}

export async function sendEmailLoginEmail(env: Bindings, email: string, url: string, serviceName: string | null): Promise<void> {
  const content = renderEmailLoginEmail(email, url, serviceName);
  await send(env, {
    to: email,
    subject: `${serviceName ? withParticle(serviceName, "の") : ""}${emailSubjects.emailLogin} | account.arito`,
    html: content.html,
    text: content.text,
  });
}

export async function sendEmailChangeEmail(env: Bindings, email: string, url: string): Promise<void> {
  const content = renderEmailChangeEmail(email, url);
  await send(env, {
    to: email,
    subject: `${emailSubjects.emailChange} | account.arito`,
    html: content.html,
    text: content.text,
  });
}

export async function sendEmailChangeNoticeEmail(
  env: Bindings,
  currentEmail: string,
  newEmail: string,
  cancelUrl: string,
): Promise<void> {
  const content = renderEmailChangeNoticeEmail(currentEmail, newEmail, cancelUrl);
  await send(env, {
    to: currentEmail,
    subject: `${emailSubjects.emailChangeNotice} | account.arito`,
    html: content.html,
    text: content.text,
  });
}

export async function sendEmailChangedEmail(env: Bindings, input: EmailChangedNotificationInput, revertUrl: string): Promise<void> {
  const content = renderEmailChangedEmail(input, revertUrl);
  await send(env, {
    to: input.oldEmail,
    subject: `${emailSubjects.emailChanged} | account.arito`,
    html: content.html,
    text: content.text,
  });
}

export async function sendEmailChangeRevertedEmail(env: Bindings, input: EmailChangeRevertedNotificationInput, restoreUrl: string): Promise<void> {
  const loginUrl = new URL("/login", env.APP_ORIGIN).toString();
  const restored = renderEmailChangeRevertedEmail(input, loginUrl);
  const removed = renderEmailChangeRevertedFromOldEmail(input, restoreUrl);
  await Promise.all([
    send(env, {
      to: input.restoredEmail,
      subject: `${emailSubjects.emailChangeReverted} | account.arito`,
      html: restored.html,
      text: restored.text,
    }),
    send(env, {
      to: input.removedEmail,
      subject: `${emailSubjects.emailChangeRevertedFromOld} | account.arito`,
      html: removed.html,
      text: removed.text,
    }),
  ]);
}

export async function sendEmailChangeRestoredEmail(env: Bindings, input: EmailChangeRestoredNotificationInput): Promise<void> {
  const securitySettingsUrl = new URL("/app/account/security", env.APP_ORIGIN).toString();
  const content = renderEmailChangeRestoredEmail(input, securitySettingsUrl);
  await Promise.all([input.restoredEmail, input.removedEmail].map((to) => send(env, {
    to,
    subject: `${emailSubjects.emailChangeRestored} | account.arito`,
    html: content.html,
    text: content.text,
  })));
}

export async function sendPasskeyAddCodeEmail(env: Bindings, input: PasskeyAddCodeEmailInput): Promise<void> {
  const securitySettingsUrl = new URL("/app/account/security", env.APP_ORIGIN).toString();
  const content = renderPasskeyAddCodeEmail(input, securitySettingsUrl);
  await send(env, {
    to: input.email,
    subject: `${emailSubjects.passkeyAddCode} | account.arito`,
    html: content.html,
    text: content.text,
  });
}

export async function sendLoginNotificationEmail(env: Bindings, input: LoginNotificationInput): Promise<void> {
  const securitySettingsUrl = new URL("/app/account/security", env.APP_ORIGIN).toString();
  const content = renderLoginNotificationEmail(input, securitySettingsUrl);
  await send(env, {
    to: input.email,
    subject: `${emailSubjects.login} | account.arito`,
    html: content.html,
    text: content.text,
  });
}

export async function sendSecurityChangeNotificationEmail(
  env: Bindings,
  input: SecurityChangeNotificationInput,
): Promise<void> {
  const securitySettingsUrl = new URL("/app/account/security", env.APP_ORIGIN).toString();
  const content = renderSecurityChangeNotificationEmail(input, securitySettingsUrl);
  await send(env, {
    to: input.email,
    subject: `${content.title} | account.arito`,
    html: content.html,
    text: content.text,
  });
}

export async function sendInvitationEmail(env: Bindings, input: InvitationEmailInput): Promise<void> {
  const title = `${input.circleName}への招待`;
  const content = renderInvitationEmail(input);
  await send(env, {
    to: input.to,
    subject: `${title} | account.arito`,
    html: content.html,
    text: content.text,
  });
}

export async function sendAccountDeletionRequestedEmail(
  env: Bindings,
  input: AccountDeletionNotificationInput & { deletesAt: number },
): Promise<void> {
  const loginUrl = new URL("/login", env.APP_ORIGIN).toString();
  const content = renderAccountDeletionRequestedEmail(input, loginUrl);
  await send(env, {
    to: input.email,
    subject: `${emailSubjects.accountDeletionRequested} | account.arito`,
    html: content.html,
    text: content.text,
  });
}

export async function sendAccountRestoredEmail(
  env: Bindings,
  input: AccountDeletionNotificationInput & { authenticationMethod: AuthenticationMethod },
): Promise<void> {
  const securitySettingsUrl = new URL("/app/account/security", env.APP_ORIGIN).toString();
  const content = renderAccountRestoredEmail(input, securitySettingsUrl);
  await send(env, {
    to: input.email,
    subject: `${emailSubjects.accountRestored} | account.arito`,
    html: content.html,
    text: content.text,
  });
}
