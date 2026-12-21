import { getSessionUser } from "@/lib/auth";
import { getSellerSessionUser } from "@/lib/seller-auth";
import prisma from "@/lib/prisma";
import { createCreditWelcomeVoiceRecordingHandler } from "@/lib/credit-welcome-voice-http";
import { approvalCallAudioResponse } from "@/lib/credit-approval-call-http";
import { loadCreditWelcomeRecordingArchive } from "@/lib/credit-welcome-recording-archive-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = createCreditWelcomeVoiceRecordingHandler({
  getUser: async () => await getSessionUser() ?? await getSessionUser({ allowApprovalAnalyst: true }),
  getSeller: async user => getSellerSessionUser(user as NonNullable<Awaited<ReturnType<typeof getSessionUser>>>),
  findCredit: (id, access) => prisma.credito.findFirst({ where: { AND: [{ id }, access] }, select: { id: true } }),
  loadRecording: (creditId, eventId) => loadCreditWelcomeRecordingArchive(prisma, creditId, eventId),
  audioResponse: approvalCallAudioResponse,
});
