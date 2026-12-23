// Helpers for time-series charts whose data sets have different sample intervals.

/**
 * Adds a bare { t } where samples are missing (spacing over twice the typical one, e.g. a paused sandbox), so the chart
 * shows a gap instead of a line across it. `points` must be sorted by t.
 */
export function withGaps<P extends { t: number }>(points: P[]): (P | { t: number })[] {
  const deltas = points.slice(1).map((p, i) => p.t - points[i].t).sort((a, b) => a - b);
  const step = deltas[Math.floor(deltas.length / 2)];
  return points.flatMap((p, i) => (i > 0 && p.t - points[i - 1].t > step * 2 ? [{ t: points[i - 1].t + step }, p] : [p]));
}

/** Index of the value closest to target, or -1 without values or target. Links hover between charts. */
export function nearestIndex(values: number[], target: number): number {
  let best = -1;
  values.forEach((v, i) => {
    if (Math.abs(v - target) < (best < 0 ? Infinity : Math.abs(values[best] - target))) best = i;
  });
  return best;
}
