import { Router } from "express";
import { getGeocode, getReverseGeocode, getRoute, suggestLocations } from "../controllers/map.controller.js";

const router = Router();

router.route("/geocode").get(getGeocode);
router.route("/reverse-geocode").get(getReverseGeocode);
router.route("/route").get(getRoute);
router.route("/suggest").get(suggestLocations);

export default router;
