// R2 object versions have distinct UUID keys.
function transitions(fault) {
  const actions = [];
  function add(name, label, enabled, step) {
    actions.push({ name, label, enabled, step });
  }
  add('select', 'SELECT variant joined to banner', s => s.read === 'idle',
    s => ({ ...s, read: 'selected', snapshot: s.row }));
  add('guard', 'Check pause and time window at request start', s => s.read === 'selected',
    s => ({ ...s, read: s.snapshot === 'deleted' || (fault !== 'pause' && s.snapshot === 'paused')
      || ['future', 'expired'].includes(s.snapshot) ? '404' : 'allowed' }));
  add('put', 'R2.put fresh UUID', s => s.write === 'replace', s => ({ ...s, write: 'ready' }));
  add('swap', 'Save batch replaces variant and queues old key', s => s.write === 'ready',
    s => ({ ...s, row: 'new', write: 'queued' }));
  add('remove', 'Delete batch queues retired media', s => s.write === 'delete',
    s => ({ ...s, row: 'deleted', write: 'queued' }));
  add('scan', 'SELECT pending keys', s => s.write === 'queued', s => ({ ...s, write: 'listed' }));
  add('touch', 'UPDATE last_attempt_at', s => s.write === 'listed', s => ({ ...s, write: 'marked' }));
  add('purge', 'R2.delete retired key', s => s.write === 'marked', s => ({ ...s, write: 'gone' }));
  add('get', 'R2.get using snapshot key', s => s.read === 'allowed',
    s => ({ ...s, read: s.snapshot === 'old' && s.write === 'gone' ? 'missing' : 'found' }));
  add('refresh', 'Recheck the joined row once after a missing object', s => s.read === 'missing' && fault !== 'stale',
    s => ({ ...s, snapshot: s.row, read: s.row === 'new' && s.row !== s.snapshot ? 'retry' : '404' }));
  add('retry', 'R2.get replacement key', s => s.read === 'retry', s => ({ ...s, read: 'found' }));
  add('respond', 'Return the media or fail without a retry', s => s.read === 'found' || (fault === 'stale' && s.read === 'missing'),
    s => ({ ...s, read: s.read === 'found' ? '200' : '404' }));
  add('headers', 'Set max-age from secondsUntil', s => s.remaining != null && s.ttl == null,
    s => ({ ...s, ttl: Math.min(604800, Math.max(0, (fault === 'roundUp' ? Math.ceil : Math.floor)(s.remaining / 1000))) }));
  add('validate', 'Validate linked variants against the primary locale', s => !!s.primary && s.accepted == null,
    s => ({ ...s, accepted: s.primary === 'explicit' || (fault === 'self' && s.primary === 'linked') }));
  return actions;
}

const model = {
  id: 'I9-banner-media', domain: 'banner', title: 'Media origin, expiry and locale links',
  codeRefs: [
    'packages/banner-core/src/banner-shared.ts:492-522', 'packages/banner-core/src/banner-mutations.ts:205-231',
    'packages/banner-core/src/banner-mutations.ts:276-301', 'packages/banner-core/src/banner-mutations.ts:469-478',
    'packages/banner-core/src/banner-mutations.ts:530-542', 'packages/banner-core/src/banner-delivery.ts:150-207',
    'packages/banner-core/src/banner-mutations.ts:578-597', 'packages/banner-core/src/banner-delivery.ts:285-330',
    'packages/banner-core/src/banner-cache.ts:8', 'packages/banner-core/src/banner-cache.ts:101-104',
    'apps/banner/worker/routes/public.ts:131-135',
  ],
  assumptions: [
    'One work variant, fixed eligible owner, no range request. Pause and window evaluated at origin snapshot. No CDN hits.',
    'One prepared replacement or deletion. Successful writes and purge. Owner lookup and quota checks leave modeled state unchanged.',
    'Header cases start after successful media read. Compare advertised lifetime in milliseconds, not actual client caching.',
    'Validation starts with at least one linked locale. Missing includes absent primary configuration.',
  ],
  bounds: { maxStates: 500, maxDepth: 12 },
  initialStates: () => [
    ...['replace', 'delete'].map(write => ({ row: 'old', read: 'idle', write, continuous: write === 'replace' })),
    ...['paused', 'future', 'expired', 'deleted'].map(row => ({ row, read: 'idle' })),
    ...[1, 999, 1000, 604801000].map(remaining => ({ remaining })),
    ...['explicit', 'linked', 'missing'].map(primary => ({ primary })),
  ],
  actions: transitions(),
  invariants: [
    { id: 'I9-active', name: 'Only active snapshots serve media', harm: 'Inactive content is returned.',
      check: s => s.read !== '200' || ['old', 'new'].includes(s.snapshot) },
    { id: 'I9-default', name: 'Linked content requires an independent primary', harm: 'Missing or circular fallback.',
      check: s => !s.accepted || s.primary === 'explicit' },
    { id: 'I9-available', name: 'Continuously active variant stays readable during replacement',
      harm: 'Image intermittently missing.', check: s => !s.continuous || s.read !== '404' },
    { id: 'I9-expiry', name: 'Advertised freshness never exceeds remaining publication time',
      harm: 'Cached media can outlast the deadline.', check: s => s.ttl == null || s.ttl * 1000 <= s.remaining },
  ],
  mutants: [
    { name: 'skip refresh', targetInvariantId: 'I9-available', actions: transitions('stale') },
    { name: 'round freshness up', targetInvariantId: 'I9-expiry', actions: transitions('roundUp') },
    { name: 'skip pause', targetInvariantId: 'I9-active', actions: transitions('pause') },
    { name: 'allow self reference', targetInvariantId: 'I9-default', actions: transitions('self') },
  ],
};
export const models = [model];
export default model;
