import { useEffect } from 'react';
import { useBlocker } from 'react-router-dom';
import { useNavigationGuard } from '@service-arito/ui';
export function NavigationGuard() {
  const { dirty, confirm } = useNavigationGuard();
  const blocker = useBlocker(dirty);
  useEffect(() => { if (blocker.state === 'blocked') confirm(() => blocker.proceed(), () => blocker.reset()); }, [blocker, confirm]);
  return null;
}
