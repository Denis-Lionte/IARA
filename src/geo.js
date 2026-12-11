/**
 * @fileoverview Geodetic and circular math utilities for GPS Drift & Smoothing Visualizer.
 * Uses a local East-North tangent-plane projection around a fixed reference origin
 * to avoid floating-point precision loss when computing meter-level filter updates.
 */

/** WGS84 equatorial Earth radius in meters. */
export const EARTH_RADIUS_M = 6378137;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Computes great-circle distance between two WGS84 coordinates using the Haversine formula.
 *
 * @param {number} lat1 - First latitude in decimal degrees.
 * @param {number} lon1 - First longitude in decimal degrees.
 * @param {number} lat2 - Second latitude in decimal degrees.
 * @param {number} lon2 - Second longitude in decimal degrees.
 * @returns {number} Distance in meters.
 */
export function haversineDistance(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const rLat1 = lat1 * DEG_TO_RAD;
  const rLat2 = lat2 * DEG_TO_RAD;

  const sinDLat = Math.sin(dLat * 0.5);
  const sinDLon = Math.sin(dLon * 0.5);
  const a = sinDLat * sinDLat + Math.cos(rLat1) * Math.cos(rLat2) * sinDLon * sinDLon;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));

  return EARTH_RADIUS_M * c;
}

/**
 * Projects a (lat, lon) coordinate onto a local tangent plane centered at (originLat, originLon).
 * Returns local meter offsets where:
 *   x = East (+East, -West)
 *   z = North (+North, -South)
 *
 * Note: In Three.js right-handed world space (where -Z is North), map North to -z.
 *
 * @param {number} lat - Target latitude in decimal degrees.
 * @param {number} lon - Target longitude in decimal degrees.
 * @param {number} originLat - Origin latitude in decimal degrees.
 * @param {number} originLon - Origin longitude in decimal degrees.
 * @returns {{ x: number, z: number }} Local East (x) and North (z) coordinates in meters.
 */
export function latLonToLocalMeters(lat, lon, originLat, originLon) {
  const dLatRad = (lat - originLat) * DEG_TO_RAD;
  const dLonRad = (lon - originLon) * DEG_TO_RAD;
  const cosOriginLat = Math.cos(originLat * DEG_TO_RAD);

  const x = dLonRad * cosOriginLat * EARTH_RADIUS_M;
  const z = dLatRad * EARTH_RADIUS_M;

  return { x, z };
}

/**
 * Converts local tangent-plane meter offsets (East x, North z) back into (lat, lon).
 *
 * @param {number} x - East offset in meters.
 * @param {number} z - North offset in meters.
 * @param {number} originLat - Origin latitude in decimal degrees.
 * @param {number} originLon - Origin longitude in decimal degrees.
 * @returns {{ lat: number, lon: number }} Geographic coordinates in decimal degrees.
 */
export function localMetersToLatLon(x, z, originLat, originLon) {
  const cosOriginLat = Math.max(1e-6, Math.cos(originLat * DEG_TO_RAD));
  const lat = originLat + (z / EARTH_RADIUS_M) * RAD_TO_DEG;
  const lon = originLon + (x / (EARTH_RADIUS_M * cosOriginLat)) * RAD_TO_DEG;

  return { lat, lon };
}

/**
 * Computes 2D Euclidean distance in meters between two local-plane points.
 *
 * @param {number} x1
 * @param {number} z1
 * @param {number} [x2=0]
 * @param {number} [z2=0]
 * @returns {number} Distance in meters.
 */
export function distance2D(x1, z1, x2 = 0, z2 = 0) {
  const dx = x1 - x2;
  const dz = z1 - z2;
  return Math.sqrt(dx * dx + dz * dz);
}

/**
 * Normalizes an angle in degrees into the half-open interval [0, 360).
 *
 * @param {number} deg - Angle in degrees.
 * @returns {number} Normalized angle in [0, 360).
 */
export function normalizeAngleDeg(deg) {
  const wrapped = deg % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

/**
 * Computes the signed shortest angular difference (a - b) in [-180, 180].
 *
 * @param {number} a - First angle in degrees.
 * @param {number} b - Second angle in degrees.
 * @returns {number} Signed difference in degrees.
 */
export function shortestAngleDiffDeg(a, b) {
  const diff = ((a - b + 540) % 360) - 180;
  return diff;
}

/**
 * Computes the circular standard deviation (in degrees) of a series of compass headings.
 * Uses the mean resultant length R = sqrt(mean(cos)^2 + mean(sin)^2),
 * where sigma_circ = sqrt(-2 * ln(R)) * (180 / pi).
 *
 * @param {number[]} anglesDeg - Array of headings in degrees.
 * @returns {number} Circular standard deviation in degrees (0 if fewer than 2 samples).
 */
export function circularStdDevDeg(anglesDeg) {
  if (!anglesDeg || anglesDeg.length < 2) {
    return 0;
  }

  let sumSin = 0;
  let sumCos = 0;
  for (let i = 0; i < anglesDeg.length; i++) {
    const rad = anglesDeg[i] * DEG_TO_RAD;
    sumSin += Math.sin(rad);
    sumCos += Math.cos(rad);
  }

  const n = anglesDeg.length;
  const meanSin = sumSin / n;
  const meanCos = sumCos / n;
  const R = Math.min(1, Math.max(1e-9, Math.sqrt(meanSin * meanSin + meanCos * meanCos)));

  if (R >= 0.9999999) {
    return 0;
  }

  return Math.sqrt(-2 * Math.log(R)) * RAD_TO_DEG;
}

/**
 * Converts a compass heading in degrees to an 8-point cardinal abbreviation.
 *
 * @param {number} headingDeg
 * @returns {string}
 */
export function headingToCardinal(headingDeg) {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round(normalizeAngleDeg(headingDeg) / 45) % 8;
  return dirs[idx];
}
