const src = "packages/logset-core/src/";
const migrations = "apps/logset/migrations/";
function readEntries(s, hidden, fault) {
  const eligible = s.status === "published" && s.due;
  const included = s.status !== "deleted" && (eligible || fault === "status") && !hidden;
  return { ...s, phase: "response", eligible, included, visible: included };
}

const actions = (fault = "") => [
  {
    name: fault === "split" ? "readOutput" : "readSnapshot",
    label: fault === "split" ? "Read output settings alone" : "D1 batch reads output, filtered entries and next publication",
    enabled: s => s.phase === "start",
    step: s => {
      const lookup = s.exists && s.matches;
      const output = { ...s, phase: lookup || fault === "lookup" ? "output" : "missing",
        validLookup: lookup, hiddenAtLookup: s.hidden,
        everPublic: lookup && s.status === "published" && s.due && !s.hidden };
      return output.phase === "missing" || fault === "split" ? output : readEntries(output, s.hidden, fault);
    },
  },
  {
    name: "hide", label: "Settings batch hides this update type at the original publication revision",
    enabled: s => s.exists && !s.hidden && !s.written && s.status !== "deleted",
    step: s => ({ ...s, hidden: true }),
  },
  {
    name: "publish", label: "saveEntry batch publishes draft (settingsGuard omits hidden types)",
    enabled: s => s.exists && s.status === "draft",
    step: s => ({ ...s, written: true, status: "published",
      everPublic: s.phase === "output" && !s.hidden && s.due }),
  },
  {
    name: "deleteEntry", label: "deleteEntry batch removes the entry and translations",
    enabled: s => s.status !== "deleted",
    step: s => ({ ...s, status: "deleted" }),
  },
  {
    name: "deleteOutput", label: "deleteOutput batch cascades to entries",
    enabled: s => s.exists,
    step: s => ({ ...s, exists: false, status: "deleted" }),
  },
  ...(fault === "split" ? [{
    name: "readEntries", label: "Separate entry query uses stale output settings",
    enabled: s => s.phase === "output",
    step: s => readEntries(s, s.hiddenAtLookup, fault),
  }] : []),
  {
    name: "localize", label: "HTML selects requested English or primary Japanese",
    enabled: s => s.phase === "response" && s.visible,
    step: s => ({ ...s, phase: "html", locale: s.translated || fault === "fallback" ? "en" : "ja" }),
  },
];

const model = {
  id: "I10-logset-publish", domain: "logset", title: "Public changelog under overlapping publication and type hiding",
  codeRefs: [
    src + "changelog-read.ts:195-218", src + "changelog-read.ts:241-263",
    src + "changelogs.ts:301-307", src + "changelogs.ts:640-664",
    src + "changelogs.ts:880-895", src + "changelogs.ts:945-978", src + "changelogs.ts:982-997",
    src + "public-changelog.ts:192-223", src + "public-html.ts:54-65", src + "public-html.ts:189",
    migrations + "0001_initial.sql:3-6", migrations + "0004_custom_languages_and_types.sql:12-15",
    migrations + "0006_remove_circle_work_slugs.sql:1-2", migrations + "0009_output_publication_revision.sql:11-22",
    "apps/banner/worker/edge-logset.ts:206-258",
  ],
  assumptions: [
    "One output, one type, one entry. Slugs were removed. The unique public_id is the route key. No enabled bit: unavailable means absent or unmatched.",
    "One authorized hide and one draft publication may already have read the original output. Model successful batches only, no retries or re-creation. An entry change invalidates the pending hide revision.",
    "Fixed cutoff and publication timestamp. Primary ja is present, requested en may be missing. Unfiltered origin reads, no CDN, pagination, or account lifecycle.",
    "A single batch resolves public_id and excludes hidden types from entries and upcoming releases. No claim of revocation after a read. Hidden-type consistency requires a visible entry to match some committed state of this read.",
  ],
  bounds: { maxDepth: 10, maxStates: 10000 },
  initialStates() {
    const initial = [];
    for (const matches of [true, false]) for (const status of ["draft", "published"]) {
      for (const due of [true, false]) for (const translated of [false, true]) {
        initial.push({ phase: "start", exists: true, matches, hidden: false, written: false, status, due, translated });
      }
    }
    return initial;
  },
  actions: actions(),
  invariants: [
    { id: "I10-route", name: "Only a matching existing public_id yields an output",
      harm: "A missing route would resolve to a changelog.",
      check: s => s.phase === "start" || s.phase === "missing" || s.validLookup },
    { id: "I10-status", name: "Only published, due rows existing at the entry batch enter the feed",
      harm: "A draft, future or removed release would appear.",
      check: s => !s.included || s.eligible },
    { id: "I10-locale", name: "Use English exactly when present, otherwise Japanese",
      harm: "Readers could receive missing content or the wrong translation.",
      check: s => s.phase !== "html" || s.locale === (s.translated ? "en" : "ja") },
    { id: "I10-snapshot", name: "An emitted entry was public at some instant during the read",
      harm: "A release first published under a hidden type could escape in a mixed snapshot.",
      check: s => !s.visible || s.everPublic },
  ],
  mutants: [
    { name: "split output and entry reads", targetInvariantId: "I10-snapshot", actions: actions("split") },
    { name: "ignore public_id match", targetInvariantId: "I10-route", actions: actions("lookup") },
    { name: "omit status and date predicate", targetInvariantId: "I10-status", actions: actions("status") },
    { name: "omit primary fallback", targetInvariantId: "I10-locale", actions: actions("fallback") },
  ],
};
export const models = [model];
export default model;
