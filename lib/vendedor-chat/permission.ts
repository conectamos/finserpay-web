import { isSellerRole } from "../roles";
import type { SellerChatActor } from "./types";

export function canUseSellerChat({ user, seller }: SellerChatActor) {
  return Boolean(user.activo && user.rolNombre && isSellerRole(user.rolNombre) &&
    user.sedeAccesoActiva && user.aliadoAccesoActivo && user.aliadoId && user.aliadoAccesoId &&
    (user.aliadoId === user.aliadoAccesoId || user.aliadoAccesoCodigo?.trim().toUpperCase() === "FINSERPAY") &&
    seller.activo && !seller.debeCambiarPin && seller.tipoPerfil === "VENDEDOR" &&
    seller.sedeId === user.sedeId && seller.accesoSedeId === user.sedeAccesoId);
}
export function sellerChatEnabled() {
  return process.env.FINSER_VENDEDOR_CHAT_ENABLED === "true";
}
export function sellerChatProfile({user,seller}: SellerChatActor) {
  return [user.id,seller.id,user.aliadoId,seller.sedeId,seller.accesoSedeId].join(".");
}
