/**
 * Holds every caller until `count` have arrived, then releases them
 * together.
 *
 * `better-sqlite3` runs each query synchronously, so a request whose only
 * I/O is the database finishes before the server reads the next one:
 * requests sent together do not overlap on their own. Awaiting this before
 * the handler runs is what makes them overlap.
 */
export function createRendezvous(count: number): () => Promise<void> {
  let waiting: Array<() => void> = [];
  return () =>
    new Promise((resolve) => {
      waiting.push(resolve);
      if (waiting.length < count) return;
      const arrived = waiting;
      waiting = [];
      arrived.forEach((release) => release());
    });
}
