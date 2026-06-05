import { geocode, fetchRoute, reverseGeocode, suggest } from "../services/map.service.js";

// Convert place name → coordinates
export const getGeocode = async (req, res) => {
  try {
    const { q } = req.query;
    if (!q) {
      return res.status(400).json({ message: "Query is required" });
    }

    const result = await geocode(q);
    if (!result) {
      return res.status(404).json({ message: "Location not found" });
    }

    return res.json(result);
  } catch (err) {
    return res.status(500).json({ message: err.message || "Geocoding failed" });
  }
}

export const getRoute = async (req, res) => {
  try {
    const { from, to, fromLat, fromLng, toLat, toLng } = req.query;

    const hasCoords =
      fromLat !== undefined &&
      fromLng !== undefined &&
      toLat !== undefined &&
      toLng !== undefined;

    if (!hasCoords && (!from || !to)) {
      return res.status(400).json({ message: "Both from and to are required" });
    }

    let origin;
    let destination;

    if (hasCoords) {
      const originLat = Number(fromLat);
      const originLng = Number(fromLng);
      const destLat = Number(toLat);
      const destLng = Number(toLng);

      if (
        Number.isNaN(originLat) ||
        Number.isNaN(originLng) ||
        Number.isNaN(destLat) ||
        Number.isNaN(destLng)
      ) {
        return res.status(400).json({ message: 'Invalid coordinates' });
      }

      origin = { lat: originLat, lon: originLng };
      destination = { lat: destLat, lon: destLng };
    } else {
      origin = await geocode(from);
      destination = await geocode(to);
    }

    if (!origin || !destination) {
      return res.status(404).json({ message: "Could not locate one of the places" });
    }

    const route = await fetchRoute(origin, destination);

    return res.json({
      from: origin,
      to: destination,
      ...route,
    });
  } catch (err) {
    return res.status(500).json({ message: err.message || "Routing failed" });
  }
}

export const suggestLocations = async (req, res) => {
  try {
    const { q } = req.query;
    if (!q) {
      return res.status(400).json({ message: "Query is required" });
    }
    const suggestions = await suggest(q);
    return res.json(suggestions);
  } catch (err) {
    return res.status(500).json({ message: err.message || "Suggestion failed" });
  }
}

// Convert coordinates → place name
export const getReverseGeocode = async (req, res) => {
  try {
    const { lat, lon } = req.query;
    if (lat === undefined || lon === undefined) {
      return res.status(400).json({ message: "Both lat and lon are required" });
    }

    const result = await reverseGeocode(lat, lon);

    if (!result) {
      return res.status(404).json({ message: "Location not found" });
    }

    return res.json(result);
  } catch (err) {
    return res.status(500).json({ message: err.message || "Reverse geocoding failed" });
  }
}

