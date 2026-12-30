/** Waits for an answer until nobody wants it any more. */
export async function untilAborted<A>(answer: Promise<A>, signal: AbortSignal): Promise<A> {
  const settled = new AbortController();
  const aborted = new Promise<never>((_resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { signal: settled.signal });
  });
  try {
    return await Promise.race([answer, aborted]);
  } finally {
    settled.abort();
  }
}
