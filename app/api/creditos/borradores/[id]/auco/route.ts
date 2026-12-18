import { handleAuco } from "@/lib/auco/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = {params: Promise<{id:string}>};

export async function GET(request:Request,{params}:Context) {
  const {id}=await params;
  return handleAuco(request,/^[1-9]\d{0,9}$/.test(id)?Number(id):0);
}
export const POST=GET;
