import { NextResponse } from "next/server";
import { buildMcpDiscoveryDocument } from "@/lib/mcp/manifest";

export const revalidate = 3600;

export function GET() {
  return NextResponse.json(buildMcpDiscoveryDocument(), {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
