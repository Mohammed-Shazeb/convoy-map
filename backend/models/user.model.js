import mongoose from "mongoose";

const userSchema = new mongoose.Schema({
  username: {
    type: String,
    required: true,
    trim: true,
    minlength: 1,
    maxlength: 50,
    match: /^[a-zA-Z0-9_\- ]+$/,
  },
  tripId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Trip",
    default: null,
  },
  vehicleId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Vehicle",
    default: null,
  },
  isHost: {
    type: Boolean,
    default: false,
  },
  authProvider: {
    type: String,
    required: true,
    enum: ['google'],
    default: 'google',
  },
  authSub: {
    type: String,
    required: true,
    trim: true,
    minlength: 1,
    maxlength: 255,
    index: true,
  },
  membershipEpoch: {
    type: Number,
    required: true,
    default: 1,
    min: 1,
    validate: Number.isSafeInteger,
  },
  locationVersion: {
    type: Number,
    required: true,
    default: 0,
    min: 0,
    validate: Number.isSafeInteger,
  },
  telemetryEnabled: {
    type: Boolean,
    required: true,
    default: true,
  },
  location: {
    lat: {
      type: Number,
      default: null,
      min: -90,
      max: 90,
      validate: (value) => value === null || Number.isFinite(value),
    },
    lng: {
      type: Number,
      default: null,
      min: -180,
      max: 180,
      validate: (value) => value === null || Number.isFinite(value),
    },
  },
  // Speed is stored in kilometres per hour.
  speed: {
    type: Number,
    required: true,
    default: 0,
    min: 0,
    validate: Number.isFinite,
  },
  heading: {
    type: Number,
    required: true,
    default: 0,
    min: 0,
    max: 360,
    validate: Number.isFinite,
  },
  observedAt: {
    type: Date,
    default: null,
  },
  lastLocationUpdate: {
    type: Date,
    default: null,
  },
},{timestamps: true});

// Compound index for finding users in a trip
userSchema.index({ tripId: 1, username: 1 });
// Index for finding users by trip
userSchema.index({ tripId: 1 });
// Index for tracking online status
userSchema.index({ lastLocationUpdate: 1 });
// Index for auth lookup
userSchema.index({ authProvider: 1, authSub: 1 });
// Detached memberships may coexist; trip membership is unique per identity.
userSchema.index({ tripId: 1, authSub: 1 }, {
  unique: true,
  partialFilterExpression: { tripId: { $type: 'objectId' } },
});

const User = mongoose.model("User", userSchema);
export default User;
