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
    minlength: 1,
    maxlength: 100,
  },
  type: {
    type: String,
    required: true,
    trim: true,
    enum: ['car', 'bike', 'others'],
  },
}, { timestamps: true });

vehicleSchema.index({ tripId: 1 });

const Vehicle = mongoose.model("Vehicle", vehicleSchema);
export default Vehicle;