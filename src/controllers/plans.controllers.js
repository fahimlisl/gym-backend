import mongoose from "mongoose";
import { ApiError } from "../utils/ApiError.js";
import { asyncHandler } from "../utils/AsyncHandler.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { Plan } from "../models/plans.models.js";
import { validateAllowance, text } from "../service/onlinePT/policy.js";
import { writeAudit } from "../service/onlinePT/audit.js";

function requirePlanAllowanceAccess(admin) {
    if (!admin?.isSuperAdmin && !(admin?.plans?.allow && !admin.plans.isReadOnly)) {
        throw new ApiError(403, "Plan write permission required to configure an Online PT allowance");
    }
}

const addPlan = asyncHandler(async(req,res) => {
    const {basePrice,finalPrice,title,duration,bio,category,sessionAllowance
        ,benefits // we will be needing to add benefits to add difreently cuz its a array
    } = req.body;
    if([finalPrice,title,duration,bio,category].some((t) => !t && t !== 0)){
        throw new ApiError(400,"final price , title , duration , bio and benefits are must requried!")
    }
    const p = await Plan.findOne(
        {
            $and:[
                {category},{duration}
            ]
        }
    )

    if(p){
        throw new ApiError(400,`under ${category} ${duration} plan already exists`)
    }


    const fields = { category, basePrice: basePrice || 0, title, finalPrice, duration, bio };
    let plan;
    if (category === "ONLINE_PT") {
        requirePlanAllowanceAccess(req.user);
        fields.sessionAllowance = validateAllowance(sessionAllowance);
        const reason = text(req.body.allowanceReason, 500, "allowance reason");
        plan = await mongoose.connection.transaction(async (tx) => {
            const [created] = await Plan.create([fields], { session: tx });
            await writeAudit(req.user._id, "plan.allowance-configured", created._id, {
                reason, after: { allowance: fields.sessionAllowance },
            }, tx);
            return created;
        });
    } else {
        plan = await Plan.create(fields);
    }
    if(!plan) throw new ApiError(400, "internal server error , wasn't able to create the desired plan!");
    return res
    .status(200)
    .json(
        new ApiResponse(
            200,
            plan,
            "plan has been created successfully"
        )
    )
});

const editPlan = asyncHandler(async(req,res) => {
    const planId = req.params.planId;
    const {basePrice,finalPrice,title,duration,bio,sessionAllowance
        ,benefits // we will be needing to add benefits to add difreently cuz its a array
    } = req.body;

    const plan = await Plan.findById(planId);
    if (!plan) throw new ApiError(404, "Plan not found");
    if ([basePrice, finalPrice, title, duration, bio, sessionAllowance].every((value) => value === undefined)) {
        throw new ApiError(400, "At least one updated field is required");
    }
    const fields = {
        basePrice: basePrice || plan.basePrice || 0,
        finalPrice: finalPrice ?? plan.finalPrice,
        title: title ?? plan.title,
        duration: duration ?? plan.duration,
        bio: bio ?? plan.bio,
    };
    let updatedPlan;
    if (sessionAllowance !== undefined && sessionAllowance !== plan.sessionAllowance) {
        if (plan.category !== "ONLINE_PT") throw new ApiError(400, "Session allowances apply only to Online PT plans");
        requirePlanAllowanceAccess(req.user);
        fields.sessionAllowance = validateAllowance(sessionAllowance);
        const reason = text(req.body.allowanceReason, 500, "allowance reason");
        updatedPlan = await mongoose.connection.transaction(async (tx) => {
            const previous = await Plan.findById(planId).select("sessionAllowance").session(tx).lean();
            if (!previous) throw new ApiError(404, "Plan not found");
            const updated = await Plan.findByIdAndUpdate(planId, { $set: fields }, { new: true, runValidators: true, session: tx });
            await writeAudit(req.user._id, "plan.allowance-changed", planId, {
                reason, before: { allowance: previous.sessionAllowance ?? null }, after: { allowance: fields.sessionAllowance },
            }, tx);
            return updated;
        });
    } else {
        updatedPlan = await Plan.findByIdAndUpdate(planId, { $set: fields }, { new: true });
    }

    if(!updatedPlan) {
        throw new ApiError(500,"internal server error , wasn't able to update plan! contact developer");
    }

    return res
    .status(200)
    .json(
        new ApiResponse(
            200,
            updatedPlan,
            "finally plan is updated"
        )
    )
});

const destroyPlan = asyncHandler(async(req,res) => {
    const planId = req.params.planId;
    const plan = await Plan.findByIdAndDelete(planId);
    if(!plan) throw new ApiError(400,"wasn't able to found plan and deletation wasn't possible.");

    return res
    .status(200)
    .json(
        new ApiResponse(
            200,
            {},
            "plan has been suscessfully deleted"
        )
    )
});

const addBenefits = asyncHandler(async(req,res) => {
    const planId = req.params.planId;
    const plan = await Plan.findById(planId);
    if(!plan) throw new ApiError(400,"plan wasn't abel to found out");
    const {title} = req.body;
    const p = await Plan.findByIdAndUpdate(planId,
        {
            $push:{
                benefits:{
                    heading:title
                }
            }
        },
        {
            new:true
        }
    );
    if(!p) throw new ApiError(500,"internal server error , wasn't able to add benefit");
    return res
    .status(200)
    .json(
         new ApiResponse(
            200,
            p,
            "benefit has been pushed successfully"
         )
    )
});

const removeBenefits = asyncHandler(async(req,res) => {
    const planId = req.params.planId;
    const subBenefitId = req.params.subBenefitId;

    const plan = await Plan.findByIdAndUpdate(planId,
        {
            $pull:{
                benefits : {_id : subBenefitId }
            }
        },
        {
            new:true
        }
    );

    return res
    .status(200)
    .json(
        new ApiResponse(
            200,
            plan,
            "removed benefit"
        )
    )
})


const fetchAllPlans = asyncHandler(async(req,res) => {
    const plans = await Plan.find({});
    return res
    .status(200)
    .json(
        new ApiResponse(
        200,
        plans,
        "successfully fetched all plans"
        )
    )
});

const fetchIntelligencePlans = asyncHandler(async (_req, res) => {
    const plans = await Plan.find({
        category: "DIGITAL_FITNESS",
        duration: { $in: ["monthly", "yearly"] }
    }).lean();
    return res.status(200).json(new ApiResponse(200, plans, "Alpha Intelligence plans fetched"));
});

const fetchParticularPlan = asyncHandler(async(req,res) => {
    const planId = req.params.planId;
    const plan = await Plan.findById(planId);
    if(!plan) throw new ApiError(400,"plan wasn't able to found!")

    return res
    .status(200)
    .json(
        new ApiResponse(
            200,
            plan,
            "plan has been fetcehd successfully"
        )
    )
});

const fetchSubPlans = asyncHandler(async(req,res) => {
    const plans = await Plan.find({category:"SUBSCRIPTION"});

    return res
    .status(200)
    .json(
        new ApiResponse(
            200,
            plans,
            "SUBSCRIPTION plans are fetched successfully!"
        )
    )
})

const fetchPtPlans = asyncHandler(async(req,res) => {
    const plans = await Plan.find({category:"PT"});

    return res
    .status(200)
    .json(
        new ApiResponse(
            200,
            plans,
            "pt plans are fetched successfully!"
        )
    )
})
export { addPlan ,editPlan, destroyPlan , fetchAllPlans, fetchIntelligencePlans, addBenefits ,removeBenefits,fetchParticularPlan,fetchPtPlans,fetchSubPlans}
