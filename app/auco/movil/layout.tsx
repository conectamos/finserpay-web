import "server-only";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { productionAucoEnabled } from "@/lib/auco/config";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Identidad y firma | FINSER PAY",
  description: "Valida tu identidad y revisa tu folio de crédito antes de firmar.",
  referrer: "same-origin",
  robots: { index: false, follow: false, noarchive: true },
};

export default function AucoMobileLayout({ children }: { children: ReactNode }) {
  if (!productionAucoEnabled()) notFound();
  return children;
}
