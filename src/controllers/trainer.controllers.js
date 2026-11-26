import { Trainer } from "../models/trainer.models.js";
import { ApiError } from "../utils/ApiError.js";
import { asyncHandler } from "../utils/AsyncHandler.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import generateAccessAndRefreshToken from "../utils/generateANR.js";
import {
  deleteFromCloudinary,
  uploadOnCloudinary,
} from "../utils/cloudinary.js";
import { User } from "../models/user.models.js";
import axios from "axios";
import {SupplementBill} from "../models/supplementbill.models.js"
import { accessCookieOptions, refreshCookieOptions } from "../utils/authCookies.js";
import { TrainerBonus } from "../models/trainer.bonus.models.js";
import { Admin } from "../models/admin.models.js";

const registerTrainer = asyncHandler(async (req, res) => {
  const { fullName, email, phoneNumber, experience, salary } =
    req.body;
  if (
    [fullName, phoneNumber, experience, salary].some(
      (t) => !t && t !== 0
    )
  ) {
    throw new ApiError(400, "each field is required");
  }

  const check = await Trainer.findOne({
    $or: [{ email }, { phoneNumber }],
  });

  if (check)
    throw new ApiError(
      400,
      "trainier already exists vai same phone number or email id"
    );

  const avatar = req.file.buffer;
  if (!avatar) throw new ApiError(400, "avatar must required");

  const avatarOnCloud = await uploadOnCloudinary(avatar);
  if (!avatarOnCloud)
    throw new ApiError(400, "avatar wasn't able to upload on cloudianry");

    const generateDefaultPassword = (username) => {
  if (!username) return null;
  const cleanName = username.trim().replace(/\s+/g, "");

  const firstThree = cleanName.slice(0, 3).toLowerCase();

  const randomThree = Math.floor(100 + Math.random() * 900);

  return firstThree + randomThree;
};

const defaultPassword = generateDefaultPassword(fullName)



  const trainer = await Trainer.create({
    fullName,
    email,
    phoneNumber,
    password:defaultPassword,
    experience,
    avatar: {
      url: avatarOnCloud.url,
      public_id: avatarOnCloud.public_id,
    },
    salary,
  });
  if (!trainer)
    throw new ApiError(
      500,
      "internal server erorr , wasn't able to create trainer"
    );

    try {
    await axios.post(process.env.N8N_WEBHOOK_URL, {
      eventType: "new_trainer",
      memberName: fullName,
      email: email || '',
      phoneNumber: phoneNumber,
      password:defaultPassword
    });
  } catch (error) {
    console.error('Failed to trigger n8n webhook:', error);
  }

  return res
    .status(200)
    .json(new ApiResponse(200, trainer, "trainer created successfully"));
});


const loginTrainier = asyncHandler(async (req, res) => {
  const { email, phoneNumber, password } = req.body;

  if (!(email || phoneNumber)) {
    throw new ApiError(400, "Email or phone number required");
  }

  if (!password) {
    throw new ApiError(400, "Password required");
  }

  const trainer = await Trainer.findOne({
    $or: [{ email }, { phoneNumber }],
  });

  if (!trainer) {
    throw new ApiError(401, "Trainer not found");
  }

  const isMatch = await trainer.isPasswordCorrect(password);

  if (!isMatch) {
    throw new ApiError(401, "Invalid credentials");
  }

  const { accessToken, refreshToken } =
    await generateAccessAndRefreshToken(trainer._id, Trainer);

  const safeTrainer = await Trainer.findById(trainer._id).select(
    "-password -refreshToken"
  );

  res.cookie("accessToken", accessToken, accessCookieOptions);
  res.cookie("refreshToken", refreshToken, refreshCookieOptions);

  return res.status(200).json({
    success: true,
    message: "Trainer logged in successfully",
    user: safeTrainer,
    accessToken,
    refreshToken,
  });
});

const logOutTrainer = asyncHandler(async (req, res) => {
  await Trainer.findByIdAndUpdate(req.user._id, {
    $unset: { refreshToken: 1 },
  });


  res
  .clearCookie("accessToken", accessCookieOptions)
  .clearCookie("refreshToken", refreshCookieOptions);
  return res.status(200).json({
    success: true,
    message: "Trainer logged out successfully",
  });
});


const editTrainer = asyncHandler(async (req, res) => {
  const { fullName, email, phoneNumber, experience, salary } = req.body;
  const trainerId = req.params.id;
  if (!(fullName || email || phoneNumber || experience || salary)) {
    throw new ApiError(400, "at least one field is required");
  }

  const check = await Trainer.findById(trainerId);
  if (!check) {
    throw new ApiError(400, "trainer wasn't able to found");
  }
  const update = await Trainer.findByIdAndUpdate(
    check._id,
    {
      $set: {
        fullName: fullName || check.fullName,
        email: email || check.email,
        phoneNumber: phoneNumber || check.phoneNumber,
        experience: experience || check.experience,
        salary: salary || check.salary,
      },
    },
    {
      new: true,
    }
  );

  if (!update) {
    throw new ApiError(500, "internal server error , failed to updatetrainer");
  }

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        update,
        "trainer deatils have been updated successfully"
      )
    );
});

const destroyTrainer = asyncHandler(async (req, res) => {
  const trainerId = req.params.id;
  const del = await Trainer.findByIdAndDelete(trainerId);
  if (!del) {
    throw new ApiError(400, "failed to delete trianer");
  }

  const delAvatar = await deleteFromCloudinary(del.avatar.public_id);
  if (!delAvatar) {
    throw new ApiError(400, "failed to delete avatar of trainer");
  }
  return res
    .status(200)
    .json(new ApiResponse(200, {}, "trainer have been successfully deleted"));
});

const fetchAllTrainer = asyncHandler(async (req, res) => {
  const trainers = await Trainer.find({})
    .select("-password -refreshToken")
    .lean();

  if (!trainers || trainers.length === 0) {
    return res
      .status(200)
      .json(new ApiResponse(200, {}, "no trainers been added yet"));
  }

  const trainersWithFilteredStudents = await Promise.all(
    trainers.map(async (trainer) => {
      const studentIds = (trainer.students || [])
        .map((s) => s.student?.toString())
        .filter(Boolean);
      const uniqueStudentIds = [...new Set(studentIds)];

      const students = await User.find({
        _id: { $in: uniqueStudentIds },
      })
        .populate("personalTraning")
        .lean();

      const filteredStudents = students.filter((student) => {
        const ptSubs = student?.personalTraning?.subscription;
        const latestPT =
          Array.isArray(ptSubs) && ptSubs.length > 0
            ? ptSubs[ptSubs.length - 1]
            : null;

        return latestPT?.trainer?.toString() === trainer._id.toString();
      });

      return {
        ...trainer,
        students: filteredStudents,
      };
    })
  );

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        trainersWithFilteredStudents,
        "trainers been successfully fetched"
      )
    );
});

const fetchParticularTrainer = asyncHandler(async (req, res) => {
  const trainerId = req.params.id || req.user._id;
  const trainer = await Trainer.findById(trainerId).select(
    "-password -refreshToken"
  );
  if (!trainer)
    throw new ApiError(400, "trainer wasn't able to found regarding this id");
  return res
    .status(200)
    .json(new ApiResponse(200, trainer, "trainer fetched successfully"));
});

const fetchAssignedStudents = asyncHandler(async (req, res) => {
  const trainerId = req.user._id;

  const trainer = await Trainer.findById(trainerId).lean();
  if (!trainer) {
    throw new ApiError(404, "Trainer not found");
  }

  const studentIds = trainer.students.map((s) => s.student.toString());
  const uniqueStudentIds = [...new Set(studentIds)];

  const students = await User.find({
    _id: { $in: uniqueStudentIds },
  }).populate("personalTraning");

  const filteredStudents = students.filter((student) => {
    const ptSubs = student?.personalTraning?.subscription;
    const latestPT = Array.isArray(ptSubs) && ptSubs.length > 0
      ? ptSubs[ptSubs.length - 1]
      : null;

    return latestPT?.trainer?.toString() === trainerId.toString();
  });

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        filteredStudents,
        "Successfully fetched unique assigned members"
      )
    );
});

const fetchSponsorOfTrainers = asyncHandler(async (req, res) => {
  const trainerId = req.params.trainerId;
  
  if (!trainerId) {
    throw new ApiError(400, "Trainer ID is required");
  }

  const sponsors = await SupplementBill.find({
    "trainerInfo.id": trainerId,
    isSponsor: true // Only fetch sponsor bills
  }).sort({ createdAt: -1 }); // Sort by newest first

  return res.status(200).json(
    new ApiResponse(
      200,
      sponsors,
      "Successfully fetched all sponsors for this trainer"
    )
  );
});

// trainer bonus controller starts here
const createBonus = asyncHandler(async(req,res) => {
  const { bonusAmount,referrence } = req.body;
  const trainerId = req.params.trainerId;
  const adminId = req.user;

  if(!bonusAmount || !referrence){
    throw new ApiError(400,"bonus amount and referrence must required");
  }
  if(!trainerId) throw new ApiError(400,"trianer id must required");
  if(!adminId) throw new ApiError(400,"admin id must required");
  
  const bonus = await TrainerBonus.create({
    bonusAmount,
    referrence,
    trainer:trainerId,
    createdBy:adminId
  })

  if(!bonus) throw new ApiError(500,"internal server error creating bonus, kindly try again later.");

  return res
  .status(200)
  .json(
    new ApiResponse(
      200,
      bonus,
      "successfully created bonus amount"
    )
  )
});

const editBonus = asyncHandler(async(req,res) => {
  const { bonusAmount,referrence } = req.body;
  const bonusId = req.params.bonusId;
  const adminId = req.user;

  if(!bonusAmount && !referrence){
    throw new ApiError(400,"bonus amount or referrence must required");
  }
  if(!bonusId) throw new ApiError(400,"bonus id required");
  if(!adminId) throw new ApiError(400,"admin id must required");

  const bonus = await TrainerBonus.findByIdAndUpdate(bonusId,
    {
      $set:{
        editedBy:adminId,
        bonusAmount,
        referrence
      }
    }
  )

  if(!bonus) throw new ApiError(400,"bonus wasn't able to edit, kindly try again later.");

  return res
  .status(200)
  .json(
    new ApiResponse(
      200,
      bonus,
      "succesfully edited bonus"
    )
  )
})

const deleteBonus = asyncHandler(async(req,res) => {
  const bonusId = req.params.bonusId;
  const adminId = req.user;

  const admin = await Admin.findById(adminId);
  if(!admin.isSuperAdmin){
    if(!admin.bonus_of_trianer_delete.allow){
      throw new ApiError(401,"unauthoized access");
    }else{
      const bonus = await TrainerBonus.findByIdAndDelete(bonusId)

      if(!bonus) throw new ApiError(500,"internal server error, kindly try again later!");
      return res
      .status(200)
      .json(
        new ApiResponse(
          200,
          true,
          "deletation of bonus is succesfull"
        )
      )
    }
  }

  const bonus = await TrainerBonus.findByIdAndDelete(bonusId);
  if(!bonus) throw new ApiError(500,"interal server error, kindly try again later");
  return res
  .status(200)
  .json(
    new ApiResponse(
      200,
      true,
      "deletation of bonus is successfull"
    )
  )
});

const fetchAllBonus = asyncHandler(async(req,res) => {
  const trainerId = req.params.trainerId || req.user;
  if(!trainerId) throw new ApiError(400,"trinaer id must required");

  const bonus = await TrainerBonus.find({
    trainer:trainerId
  }).sort({ createdAt: -1 }).populate("createdBy editedBy", "username email");
  return res
  .status(200)
  .json(
    new ApiResponse(
      200,
      bonus,
      "successfully fetched all bonus"
    )
  )
})

export {
  editTrainer,
  destroyTrainer,
  fetchAllTrainer,
  fetchParticularTrainer,
  fetchAssignedStudents,
  fetchSponsorOfTrainers,
  logOutTrainer,
  loginTrainier,
  registerTrainer,
  createBonus,
  editBonus,
  deleteBonus,
  fetchAllBonus
};