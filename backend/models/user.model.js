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

const User = mongoose.model("User", userSchema);
export default User;
