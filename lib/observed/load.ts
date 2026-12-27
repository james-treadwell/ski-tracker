/**
 * Loads estimateNewSnow's inputs for many resorts in five queries: the resorts, each one's latest report,
 * its linked stations, their hourly depth, and the blend archive at its mid point.
 */
import { type AnyColumn, and, desc, eq, gt, gte, inArray, lte } from 'drizzle-orm';
import { db } from '../db/client';
import { blendArchive, forecastPoints, observationsHourly, resortReports, resorts, resortStations } from '../db/schema';
import { DEPTH_LEAD_H, type DepthReading, type EstimateInput, WINDOWS } from './estimate';

const HOUR_MS = 3_600_000;
const LONGEST_H = Math.max(...Object.values(WINDOWS));

const unixS = (d: Date) => Math.round(d.getTime() / 1000);

/** Every resort's inputs (or only `resortIds`'), as the data stood at `now`. */
export async function loadEstimateInputs(resortIds?: number[], now = new Date()): Promise<Map<number, EstimateInput>> {
  const toMs = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  const depthSince = new Date(toMs - (LONGEST_H + DEPTH_LEAD_H) * HOUR_MS);
  const archiveAfter = new Date(toMs - LONGEST_H * HOUR_MS);
  const only = (column: AnyColumn) => (resortIds ? inArray(column, resortIds) : undefined);

  const [ids, reports, links, archive] = await Promise.all([
    db.select({ id: resorts.id }).from(resorts).where(only(resorts.id)),
    db
      .selectDistinctOn([resortReports.resortId], {
        resortId: resortReports.resortId,
        reportedAt: resortReports.reportedAt,
        new24hCm: resortReports.new24hCm,
      })
      .from(resortReports)
      .where(and(only(resortReports.resortId), lte(resortReports.reportedAt, now)))
      .orderBy(resortReports.resortId, desc(resortReports.reportedAt)),
    db
      .select({ resortId: resortStations.resortId, triplet: resortStations.triplet, weight: resortStations.weight })
      .from(resortStations)
      .where(only(resortStations.resortId)),
    db
      .select({ resortId: forecastPoints.resortId, validTime: blendArchive.validTime, snowCm: blendArchive.snowCm })
      .from(blendArchive)
      .innerJoin(forecastPoints, and(eq(forecastPoints.id, blendArchive.pointId), eq(forecastPoints.band, 'mid')))
      .where(and(only(forecastPoints.resortId), gt(blendArchive.validTime, archiveAfter), lte(blendArchive.validTime, now))),
  ]);

  const triplets = [...new Set(links.map((l) => l.triplet))];
  const depth = triplets.length
    ? await db
        .select({ triplet: observationsHourly.triplet, observedAt: observationsHourly.observedAt, depthCm: observationsHourly.depthCm })
        .from(observationsHourly)
        .where(
          and(
            inArray(observationsHourly.triplet, triplets),
            gte(observationsHourly.observedAt, depthSince),
            lte(observationsHourly.observedAt, now),
          ),
        )
    : [];

  const hoursOf = groupBy(depth, (r) => r.triplet, (r): DepthReading => ({ t: unixS(r.observedAt), depthCm: r.depthCm }));
  const reportOf = new Map(reports.map((r) => [r.resortId, { reportedAt: r.reportedAt, new24hCm: r.new24hCm }]));
  const stationsOf = groupBy(links, (l) => l.resortId, (l) => ({ weight: l.weight, hours: hoursOf.get(l.triplet) ?? [] }));
  const archiveOf = groupBy(archive, (a) => a.resortId, (a) => ({ validTime: unixS(a.validTime), snowCm: a.snowCm }));

  return new Map(
    ids.map(({ id }) => [
      id,
      { now, report: reportOf.get(id) ?? null, stations: stationsOf.get(id) ?? [], archive: archiveOf.get(id) ?? [] },
    ]),
  );
}

function groupBy<T, K, V>(rows: readonly T[], key: (r: T) => K, value: (r: T) => V): Map<K, V[]> {
  const out = new Map<K, V[]>();
  for (const r of rows) {
    const list = out.get(key(r));
    if (list) list.push(value(r));
    else out.set(key(r), [value(r)]);
  }
  return out;
}
