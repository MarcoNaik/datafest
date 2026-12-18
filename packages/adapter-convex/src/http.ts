import { httpActionGeneric } from "convex/server";
import type { FunctionReference, GenericActionCtx, HttpRouter } from "convex/server";
import type {
  AnalyticsStore,
  AuthAdapter,
  AuthContext,
  BridgeContext,
  ConvexAuthHost,
  ConvexHttpHandlersOptions,
  DataFestScriptAssets,
  MailerAdapter,
  OperatorIdentity,
  UserBridgeAdapter,
  WebsiteRole,
} from "@datafest/core";
import { createCrawlerIpVerifier } from "@datafest/core";
import {
  CachedHttpFxRateProvider,
  createDataFestHandler,
  createDefaultPaymentAdapters,
  createHttpError,
  createPbkdf2PasswordHasher,
  type DataFestFetchHandler,
} from "@datafest/engine";
import type { ConvexStoreInternalRefs } from "./store";
import { createConvexAnalyticsStore, createConvexAuthUserStore } from "./store";

export type ConvexHttpHandlersExtraOptions = Omit<
  ConvexHttpHandlersOptions,
  "functions" | "trustedPlatformIngress"
> & {
  functions?: ConvexHttpHandlersOptions["functions"];
  trustedPlatformIngress?: "vercel" | "cloudflare" | "convex";
  publicBaseUrl?: string;
  includeAuthUsers?: boolean;
  trustProxyHeaders?: boolean;
  nowMs?: () => number;
  sseHeartbeatMs?: number;
  sseMaxDurationMs?: number;
  mcpHandler?: DataFestFetchHandler;
  createMcpHandler?: (ctx: {
    handler: DataFestFetchHandler;
    store: AnalyticsStore;
    auth: AuthAdapter;
    userBridge?: UserBridgeAdapter;
  }) => DataFestFetchHandler;
};

const ROLE_ORDER: Record<WebsiteRole, number> = {
  viewer: 1,
  member: 2,
  owner: 3,
};

function getEnvEncryptionKeys(explicit?: string): string | undefined {
  if (explicit !== undefined) return explicit;
  if (typeof process !== "undefined" && process.env && typeof process.env.DATAFEST_ENCRYPTION_KEYS === "string") {
    return process.env.DATAFEST_ENCRYPTION_KEYS;
  }
  return undefined;
}

function getEnvOptionalString(explicit: string | undefined, envKey: string): string | undefined {
  const raw =
    explicit !== undefined
      ? explicit
      : typeof process !== "undefined" && process.env && typeof process.env[envKey] === "string"
        ? process.env[envKey]
        : undefined;
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

function asStoreInternals(refs: Record<string, unknown>): ConvexStoreInternalRefs {
  return {
    storeReadPage: refs.storeReadPage,
    storeGetById: refs.storeGetById,
    storeMutate: refs.storeMutate,
    storeReadBatch: refs.storeReadBatch,
  };
}

function wrapUserBridgeForAction(
  userBridge: UserBridgeAdapter,
  runQuery: GenericActionCtx<any>["runQuery"],
): UserBridgeAdapter {
  const enrichCtx = (ctx: BridgeContext): BridgeContext =>
    ({
      ...ctx,
      convexActionCtx: {
        runQuery: (ref: unknown, args: Record<string, unknown>) =>
          runQuery(ref as FunctionReference<"query", "public" | "internal">, args),
      },
    }) as BridgeContext;

  return {
    capabilities: userBridge.capabilities,
    getOverview: (ctx, query) => userBridge.getOverview(enrichCtx(ctx), query),
    listAccounts: (ctx, query) => userBridge.listAccounts(enrichCtx(ctx), query),
    getPerson360: (ctx, query) => userBridge.getPerson360(enrichCtx(ctx), query),
    lookupByVisitorIds: (ctx, query) => userBridge.lookupByVisitorIds(enrichCtx(ctx), query),
  };
}

function buildActionMailer(
  ctx: GenericActionCtx<any>,
  options: ConvexHttpHandlersExtraOptions,
): MailerAdapter | undefined {
  if (options.mailer && options.mailer.supportsIsolate !== false) {
    return options.mailer;
  }
  const dispatchEmail = options.nodeInternalFunctions?.dispatchEmail;
  if (!dispatchEmail) {
    return undefined;
  }
  return {
    supportsIsolate: false,
    async sendEmail(input) {
      const result = await ctx.runAction(
        dispatchEmail as FunctionReference<"action", "internal">,
        input,
      );
      if (result && result.skipped) {
        throw createHttpError("Mailer adapter is not configured.", 500, "mailer_not_configured");
      }
      return {
        providerMessageId: result?.providerMessageId,
      };
    },
  };
}

function buildHttpAuthAdapter(
  ctx: GenericActionCtx<any>,
  authHost: ConvexAuthHost,
  store: ReturnType<typeof createConvexAnalyticsStore>,
  internalFunctions: ConvexHttpHandlersOptions["internalFunctions"],
): AuthAdapter {
  const runQuery = (ref: unknown, args: Record<string, unknown>) =>
    ctx.runQuery(ref as FunctionReference<"query", "public" | "internal">, args);
  const runMutation = (ref: unknown, args: Record<string, unknown>) =>
    ctx.runMutation(ref as FunctionReference<"mutation", "public" | "internal">, args);

  const makeHttpCtx = (request: Request): Extract<AuthContext, { kind: "http" }> => ({
    kind: "http",
    request,
    convexAuth: ctx.auth,
    runQuery,
    runMutation,
  });

  const makeFallbackHttpCtx = (): Extract<AuthContext, { kind: "http" }> =>
    makeHttpCtx(new Request("https://datafest.internal/"));

  return {
    mode: "embedded",
    async resolveOperator(request: Request) {
      return await authHost.resolveOperator(makeHttpCtx(request));
    },
    async authorizeSiteAccess(operator: OperatorIdentity, websiteId: string, minRole: WebsiteRole = "viewer") {
      const website = await store.getWebsiteById(websiteId);
      if (!website) {
        return { allowed: false, role: null };
      }
      let role: WebsiteRole | null = null;
      if (website.ownerUserId === operator.userId) {
        role = "owner";
      } else {
        const members = await store.listWebsiteMembers(websiteId);
        const active = members.find((m) => m.userId === operator.userId && m.status === "active");
        role = active ? active.role : null;
      }
      if (!role || ROLE_ORDER[role] < ROLE_ORDER[minRole]) {
        return { allowed: false, role };
      }
      return { allowed: true, role };
    },
    async getOperatorById(userId: string) {
      if (!authHost.getOperatorsByIds) {
        return null;
      }
      const map = await authHost.getOperatorsByIds(makeFallbackHttpCtx(), [userId]);
      return map[userId] ?? null;
    },
    async getOperatorsByIds(userIds: string[]) {
      if (!authHost.getOperatorsByIds || userIds.length === 0) {
        return {};
      }
      return await authHost.getOperatorsByIds(makeFallbackHttpCtx(), userIds);
    },
    async updateOperatorProfile(userId: string, patch: { name?: string | null; imageUrl?: string | null }) {
      const updated = authHost.updateOperatorProfile
        ? await authHost.updateOperatorProfile(makeFallbackHttpCtx(), userId, patch)
        : null;
      if (internalFunctions.updateMemberSnapshotsInternal) {
        await ctx.runMutation(
          internalFunctions.updateMemberSnapshotsInternal as FunctionReference<"mutation", "internal">,
          {
            userId,
            memberName: updated?.name ?? patch.name,
            memberImageUrl: updated?.imageUrl ?? patch.imageUrl,
            noteAuthorName: updated?.name ?? patch.name,
          },
        );
      }
      return updated;
    },
    signInWithPassword: authHost.signInWithPassword
      ? (email: string, password: string) =>
          authHost.signInWithPassword!(makeFallbackHttpCtx(), email, password)
      : undefined,
    signUpInitialOwner: authHost.signUpInitialOwner
      ? (input: { email: string; password: string; name?: string }) =>
          authHost.signUpInitialOwner!(makeFallbackHttpCtx(), input)
      : undefined,
    signOut: authHost.signOut
      ? (request: Request) => authHost.signOut!(makeHttpCtx(request))
      : undefined,
  };
}

export function createConvexHttpHandlers(options: ConvexHttpHandlersExtraOptions) {
  const { authHost, internalFunctions, nodeInternalFunctions } = options;
  const storeInternals = asStoreInternals(internalFunctions);

  const dispatch = async (ctx: GenericActionCtx<any>, request: Request): Promise<Response> => {
    const storeCtx = {
      runQuery: ctx.runQuery,
      runMutation: ctx.runMutation,
    };
    const store = createConvexAnalyticsStore(storeCtx, {
      tablePrefix: options.tablePrefix,
      includeAuthUsers: options.includeAuthUsers,
      internalFunctions: storeInternals,
    });
    const authUserStore = options.includeAuthUsers
      ? createConvexAuthUserStore(storeCtx, {
          tablePrefix: options.tablePrefix,
          internalFunctions: storeInternals,
        })
      : undefined;
    const auth = buildHttpAuthAdapter(ctx, authHost, store, internalFunctions);
    const wrappedBridge = options.userBridge
      ? wrapUserBridgeForAction(options.userBridge, ctx.runQuery)
      : undefined;
    const mailer = buildActionMailer(ctx, options);
    const encryptionKeys = getEnvEncryptionKeys(options.encryptionKeys);
    const cookielessSalt = getEnvOptionalString(options.cookielessSalt, "DATAFEST_COOKIELESS_SALT");
    const fxEndpointBase = getEnvOptionalString(options.fxEndpointBase, "DATAFEST_FX_API_URL");

    let resolvedMcpHandler: DataFestFetchHandler | undefined = options.mcpHandler;
    const mcpForwarder: DataFestFetchHandler | undefined =
      options.mcpHandler || options.createMcpHandler
        ? (req, transportMeta) => {
            if (!resolvedMcpHandler) {
              throw createHttpError("MCP handler is not initialized.", 500, "mcp_not_initialized");
            }
            return resolvedMcpHandler(req, transportMeta);
          }
        : undefined;

    const handler = createDataFestHandler({
      store,
      auth,
      userBridge: wrappedBridge,
      authUserStore,
      scriptAssets: options.scriptAssets,
      passwordHasher: options.passwordHasher ?? createPbkdf2PasswordHasher(),
      fxRates: options.fxRates ?? new CachedHttpFxRateProvider({ endpointBase: fxEndpointBase }),
      payments: options.payments ?? createDefaultPaymentAdapters(),
      mailer,
      crawlerVerifier: options.crawlerVerifier ?? createCrawlerIpVerifier(),
      webhookUrlVerifier: async (url: string) => {
        const result = await ctx.runAction(
          nodeInternalFunctions.verifyWebhookUrl as FunctionReference<"action", "internal">,
          { url },
        );
        return {
          ok: Boolean(result?.ok),
          error: typeof result?.error === "string" ? result.error : undefined,
        };
      },
      webhookDispatcher: async (input) => {
        const result = await ctx.runAction(
          nodeInternalFunctions.dispatchWebhook as FunctionReference<"action", "internal">,
          input,
        );
        return {
          status: Number(result?.status ?? 500),
          ok: Boolean(result?.ok),
          error: typeof result?.error === "string" ? result.error : undefined,
        };
      },
      ...(nodeInternalFunctions.safeFetch
        ? {
            safeFetch: async (input) => {
              return await ctx.runAction(
                nodeInternalFunctions.safeFetch as FunctionReference<"action", "internal">,
                input,
              );
            },
          }
        : {}),
      ...(mcpForwarder ? { mcpHandler: mcpForwarder } : {}),
      encryptionKeys,
      cookielessSalt,
      trustedProxies: options.trustedProxies,
      trustProxyHeaders: options.trustProxyHeaders,
      publicBaseUrl: options.publicBaseUrl,
      nowMs: options.nowMs,
      sseHeartbeatMs: options.sseHeartbeatMs,
      sseMaxDurationMs: options.sseMaxDurationMs,
    });
    if (!resolvedMcpHandler && options.createMcpHandler) {
      resolvedMcpHandler = options.createMcpHandler({
        handler,
        store,
        auth,
        userBridge: wrappedBridge,
      });
    }

    return await handler(request, {
      remoteAddress: null,
      trustedPlatformIngress: options.trustedPlatformIngress ?? "convex",
    });
  };

  const handler = httpActionGeneric(dispatch);

  const registerRoutes = (http: HttpRouter) => {
    const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;
    const prefixes = ["/api/", "/js/", "/.well-known/"];
    for (const pathPrefix of prefixes) {
      for (const method of methods) {
        http.route({
          pathPrefix,
          method,
          handler,
        });
      }
    }
    return http;
  };

  return {
    handler,
    dispatch,
    registerRoutes,
  };
}
