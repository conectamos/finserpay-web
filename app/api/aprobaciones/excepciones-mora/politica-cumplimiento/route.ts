import { NextResponse } from "next/server";
import { getMoraActor } from "@/lib/analyst-mora-access";
import { getMoraCompliancePolicy, updateMoraCompliancePolicy } from "@/lib/mora-extension-compliance";
import { approvalErrorResponse, approvalPrivateHeaders, readApprovalRequest } from "@/lib/credit-approval-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const result = await getMoraCompliancePolicy(await getMoraActor());
    return NextResponse.json({ ok: true, ...result }, { headers: approvalPrivateHeaders });
  } catch (error) { return approvalErrorResponse(error); }
}
export async function PATCH(request: Request) {
  try {
    const actor = await getMoraActor();
    const result = await updateMoraCompliancePolicy(await readApprovalRequest(request, { maxBytes: 6000 }), actor);
    return NextResponse.json({ ok: true, ...result }, { headers: approvalPrivateHeaders });
  } catch (error) { return approvalErrorResponse(error); }
}
