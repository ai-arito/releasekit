let activeRequests = 0;
const activityListeners = new Set<(active: number) => void>();

export function subscribeToApiActivity(listener: (active: number) => void): () => void {
  activityListeners.add(listener);
  listener(activeRequests);
  return () => {
    activityListeners.delete(listener);
  };
}

function setActiveRequests(next: number) {
  if (next === activeRequests) return;
  activeRequests = next;
  for (const listener of activityListeners) listener(next);
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  setActiveRequests(activeRequests + 1);
  try {
    return await fetch(input, init);
  } finally {
    setActiveRequests(activeRequests - 1);
  }
}
