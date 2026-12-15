import mongoose, { Schema } from "mongoose";
import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";

const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      // required: true,
    },
    email: {
      type: String,
    },
    phoneNumber: {
      type: Number,
      unique: true,
      required: true,
    },
    password: {
      type: String,
      required: true,
    },
    avatar: {
      url: {
        type: String,
        required: true,
      },
      public_id: {
        type: String,
        required: true,
      },
    },
    personalTraning: {
      type: Schema.Types.ObjectId,
      ref: "Ptbill",
    },
    subscription: {
      type: Schema.Types.ObjectId,
      ref: "Subscription",
    },
    refreshToken: {
      type: String,
    },
    diet:{
      type: Schema.Types.ObjectId,
      ref:"Diet"
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    resetPasswordToken:{
      type:String
    },
    workout:{
      type: Schema.Types.ObjectId,
      ref:"AssignedWorkout"
    },
    gender:{
      type:String,
      enum:["male","female","prefer not to say"],
      required:true
    },
    serialNumber: {
      type: Number,
      unique: true,
    },
    isArchived: {
      type: Boolean,
      default:false
    },

    isCreatedForAdvicefit:{
      type:Boolean,
      default:false
    },
    isSynced:{
      type:Boolean,
      default:false
    },
    isBlockedFromAdvicefit:{
      type:Boolean,
      default:false     
    },
    reminderSentAt: { type: Date, default: null },
  },
  { timestamps: true }
);

userSchema.pre("save", async function () {
  if (!this.isModified("password")) return;
  this.password = await bcrypt.hash(this.password, 10);
});

userSchema.methods.isPasswordCorrect = async function (password) {
  return await bcrypt.compare(password, this.password);
};

userSchema.methods.generateAccessToken = async function () {
  return jwt.sign(
    {
      _id: this._id,
      email: this.email,
      role: "user",
    },
    process.env.ACCESS_TOKEN_SECRET,
    {
      expiresIn: process.env.ACCESS_TOKEN_EXPIRY,
    }
  );
};

userSchema.methods.generateRefreshToken = async function () {
  return jwt.sign(
    {
      _id: this._id,
    },
    process.env.REFRESH_TOKEN_SECRET,
    {
      expiresIn: process.env.REFRESH_TOKEN_EXPIRY,
    }
  );
};

export const User = mongoose.model("User", userSchema);