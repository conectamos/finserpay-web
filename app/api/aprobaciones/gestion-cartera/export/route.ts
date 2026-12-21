import { getMoraActor } from "@/lib/analyst-mora-access";
import { exportCreditPortfolio } from "@/lib/analyst-mora-management";
import { buildMoraPortfolioWorkbook } from "@/lib/analyst-mora-excel";
import { colombiaDateKey } from "@/lib/colombia-date";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { approvalErrorResponse, approvalPrivateHeaders } from "@/lib/credit-approval-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const filterKeys = ["q", "ally", "responsible", "minDays", "maxDays", "status", "followUp", "financialStatus", "followup"] as const;
let exportInProgress = false;

export async function GET(request: Request) {
  try {
    await getMoraActor();
    if (exportInProgress) {
      throw new CreditApprovalError(
        "CREDIT_PORTFOLIO_EXPORT_BUSY",
        "Ya se está generando otra exportación de gestión de cartera. Espera a que termine e intenta de nuevo.",
        429,
      );
    }

    exportInProgress = true;
    try {
      const now = new Date();
      const params = new URL(request.url).searchParams;
      const result = await exportCreditPortfolio(params, now);
      const filters: Partial<Record<typeof filterKeys[number], string>> = {};
      for (const key of filterKeys) {
        const value = params.get(key)?.trim();
        if (value) filters[key] = value;
      }
      const workbook = buildMoraPortfolioWorkbook(result.items, { scope: "all", generatedAt: now, filters });
      const buffer = await workbook.xlsx.writeBuffer();
      const filename = `gestion-cartera-${colombiaDateKey(now)}.xlsx`;

      return new Response(new Uint8Array(buffer), {
        headers: {
          ...approvalPrivateHeaders,
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
      });
    } finally {
      exportInProgress = false;
    }
  } catch (error) {
    return approvalErrorResponse(error);
  }
}
