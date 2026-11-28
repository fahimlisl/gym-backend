import mongoose from "mongoose";
import { DB_NAME } from "../constants.js";
import { resumeInterruptedBroadcasts } from "../controllers/offer.controllers.js";

export const connectDB = async() => {
    try {
        const connection = await mongoose.connect(`${process.env.MONGO_URI}/${DB_NAME}`)
        console.log(`mongo DB conecction successful ${connection}`)
        resumeInterruptedBroadcasts(); // for resuming broadcasts if the server restarts
    } catch (error) {
        console.log(`got error while connection to mongo db , error : ${error}`)
        process.exit(0);
    }
}