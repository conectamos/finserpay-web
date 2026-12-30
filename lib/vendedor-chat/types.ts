import type { getSessionUser } from "@/lib/auth";
import type { SellerSessionUser } from "@/lib/seller-auth";

export type SellerChatActor = {
  user: NonNullable<Awaited<ReturnType<typeof getSessionUser>>>;
  seller: SellerSessionUser;
};
export type SellerIntent = "condiciones" | "ubicacion" | "desistir" | "prorroga";
export type SellerChatReply = {
  status: "ok" | "blocked" | "confirm";
  text: string;
  fields?: { label: string; value: string }[];
  // Server only. Keys identify a specific snapshot, never an authorization.
  choices?: { key: string; label: string }[];
};
export type PublicReply = Omit<SellerChatReply, "choices"> & {
  choices?: { label: string; token: string }[];
};
export type SellerQuery = { intent: SellerIntent; documento: string; token?: string; compromiso?: true };
export type SellerOperation = (actor: SellerChatActor, document: string, key?: string) => Promise<SellerChatReply>;
export type SellerOperations = Record<SellerIntent, SellerOperation>;
