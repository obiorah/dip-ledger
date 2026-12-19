/**
 * Runs `read` on each call and delivers its answer, unless an answer to a later call was already
 * delivered. Reads overlap and SQLite may answer them out of order; without this an old status
 * ("Syncing…") could replace the current one and stay on the screen (DEV-06).
 */
export function inOrder<T>(read: () => Promise<T>, deliver: (value: T) => void): () => void {
  let started = 0;
  let delivered = 0;
  return () => {
    const call = ++started;
    void read().then((value) => {
      if (call < delivered) return;
      delivered = call;
      deliver(value);
    });
  };
}
