function transitions({ ignoreBlock, ignoreClaim, keepDue, strictCutoff } = {}) {
  return [
    {
      name: 'edit', label: 'updateLink sets the manual destination and removes the due schedule atomically',
      enabled: s => !s.edited && s.status === 'active',
      step: s => ({ ...s, edited: true, url: 'manual', due: s.due && !!(keepDue || (strictCutoff && s.atDeadline)) }),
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
      step: s => (s.due && s.scan === s.url) || ignoreClaim
        ? { ...s, url: 'scheduled', due: false, outcome: 'switched' }
        : { ...s, outcome: 'retry' },
    },
  ];
}

export const models = [{
  id: 'I8-li1-schedule', domain: 'li1', title: 'Manual destination after switch_at',
  codeRefs: [
    'packages/li1-core/src/links.ts:374-450',
    'apps/li1/worker/public-redirect.ts:159-209',
    'packages/li1-core/src/link-controls.ts:122-187',
  ],
  assumptions: [
    'Start at or after switch_at with one unswitched schedule without revert. Distinct URLs imply distinct snapshots.',
    'One origin request, one due Cron attempt, no CDN hits. Inactive fixtures are fixed for the request, without Cron or manual edits.',
  ],
  bounds: { maxStates: 500, maxDepth: 8 },
  initialStates: () => ['active', 'paused', 'stopped', 'circleSuspended', 'deleted'].flatMap(status => [true, false].map(atDeadline => ({
    status, atDeadline, due: status !== 'deleted', url: status === 'deleted' ? null : 'original',
    edited: false, read: null, response: null, scan: null, outcome: null,
  }))),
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
    { name: 'omit unavailable checks', targetInvariantId: 'I8-block', actions: transitions({ ignoreBlock: true }) },
    { name: 'write without a successful claim', targetInvariantId: 'I8-snapshot', actions: transitions({ ignoreClaim: true }) },
    { name: 'omit schedule deletion on edit', targetInvariantId: 'I8-origin', actions: transitions({ keepDue: true }) },
    { name: 'delete only when switch_at < updated_at', targetInvariantId: 'I8-write', actions: transitions({ strictCutoff: true }) },
  ],
}];
export default models[0];
