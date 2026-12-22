// Synced at 60e9f7c5. A single due, not yet switched schedule, without a revert.
function transitions(ignoreBlock = false, ignoreSnapshot = false) {
  return [
    {
      name: 'edit', label: 'updateLink commits the manual destination, audit and purge batch',
      enabled: s => !s.edited && s.status === 'active',
      step: s => ({ ...s, edited: true, url: 'manual' }),
    },
    {
      name: 'read', label: 'publicRedirect SELECT snapshots link and schedule',
      enabled: s => !s.read,
      step: s => ({ ...s, read: { status: s.status, url: s.url, due: s.due, edited: s.edited } }),
    },
    {
      name: 'resolve', label: 'Resolve the public URL from the joined row',
      enabled: s => s.read !== null && s.response === null,
      step: s => {
        const blocked = s.read.status !== 'active' && !ignoreBlock;
        return { ...s, response: blocked ? 'unavailable' : s.read.due ? 'scheduled' : s.read.url };
      },
    },
    {
      name: 'scan', label: 'Cron reads due schedule and current destination',
      enabled: s => !s.scan && s.due && s.status === 'active',
      step: s => ({ ...s, scan: s.url }),
    },
    {
      name: 'claim', label: 'Cron conditionally claims, redirects and retires the schedule in one batch',
      enabled: s => !!s.scan && s.outcome === null,
      step: s => s.scan === s.url || ignoreSnapshot
        ? { ...s, url: 'scheduled', due: false, outcome: 'switched' }
        : { ...s, outcome: 'retry' },
    },
  ];
}

export const models = [{
  id: 'I8-li1-schedule', domain: 'li1', title: 'Manual destination after switch_at',
  codeRefs: [
    'packages/li1-core/src/links.ts:367-438',
    'apps/li1/worker/public-redirect.ts:159-209',
    'packages/li1-core/src/link-controls.ts:122-187',
  ],
  assumptions: [
    'Start after switch_at with manual edit already authorized. Distinct URLs imply distinct snapshots.',
    'One origin request, one due Cron attempt, no CDN hits. Inactive fixtures are fixed for the request, without Cron or manual edits.',
    'Manual intent taking precedence after the deadline is the property under test, not a code guarantee.',
  ],
  bounds: { maxStates: 500, maxDepth: 8 },
  initialStates: () => ['active', 'paused', 'stopped', 'circleSuspended', 'deleted'].map(status => ({
    status, due: status !== 'deleted', url: status === 'deleted' ? null : 'original',
    edited: false, read: null, response: null, scan: null, outcome: null,
  })),
  actions: transitions(),
  invariants: [
    { id: 'I8-origin', name: 'A later origin read honors the manual edit',
      harm: 'Visitors go to the superseded URL.', check: s => !s.read?.edited || !s.response || s.response === 'manual' },
    { id: 'I8-write', name: 'Cron preserves an edit after switch_at',
      harm: 'A saved destination is lost.', check: s => !s.edited || s.url === 'manual' },
    { id: 'I8-snapshot', name: 'An edit between Cron SELECT and claim prevents a stale write',
      harm: 'Concurrent changes disappear.', check: s => !(s.scan === 'original' && s.edited && s.url === 'scheduled') },
    { id: 'I8-block', name: 'Missing, paused or stopped rows do not redirect',
      harm: 'An unavailable link sends visitors onward.', check: s => s.status === 'active' || !s.response || s.response === 'unavailable' },
  ],
  mutants: [
    { name: 'omit unavailable checks', targetInvariantId: 'I8-block', actions: transitions(true) },
    { name: 'omit linkAsRead', targetInvariantId: 'I8-snapshot', actions: transitions(false, true) },
  ],
}];
export default models[0];
