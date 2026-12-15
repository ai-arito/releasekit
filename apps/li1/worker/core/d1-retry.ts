export async function retryIdempotentD1Operation<T>(operation: string, run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= 3 || !(error instanceof Error) || !error.message.includes("D1_ERROR: Network connection lost")) throw error;
      const delayMs = Math.round(250 * 2 ** (attempt - 1) * (1 + Math.random()));
      console.warn(JSON.stringify({ message: "retrying D1 operation", operation, attempt, delayMs }));
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
