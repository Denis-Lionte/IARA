/**
 * @fileoverview Geodetic and circular math utilities for PHANTOM FIX (v1.1).
 * Projects WGS84 (lat, lon) fixes onto a local East-North-Up (ENU) tangent plane
 * in meters (x = East, z = North) to preserve floating-point precision in filter math.
 */

/** WGS84 equatorial Earth radius in meters. */
export const EARTH_RADIUS_M = 6378137;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Computes great-circle distance between two WGS84 coordinates using the Haversine formula.
 *
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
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
 * Projects a (lat, lon) coordinate onto a local ENU tangent plane centered at (originLat, originLon).
 * Returns { x, z } in meters where +x is East and +z is North.
 * (In Three.js right-handed world space where -Z is North, map North to -z).
 *
 * @param {number} lat
 * @param {number} lon
 * @param {number} originLat
 * @param {number} originLon
 * @returns {{ x: number, z: number }}
 */
export function latLonToLocalMeters(lat, lon, originLat, originLon) {
  const dLatRad = (lat - originLat) * DEG_TO_RAD;
  const dLonRad = (lon - originLon) * DEG_TO_RAD;
  const cosOriginLat = Math.cos(originLat * DEG_TO_RAD);

  return {
    x: dLonRad * cosOriginLat * EARTH_RADIUS_M,
    z: dLatRad * EARTH_RADIUS_M
  };
}

/**
 * Converts local tangent-plane meter offsets (East x, North z) back to (lat, lon).
 *
 * @param {number} x - East offset in meters.
 * @param {number} z - North offset in meters.
 * @param {number} originLat
 * @param {number} originLon
 * @returns {{ lat: number, lon: number }}
 */
export function localMetersToLatLon(x, z, originLat, originLon) {
  const cosOriginLat = Math.max(1e-6, Math.cos(originLat * DEG_TO_RAD));
  return {
    lat: originLat + (z / EARTH_RADIUS_M) * RAD_TO_DEG,
    lon: originLon + (x / (EARTH_RADIUS_M * cosOriginLat)) * RAD_TO_DEG
  };
}

/**
 * Computes 2D Euclidean distance in meters.
 *
 * @param {number} x1
 * @param {number} z1
 * @param {number} [x2=0]
 * @param {number} [z2=0]
 * @returns {number}
 */
export function distance2D(x1, z1, x2 = 0, z2 = 0) {
  const dx = x1 - x2;
  const dz = z1 - z2;
  return Math.sqrt(dx * dx + dz * dz);
}

/**
 * Normalizes an angle in degrees to [0, 360).
 *
 * @param {number} deg
 * @returns {number}
 */
export function normalizeAngleDeg(deg) {
  const wrapped = deg % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

/**
 * Computes the signed shortest angular difference (a - b) in [-180, 180].
 *
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
export function shortestAngleDiffDeg(a, b) {
  return ((a - b + 540) % 360) - 180;
}

/**
 * Computes circular standard deviation in degrees from an array of compass headings.
 *
 * @param {number[]} anglesDeg
 * @returns {number}
 */
export function circularStdDevDeg(anglesDeg) {
  if (!anglesDeg || anglesDeg.length < 2) return 0;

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
  if (R >= 0.9999999) return 0;

  return Math.sqrt(-2 * Math.log(R)) * RAD_TO_DEG;
}
