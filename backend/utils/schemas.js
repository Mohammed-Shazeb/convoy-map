/**
 * Request Validation Schemas
 * Used to validate incoming request data
 */

import { logger } from './logger.js';

// Trip creation schema
export const tripCreationSchema = {
  username: { required: true, type: 'string', minLength: 1, maxLength: 50 },
  source: { required: true, type: 'string', minLength: 1, maxLength: 255 },
  destination: { required: true, type: 'string', minLength: 1, maxLength: 255 },
  tripMode: { required: true, type: 'string', enum: ['solo', 'group'] },
  vehicleName: { required: true, type: 'string', minLength: 1, maxLength: 100 },
  vehicleType: { required: true, type: 'string', minLength: 1, maxLength: 50 },
};

// Trip join schema
export const tripJoinSchema = {
  username: { required: true, type: 'string', minLength: 1, maxLength: 50 },
  tripCode: { required: true, type: 'string', minLength: 6, maxLength: 6 },
  vehicleName: { required: true, type: 'string', minLength: 1, maxLength: 100 },
  vehicleType: { required: true, type: 'string', minLength: 1, maxLength: 50 },
};

// Location update schema
export const locationUpdateSchema = {
  userId: { required: true, type: 'string' },
  lat: { required: true, type: 'number', min: -90, max: 90 },
  lng: { required: true, type: 'number', min: -180, max: 180 },
  speed: { required: false, type: 'number', min: 0, max: 500, default: 0 },
  heading: { required: false, type: 'number', min: 0, max: 360, default: 0 },
  vehicleName: { required: false, type: 'string', maxLength: 100 },
  vehicleType: { required: false, type: 'string', maxLength: 50 },
};

// Validate field against schema
function validateField(value, schema) {
  if (schema.required && (value === undefined || value === null || value === '')) {
    return { valid: false, error: 'Required' };
  }

  if (!schema.required && value === undefined) {
    return { valid: true, value: schema.default };
  }

  if (typeof value !== schema.type) {
    return { valid: false, error: `Expected ${schema.type}` };
  }

  if (schema.minLength && value.length < schema.minLength) {
    return { valid: false, error: `Minimum length ${schema.minLength}` };
  }

  if (schema.maxLength && value.length > schema.maxLength) {
    return { valid: false, error: `Maximum length ${schema.maxLength}` };
  }

  if (schema.min !== undefined && value < schema.min) {
    return { valid: false, error: `Minimum value ${schema.min}` };
  }

  if (schema.max !== undefined && value > schema.max) {
    return { valid: false, error: `Maximum value ${schema.max}` };
  }

  if (schema.enum && !schema.enum.includes(value)) {
    return { valid: false, error: `Must be one of: ${schema.enum.join(', ')}` };
  }

  return { valid: true, value };
}

// Validate request body against schema
export function validateSchema(data, schema) {
  const errors = {};
  const validated = {};

  for (const [field, fieldSchema] of Object.entries(schema)) {
    const result = validateField(data[field], fieldSchema);

    if (!result.valid) {
      errors[field] = result.error;
    } else {
      validated[field] = result.value;
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    data: validated,
    errors,
  };
}

// Express middleware for schema validation
export function schemaValidator(schema) {
  return (req, res, next) => {
    const validation = validateSchema(req.body, schema);

    if (!validation.valid) {
      logger.warn('Schema validation failed', {
        path: req.path,
        errors: validation.errors
      });
      return res.status(400).json({
        message: 'Validation failed',
        errors: validation.errors,
      });
    }

    req.validatedData = validation.data;
    next();
  };
}
