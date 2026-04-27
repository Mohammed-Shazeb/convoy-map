import { geocode, fetchRoute, reverseGeocode, suggest } from "../services/map.service.js";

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
    const { from, to } = req.query;
    if (!from || !to) {
      return res.status(400).json({ message: "Both from and to are required" });
    }

    const origin = await geocode(from);
    const destination = await geocode(to);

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

