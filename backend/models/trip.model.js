import mongoose from "mongoose";

const tripSchema = new mongoose.Schema({
  tripCode: {
    type: String,
    required: true,
    unique: true,
  },
  source: {
    type: String,
    required: true,
  },
  destination: {
    type: String,
    required: true,
  },
  status: {
    type: String,
    enum: ["active", "completed", "cancelled"],
    default: "active",
  },
  hostId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
  tripMode: {
    type: String,
    enum: ["solo", "group"],
    default: "solo",
  },
  // Shared write fence for membership, lifecycle and telemetry transactions.
  revision: {
    type: Number,
    required: true,
    default: 0,
    min: 0,
    validate: Number.isSafeInteger,
  },
  hasStarted: {
    type: Boolean,
    default: false,
  },
  startedAt: {
    type: Date,
    default: null,
  },
  completedAt: {
    type: Date,
    default: null,
  },
},{timestamps: true});

// Index for active trips lookup
tripSchema.index({ status: 1, createdAt: -1 });
// Index for finding trips by code
tripSchema.index({ tripCode: 1, status: 1 });
// Index for finding host trips
tripSchema.index({ hostId: 1, status: 1 });

const Trip =  mongoose.model("Trip", tripSchema);
export default Trip;
