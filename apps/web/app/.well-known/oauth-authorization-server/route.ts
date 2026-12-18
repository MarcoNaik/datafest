import type { NextRequest } from "next/server";
import { dispatchNextRequest } from "@/lib/dispatchNextRequest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<Response> {
  return dispatchNextRequest(request, "/.well-known/oauth-authorization-server");
}

export async function OPTIONS(request: NextRequest): Promise<Response> {
  return dispatchNextRequest(request, "/.well-known/oauth-authorization-server");
}
