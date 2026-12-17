import { asyncHandler } from "../../utils/AsyncHandler.js";
import { ApiResponse } from "../../utils/ApiResponse.js";
import { buildBootstrap } from "../../service/mobile/bootstrap.service.js";
export const getBootstrap = asyncHandler(async (req, res) => {
  const data = await buildBootstrap(req.mobileUser);
  return res.status(200).json(new ApiResponse(200, data, "Mobile bootstrap"));
});
