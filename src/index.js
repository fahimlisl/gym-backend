import dotenv from "dotenv"
import app from "./app.js";
import { connectDB } from "./db/index.js";
import { attachRealtime } from "./service/realtime.js";

// invoking cron methods just when the server starts
import { connectRedis } from "./utils/redis.js";
import "./cron/couponExpire.cron.js"; 
import "./cron/subscriptionExpire.cron.js"
import "./cron/ptExpiry.cron.js"
import "./cron/resetTrainerBonus.cron.js"
import "./cron/dailyReminder.cron.js";
import "./cron/upcoming.cron.js"

dotenv.config({
    path:"./.env"
})

await connectRedis();

connectDB()
.then(() => {
    const server = app.listen(process.env.PORT || 3030 , () => {
        console.log(`server is listening on port ${process.env.PORT || 3030}`)
    })
    attachRealtime(server);
})
.catch((err) => {
    console.log(`got error in main src/index.js , error : ${err}`)
    process.exit(1)
})
