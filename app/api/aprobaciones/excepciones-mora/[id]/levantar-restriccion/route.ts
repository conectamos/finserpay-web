import { NextResponse } from "next/server";
import { getMoraActor } from "@/lib/analyst-mora-access";
import { releaseMoraComplianceRestriction } from "@/lib/mora-extension-compliance";
import { approvalErrorResponse, approvalPrivateHeaders, readApprovalRequest } from "@/lib/credit-approval-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getMoraActor(), { id } = await context.params;
    const result = await releaseMoraComplianceRestriction(id, await readApprovalRequest(request, { maxBytes: 6000 }), actor);
    return NextResponse.json({ ok: true, ...result }, { headers: approvalPrivateHeaders });
  } catch (error) { return approvalErrorResponse(error); }
}
