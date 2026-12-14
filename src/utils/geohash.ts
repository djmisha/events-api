const BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";

/**
 * Encodes latitude and longitude as a standard base-32 geohash.
 * @param latitude - Degrees from -90 through 90.
 * @param longitude - Degrees from -180 through 180.
 * @param precision - Number of geohash characters.
 */
export const encodeGeohash = (
  latitude: number,
  longitude: number,
  precision = 9
): string => {
  let latitudeMin = -90;
  let latitudeMax = 90;
  let longitudeMin = -180;
  let longitudeMax = 180;
  let hash = "";
  let bits = 0;
  let bitCount = 0;
  let useLongitude = true;

  while (hash.length < precision) {
    if (useLongitude) {
      const midpoint = (longitudeMin + longitudeMax) / 2;
      if (longitude >= midpoint) {
        bits = bits * 2 + 1;
        longitudeMin = midpoint;
      } else {
        bits *= 2;
        longitudeMax = midpoint;
      }
    } else {
      const midpoint = (latitudeMin + latitudeMax) / 2;
      if (latitude >= midpoint) {
        bits = bits * 2 + 1;
        latitudeMin = midpoint;
      } else {
        bits *= 2;
        latitudeMax = midpoint;
      }
    }

    useLongitude = !useLongitude;
    bitCount += 1;

    if (bitCount === 5) {
      hash += BASE32[bits];
      bits = 0;
      bitCount = 0;
    }
  }

  return hash;
};
