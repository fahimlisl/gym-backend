import { Router } from "express";
import {
  fetchAllNonSuperAdmins,
  getAAdmin,
  getAdminProfile,
  getTrainerVerificationPhotos,
  loginAdmin,
  logOutAdmin,
  registerAdmin,
  removeAdmin,
  togglePermission,
  uploadTrainerVerificationAvatar,
} from "../controllers/admin.controllers.js";
import { verifyJWT } from "../middlewares/auth.middlewares.js";
import {
  addSupplement,
  adminCheckoutSupplement,
  destroySupplement,
  editSupplement,
  fetchAllSupp,
  fetchAllSuppBill,
  fetchParticularSupp,
  toggleShipped,
  validateSupplementCoupon,
} from "../controllers/supplement.controllers.js";
import { upload } from "../middlewares/multer.middlewares.js";
import { isAdmin } from "../middlewares/isAdmin.middlewares.js";
import { isSuperAdmin } from "../middlewares/isSuperAdmin.middlewares.js";
import {
  createBonus,
  deleteBonus,
  destroyTrainer,
  editBonus,
  editTrainer,
  fetchAllBonus,
  fetchAllTrainer,
  fetchParticularTrainer,
  fetchSponsorOfTrainers,
  registerTrainer,
} from "../controllers/trainer.controllers.js";
import {
  addMemberToAdviceFit,
  archiveMember,
  assignPT,
  blockMemberAdviceFit,
  chagneDate,
  changePtBillDate,
  changeTrainer,
  checkIfTempBillExist,
  destroyUser,
  editUser,
  fetchAllPTPlansForAParticularUser,
  fetchAllUser,
  fetchParticularUser,
  registerUser,
  removePt,
  renewalPtSub,
  renewalSubscription,
  syncMemberWithAdviceFit,
  unblockMemberAdviceFit,
} from "../controllers/user.controllers.js";
import {
  calculateTotalInLet,
  fetchAllTransactions,
  fetchDashboardRevenue,
  fetchRecentTransactions,
  fetchRevenueBySource,
} from "../controllers/transaction.controllers.js";
import {
  addCafeAdmin,
  destroyCafeAdmin,
  fetchAllCafeAdmin,
} from "../controllers/cafeAdmin.controllers.js";
import {
  addCafeItem,
  addCateGory,
  destroyCafeItem,
  editCafeItem,
  fetchAllCafeItems,
  fetchEveryCafeOderOfAllStuff,
  fetchParticularCafeItem,
  getCafeCategories,
  toggleAvailabilty,
} from "../controllers/cafeItem.controllers.js";
import {
  createWorkoutTemplate,
  addDayToTemplate,
  addExerciseToDay,
  getTemplate,
  getAdminTemplates,
  updateExercise,
  deleteExercise,
  deleteDay,
  deleteTemplate,
} from "../controllers/workout.controllers.js";
import {
  generateDiet,
  approveDiet,
  showParticularDiet,
  checkIfDietExists,
  approveCheck,
  editDiet,
} from "../controllers/diet.controllers.js";
import {
  addCoupon,
  destroyCoupon,
  editCoupons,
  fetchAllCoupons,
  fetchParticularCoupon,
  toggleCouponExpire,
} from "../controllers/coupon.controllers.js";
import {
  addExpense,
  destroyExpense,
  editExpense,
  fetchAllExpenses,
  fetchEquipmentsExpenses,
} from "../controllers/expense.controllers.js";
import { getMemberMonthlyAttendance, getMonthlyAttendance, getTodayAttendance, markAttendance } from "../controllers/attendence.controllers.js";
import { generateresetPasswordToken, validateOTPandChangePassword } from "../service/reset.service.js";
import { Admin } from "../models/admin.models.js";
import { changePassword } from "../service/change.password.service.js";
import {
  addBenefits,
  addPlan,
  destroyPlan,
  editPlan,
  fetchAllPlans,
  fetchParticularPlan,
  fetchPtPlans,
  fetchSubPlans,
  removeBenefits,
} from "../controllers/plans.controllers.js";
import { approve, fetchAllRequests, fetchParticularRequest } from "../controllers/user.ptbill.temp.controllers.js";
import { addOffer, broadCastOffer, cancelBroadcast, deleteOffer, editOffer, fetchOffer, getAudiencePreview, getBroadcastDetails, getBroadcastHistory, getBroadcastWhatsAppStatus, resumeBroadcast, toggleOfferActive } from "../controllers/offer.controllers.js";
import {
  assignWorkoutToUser,
  deleteAssignedWorkout,
  deleteExerciseFromAssignedWorkout,
  getAllAssignedWorkouts,
  getSingleAssignedWorkout,
  getUserWorkout,
  updateCurrentWeek,
  updateExerciseInAssignedWorkout,
  updateWorkoutStatus,
} from "../controllers/assignedWorkout.controllers.js";
import { addPaymentIn, deletePaymentIn, editPaymentIn } from "../controllers/paymentIn.controllers.js";
import { addFood, getAllFoods } from "../controllers/food.controllers.js";
import { getAdminTodayOfTrainerAttendance, getSingleTrainerMonthlyAttendance, getTrainerMonthlyAttendance } from "../controllers/trainerAttendance.controllers.js";
import {
  addTrainerCoupon,
  destroyTrainerCoupon,
  editTrainerCoupons,
  fetchAllTrainerCoupons,
  fetchParticularTrainerCoupon,
  toggleTrainerCouponExpire,
} from "../controllers/trainercoupon.controllers.js";
import { sendWpMessage } from "../service/sendWp.js";
import { refreshAccessToken } from "../service/refresh.access.service.js";
import { faceUpload } from "../middlewares/faceUpload.middleware.js";
import { disableTrainerSchedule, fetchTrainerSchedule, upsertTrainerSchedule } from "../controllers/admin.schedule.controller.js";
import { getAllTrainerAttendanceByDate, getTrainerAttendanceByDate } from "../controllers/admin.attendance.controller.js";
import { getAdminMemberComplaints, getAdminMemberComplaintStats, updateAdminMemberComplaintStatus } from "../controllers/memberComplaint.controllers.js.js";

const router = Router();

router.route("/register").post(registerAdmin);
router.route("/login").post(loginAdmin);
router.route("/logout").post(verifyJWT, logOutAdmin);
router.route("/change/password").patch(verifyJWT, isAdmin, changePassword(Admin));
router.route("/reset/password/token").post(generateresetPasswordToken(Admin));
router.route("/reset/password").post(validateOTPandChangePassword(Admin));
router.route("/toggle/permission/:permission/:adminId").patch(verifyJWT,isAdmin,isSuperAdmin,togglePermission);
router.route("/fetch/admins").get(verifyJWT,isAdmin,isSuperAdmin,fetchAllNonSuperAdmins);

// user/member
router.route("/registerUser").post(upload.single("avatar"), verifyJWT, isAdmin, registerUser);
router.route("/destroy-user/:id").delete(verifyJWT, isAdmin, destroyUser);
router.route("/renewalSubscription/:id/:planId").patch(verifyJWT, isAdmin, renewalSubscription);
router.route("/edit-user/:id").patch(upload.single("avatar"), verifyJWT, isAdmin, editUser);
router.route("/fetchAllUser").get(verifyJWT, isAdmin, fetchAllUser);
router.route("/fetchParticularUser/:id").get(verifyJWT, isAdmin, fetchParticularUser);
router.route("/subscription/change/date/:userId").patch(verifyJWT,isAdmin,chagneDate);
router.route("/ptbill/change/date/:userId").patch(verifyJWT,isAdmin,changePtBillDate)
// router.route("/fetch/ptplans/:userId").get(verifyJWT,isAdmin,fetchAllPTPlansForAParticularUser)
router.get(
  "/personal-training/member/:member_id/plans",
  verifyJWT,isAdmin,fetchAllPTPlansForAParticularUser
);
router.patch(
  "/personal-training/change/trainer/:member_id/:subscription_id/:trainer_id",
  verifyJWT,isAdmin,changeTrainer
);

// personal training
router.route("/personal-training/:member_id/:trainer_id/:plan_id").post(verifyJWT, isAdmin, assignPT);
router.route("/personal-training-renewal/:member_id/:trainer_id/:plan_id").post(verifyJWT, isAdmin, renewalPtSub);
// router.route("/personal-training/change/trainer/:member_id/:trainer_id").patch(verifyJWT,isAdmin,changeTrainer)
router.route("/personal-training/check/self/pt/:userId").get(verifyJWT,isAdmin,checkIfTempBillExist)
router.route("/personal-training/remove/:userId").patch(verifyJWT,isAdmin,removePt)

// supplement
router.route("/add-supplement").post(upload.array("images", 6), verifyJWT, isAdmin, addSupplement);
router.route("/edit-supplement/:id").patch(upload.single("images"), verifyJWT, isAdmin, editSupplement);
router.route("/destroy-supplement/:id").delete(verifyJWT, isAdmin, destroySupplement);
router.route("/fetch-supplements").get(verifyJWT, isAdmin, fetchAllSupp);
router.route("/fetchParticularSupp/:id").get(verifyJWT, isAdmin, fetchParticularSupp);

// trainer
router.route("/register-trainer").post(upload.single("avatar"), verifyJWT, isAdmin, registerTrainer);
router.route("/destroy-trainer/:id").delete(verifyJWT, isAdmin, destroyTrainer);
router.route("/edit-trainer/:id").patch(verifyJWT, isAdmin, editTrainer);
router.route("/fetchAllTrainer").get(verifyJWT, isAdmin, fetchAllTrainer);
router.route("/fetchParticularTrainer/:id").get(verifyJWT, isAdmin, fetchParticularTrainer);
router.route("/fetchSponsors/:trainerId").get(verifyJWT,isAdmin,fetchSponsorOfTrainers)

// plans
router.route("/plan/add").post(verifyJWT, isAdmin, addPlan);
router.route("/plan/edit/:planId").patch(verifyJWT, isAdmin, editPlan);
router.route("/plan/destroy/:planId").delete(verifyJWT, isAdmin, destroyPlan);
router.route("/plan/fetch/all").get(verifyJWT, isAdmin, fetchAllPlans);
router.route("/plan/pt/fetch/all").get(verifyJWT, isAdmin, fetchPtPlans);
router.route("/plan/add/benefit/:planId").patch(verifyJWT, isAdmin, addBenefits);
router.route("/plan/remove/benefit/:planId/:subBenefitId").patch(verifyJWT, isAdmin, removeBenefits);
router.route("/plan/fetch/:planId").get(verifyJWT, isAdmin, fetchParticularPlan);
router.route("/plans/sub/fetch/all").get(verifyJWT, isAdmin, fetchSubPlans);
router.route("/plans/sub/fetch/:planId").get(verifyJWT, isAdmin, fetchParticularPlan);

// approval
router.route("/pt/request/approval/:tempBillId").post(verifyJWT, isAdmin, approve);
router.route("/pt/request/all").get(verifyJWT, isAdmin, fetchAllRequests);
router.route("/pt/request/:reqId").get(verifyJWT, isAdmin, fetchParticularRequest);

// transactions
router.route("/fetchAllTransactions").get(verifyJWT, isAdmin, fetchAllTransactions);
router.route("/calculateTotalInLet").get(verifyJWT, isAdmin, calculateTotalInLet);
router.route("/fetchAllCafeOrders").get(verifyJWT, isAdmin, fetchEveryCafeOderOfAllStuff);

// revenue
router.get("/dashboard-revenue", verifyJWT, isAdmin, fetchDashboardRevenue);
router.get("/revenue-by-source", verifyJWT, isAdmin, fetchRevenueBySource);
router.get("/recent-transactions", verifyJWT, isAdmin, fetchRecentTransactions);

// cafe admins
router.route("/add-cafe-admin").post(verifyJWT, isAdmin, addCafeAdmin);
router.route("/fetchAllCafeAdmin").get(verifyJWT, isAdmin, fetchAllCafeAdmin);
router.route("/destroyCafeAdmin/:id").delete(verifyJWT, isAdmin, destroyCafeAdmin);

// cafe items
router.route("/add-item").post(upload.single("image"), verifyJWT, isAdmin, addCafeItem);
router.route("/destroy-item/:id").delete(verifyJWT, isAdmin, destroyCafeItem);
router.route("/edit-item/:id").post(verifyJWT, isAdmin, editCafeItem);
router.route("/fetchAllCafeItem").get(verifyJWT, isAdmin, fetchAllCafeItems);
router.route("/fetchParticularCafeItem/:id").get(verifyJWT, isAdmin, fetchParticularCafeItem);
router.route("/toggleAvailability/:id").patch(verifyJWT, isAdmin, toggleAvailabilty);
router.route("/add/cafe/category").post(verifyJWT, addCateGory);
router.route("/get/cafe/categories").get(verifyJWT, isAdmin, getCafeCategories);

// permission given to all admins 
router.route("/coupon").post(verifyJWT, isAdmin, fetchParticularCoupon);


// coupon — super admin only
router.route("/add-coupon").post(verifyJWT, isAdmin, addCoupon);
router.route("/fetchAllCoupons").get(verifyJWT, isAdmin, fetchAllCoupons);
router.route("/edit-coupon/:id").patch(verifyJWT, isAdmin, editCoupons);
router.route("/toggleCouponExpire/:id").patch(verifyJWT, isAdmin, toggleCouponExpire);
router.route("/destroyCoupon/:id").delete(verifyJWT, isAdmin, destroyCoupon);

// comenting out cuz coupon access is required for normal admins as well
// router.route("/add-coupon").post(verifyJWT, isAdmin, isSuperAdmin, addCoupon);
// router.route("/fetchAllCoupons").get(verifyJWT, isAdmin, fetchAllCoupons);
// router.route("/edit-coupon/:id").patch(verifyJWT, isAdmin, isSuperAdmin, editCoupons);
// router.route("/toggleCouponExpire/:id").patch(verifyJWT, isAdmin, isSuperAdmin, toggleCouponExpire);
// router.route("/destroyCoupon/:id").delete(verifyJWT, isAdmin, isSuperAdmin, destroyCoupon);
// router.route("/coupon").post(verifyJWT, isAdmin, isSuperAdmin, fetchParticularCoupon);

// trainer coupon — super admin only
// router.route("/add/trainer/coupon/:trainerId").post(verifyJWT, isAdmin, isSuperAdmin, addTrainerCoupon);
// router.route("/fetch/trainer/coupon/all").get(verifyJWT, isAdmin, fetchAllTrainerCoupons);
// router.route("/edit/trainer/coupon/:id").patch(verifyJWT, isAdmin, isSuperAdmin, editTrainerCoupons);
// router.route("/toggle/trainer/coupon/:id").patch(verifyJWT, isAdmin, isSuperAdmin, toggleTrainerCouponExpire);
// router.route("/fetch/trainer/coupon").post(verifyJWT, isAdmin, isSuperAdmin, fetchParticularTrainerCoupon);
// router.route("/destroy/trainer/coupon/:id").delete(verifyJWT, isAdmin, isSuperAdmin, destroyTrainerCoupon);

// write in logic of trainer coupon contorller so that in there can be manually checked weather its accessable for that particualr admin , for now removing the isSuperAdmin middleware form the routes
router.route("/add/trainer/coupon/:trainerId").post(verifyJWT, isAdmin, addTrainerCoupon);
router.route("/fetch/trainer/coupon/all").get(verifyJWT, isAdmin, fetchAllTrainerCoupons);
router.route("/edit/trainer/coupon/:id").patch(verifyJWT, isAdmin, editTrainerCoupons);
router.route("/toggle/trainer/coupon/:id").patch(verifyJWT, isAdmin, toggleTrainerCouponExpire);
router.route("/fetch/trainer/coupon").post(verifyJWT, isAdmin, fetchParticularTrainerCoupon);
router.route("/destroy/trainer/coupon/:id").delete(verifyJWT, isAdmin, destroyTrainerCoupon);

// expense — view only for regular admin, mutate for super admin only
router.route("/fetchAllExpenses").get(verifyJWT, isAdmin, fetchAllExpenses);
router.route("/fetchEquipmentsExpenses").get(verifyJWT, isAdmin, fetchEquipmentsExpenses);
router.route("/add-expense").post(verifyJWT, isAdmin, addExpense);
router.route("/edit-expense/:id").patch(verifyJWT, isAdmin, editExpense);
router.route("/delete-expense/:expnseId").delete(verifyJWT, isAdmin, destroyExpense);

// payment in
router.route("/add/payment/in").post(verifyJWT, isAdmin, addPaymentIn);
router.route("/edit/payment/in/:id").patch(verifyJWT, isAdmin, editPaymentIn);
router.route("/delete/payment/in/:id").delete(verifyJWT, isAdmin, deletePaymentIn);

// attendance
router.route("/mark/attendence").post(verifyJWT, isAdmin, markAttendance);
router.route("/today/attendence").get(verifyJWT, isAdmin, getTodayAttendance);
router.route("/month/attendence/:memberId").get(verifyJWT, isAdmin, getMemberMonthlyAttendance);
router.route("/month/attendence").get(verifyJWT, isAdmin, getMonthlyAttendance);

// trainer attendance
router.route("/attendance/trainer/today").get(verifyJWT, isAdmin, getAdminTodayOfTrainerAttendance);
router.route("/attendance/trainer/month").get(verifyJWT, isAdmin, getTrainerMonthlyAttendance);
router.route("/attendance/trainer/:trainerId/month").get(verifyJWT, isAdmin, getSingleTrainerMonthlyAttendance);

// offer
router.route("/offer/add").post(verifyJWT, isAdmin, addOffer);
router.route("/offer/edit/:offerId").post(verifyJWT, isAdmin, editOffer);
router.route("/offer/delete/:offerId").delete(verifyJWT, isAdmin, deleteOffer);
router.route("/offer/toggle/:offerId").patch(verifyJWT, isAdmin, toggleOfferActive);
router.route("/offer/fetch/all").get(verifyJWT, isAdmin, fetchOffer);

// workout templates
router.route("/create/template").post(verifyJWT, isAdmin, createWorkoutTemplate);
router.route("/get/template/all").get(verifyJWT, isAdmin, getAdminTemplates);
router.route("/get/template/:templateId").get(verifyJWT, isAdmin, getTemplate);
router.route("/delete/template/:templateId").get(verifyJWT, isAdmin, deleteTemplate);
router.route("/template/:templateId/days").post(verifyJWT, isAdmin, addDayToTemplate);
router.route("/template/:templateId/days/:dayId").delete(verifyJWT, isAdmin, deleteDay);
router.route("/template/:templateId/days/:dayId/exercises").post(verifyJWT, isAdmin, addExerciseToDay);
router.route("/template/:templateId/days/:dayId/exercises/:exerciseId").put(verifyJWT, isAdmin, updateExercise);
router.route("/template/:templateId/days/:dayId/exercises/:exerciseId").delete(verifyJWT, isAdmin, deleteExercise);

// assigned workouts
router.post("/assign/workout", verifyJWT, isAdmin, assignWorkoutToUser);
router.get("/user/:userId/workout", verifyJWT, isAdmin, getUserWorkout);
router.put("/workout/:workoutId/week/:weekNumber/day/:dayId/exercise/:exerciseId", verifyJWT, isAdmin, updateExerciseInAssignedWorkout);
router.put("/workout/:workoutId/current-week", verifyJWT, isAdmin, updateCurrentWeek);
router.put("/workout/:workoutId/status", verifyJWT, isAdmin, updateWorkoutStatus);
router.delete("/workout/:workoutId", verifyJWT, isAdmin, deleteAssignedWorkout);
router.get("/workouts/all", verifyJWT, isAdmin, getAllAssignedWorkouts);
router.get("/workout/:workoutId", verifyJWT, isAdmin, getSingleAssignedWorkout);
router.delete("/workout/:workoutId/week/:weekNumber/day/:dayId/exercise/:exerciseId", verifyJWT, isAdmin, deleteExerciseFromAssignedWorkout);

// supplement bills
router.route("/checkout/supplement").post(verifyJWT, isAdmin, adminCheckoutSupplement);
router.route("/validate-coupon/supplement").post(verifyJWT, isAdmin, validateSupplementCoupon);
router.route("/fetch/supp/bill/all").get(verifyJWT, isAdmin, fetchAllSuppBill);
router.route("/supp/bill/toggle/:billId").get(verifyJWT, isAdmin, toggleShipped);

// diet
router.post("/diet/generate", verifyJWT, isAdmin, upload.array("photos"), generateDiet);
router.patch("/diet/edit/:dietId", verifyJWT, isAdmin, upload.array("photos"), editDiet);
router.patch("/diet/approve/:dietId", verifyJWT, isAdmin, approveDiet);
router.route("/getAllFoods").get(verifyJWT, isAdmin, getAllFoods);
router.route("/addFoodtoDB").post(verifyJWT, isAdmin, addFood);
router.route("/diet/show/:id").get(verifyJWT, isAdmin, showParticularDiet);
router.route("/diet/check/:id").get(verifyJWT, isAdmin, checkIfDietExists);
router.route("/diet/check/status/:id").get(verifyJWT, isAdmin, approveCheck);

router.route("/get/me").get(verifyJWT, isAdmin,getAdminProfile)
router.route("/get/a/:_id").get(verifyJWT,isAdmin,getAAdmin)
router.route("/remove/admin/:adminId").delete(verifyJWT,isAdmin,isSuperAdmin,removeAdmin)
// send wp messages
router.route("/api/send-whatsapp").post(verifyJWT,isAdmin,sendWpMessage)

// refreshing token 
router.route("/refresh").post(refreshAccessToken(Admin));

// trainer face 
router.patch(
  "/trainer/:trainerId/verification-avatar",
  verifyJWT,
  isAdmin,
  faceUpload.array("verificationAvatar",5),
  uploadTrainerVerificationAvatar
);

router.route("/trainer/:trainerId/schedule")
  .get(verifyJWT, isAdmin, fetchTrainerSchedule)
  .put(verifyJWT, isAdmin, upsertTrainerSchedule)
  .delete(verifyJWT, isAdmin, disableTrainerSchedule);


  router.get(
  "/trainer-attendance",
  verifyJWT,isAdmin,
  getAllTrainerAttendanceByDate
);

router.get(
  "/trainer-attendance/:trainerId",
  verifyJWT,isAdmin,
  getTrainerAttendanceByDate
);

router.get(
  "/trainer/:trainerId/verification-photos",
  verifyJWT,
  isAdmin,
  getTrainerVerificationPhotos
);

// get complaint statistics
router.get(
  "/member-complaints/stats",
  verifyJWT,isAdmin,
  getAdminMemberComplaintStats
);

// get all complaints with filters and pagination
router.get(
  "/member-complaints",
  verifyJWT,isAdmin,
  getAdminMemberComplaints
);

// update complaint status
router.patch(
  "/member-complaints/:id/status",
  verifyJWT,isAdmin,
  updateAdminMemberComplaintStatus
);

// for trainer bonus
router.route("/trainer/bonus/create/:trainerId").post(verifyJWT,isAdmin,createBonus);
router.route("/trainer/bonus/edit/:bonusId").patch(verifyJWT,isAdmin,editBonus);
router.route("/trainer/bonus/delete/:bonusId").delete(verifyJWT,isAdmin,deleteBonus);
router.route("/trainer/bonus/fetch/:trainerId").get(verifyJWT,isAdmin,fetchAllBonus);

// user archive 
router.route("/user/archive/toggle/:userId").patch(verifyJWT,isAdmin,archiveMember);

// broadcast
router.route("/broadcast/send").post(verifyJWT,isAdmin,broadCastOffer);
router.route("/broadcast/audience-preview").get(verifyJWT,isAdmin,getAudiencePreview);
router.route("/broadcast/whatsapp-status").get(verifyJWT,isAdmin,getBroadcastWhatsAppStatus);
router.route("/broadcast/history").get(verifyJWT,isAdmin,getBroadcastHistory);
router.route("/broadcast/:broadcastId").get(verifyJWT,isAdmin,getBroadcastDetails);
router.route("/broadcast/:broadcastId/cancel").patch(verifyJWT,isAdmin,cancelBroadcast);
router.route("/broadcast/:broadcastId/resume").patch(verifyJWT,isAdmin,resumeBroadcast);


// advicefit 
// AdviceFit
router.route("/advicefit/member/create/:userId").post(verifyJWT, isAdmin, addMemberToAdviceFit);
router.route("/advicefit/sync/:userId").post(verifyJWT, isAdmin, syncMemberWithAdviceFit);
router.route("/advicefit/member/block/:userId").post(verifyJWT, isAdmin, blockMemberAdviceFit);
router.route("/advicefit/member/unblock/:userId").post(verifyJWT, isAdmin,unblockMemberAdviceFit);


export default router;