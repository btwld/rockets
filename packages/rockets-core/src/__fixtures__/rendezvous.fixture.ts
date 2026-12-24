interface Waiter {
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

/**
 * Holds every caller until `count` have arrived, then releases them
 * together. If they have not all arrived `timeoutMs` after the first, the
 * ones waiting are rejected.
 *
 * `better-sqlite3` runs each query synchronously, so a request whose only
 * I/O is the database finishes before the server reads the next one:
 * requests sent together do not overlap on their own. Awaiting this before
 * the handler runs is what makes them overlap.
 */
export function createRendezvous(
  count: number,
  timeoutMs = 5_000,
): () => Promise<void> {
  let waiting: Waiter[] = [];
  let timer: NodeJS.Timeout | undefined;

  const takeAll = (): Waiter[] => {
    clearTimeout(timer);
    const arrived = waiting;
    waiting = [];
    return arrived;
  };

  return () =>
    new Promise((resolve, reject) => {
      waiting.push({ resolve, reject });
      if (waiting.length === count) {
        takeAll().forEach((waiter) => waiter.resolve());
      } else if (waiting.length === 1) {
        timer = setTimeout(() => {
          const stranded = takeAll();
          const error = new Error(
            `rendezvous: ${stranded.length} of ${count} arrived`,
          );
          stranded.forEach((waiter) => waiter.reject(error));
        }, timeoutMs);
      }
    });
}
