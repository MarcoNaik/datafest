import { anyApi, httpRouter } from "convex/server";
import { createConvexHttpHandlers } from "@datafest/adapter-convex/http";
import { createMcpHttpExecutor } from "@datafest/mcp";
import { scriptAssets } from "@datafest/sdk/assets";
import { hostAuth, hostUserBridge } from "./lib/host";

const http = httpRouter();

const datafestHttp = createConvexHttpHandlers({
  functions: anyApi.datafest,
  internalFunctions: anyApi.datafest,
  nodeInternalFunctions: anyApi.datafestNode,
  authHost: hostAuth,
  userBridge: hostUserBridge,
  scriptAssets,
  trustedPlatformIngress: "convex",
  cookielessSalt: process.env.DATAFEST_COOKIELESS_SALT?.trim() || undefined,
  fxEndpointBase: process.env.DATAFEST_FX_API_URL?.trim() || undefined,
  publicBaseUrl: process.env.DATAFEST_PUBLIC_URL?.trim() || undefined,
  createMcpHandler: ({ handler, store, auth, userBridge }) =>
    createMcpHttpExecutor({
      handler,
      store,
      auth,
      userBridge,
      publicBaseUrl: process.env.DATAFEST_PUBLIC_URL?.trim() || undefined,
      enableStatefulSessions: false,
    }),
});

datafestHttp.registerRoutes(http);

export default http;
