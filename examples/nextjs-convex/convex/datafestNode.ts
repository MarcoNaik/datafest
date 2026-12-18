"use node";

import { anyApi } from "convex/server";
import { defineDataFestConvexNodeActions } from "@datafest/adapter-convex/node";
import { hostAuth } from "./lib/host";

const nodeActions = defineDataFestConvexNodeActions({
  internalFunctions: anyApi.datafest,
  authHost: hostAuth,
});

export const { verifyWebhookUrl, safeFetch, dispatchWebhook, dispatchEmail, saveAlert } = nodeActions;
