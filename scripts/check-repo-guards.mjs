import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync, Visitor } from "oxc-parser";

const root = resolve(process.argv[2] ?? process.cwd());
const read = file => readFileSync(join(root, file), "utf8");

function fail(file, line, reason) {
  console.error(`${file}:${line}: ${reason}`);
  process.exitCode = 1;
}

function* files(dir) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const path = dir ? dir + "/" + entry.name : entry.name;
    if (entry.isDirectory()) yield* files(path);
    else yield path;
  }
}

function parse(file, source) {
  const { program, errors } = parseSync(file, source, { preserveParens: false, lang: file.endsWith(".ts") ? "ts" : "js" });
  if (errors.length) {
    fail(file, 1, `Fix invalid syntax: ${errors[0].message}`);
    return;
  }
  return program;
}

const lineAt = (text, offset) => text.slice(0, offset).split("\n").length;

function checkUpdates(file) {
  const source = read(file);
  const fragments = new Map();
  let manualEnd = 0;
  let reportedEnd = 0;
  function concat(left, right, separator = "") {
    return left.flatMap(a => right.map(b => a + separator + b));
  }
  function columns(node) {
    if (node.type === "ArrayExpression") return node.elements.map(item => item ? sql(item) : [""]);
    if (node.type === "Identifier") return fragments.get(node.name)?.columns;
  }
  function bind(id, value) {
    if (id.type !== "Identifier") return;
    const items = columns(value);
    fragments.set(id.name, items ? { columns: items } : { texts: sql(value) });
  }
  function sql(node) {
    if (node.type === "Literal") return [String(node.value)];
    if (node.type === "Identifier") return fragments.get(node.name)?.texts ?? ["?"];
    if (node.type === "ConditionalExpression") return [...new Set([...sql(node.consequent), ...sql(node.alternate)])];
    if (node.type === "BinaryExpression" && node.operator === "+") return concat(sql(node.left), sql(node.right));
    if (node.type === "CallExpression" && node.callee.property?.name === "join") {
      const items = columns(node.callee.object);
      const separator = node.arguments[0]?.value ?? ",";
      if (items?.length) return items.reduce((left, right) => concat(left, right, separator));
    }
    if (node.type !== "TemplateLiteral") return ["?"];
    return node.expressions.reduce((texts, expr, i) =>
      concat(texts, sql(expr)).map(text => text + node.quasis[i + 1].value.cooked), [node.quasis[0].value.cooked]);
  }
  function overwritesIgnored(query) {
    const text = query.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ").replace(/"status"|`status`/gi, "status");
    for (const update of text.matchAll(/\bUPDATE\s+error_issues\s+SET\s+([^;]*)/gi)) {
      const assignments = update[1];
      for (const match of assignments.matchAll(/(?:^|,)\s*status\s*=\s*/gi)) {
        const rhs = assignments.slice(match.index + match[0].length);
        if (!/^CASE\s+WHEN\s+status\s*=\s*'ignored'\s+THEN\s+(?:status\b|'ignored')/i.test(rhs)) return true;
      }
    }
    return false;
  }
  function check(node) {
    if (node.end <= manualEnd || node.end <= reportedEnd || !sql(node).some(overwritesIgnored)) return;
    reportedEnd = node.end;
    fail(file, lineAt(source, node.start), "Automatic error_issues updates must preserve ignored issues. Use status = CASE WHEN status = 'ignored' THEN status ELSE ? END.");
  }
  const program = parse(file, source);
  if (!program) return;
  new Visitor({
    FunctionDeclaration(node) {
      if (file === "packages/clip-core/src/sentry-issues-store.ts" && node.id?.name === "issueUpdateStatement") manualEnd = node.end;
    },
    VariableDeclarator(node) {
      if (node.init) bind(node.id, node.init);
    },
    AssignmentExpression(node) {
      if (node.operator === "=") bind(node.left, node.right);
      if (node.operator === "+=" && node.left.type === "Identifier") {
        const texts = concat(sql(node.left), sql(node.right));
        fragments.set(node.left.name, { texts });
        check(node.left);
      }
    },
    CallExpression: check,
    BinaryExpression: check,
    TemplateLiteral: check,
    Literal: check,
  }).visit(program);
}

for (const dir of ["packages/clip-core/src", "apps/clip/worker"]) {
  if (!existsSync(join(root, dir))) continue;
  for (const file of files(dir)) {
    if (file.endsWith(".ts")) checkUpdates(file);
  }
}

const handlers = [
  ["apps/account/worker/core/http.ts", "errorResponse"],
  ["apps/banner/worker/core/http.ts", "errorResponse"],
  ["apps/clip/worker/routes/browser.ts", "domainBrowser"],
  ["apps/li1/worker/index.ts", "app"],
];

for (const [file, target] of handlers) {
  const reason = "Missing transient D1 handling. Call transientD1Response or isTransientD1Error to return HTTP 503.";
  if (!existsSync(join(root, file))) {
    fail(file, 1, reason);
    continue;
  }
  const source = read(file);
  const program = parse(file, source);
  if (!program) continue;
  const helpers = new Set();
  let handler;
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration" && statement.source.value === "@service-arito/brand") {
      for (const spec of statement.specifiers) {
        if (["transientD1Response", "isTransientD1Error"].includes(spec.imported?.name)) helpers.add(spec.local.name);
      }
    }
    if (target === "errorResponse") {
      const fn = statement.declaration;
      if (fn?.type === "FunctionDeclaration" && fn.id?.name === target) handler = fn;
    } else {
      const call = statement.expression;
      if (call?.type === "CallExpression" && call.callee.object?.name === target && call.callee.property?.name === "onError") {
        handler = call.arguments[0];
      }
    }
  }
  if (!handler?.body) {
    fail(file, 1, reason);
    continue;
  }
  let nestedEnd = 0;
  let found = false;
  const skipNested = node => { nestedEnd = Math.max(nestedEnd, node.end); };
  new Visitor({
    FunctionDeclaration: skipNested,
    FunctionExpression: skipNested,
    ArrowFunctionExpression: skipNested,
    CallExpression(node) {
      if (node.start >= handler.body.start && node.start >= nestedEnd && helpers.has(node.callee.name) && node.arguments.length) found = true;
    },
  }).visit(handler);
  if (!found) fail(file, lineAt(source, handler.start), reason);
}

const property = node => node.key?.value ?? node.key?.name;
for (const app of readdirSync(join(root, "apps"), { withFileTypes: true })) {
  if (!app.isDirectory()) continue;
  const dir = "apps/" + app.name;
  for (const name of readdirSync(join(root, dir))) {
    if (!/^wrangler.*\.jsonc$/.test(name)) continue;
    const file = dir + "/" + name;
    const source = "(" + read(file) + "\n)";
    const program = parse(file, source);
    if (!program) continue;
    const config = program.body[0]?.expression;
    const env = config?.properties?.find(p => property(p) === "env")?.value;
    const scopes = [config, ...(env?.properties ?? []).map(p => p.value)];
    for (const scope of scopes) {
      for (const node of scope?.properties ?? []) {
        if (property(node) !== "containers") continue;
        if (node.value.type !== "ArrayExpression") {
          fail(file, lineAt(source, node.start), "Use an array for containers.");
          continue;
        }
        for (const entry of node.value.elements) {
          const grace = entry?.properties?.findLast(p => property(p) === "rollout_active_grace_period");
          const seconds = grace?.value.value;
          if (!Number.isInteger(seconds) || seconds <= 0 || seconds > 604800) {
            fail(file, lineAt(source, entry?.start ?? node.start), "Set rollout_active_grace_period to an integer from 1 to 604800 seconds above the processing timeout.");
          }
        }
      }
    }
  }
}

const runner = "scripts/formal-invariants/run.mjs";
const { KNOWN_COUNTEREXAMPLES } = await import(pathToFileURL(join(root, runner)));
if (!(KNOWN_COUNTEREXAMPLES instanceof Set) || KNOWN_COUNTEREXAMPLES.size !== 0) {
  const source = read(runner);
  fail(runner, lineAt(source, source.indexOf("KNOWN_COUNTEREXAMPLES")), "Fix the invariant and keep KNOWN_COUNTEREXAMPLES empty.");
}

const tracked = existsSync(join(root, ".git"))
  ? execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0")
  : files("");
for (const file of tracked) {
  if (/\.log$|(?:^|\/)(?:\.shared-ui-release|\.wrangler|node_modules|playwright-report|test-results)\/|^(?:apps|packages)\/[^/]+\/dist\//i.test(file)) {
    fail(file, 1, "Generated artifact. Remove it from the export or use git rm --cached and ignore it.");
  }
}
