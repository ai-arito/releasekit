// Synced to 60e9f7c5fdf16d174cf7f1674b01442e9e23f61f.
// Independent projections: admission, two producers, and the consumer of
// an already queued heavy event after one inline event filled the day.
const action = (name, label, enabled, step) => ({ name, label, enabled, step });
const actors = ["a", "b"];

function transitions(broken) {
  return [
    ...actors.flatMap(actor => [
      // budget-governor.ts:69-93,142-195. With limit=1, grantSize=units=1.
      action("reserve-" + actor, "Conditional stored_events UPSERT " + actor,
        s => s.mode === "inline" && s[actor] === "waiting",
        s => s.units < 1 || broken === "unguarded"
          ? { ...s, units: s.units + 1, [actor]: "granted" }
          : { ...s, [actor]: "denied" }),
      action("admit-" + actor, "Consume granted unit " + actor,
        s => s.mode === "inline" && s[actor] === "granted",
        s => ({ ...s, [actor]: "accepted" })),

      // sentry-store.ts:2628-2650. Both submissions have the same external ID.
      action("key-" + actor, "Generate envelopeId and rawKey " + actor,
        s => s.mode === "raw" && !s[actor],
        s => ({ ...s, [actor]: broken === "external" ? "external-id" : "uuid-" + actor })),
      action("put-" + actor, "Put raw envelope " + actor,
        s => s.mode === "raw" && s[actor] !== null && !s.put.includes(actor),
        s => ({ ...s, put: [...s.put, actor], objects: { ...s.objects, [s[actor]]: actor } })),
      action("send-" + actor, "Send rawKey to Queue " + actor,
        s => s.mode === "raw" && s.put.includes(actor) && !s.sent.includes(actor),
        s => ({ ...s, sent: [...s.sent, actor] })),
    ]),

    // sentry-store.ts:1565-1607,1748,1804-1864. Keep the read separate from
    // the UPDATE: its WHERE only checks id, not the operator's status.
    action("readIssue", "findIssue reads fingerprint owner",
      s => s.mode === "issue" && !s.snapshot,
      s => ({ ...s, snapshot: s.status })),
    action("readForIgnore", "scopedIssues reads the issue for updateIssue",
      s => s.mode === "issue" && !s.manual,
      s => ({ ...s, manual: "read" })),
    action("ignore", "issueUpdateStatement sets ignored",
      s => s.manual === "read",
      s => ({ ...s, manual: "committed", status: "ignored" })),
    action("applyIssue", "Write status and increment event_count",
      s => s.mode === "issue" && s.snapshot !== null && !s.updated,
      s => {
        const regression = s.snapshot === "resolved" &&
          (broken === "release" || s.different) && s.after;
        return { ...s, updated: true, regression, status: regression ? "open" : s.snapshot };
      }),
    // sentry-store.ts:1867-1930,2704-2734. Queue dispatch goes straight
    // to processSentryStoreBytes without the inline storedEventLease.
    action("insertEvent", "DB.batch inserts the second error_events row",
      s => s.updated === true && s.stored === 1,
      s => ({ ...s, stored: s.stored + 1 })),
  ];
}

const model = {
  id: "I7-clip-ingest",
  domain: "clip",
  title: "Clip event admission, raw identity and regression",
  codeRefs: [
    "packages/clip-core/src/budget-governor.ts:69-93",
    "packages/clip-core/src/budget-governor.ts:142-195",
    ...["1565-1607", "1748-1752", "1804-1930", "2446-2482", "2485-2513",
      "2555-2557", "2603-2676", "2704-2734", "3553-3603", "3744-3756"]
      .map(lines => "packages/clip-core/src/sentry-store.ts:" + lines),
  ],
  assumptions: [
    "One project, one UTC day, migrated DB, CLIP_DAILY_STORED_EVENT_LIMIT=1. Independent state projections omit unrelated SQL and metrics.",
    "Inline: two cold requests, distinct external IDs. No lease leftovers, fallback grants or missing budget tables.",
    "Raw: two heavy sends after independent queue and storage grants. Fresh UUIDs, same external ID, successful R2 and Queue, no retries.",
    "Issue: one stored inline event and another distinct heavy Store event already dequeued for the same fingerprint. No sampling, merge, expiry or symbolication. One optional manual ignore.",
    "open denotes unresolved. Regression is a transition, not a fourth stored status. after includes equal timestamps and different includes unknown releases.",
  ],
  bounds: { maxStates: 1000, maxDepth: 12 },
  initialStates: () => [
    { mode: "inline", units: 0, a: "waiting", b: "waiting" },
    { mode: "raw", put: [], sent: [], objects: {}, a: null, b: null },
    ...["open", "resolved", "ignored"].flatMap(status =>
      [false, true].flatMap(after => [false, true].map(different => ({
        mode: "issue", status, after, different, snapshot: null,
        manual: null, updated: false, regression: false, stored: 1,
      })))),
  ],
  actions: transitions(),
  invariants: [
    {
      id: "I7-inline", name: "Two inline requests cannot both consume the last daily unit",
      harm: "Concurrent grants could overrun the inline budget.",
      check: s => s.mode !== "inline" || !(s.a === "accepted" && s.b === "accepted"),
    },
    {
      id: "I7-raw", name: "Every sent rawKey still addresses its own bytes before consumption",
      harm: "An unrelated report could replace the payload of a queued message.",
      check: s => s.mode !== "raw" || s.sent.every(actor => s.objects[s[actor]] === actor),
    },
    {
      id: "I7-regression", name: "Only a post-resolution release change triggers regression on a resolved snapshot",
      harm: "The same release could reopen a fixed issue or a new regression could be missed.",
      check: s => !s.updated || s.regression === (s.snapshot === "resolved" && s.after && s.different),
    },
    {
      id: "I7-ignore", name: "Ingestion never undoes a committed ignore",
      harm: "A muted issue can reappear in the open queue.",
      check: s => s.manual !== "committed" || s.status === "ignored",
    },
    {
      id: "I7-stored", name: "The daily stored event limit covers inline and queued events together",
      harm: "Heavy queue traffic can grow storage beyond the configured daily limit.",
      check: s => s.mode !== "issue" || s.stored <= 1,
    },
  ],
  mutants: [
    { name: "Remove UPSERT limit", targetInvariantId: "I7-inline", actions: transitions("unguarded") },
    { name: "Use caller event ID for rawKey", targetInvariantId: "I7-raw", actions: transitions("external") },
    { name: "Drop release comparison", targetInvariantId: "I7-regression", actions: transitions("release") },
  ],
};
export const models = [model];
export default model;
