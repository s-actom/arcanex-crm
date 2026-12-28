/**
 * How long `run` takes, in milliseconds of a quiet machine.
 *
 * A limit in plain milliseconds also measures what else the machine is doing: under load the
 * same code takes three times as long. So a fixed piece of similar work is timed right before
 * and right after, and only the part of the delay that it suffered too is taken off. On a quiet
 * machine nothing is taken off, and the limit is exactly the one written in the test.
 */
const REFERENCE_TEXT = "quero falar com 1 a, ".repeat(5_000);
/** Best time of `referenceWork` on a quiet machine (Apple silicon, Node 22). */
const REFERENCE_MS = 10;

function referenceWork(): number {
  let total = 0;
  for (let round = 0; round < 8; round += 1) {
    const seen = new Map<string, number>();
    for (const [word] of REFERENCE_TEXT.normalize("NFD").toLowerCase().matchAll(/[a-z0-9]+|,/gu)) seen.set(word, (seen.get(word) ?? 0) + 1);
    total += seen.size;
  }
  return total;
}

function timed(run: () => unknown): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

/** Time to keep trying: what is too slow is too slow every time. */
const PATIENCE_MS = 3_000;

/** The best attempt, stopping at the first one below `limit`. */
export function quietMachineMs(limit: number, run: () => unknown): number {
  timed(referenceWork);
  const started = performance.now();
  let best = Infinity;
  while (best >= limit && performance.now() - started < PATIENCE_MS) {
    const before = timed(referenceWork);
    const cost = timed(run);
    const slowdown = Math.max(1, Math.min(before, timed(referenceWork)) / REFERENCE_MS);
    best = Math.min(best, cost / slowdown);
  }
  return best;
}
