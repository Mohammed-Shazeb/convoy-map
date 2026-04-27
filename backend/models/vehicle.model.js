import mongoose from "mongoose";

const vehicleSchema = new mongoose.Schema({
  tripId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Trip",
    required: true,
  },
  vehicleName: {
    type: String,
    required: true,
    trim: true,
  },
  type: {
    type: String,
    required: true,
    trim: true,
  },
}, { timestamps: true });

vehicleSchema.index({ tripId: 1 });

const Vehicle = mongoose.model("Vehicle", vehicleSchema);
export default Vehicle;