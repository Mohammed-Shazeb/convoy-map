const NOMINATIM_BASE = "https://nominatim.openstreetmap.org/search";
const OSRM_BASE = "https://router.project-osrm.org";

export const geocode = async (query) => {
  if (!query) return null;

  const url = `${NOMINATIM_BASE}?format=json&limit=5&q=${encodeURIComponent(query)}`;
  console.log("this is ",url);
  
  const response = await fetch(url, {
    headers: { "User-Agent": "routing-demo/1.0" },
  });

  if (!response.ok) {
    throw new Error("Geocoding request failed");
  }

  const results = await response.json();

  if (!results || results.length === 0) {
    return null;
  }

  const match = results[0];
  return {
    label: match.display_name,
    lat: parseFloat(match.lat),
    lon: parseFloat(match.lon),
  };
}

export const fetchRoute = async (origin, destination) => {
  if (!origin || !destination) {
    throw new Error("Missing coordinates");
  }

  const coordinates = `${origin.lon},${origin.lat};${destination.lon},${destination.lat}`;
  const url = `${OSRM_BASE}/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=true`;
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error("Routing request failed");
  }

  const data = await response.json();

  if (data.code !== "Ok" || !data.routes?.length) {
    throw new Error("No route found");
  }

  const route = data.routes[0];
  const leg = route.legs?.[0];

  return {
    distance: route.distance,
    duration: route.duration,
    geometry: route.geometry,
    steps:
      leg?.steps?.map((step) => ({
        distance: step.distance,
        duration: step.duration,
        name: step.name,
        maneuver: step.maneuver,
      })) || [],
  };
}

export const suggest = async (query) => {
  // same fetch as geocode but map ALL results, not just results[0]
  if (!query) return [];

  const url = `${NOMINATIM_BASE}?format=json&limit=5&q=${encodeURIComponent(query)}`;
  console.log("this is ",url);
  
  const response = await fetch(url, {
    headers: { "User-Agent": "routing-demo/1.0" },
  });

  if (!response.ok) {
    throw new Error("Geocoding request failed");
  }

  const results = await response.json();

  if (!results || results.length === 0) {
    return [];
  }

  // return array: [{ label, lat, lon }, ...]
  return results.map((result) => ({
    label: result.display_name,
    lat: parseFloat(result.lat),
    lon: parseFloat(result.lon),
  }));
}