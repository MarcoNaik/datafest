import type { NextRequest } from "next/server";
import { dispatchNextRequest } from "@/lib/dispatchNextRequest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type JsVariantContext = {
  params: Promise<{ variant: string }>;
};

export async function GET(
  request: NextRequest,
  context: JsVariantContext,
): Promise<Response> {
  const { variant } = await context.params;
  return dispatchNextRequest(request, `/js/${variant}`);
}

export async function OPTIONS(
  request: NextRequest,
  context: JsVariantContext,
): Promise<Response> {
  const { variant } = await context.params;
  return dispatchNextRequest(request, `/js/${variant}`);
}
