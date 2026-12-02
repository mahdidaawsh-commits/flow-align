import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const API = "https://api.waterdata.usgs.gov/ogcapi/v1/collections/daily/items";
export const firstStation = "USGS-01438500";
export const secondStation = "USGS-01463500";
export const start = "2024-01-05";
export const length = 14;

export function canonical(value) {
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(canonical);
  if (value instanceof Map) return canonical(Object.fromEntries(value));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

export function sha(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function fetchSeries(station, dates) {
  const source = `${API}?f=json&monitoring_location_id=${station}&parameter_code=00060&statistic_id=00003&datetime=${dates[0]}%2F${dates.at(-1)}&limit=33`;
  const response = await fetch(source, { signal: AbortSignal.timeout(20_000) });
  assert(response.ok, `USGS HTTP ${response.status}`);
  const batch = await response.json();
  assert.equal(batch.type, "FeatureCollection");
  assert.equal(batch.features.length, dates.length, `Wrong date coverage at ${station}`);
  assert(!(batch.links ?? []).some(link => link.rel === "next"));
  const observations = new Map();
  const series = new Set();
  for (const { type, properties: row } of batch.features) {
    assert.equal(type, "Feature");
    assert(dates.includes(row.time) && !observations.has(row.time));
    assert.equal(row.monitoring_location_id, station);
    assert.equal(row.parameter_code, "00060");
    assert.equal(row.statistic_id, "00003");
    assert.equal(row.approval_status, "Approved");
    assert(["ft^3/s", "ft3/s"].includes(row.unit_of_measure), `Unexpected unit at ${station}`);
    assert.match(row.time_series_id, /^[A-Za-z0-9_-]{1,64}$/);
    assert.match(row.value, /^\d{1,8}(\.\d{1,6})?$/);
    const [whole, fraction = ""] = row.value.split(".");
    const value = Number(whole + fraction.padEnd(6, "0"));
    assert(value <= 10_000_000_000_000);
    observations.set(row.time, value);
    series.add(row.time_series_id);
  }
  assert.equal(series.size, 1);
  const values_ucfs = dates.map(day => observations.get(day));
  const total_ucfs = values_ucfs.reduce((total, value) => total + value, 0);
  assert(total_ucfs > 0);
  return { station, series: [...series][0], source, values_ucfs, total_ucfs };
}

function prefix(values, scale) {
  let total = 0n;
  return [0n, ...values.map(value => (total += BigInt(value) * BigInt(scale)))];
}

export async function independentlyAlign() {
  const dates = Array.from({ length }, (_, index) => new Date(Date.parse(start) + index * 86_400_000).toISOString().slice(0, 10));
  const [first, second] = await Promise.all([firstStation, secondStation].map(station => fetchSeries(station, dates)));
  const a = prefix(first.values_ucfs, second.total_ucfs);
  const b = prefix(second.values_ucfs, first.total_ucfs);
  assert.equal(a.at(-1), b.at(-1));
  // An edge is the overlap of the two days' intervals on the same cumulative mass axis.
  const histogram = Array(length).fill(0n);
  const moves = [];
  let cost = 0n;
  let signed = 0n;
  for (let i = 0; i < length; i++) {
    for (let j = 0; j < length; j++) {
      const end = a[i + 1] < b[j + 1] ? a[i + 1] : b[j + 1];
      const begin = a[i] > b[j] ? a[i] : b[j];
      if (end <= begin) continue;
      const mass = end - begin;
      const lag = j - i;
      moves.push([i, j, mass.toString()]);
      histogram[Math.abs(lag)] += mass;
      cost += BigInt(Math.abs(lag)) * mass;
      signed += BigInt(lag) * mass;
    }
  }
  const crossingCost = a.slice(1).reduce((total, value, index) => {
    const difference = value - b[index + 1];
    return total + (difference < 0n ? -difference : difference);
  }, 0n);
  assert.equal(cost, crossingCost);
  const result = { dates, first, second, mass_denominator: a.at(-1).toString(), lag_mass: histogram.map(String),
    distance_day_numerator: cost.toString(), signed_day_numerator: signed.toString(), moves };
  return canonical({ ...result, id: sha(JSON.stringify(canonical(result))) });
}

export function expectedGate(result, days, bps) {
  const masses = result.lag_mass.map(BigInt);
  const counts = prefix(masses, 1).slice(1);
  const matching = counts[Math.min(days, counts.length - 1)];
  const boundary = BigInt(result.mass_denominator) * BigInt(bps);
  return canonical({ accepted: matching * 10_000n >= boundary, mass_numerator: matching.toString(), mass_denominator: result.mass_denominator,
    minimum_lag: counts.findIndex(count => count * 10_000n >= boundary) });
}
