const NOMINATIM_BASE = "https://nominatim.openstreetmap.org/search";
const NOMINATIM_REVERSE_BASE = "https://nominatim.openstreetmap.org/reverse";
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

  const url = `${NOMINATIM_BASE}?format=json&limit=8&addressdetails=1&extratags=1&q=${encodeURIComponent(query)}`;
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

  // return array: [{ label, lat, lon, city, country, importance }, ...]
  return results
    .sort((a, b) => (b.importance || 0) - (a.importance || 0))
    .map((result) => ({
      label: result.display_name,
      lat: parseFloat(result.lat),
      lon: parseFloat(result.lon),
      city: result.address?.city || result.address?.town || result.address?.village || '',
      country: result.address?.country || '',
      importance: result.importance || 0,
      category: result.category,
    }));
}

export const reverseGeocode = async (lat, lon) => {
  if (lat === undefined || lon === undefined) return null;

  const latitude = Number(lat);
  const longitude = Number(lon);

  if (Number.isNaN(latitude) || Number.isNaN(longitude)) {
    return null;
  }

  const url = `${NOMINATIM_REVERSE_BASE}?format=json&lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}&zoom=18&addressdetails=1`;

  const response = await fetch(url, {
    headers: { "User-Agent": "routing-demo/1.0" },
  });

  if (!response.ok) {
    throw new Error("Reverse geocoding request failed");
  }

  const result = await response.json();

  if (!result) {
    return null;
  }

  return {
    label: result.display_name || `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
    lat: latitude,
    lon: longitude,
    city:
      result.address?.city ||
      result.address?.town ||
      result.address?.village ||
      result.address?.hamlet ||
      '',
    country: result.address?.country || '',
  };
}