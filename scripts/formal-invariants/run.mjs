#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkModel } from "./engine.mjs";

import accountLifecycle from "./models/account-lifecycle.mjs";
import workLanguages from "./models/work-languages.mjs";
import authAndRbac from "./models/auth-and-rbac.mjs";
import authTokens from "./models/auth-tokens.mjs";
import oauthIntegrations from "./models/oauth-integrations.mjs";
import clipSymbols from "./models/clip-symbols.mjs";
import clipIngest from "./models/clip-ingest.mjs";
import li1Schedule from "./models/li1-schedule.mjs";
import bannerMedia from "./models/banner-media.mjs";
import logsetPublish from "./models/logset-publish.mjs";

export const SYNC_COMMIT = "60e9f7c5fdf16d174cf7f1674b01442e9e23f61f";

export const ALL_MODELS = [
  accountLifecycle,
  workLanguages,
  authAndRbac,
  authTokens,
  oauthIntegrations,
  clipSymbols,
  clipIngest,
  li1Schedule,
  bannerMedia,
  logsetPublish,
];

// Findings confirmed against real code at SYNC_COMMIT (Findings stay findings).
// Any COUNTEREXAMPLE outside this set is treated as a regression and fails the run.
export const KNOWN_COUNTEREXAMPLES = new Set([
  "I1.grace",
  "I1.generation",
  "I1.orphan",
  "I2.locale",
  "I6-queued",
  "I6-live",
  "I7-stored",
  "I7-ignore",
  "I8-origin",
  "I8-write",
  "I9-available",
  "I9-expiry",
  "I10-snapshot",
]);

function parseArgs(argv) {
  const opts = { json: false, strict: false, filter: null, mermaidDir: null, showMermaid: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") opts.json = true;
    else if (arg === "--strict") opts.strict = true;
    else if (arg === "--mermaid") {
      opts.showMermaid = true;
      if (argv[i + 1] && !argv[i + 1].startsWith("--")) opts.mermaidDir = argv[++i];
    } else if (arg === "--model" && argv[i + 1]) {
      opts.filter = argv[++i].toLowerCase();
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/formal-invariants/run.mjs [--model <filter>] [--json] [--strict] [--mermaid [dir]]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function selectModels(filter) {
  if (!filter) return ALL_MODELS;
  const f = filter.toLowerCase();
  const exactOrPrefix = ALL_MODELS.filter(
    m => m.id.toLowerCase() === f || m.id.toLowerCase().startsWith(f + "-") || m.domain.toLowerCase() === f,
  );
  if (exactOrPrefix.length) return exactOrPrefix;
  return ALL_MODELS.filter(m => m.id.toLowerCase().includes(f) || m.domain.toLowerCase().includes(f));
}

function run() {
  const opts = parseArgs(process.argv.slice(2));
  const selected = selectModels(opts.filter);

  if (!selected.length) {
    console.error(`No models matched filter: ${opts.filter}`);
    process.exit(2);
  }

  const reports = selected.map(spec => ({
    id: spec.id,
    domain: spec.domain,
    title: spec.title,
    codeRefs: spec.codeRefs,
    assumptions: spec.assumptions,
    result: checkModel(spec),
  }));

  if (opts.mermaidDir) {
    mkdirSync(opts.mermaidDir, { recursive: true });
    for (const r of reports) {
      writeFileSync(resolve(opts.mermaidDir, `${r.id}.mmd`), r.result.mermaid + "\n", "utf8");
    }
  }

  let totalStates = 0;
  let totalTransitions = 0;
  let provedCount = 0;
  let knownCounterexamples = 0;
  let unexpectedCounterexamples = [];
  let truncatedModels = [];
  let uncaughtMutants = [];
  let resolvedKnownFindings = [];

  for (const r of reports) {
    totalStates += r.result.exploredStates;
    totalTransitions += r.result.exploredTransitions;
    if (r.result.truncated) truncatedModels.push(r.id);

    for (const inv of r.result.invariants) {
      if (inv.status === "PROVED") {
        provedCount++;
        if (KNOWN_COUNTEREXAMPLES.has(inv.id)) resolvedKnownFindings.push(inv.id);
      } else if (inv.status === "COUNTEREXAMPLE") {
        if (KNOWN_COUNTEREXAMPLES.has(inv.id)) knownCounterexamples++;
        else unexpectedCounterexamples.push({ model: r.id, inv });
      }
    }
    for (const m of r.result.mutantChecks) {
      if (!m.caught) uncaughtMutants.push({ model: r.id, mutant: m.name, target: m.targetInvariantId });
    }
  }

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          syncCommit: SYNC_COMMIT,
          summary: {
            models: reports.length,
            totalStates,
            totalTransitions,
            provedCount,
            knownCounterexamples,
            unexpectedCounterexamples: unexpectedCounterexamples.map(x => ({
              model: x.model,
              id: x.inv.id,
              steps: x.inv.trace.length - 1,
            })),
            truncatedModels,
            uncaughtMutants,
            resolvedKnownFindings,
          },
          reports,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`Formal Invariant Verification (sync commit ${SYNC_COMMIT.slice(0, 8)})`);
    console.log("=".repeat(76));
    for (const r of reports) {
      const { exploredStates, exploredTransitions, truncated, invariants, mutantChecks } = r.result;
      console.log(
        `\n[${r.id}] ${r.title} (${r.domain}) — ${exploredStates} states, ${exploredTransitions} transitions${truncated ? " [TRUNCATED]" : ""}`,
      );
      for (const inv of invariants) {
        const known = inv.status === "COUNTEREXAMPLE" && KNOWN_COUNTEREXAMPLES.has(inv.id);
        const tag =
          inv.status === "PROVED"
            ? "PROVED"
            : inv.status === "COUNTEREXAMPLE"
              ? known
                ? "COUNTEREXAMPLE (known finding)"
                : "COUNTEREXAMPLE (REGRESSION)"
              : "BOUND_REACHED";
        console.log(`  - ${inv.id}: ${tag} — ${inv.name}`);
        if (inv.status === "COUNTEREXAMPLE") {
          const steps = inv.trace.slice(1).map((t, idx) => `${idx + 1}.${t.action}(${t.label})`);
          console.log(`      harm:  ${inv.harm}`);
          console.log(`      trace: ${steps.join(" -> ")}`);
        }
      }
      if (mutantChecks.length) {
        const caught = mutantChecks.filter(m => m.caught).length;
        console.log(`  mutants: ${caught}/${mutantChecks.length} caught`);
        for (const m of mutantChecks) {
          if (!m.caught) console.log(`    [UNCAUGHT MUTANT] ${m.targetInvariantId}: ${m.name}`);
        }
      }
      if (opts.showMermaid && !opts.mermaidDir) {
        console.log("```mermaid\n" + r.result.mermaid + "\n```");
      }
    }
    console.log("\n" + "=".repeat(76));
    console.log(
      `Summary: ${reports.length} models | ${totalStates} states | ${totalTransitions} transitions | ` +
        `PROVED ${provedCount} | Known COUNTEREXAMPLE ${knownCounterexamples} | ` +
        `Unexpected REGRESSION ${unexpectedCounterexamples.length} | Truncated ${truncatedModels.length} | ` +
        `Uncaught Mutants ${uncaughtMutants.length}`,
    );
    if (resolvedKnownFindings.length) {
      console.log(`Note: known findings now PROVED (update KNOWN_COUNTEREXAMPLES): ${resolvedKnownFindings.join(", ")}`);
    }
  }

  const failed =
    truncatedModels.length > 0 ||
    uncaughtMutants.length > 0 ||
    unexpectedCounterexamples.length > 0 ||
    (opts.strict && knownCounterexamples > 0);
  process.exit(failed ? 1 : 0);
}

run();
