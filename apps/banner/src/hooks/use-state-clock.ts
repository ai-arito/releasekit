import { useEffect, useState } from 'react';
import { nextStateChange } from '../lib/banner-context';
import type { ManagedBanner } from '../lib/types';

// setTimeout が扱える最大の待ち時間（約24.8日）。これより先の境界は、いったん起きて測り直す。
const MAX_DELAY = 2_147_483_647;

export function useStateClock(banners: readonly Pick<ManagedBanner, 'startsAt' | 'endsAt'>[]): number {
  const [clock, setClock] = useState(() => ({ banners, now: Date.now() }));
  if (clock.banners !== banners) setClock({ banners, now: Date.now() });
  const { now } = clock;
  useEffect(() => {
    const next = nextStateChange(banners, now);
    if (next === null) return;
    const timer = window.setTimeout(() => setClock(current => ({ ...current, now: Date.now() })), Math.min(Math.max(next - Date.now(), 0), MAX_DELAY));
    return () => window.clearTimeout(timer);
  }, [banners, now]);
  useEffect(() => {
    const visible = () => { if (document.visibilityState === 'visible') setClock(current => ({ ...current, now: Date.now() })); };
    document.addEventListener('visibilitychange', visible);
    return () => document.removeEventListener('visibilitychange', visible);
  }, []);
  return now;
}
