// "Same GPU" comparison: where does this run's GPU throughput sit among other runs whose
// browser reported the same GPU model?
//
// What counts (checked against the stored runs on 2026-12-22, see /methodology#same-gpu):
//   - current estimator only (estimator_version = 2) and a measured GPU
//   - Chrome and Edge from version 150. Older versions produced up to twice the throughput on
//     the same card, Firefox reports a stand-in name ("GeForce GTX 980") for whole groups of
//     cards, and Opera numbers its versions differently
//   - the name must identify a model: "Intel UHD Graphics" or "Iris Xe" cover many chips
//   - one entry per setup (GPU + core count + browser version + OS), using the median of its runs,
//     so one person testing 50 times does not move the reference. We store no device ID, so a
//     setup is NOT a device: a PC that updates its browser becomes a new setup
//   - at least MIN_SETUPS setups from MIN_CONFIGS different core-count/browser combinations
//
// The result is a position (deciles), never "x% faster than a typical card": several models
// have two clusters (RTX 3070: ~230 and ~410 GFLOPS), where a single typical value is fiction.
//
// Cost: SQLite does the filtering, grouping and medians and returns ~60 short rows, because the
// Worker has ~10 ms CPU. One table pass per 24 h, one cached row read per result view. A missing
// entry is refreshed behind the response and simply yields no comparison this time.

import { CacheCtx, MIN, HOUR, getEntry, putStatements, runRefresh } from './cache';

export const MIN_SETUPS = 20;
export const MIN_CONFIGS = 6;
const MIN_BROWSER = 150;
/** Closer than this to the median = ordinary run-to-run variation. */
const TYPICAL_BAND = 0.10;

const KEY = 'gpu-peers';

/** [setups, runs, p10, p20, … p90] in GFLOPS */
type Ref = number[];

export type PeerBand = 'fastest' | 'faster' | 'typical' | 'slower' | 'slowest';

export interface GpuPeers {
  label: string;
  setups: number;
  runs: number;
  /** GFLOPS at the 10th, 50th and 90th percentile of the setups */
  p10: number;
  median: number;
  p90: number;
  band: PeerBand;
  headline: string;
}

export function browserCounts(ua: string | null | undefined): boolean {
  const m = (ua || '').match(/^(?:Chrome|Edge) (\d+)/);
  return !!m && Number(m[1]) >= MIN_BROWSER;
}

/** Short display name if the browser-reported name identifies one GPU model, else null. */
export function peerLabel(name: string | null | undefined): string | null {
  const raw = (name || '').trim();
  if (!/\d{3}/.test(raw)) return null; // every model name carries a number: RTX 3060, 780M …
  if (/or similar|ANGLE|basic render|swiftshader|llvmpipe/i.test(raw)) return null;
  // Driver names for a whole family, e.g. "Radeon R9 200 Series", "Radeon HD 7700 Series".
  if (/\b(?:R[579]|HD)\s?\d{3,4}\w* Series/i.test(raw)) return null;
  return raw
    .replace(/\((?:R|TM|C)\)/gi, ' ')
    .replace(/\bNVIDIA |\bGeForce |\bAMD /gi, '')
    .replace(/ GPU(?: \(\d+\s?GB\))?$/i, '')
    .replace(/ (?:Graphics|Series)$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40) || null;
}

/** One row per GPU name: [name, runs, "cores|browser" list, median per setup list]. */
export const PEERS_SQL = `
WITH r AS (
  SELECT gpu_name AS n, cpu_cores AS c, ua_short AS u, gpu_gflops AS g,
         ROW_NUMBER() OVER (PARTITION BY gpu_name, cpu_cores, ua_short ORDER BY gpu_gflops) AS i,
         COUNT(*)     OVER (PARTITION BY gpu_name, cpu_cores, ua_short) AS k
    FROM results
   WHERE estimator_version = 2 AND gpu_gflops > 0
     AND gpu_name GLOB '*[0-9][0-9][0-9]*'
     AND ((ua_short GLOB 'Chrome [0-9]*' AND CAST(SUBSTR(ua_short, 8) AS INTEGER) >= ${MIN_BROWSER})
       OR (ua_short GLOB 'Edge [0-9]*'   AND CAST(SUBSTR(ua_short, 6) AS INTEGER) >= ${MIN_BROWSER}))
), s AS (
  SELECT n, c, SUBSTR(u, 1, 1) AS b, MAX(k) AS k, AVG(g) AS m
    FROM r WHERE i IN ((k + 1) / 2, (k + 2) / 2)
   GROUP BY n, c, u
)
SELECT n, SUM(k), GROUP_CONCAT(DISTINCT c || b), GROUP_CONCAT(ROUND(m, 1))
  FROM s GROUP BY n HAVING COUNT(*) >= 3`;

const quantile = (sorted: number[], p: number): number => {
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  return sorted[lo] + (sorted[Math.ceil(pos)] - sorted[lo]) * (pos - lo);
};

export function buildRefs(rows: any[][]): Record<string, Ref> {
  // The same model can appear under several spellings ("780M Graphics", "Radeon(TM) 780M").
  const models = new Map<string, { runs: number; configs: Set<string>; medians: number[] }>();
  for (const [name, runs, configs, medians] of rows) {
    const label = peerLabel(name);
    if (!label) continue;
    let m = models.get(label);
    if (!m) models.set(label, (m = { runs: 0, configs: new Set(), medians: [] }));
    m.runs += Number(runs);
    for (const c of String(configs).split(',')) m.configs.add(c);
    for (const g of String(medians).split(',')) m.medians.push(Number(g));
  }
  const out: Record<string, Ref> = {};
  for (const [label, m] of models) {
    if (m.medians.length < MIN_SETUPS || m.configs.size < MIN_CONFIGS) continue;
    m.medians.sort((a, b) => a - b);
    const deciles = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => Math.round(quantile(m.medians, d / 10) * 10) / 10);
    out[label] = [m.medians.length, m.runs, ...deciles];
  }
  return out;
}

export function compare(label: string, gflops: number, ref: Ref): GpuPeers {
  const [setups, runs, ...deciles] = ref;
  const median = deciles[4];
  const above = deciles.filter((d) => gflops >= d).length; // 0..9: faster than above*10 %
  let band: PeerBand;
  let headline: string;
  const nearMedian = (x: number) => Math.abs(x / median - 1) < TYPICAL_BAND;
  // "Typical" needs setups around the median: with two clusters it can fall into the gap between
  // them (RTX 3070), so the 40th and 60th percentile must be close to it as well.
  if (nearMedian(gflops) && nearMedian(deciles[3]) && nearMedian(deciles[5])) {
    band = 'typical';
    headline = `Typical speed for ${label}`;
  } else if (above === 9) {
    band = 'fastest';
    headline = `Among roughly the fastest 10% of ${label} setups`;
  } else if (above === 0) {
    band = 'slowest';
    headline = `Among roughly the slowest 10% of ${label} setups`;
  } else if (gflops > median) {
    band = 'faster';
    headline = `Faster than about ${above * 10}% of ${label} setups`;
  } else {
    band = 'slower';
    headline = `Slower than about ${(9 - above) * 10}% of ${label} setups`;
  }
  return { label, setups, runs, p10: deciles[0], median, p90: deciles[8], band, headline };
}

async function refreshPeers(db: D1Database): Promise<void> {
  const now = Date.now();
  const rows = (await db.prepare(PEERS_SQL).raw()) as any[][];
  await db.batch(putStatements(db, [{
    key: KEY, value: JSON.stringify(buildRefs(rows)), updatedAt: now, expiresAt: now + 24 * HOUR,
  }]));
}

/** Comparison for one stored result, or null when there is nothing solid to say. Never throws. */
export async function gpuPeers(
  ctx: CacheCtx,
  row: { gpu_name?: string | null; ua_short?: string | null; gpu_gflops?: number | null; estimator_version?: number | null },
): Promise<GpuPeers | null> {
  try {
    const gflops = Number(row.gpu_gflops);
    if (Number(row.estimator_version) !== 2 || !(gflops > 0) || !browserCounts(row.ua_short)) return null;
    const label = peerLabel(row.gpu_name);
    if (!label) return null;
    const entry = await getEntry(ctx.db, KEY);
    if (!entry || entry.expiresAt <= Date.now()) {
      ctx.waitUntil(runRefresh(ctx.db, KEY, () => refreshPeers(ctx.db), 5 * MIN));
    }
    if (!entry) return null;
    const refs = JSON.parse(entry.value) as Record<string, Ref>;
    return Object.prototype.hasOwnProperty.call(refs, label) ? compare(label, gflops, refs[label]) : null;
  } catch (e: any) {
    console.error('gpu peers failed:', e?.message || e);
    return null;
  }
}
