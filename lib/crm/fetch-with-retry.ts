const transientStatuses = new Set([502, 504]);

function waitForRetry(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error("Request cancelled")); return; }
    const onAbort = () => { clearTimeout(timer); reject(new Error("Request cancelled")); };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Retry only transport and gateway failures; authorization and database errors are returned immediately. */
export async function fetchWithRetry(
  url: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  retryDelays: readonly number[] = [250, 500],
): Promise<Response> {
  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    if (signal.aborted) throw new Error("Request cancelled");
    try {
      const response = await fetcher(url, { cache: "no-store", signal });
      if (!transientStatuses.has(response.status) || attempt === retryDelays.length) return response;
    } catch (error) {
      if (signal.aborted || attempt === retryDelays.length) throw error;
    }
    await waitForRetry(retryDelays[attempt], signal);
  }
  throw new Error("Request could not be completed");
}
