function isBlank(value) {
  return !value || String(value).trim().length === 0;
}

export function getCreateTripMissingFields(form) {
  const missing = [];

  if (isBlank(form?.username)) missing.push('username');
  if (isBlank(form?.source)) missing.push('source');
  if (isBlank(form?.destination)) missing.push('destination');
  if (isBlank(form?.tripMode)) missing.push('tripMode');
  if (isBlank(form?.vehicleName)) missing.push('vehicleName');
  if (isBlank(form?.vehicleType)) missing.push('vehicleType');

  return missing;
}

export function getJoinTripMissingFields(form) {
  const missing = [];

  if (isBlank(form?.username)) missing.push('username');
  if (isBlank(form?.tripCode)) missing.push('tripCode');
  if (isBlank(form?.vehicleName)) missing.push('vehicleName');
  if (isBlank(form?.vehicleType)) missing.push('vehicleType');

  return missing;
}
