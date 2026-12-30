import type { ReactNode } from "react";
import { requireDashboardAccess } from "@/lib/dashboard-access";
import { canReviewCreditApprovals } from "@/lib/roles";
import WelcomePendingAlerts from "./_components/welcome-pending-alerts";
import AttentionNotifications from "./_components/attention-notifications";
import { getAttentionWorkAccess } from "@/lib/atencion-work-access";
import { AttentionError } from "@/lib/atencion-core";
import { canUseSellerChat, sellerChatEnabled, sellerChatProfile } from "@/lib/vendedor-chat/permission";
import SellerChat from "./_components/seller-chat";

export const metadata = { manifest: "/dashboard/manifest.webmanifest" };

export default async function DashboardLayout({
  children,
}: {
  children: ReactNode;
}) {
  const access = await requireDashboardAccess({ allowApprovalAnalyst: true });
  const mode = access.admin || access.approvalAnalyst ? "attention" : "seller";
  const notificationActor = await getAttentionWorkAccess(mode).catch((error: unknown) => {
    if (error instanceof AttentionError && [401, 403].includes(error.status)) return null;
    throw error;
  });
  const actorKey = notificationActor ? notificationActor.type === "attention" ? `user:${notificationActor.actor.userId}` : `seller:${notificationActor.sellerId}` : null;
  const profileKey = notificationActor ? notificationActor.type === "attention" ? notificationActor.actor.key : notificationActor.key : null;
  const endpoint = notificationActor ? notificationActor.type === "attention" ? "/api/atencion/notificaciones" : "/api/ventas/atencion/notificaciones" : null;
  const warrantyActorKey = access.admin ? `user:${access.session.id}` : access.supervisor && access.seller ? `seller:${access.seller.id}` : null;
  const warrantyProfileKey = warrantyActorKey && `${warrantyActorKey}:${access.session.aliadoAccesoId}:${access.seller?.accesoSedeId ?? access.session.sedeId}`;

  const actor = access.vendedor && access.seller ? {user:access.session,seller:access.seller} : null;
  const assistant = actor && sellerChatEnabled() && canUseSellerChat(actor) ? sellerChatProfile(actor) : null;
  return <AttentionNotifications key={`${profileKey ?? ""}|${warrantyProfileKey ?? ""}`} actorKey={actorKey} endpoint={endpoint} warrantyActorKey={warrantyActorKey}>
    {children}
    {assistant && <SellerChat key={assistant} profile={assistant} />}
    {!access.admin && canReviewCreditApprovals(access.session)
      ? <WelcomePendingAlerts key={access.session.id} actorKey={`user-${access.session.id}`} />
      : null}
  </AttentionNotifications>;
}
