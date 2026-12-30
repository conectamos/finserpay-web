import type { SellerChatActor, SellerChatReply, SellerIntent } from "./types";

export type Attempt = {
  actor: SellerChatActor; id: string; intent: SellerIntent; fingerprint: string; parent: string | null;
};
export interface Journal {
  begin(attempt: Attempt): Promise<"accepted" | "limited" | "expired">;
  end(id: string, result: SellerChatReply["status"] | "error"): Promise<void>;
}
type Db = {
  $queryRawUnsafe<T>(sql: string, ...params: unknown[]): Promise<T>;
  $executeRawUnsafe(sql: string, ...params: unknown[]): Promise<number>;
};
type Store = Db & { $transaction<T>(run: (tx: Db) => Promise<T>): Promise<T> };

export function sellerJournal(db: Store): Journal {
  return {
    begin({actor: {user, seller}, id, intent, fingerprint, parent}) {
      return db.$transaction(async tx => {
        // A shared advisory lock serializes only the short admission step,
        // not the credit workflow. It works across different web replicas.
        await tx.$queryRawUnsafe("SELECT pg_advisory_xact_lock(886101, $1::int)::text AS locked",seller.id);
        const [usage] = await tx.$queryRawUnsafe<{limited:boolean}[]>(`
          SELECT count(*) FILTER (WHERE creado >= clock_timestamp()-interval '1 minute') >= 12
            OR count(*) FILTER (WHERE confirma IS NULL) >= 90 AS limited
          FROM public."VendedorChatEvento"
          WHERE vendedor=$1 AND creado >= clock_timestamp()-interval '1 hour'`, seller.id);
        if (!usage || usage.limited) return "limited";
        const rows = await tx.$queryRawUnsafe<{id:string}[]>(`
          INSERT INTO public."VendedorChatEvento"
            (id,usuario,vendedor,aliado,sede,documento,accion,confirma,resultado)
          SELECT $1::uuid,$2::int,$3::int,$4::int,$5::int,$6,$7,$8::uuid,'started'
          WHERE $8::uuid IS NULL OR EXISTS (
            SELECT 1 FROM public."VendedorChatEvento"
            WHERE id=$8::uuid AND usuario=$2::int AND vendedor=$3::int AND aliado=$4::int AND sede=$5::int
            AND documento=$6 AND accion=$7 AND confirma IS NULL AND resultado='confirm'
            AND creado>clock_timestamp()-interval '3 minutes'
          )
          ON CONFLICT (confirma) DO NOTHING RETURNING id`,
          id,user.id,seller.id,user.aliadoId,seller.sedeId,fingerprint,intent,parent);
        return rows.length === 1 ? "accepted" : "expired";
      });
    },
    async end(id, result) {
      const count = await db.$executeRawUnsafe(`
        UPDATE public."VendedorChatEvento" SET resultado=$2, finalizado=clock_timestamp()
        WHERE id=$1::uuid AND resultado='started'`, id,result);
      if (count !== 1) throw Error("Missing seller chat admission");
    },
  };
}
