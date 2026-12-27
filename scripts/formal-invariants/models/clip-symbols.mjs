const actions = [
  {
    name: 'head', label: 'Identical upload observes the original row and R2 object',
    enabled: s => s.phase === 'selected' && s.upload === 'idle',
    step: s => ({ ...s, upload: 'checked' }),
  },
  {
    name: 'replace', label: 'A concurrent writer commits another key and removes the original',
    enabled: s => s.phase === 'selected' && ['checked', 'stored'].includes(s.upload),
    step: s => ({ ...s, phase: 'replaced', live: 'other', otherObject: true, oldObject: false }),
  },
  {
    name: 'reuse', label: 'Conditional UPDATE requires the original unqueued key, else start a fresh upload',
    enabled: s => s.upload === 'checked',
    step: s => ({ ...s, upload: s.live === 'old' && s.queued !== 'old' ? 'published' : 'absent' }),
  },
  {
    name: 'deleted', label: 'Rotation successfully removes the original bytes',
    enabled: s => s.phase === 'evicted',
    step: s => ({ ...s, phase: 'deleted', oldObject: false }),
  },
  {
    name: 'evict', label: 'Rotation DELETE RETURNING removes the selected debug_files row',
    enabled: s => s.phase === 'selected' && s.live === 'old',
    step: s => ({ ...s, phase: 'evicted', live: null }),
  },
  {
    name: 'deleteFailed', label: 'CLIP_SYMBOLS.delete rejects without deleting',
    enabled: s => s.phase === 'evicted',
    step: s => ({ ...s, phase: 'failed' }),
  },
  {
    name: 'enqueue', label: 'Fallback batch queues the old key',
    enabled: s => s.phase === 'failed',
    step: s => ({ ...s, phase: 'queued', queued: 'old' }),
  },
  {
    name: 'lookup', label: 'Upload requires a new key for changed or absent content',
    enabled: s => ['selected', 'queued', 'deleted'].includes(s.phase) && s.upload === 'idle',
    step: s => ({ ...s, upload: 'absent' }),
  },
  {
    name: 'put', label: 'R2 PUT writes a fresh UUID key',
    enabled: s => s.upload === 'absent',
    step: s => ({ ...s, upload: 'stored', newObject: true }),
  },
  {
    name: 'publish', label: 'D1 batch upserts debug_files and updates project_settings',
    enabled: s => s.upload === 'stored',
    step: s => ({ ...s, upload: 'published', live: 'new', oldObject: s.live === 'old' ? false : s.oldObject, otherObject: false }),
  },
  {
    name: 'scan', label: 'Cron SELECT snapshots the queued key',
    enabled: s => s.queued && !s.scanned,
    step: s => ({ ...s, scanned: s.queued }),
  },
  {
    name: 'purge', label: 'Cron checks debug_files and deletes only an unreferenced key',
    enabled: s => s.scanned && s.phase !== 'purged' && s.phase !== 'acknowledged',
    step: s => ({ ...s, phase: 'purged', oldObject: s.live === s.scanned ? s.oldObject : false }),
  },
  {
    name: 'ack', label: 'Cron removes the queue row in a batch',
    enabled: s => s.phase === 'purged',
    step: s => ({ ...s, phase: 'acknowledged', queued: null }),
  },
];

export const models = [{
  id: 'I6-clip-r2-purge', domain: 'clip', title: 'Symbol rotation and same-key reuse',
  codeRefs: [
    'packages/clip-core/src/symbol-rotation.ts:96-145',
    'packages/clip-core/src/budget-governor.ts:257-274',
    'packages/clip-core/src/debug-file-store.ts:49-214',
    'apps/clip/worker/core/scheduled-cleanup.ts:71-136',
  ],
  assumptions: [
    'One debug ID, one upload, one competing rotation or replacement, and one drain.',
    'Legacy snapshot models a stale cron read before a duplicate upload clears the queue entry.',
    'Successful quota, hash and lease checks are stutters. No other files or writers. New denotes a PUT even for identical bytes.',
  ],
  bounds: { maxStates: 100, maxDepth: 12 },
  initialStates: () => [
    { phase: 'selected', upload: 'idle', live: 'old', queued: null, oldObject: true, newObject: false, scanned: null },
    { phase: 'legacy', upload: 'published', live: 'old', queued: null, oldObject: true, newObject: false, scanned: 'old' },
  ],
  actions,
  invariants: [
    { id: 'I6-queued', name: 'A live key is not awaiting deletion',
      harm: 'A stale purge can target a re-upload.', check: s => !s.live || s.live !== s.queued },
    { id: 'I6-live', name: 'Every live D1 row has its R2 object',
      harm: 'Source mapping stops working after cleanup.', check: s => !s.live || (s.live === 'old' ? s.oldObject : s.live === 'other' ? s.otherObject : s.newObject) },
  ],
  mutants: [
    { name: 'Restore a deleted key on stale reuse', targetInvariantId: 'I6-live',
      actions: actions.map(a => a.name === 'reuse' ? { ...a, step: s => s.phase === 'deleted' ? { ...s, upload: 'published', live: 'old' } : a.step(s) } : a) },
    { name: 'Restore a queued key on stale reuse', targetInvariantId: 'I6-queued',
      actions: actions.map(a => a.name === 'reuse' ? { ...a, step: s => s.queued === 'old' ? { ...s, upload: 'published', live: 'old' } : a.step(s) } : a) },
    { name: 'Overwrite a concurrent replacement on reuse', targetInvariantId: 'I6-live',
      actions: actions.map(a => a.name === 'reuse' ? { ...a, step: s => s.phase === 'replaced' ? { ...s, upload: 'published', live: 'old' } : a.step(s) } : a) },
    { name: 'Republish the queued key', targetInvariantId: 'I6-queued',
      actions: actions.map(a => a.name === 'publish' ? { ...a, step: s => ({ ...a.step(s), live: 'old' }) } : a) },
    { name: 'Delete without checking live references', targetInvariantId: 'I6-live',
      actions: actions.map(a => a.name === 'purge' ? { ...a, step: s => ({ ...a.step(s), oldObject: false }) } : a) },
  ],
}];
export default models[0];
