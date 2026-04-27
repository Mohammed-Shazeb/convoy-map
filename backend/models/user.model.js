import mongoose from "mongoose";

const userSchema = new mongoose.Schema({
  username: {
    type: String,
    required: true,
    trim: true,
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
    default: null,
  },
  authSub: {
    type: String,
    default: null,
    index: true,
  },
  location: {
    lat: { type: Number, default: null },
    lng: { type: Number, default: null },
  },
  speed: {
    type: Number,
    default: 0,
  },
  heading: {
    type: Number,
    default: 0,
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
// Compound index for duplicate prevention
userSchema.index({ tripId: 1, authSub: 1 }, { sparse: true });

const User = mongoose.model("User", userSchema);
export default User;
