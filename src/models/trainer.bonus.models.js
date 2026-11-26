import mongoose, { Schema } from "mongoose";

const trainerBonusSchema = new mongoose.Schema({
    trainer:{
        type: Schema.Types.ObjectId,
        ref:"Trainer",
        required:true
    },
    bonusAmount:{
        type:Number,
        required:true,
        default:0
    },
    createdBy:{
        type: Schema.Types.ObjectId,
        ref:"Admin",
        required:true
    },
    editedBy:{
        type: Schema.Types.ObjectId,
        ref:"Admin"
    },
    referrence:{
        type:String,
        required:true,
        default: "Bonus"
    }
},
{
    timestamps:true
})


// deleting authority will be given to super admin only normal admins can only eidt and create

export const TrainerBonus = mongoose.model("TrainerBonus",trainerBonusSchema);