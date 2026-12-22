import { Fragment, type ReactNode } from "react";
import { Link } from "react-router-dom";

type ListItem = { text: string; children: Block[] };

export type Block =
  | { kind: "heading"; level: 1 | 2 | 3 | 4; text: string; id: string }
  | { kind: "paragraph"; text: string }
  | { kind: "code"; code: string }
  | { kind: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { kind: "table"; header: string[]; rows: string[][] };

const LIST_ITEM = /^(\s*)([-*]|\d+\.)\s+(.*)$/u;
const FENCE = /^\s*```/u;
const HEADING = /^(#{1,4})\s+(.*)$/u;
const TABLE_RULE = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/u;

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/u, "").replace(/\|$/u, "").split("|").map((cell) => cell.trim());
}

export function normalizeHeadingSlug(text: string): string {
  return text.replace(/[`*]/gu, "").trim().replace(/\s+/gu, "-");
}

function headingId(text: string, used: Map<string, number>): string {
  const base = normalizeHeadingSlug(text);
  const count = used.get(base) ?? 0;
  used.set(base, count + 1);
  return count === 0 ? base : `${base}-${count + 1}`;
}

function parseList(lines: string[], start: number): { block: Block; next: number } {
  const baseIndent = indentOf(lines[start]!);
  const first = LIST_ITEM.exec(lines[start]!)!;
  const ordered = first[2] !== "-" && first[2] !== "*";
  const contentIndent = first[1]!.length + first[2]!.length + 1;
  const items: ListItem[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.trim() === "") {
      const following = lines[index + 1];
      if (following !== undefined && following.trim() !== "" && indentOf(following) > baseIndent && items.length > 0) { index += 1; continue; }
      break;
    }
    const match = LIST_ITEM.exec(line);
    const indent = indentOf(line);
    if (match && indent === baseIndent && (match[2] !== "-" && match[2] !== "*") !== ordered) break;
    if (match && indent === baseIndent) {
      items.push({ text: match[3]!, children: [] });
      index += 1;
      continue;
    }
    if (indent > baseIndent && items.length > 0) {
      const nested: string[] = [];
      while (index < lines.length) {
        const current = lines[index]!;
        if (current.trim() !== "" && indentOf(current) <= baseIndent) break;
        if (current.trim() === "" && (lines[index + 1] === undefined || indentOf(lines[index + 1]!) <= baseIndent)) break;
        nested.push(current.slice(Math.min(indentOf(current), contentIndent)));
        index += 1;
      }
      items[items.length - 1]!.children.push(...parseBlocks(nested, new Map()));
      continue;
    }
    break;
  }
  return { block: { kind: "list", ordered, start: ordered ? Number.parseInt(first[2]!, 10) : 1, items }, next: index };
}

function parseBlocks(lines: string[], usedIds: Map<string, number>): Block[] {
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.trim() === "") { index += 1; continue; }
    if (FENCE.test(line)) {
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !FENCE.test(lines[index]!)) { code.push(lines[index]!); index += 1; }
      index += 1;
      blocks.push({ kind: "code", code: code.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const text = heading[2]!.trim();
      blocks.push({ kind: "heading", level: heading[1]!.length as 1 | 2 | 3 | 4, text, id: headingId(text, usedIds) });
      index += 1;
      continue;
    }
    if (line.trimStart().startsWith("|") && lines[index + 1] !== undefined && TABLE_RULE.test(lines[index + 1]!)) {
      const header = tableCells(line);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && lines[index]!.trimStart().startsWith("|")) { rows.push(tableCells(lines[index]!)); index += 1; }
      blocks.push({ kind: "table", header, rows });
      continue;
    }
    if (LIST_ITEM.test(line)) {
      const { block, next } = parseList(lines, index);
      blocks.push(block);
      index = next;
      continue;
    }
    const paragraph: string[] = [line.trim()];
    index += 1;
    while (index < lines.length) {
      const current = lines[index]!;
      if (current.trim() === "" || FENCE.test(current) || HEADING.test(current) || LIST_ITEM.test(current) || current.trimStart().startsWith("|")) break;
      paragraph.push(current.trim());
      index += 1;
    }
    blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
  }
  return blocks;
}

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(source.replace(/\r\n?/gu, "\n").split("\n"), new Map());
}

function renderLink(label: ReactNode, href: string, key: number, docHref: (file: string) => string | null): ReactNode {
  const relative = /^\.\/([\w-]+)\.md(#.*)?$/u.exec(href);
  if (relative) {
    const page = docHref(relative[1]!);
    if (page) return <Link key={key} to={`${page}${relative[2] ?? ""}`}>{label}</Link>;
  }
  if (href.startsWith("#")) return <a key={key} href={href}>{label}</a>;
  if (/^https?:\/\//u.test(href) || (href.startsWith("/") && !href.startsWith("//"))) return <a key={key} href={href} target="_blank" rel="noreferrer">{label}</a>;
  return <Fragment key={key}>{label}</Fragment>;
}

const INLINE = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/gu;

function renderInline(text: string, docHref: (file: string) => string | null): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    if (match[1] !== undefined) nodes.push(<code key={key}>{match[1]}</code>);
    else if (match[2] !== undefined) nodes.push(<strong key={key}>{renderInline(match[2], docHref)}</strong>);
    else nodes.push(renderLink(renderInline(match[3]!, docHref), match[4]!, key, docHref));
    key += 1;
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function MarkdownBlocks({ blocks, docHref }: { blocks: readonly Block[]; docHref: (file: string) => string | null }) {
  return <>{blocks.map((block, index) => {
    switch (block.kind) {
      case "heading": {
        const Tag = `h${block.level}` as const;
        return <Tag key={index} id={block.id} tabIndex={block.level >= 2 ? -1 : undefined}>{renderInline(block.text, docHref)}</Tag>;
      }
      case "paragraph":
        return <p key={index}>{renderInline(block.text, docHref)}</p>;
      case "code":
        return <pre key={index} tabIndex={0}><code>{block.code}</code></pre>;
      case "table":
        return <div key={index} className="docs-table" tabIndex={0}><table>
          <thead><tr>{block.header.map((cell, column) => <th key={column} scope="col">{renderInline(cell, docHref)}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, column) => <td key={column}>{renderInline(cell, docHref)}</td>)}</tr>)}</tbody>
        </table></div>;
      case "list": {
        const items = block.items.map((item, itemIndex) => <li key={itemIndex}>
          {renderInline(item.text, docHref)}
          {item.children.length > 0 && <MarkdownBlocks blocks={item.children} docHref={docHref} />}
        </li>);
        return block.ordered ? <ol key={index} start={block.start}>{items}</ol> : <ul key={index}>{items}</ul>;
      }
    }
  })}</>;
}
