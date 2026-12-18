import type { NextRequest } from "next/server";
import { dispatchNextRequest } from "@/lib/dispatchNextRequest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type CatchAllContext = {
  params: Promise<{ slug?: string[] }>;
};

async function handleApiRoute(
  request: NextRequest,
  context: CatchAllContext,
): Promise<Response> {
  const { slug } = await context.params;
  const pathname = slug && slug.length > 0 ? `/api/${slug.join("/")}` : "/api";
  return dispatchNextRequest(request, pathname);
}

export async function GET(request: NextRequest, context: CatchAllContext): Promise<Response> {
  return handleApiRoute(request, context);
}

export async function POST(request: NextRequest, context: CatchAllContext): Promise<Response> {
  return handleApiRoute(request, context);
}

export async function PUT(request: NextRequest, context: CatchAllContext): Promise<Response> {
  return handleApiRoute(request, context);
}

export async function PATCH(request: NextRequest, context: CatchAllContext): Promise<Response> {
  return handleApiRoute(request, context);
}

export async function DELETE(request: NextRequest, context: CatchAllContext): Promise<Response> {
  return handleApiRoute(request, context);
}

export async function OPTIONS(request: NextRequest, context: CatchAllContext): Promise<Response> {
  return handleApiRoute(request, context);
}
