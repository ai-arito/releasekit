import { waitUntil } from "cloudflare:workers";

export function schedulePurge(
  service: "banner" | "li1" | "logset",
  task: Promise<{ outcome: string }>,
  options?: { waitUntil?: (promise: Promise<void>) => void },
) {
  const run = task.then(
    (result) => {
      if (result.outcome !== "idle") {
        console.log(JSON.stringify({ message: service + " public cache purge flushed from account", ...result }));
      }
    },
    (error: unknown) => {
      console.error(JSON.stringify({
        message: service + " public cache purge from account threw",
        error: error instanceof Error ? error.message : String(error),
      }));
    },
  );
  if (options?.waitUntil) options.waitUntil(run);
  else waitUntil(run);
}
