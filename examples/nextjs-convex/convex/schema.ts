import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { defineDataFestTables } from "@datafest/adapter-convex/schema";

export default defineSchema({
  ...defineDataFestTables({ includeAuthUsers: false }),
  hostUsers: defineTable({
    userId: v.string(),
    email: v.string(),
    name: v.optional(v.union(v.string(), v.null())),
    imageUrl: v.optional(v.union(v.string(), v.null())),
  }).index("by_user_id", ["userId"]),
  hostAccounts: defineTable({
    accountId: v.string(),
    websiteId: v.string(),
    externalUserId: v.string(),
    email: v.string(),
    displayName: v.optional(v.union(v.string(), v.null())),
    plan: v.string(),
    segment: v.union(v.literal("paid"), v.literal("active"), v.literal("free")),
    paidMinor: v.number(),
    currency: v.string(),
    paymentCount: v.number(),
    secondaryCount: v.number(),
    registeredAt: v.number(),
  })
    .index("by_site", ["websiteId"])
    .index("by_site_account", ["websiteId", "accountId"])
    .index("by_site_external_user", ["websiteId", "externalUserId"]),
});
