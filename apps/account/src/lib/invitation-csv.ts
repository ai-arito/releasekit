const EMAIL_HEADERS = new Set([
  "email", "emailaddress", "emails", "mail", "mailaddress",
  "メール", "メールアドレス", "メアド", "電子メール", "eメール", "ｅメール",
]);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

type CsvRow = { fields: string[]; line: number };

function parseCsvRows(source: string): CsvRow[] {
  const rows: CsvRow[] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let rowLine = 1;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (quoted) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        if (character === "\n") line += 1;
        field += character;
      }
      continue;
    }
    if (character === '"' && field.length === 0) {
      quoted = true;
    } else if (character === ",") {
      row.push(field);
      field = "";
    } else if (character === "\n") {
      row.push(field);
      rows.push({ fields: row, line: rowLine });
      row = [];
      field = "";
      line += 1;
      rowLine = line;
    } else if (character !== "\r") {
      field += character;
    }
  }
  if (quoted) throw new Error("CSVの引用符が閉じられていません。");
  row.push(field);
  rows.push({ fields: row, line: rowLine });
  return rows.filter(({ fields }) => fields.some((value) => value.trim().length > 0));
}

function normalizedHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]/gu, "");
}

export type InvitationCsvInvalidRow = {
  line: number;
  value: string;
};

export type InvitationCsvResult = {
  emails: string[];
  duplicateCount: number;
  invalidRows: InvitationCsvInvalidRow[];
};

const HEADER_HINT = "1行目に「email」または「メールアドレス」という見出しの列を用意するか、1列目にメールアドレスだけを並べてください。";

export function invitationEmailsFromCsv(source: string): InvitationCsvResult {
  const rows = parseCsvRows(source.replace(/^\uFEFF/u, ""));
  const firstRow = rows[0];
  if (!firstRow) throw new Error("CSVにメールアドレスがありません。");

  const headerIndex = firstRow.fields.findIndex((value) => EMAIL_HEADERS.has(normalizedHeader(value)));
  const hasHeader = headerIndex >= 0;
  if (!hasHeader && !EMAIL_PATTERN.test(firstRow.fields[0]?.normalize("NFKC").trim() ?? "")) {
    const headers = firstRow.fields.map((value) => value.trim()).filter(Boolean).slice(0, 5);
    throw new Error(`メールアドレスの列が見つかりません（1行目: ${headers.join("、")}）。${HEADER_HINT}`);
  }
  const emailColumn = hasHeader ? headerIndex : 0;
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const emails = new Set<string>();
  const invalidRows: InvitationCsvInvalidRow[] = [];
  let duplicateCount = 0;
  for (const { fields, line } of dataRows) {
    const value = fields[emailColumn]?.trim() ?? "";
    const email = value.normalize("NFKC").trim().toLowerCase();
    if (!email) continue;
    if (!EMAIL_PATTERN.test(email)) {
      invalidRows.push({ line, value });
    } else if (emails.has(email)) {
      duplicateCount += 1;
    } else {
      emails.add(email);
    }
  }

  if (emails.size > 100) throw new Error("一度に送信できる招待は100件までです。");
  return { emails: [...emails], duplicateCount, invalidRows };
}
