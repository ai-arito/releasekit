// Independent projections: admission, two producers, and queue consumption.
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

      // Both submissions have the same external ID.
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

    action("reserveQueue", "Reserve stored_events on the receipt day or discard and ack",
      s => s.mode === "issue" && s.queue === "waiting",
      s => ({ ...s, queue: s.stored < 1 || broken === "bypass" ? "granted" : "discarded" })),
    action("readIssue", "findIssue reads fingerprint owner",
      s => s.queue === "granted" && !s.snapshot,
      s => ({ ...s, snapshot: s.status })),
    action("readForIgnore", "scopedIssues reads the issue for updateIssue",
      s => s.mode === "issue" && !s.manual,
      s => ({ ...s, manual: "read" })),
    action("ignore", "issueUpdateStatement sets ignored",
      s => s.manual === "read",
      s => ({ ...s, manual: "committed", status: "ignored" })),
    action("applyIssue", "Commit issue update and event insert in one batch",
      s => s.mode === "issue" && s.snapshot !== null && !s.updated,
      s => {
        const regression = s.snapshot === "resolved" &&
          (broken === "release" || s.different) && s.after;
        const keepIgnored = s.status === "ignored" && broken !== "overwrite";
        return { ...s, updated: true, regression, stored: s.stored + 1,
          status: keepIgnored ? "ignored" : regression ? "open" : s.snapshot };
      }),
  ];
}

const model = {
  id: "I7-clip-ingest",
  domain: "clip",
  title: "Clip event admission, raw identity and regression",
  codeRefs: [
    "packages/clip-core/src/budget-governor.ts:69-93",
    "packages/clip-core/src/budget-governor.ts:142-195",
    "packages/clip-core/src/sentry-ingest-store.ts:169-214",
    "packages/clip-core/src/sentry-ingest-store.ts:258-284",
    "packages/clip-core/src/sentry-ingest-store.ts:443-641",
    "packages/clip-core/src/sentry-ingest-store.ts:1130-1149",
    "packages/clip-core/src/sentry-ingest-store.ts:1265-1329",
    "packages/clip-core/src/sentry-ingest-store.ts:1345-1408",
    "packages/clip-core/src/sentry-issues-store.ts:644-679",
    "packages/clip-core/src/sentry-issues-store.ts:819-833",
  ],
  assumptions: [
    "One project, one UTC day, migrated DB, CLIP_DAILY_STORED_EVENT_LIMIT=1. Independent state projections omit unrelated SQL and metrics.",
    "Inline: two cold requests, distinct external IDs. No lease leftovers, fallback grants or missing budget tables.",
    "Raw: two heavy sends after independent queue and storage grants. Fresh UUIDs, same external ID, successful R2 and Queue, no retries.",
    "Issue: one prior inline event today or yesterday, a distinct heavy Store event dequeued for the same fingerprint today. No sampling, merge, expiry or symbolication. One optional manual ignore.",
    "open denotes unresolved. Regression is a transition, not a fourth stored status. after includes equal timestamps and different includes unknown releases.",
  ],
  bounds: { maxStates: 1000, maxDepth: 12 },
  initialStates: () => [
    { mode: "inline", units: 0, a: "waiting", b: "waiting" },
    { mode: "raw", put: [], sent: [], objects: {}, a: null, b: null },
    ...["open", "resolved", "ignored"].flatMap(status =>
      [false, true].flatMap(after => [false, true].flatMap(different => [0, 1].map(stored => ({
        mode: "issue", status, after, different, snapshot: null,
        manual: null, updated: false, regression: false, stored, queue: "waiting",
      }))))),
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
    { name: "Overwrite committed ignore with snapshot", targetInvariantId: "I7-ignore", actions: transitions("overwrite") },
    { name: "Bypass queue lease", targetInvariantId: "I7-stored", actions: transitions("bypass") },
  ],
};
export const models = [model];
export default model;
