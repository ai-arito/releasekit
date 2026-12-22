// Synced at 60e9f7c5. Project one canonical key out of rotation and upload.
const actions = [
  {
    name: 'evict', label: 'Rotation DELETE RETURNING removes the selected debug_files row',
    enabled: s => s.phase === 'selected',
    step: s => ({ ...s, phase: 'evicted', live: false }),
  },
  {
    name: 'deleteFailed', label: 'CLIP_SYMBOLS.delete rejects without deleting',
    enabled: s => s.phase === 'evicted',
    step: s => ({ ...s, phase: 'failed' }),
  },
  {
    name: 'enqueue', label: 'Fallback batch queues the old key',
    enabled: s => s.phase === 'failed',
    step: s => ({ ...s, phase: 'queued' }),
  },
  {
    name: 'lookup', label: 'uploadSourceMap finds no existing row for the same debug ID',
    enabled: s => s.phase === 'queued' && s.upload === 'idle',
    step: s => ({ ...s, upload: 'absent' }),
  },
  {
    name: 'put', label: 'R2 PUT replaces bytes at the deterministic key',
    enabled: s => s.upload === 'absent',
    step: s => ({ ...s, upload: 'stored', object: 'new' }),
  },
  {
    name: 'publish', label: 'D1 batch upserts debug_files and updates project_settings',
    enabled: s => s.upload === 'stored',
    step: s => ({ ...s, upload: 'published', live: true }),
  },
  {
    name: 'scan', label: 'Cron SELECT snapshots the queued key',
    enabled: s => s.phase === 'queued' && !s.scanned,
    step: s => ({ ...s, scanned: true }),
  },
  {
    name: 'purge', label: 'Cron deletes the snapshotted key from R2',
    enabled: s => s.phase === 'queued' && s.scanned,
    step: s => ({ ...s, phase: 'purged', object: null }),
  },
  {
    name: 'ack', label: 'Cron removes the queue row in a batch',
    enabled: s => s.phase === 'purged',
    step: s => ({ ...s, phase: 'acknowledged' }),
  },
];

export const models = [{
  id: 'I6-clip-r2-purge', domain: 'clip', title: 'Symbol rotation and same-key reuse',
  codeRefs: [
    'packages/clip-core/src/symbol-rotation.ts:96-145',
    'packages/clip-core/src/budget-governor.ts:257-274',
    'packages/clip-core/src/sentry-store.ts:1297-1405',
    'apps/clip/worker/core/scheduled-cleanup.ts:71-113',
  ],
  assumptions: [
    'One positive-size source map selected for eviction, one failed delete, one later upload and one drain.',
    'Successful quota, hash and lease checks are stutters. No other files or writers. New denotes a PUT even for identical bytes.',
  ],
  bounds: { maxStates: 100, maxDepth: 12 },
  initialStates: () => [{ phase: 'selected', upload: 'idle', live: true, object: 'old', scanned: false }],
  actions,
  invariants: [
    { id: 'I6-queued', name: 'A live key is not awaiting deletion',
      harm: 'A stale purge can target a re-upload.', check: s => !(s.live && s.phase === 'queued') },
    { id: 'I6-live', name: 'Every live D1 row has its R2 object',
      harm: 'Source mapping stops working after cleanup.', check: s => !s.live || s.object !== null },
  ],
}];
export default models[0];
