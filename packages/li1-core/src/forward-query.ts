export function forwardedLocation(destinationUrl: string, visitorSearch: URLSearchParams): string {
  const destination = new URL(destinationUrl);
  const existing = new Set(destination.searchParams.keys());
  for (const [key, value] of visitorSearch) {
    if (!existing.has(key)) destination.searchParams.append(key, value);
  }
  return destination.toString();
}
