import { Router } from "express";
import { checkoutSupplements, checkUserSupp, fetchAllSupp, fetchParticularSupp, validateSupplementCoupon } from "../controllers/supplement.controllers.js";
import { fetchAllTrainer, fetchParticularTrainer } from "../controllers/trainer.controllers.js";
import { fetchAllPlans, fetchIntelligencePlans } from "../controllers/plans.controllers.js";
import { fetchParticularCoupon } from "../controllers/coupon.controllers.js";
import { fetchOffer } from "../controllers/offer.controllers.js";
import { markAttendanceByQR } from "../controllers/attendence.controllers.js";
import { checkoutTrainer, markTrainerAttendanceByQR } from "../controllers/trainerAttendance.controllers.js";
import { fetchParticularTrainerCoupon } from "../controllers/trainercoupon.controllers.js";
import { sendWpMessage } from "../service/sendWp.js";

const router = Router();


// supplement
router.route("/fetch-supplements").get(fetchAllSupp)
router.route("/fetchParticularSupp/:id").get(fetchParticularSupp)


// trainer
router.route("/fetchAllTrainer").get(fetchAllTrainer)
router.route("/fetchParticularTrainer/:id").get(fetchParticularTrainer)

//pricing
router.route("/plan/fetch/all").get(fetchAllPlans)
router.get("/plan/fetch/intelligence", fetchIntelligencePlans);

//
router.route("/coupon").post(fetchParticularCoupon)
router.route("/fetch/trainer/coupon").post(fetchParticularTrainerCoupon)
router.route("/offer/fetch/all").get(fetchOffer)
// attendance public — no auth middleware
router.post("/attendance/qr", markAttendanceByQR);
router.route("/attendance/trainer/qr").post(markTrainerAttendanceByQR)
router.route("/attendance/trainer/checkout").post(checkoutTrainer)

router.post("/supplements/validate-coupon", validateSupplementCoupon);
router.post("/supplements/checkout", checkoutSupplements);
router.get("/user/check-phone/:phoneNumber",checkUserSupp)

// sending whtsapp
router.route("/api/send-whatsapp").post(sendWpMessage)

export default router;
