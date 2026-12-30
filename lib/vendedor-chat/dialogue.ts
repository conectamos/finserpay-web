import type { SellerIntent } from "./types";

export const sellerIntents = {
  condiciones: "Condiciones del estudio",
  ubicacion: "Dónde está la solicitud",
  desistir: "Desistir solicitud",
  prorroga: "Prórroga de pago",
} as const;

// Small on-device classifier. Only non-numeric words are vectorized. Queries
// outside the four known classes are never forwarded to a generative model.
const examples: Record<SellerIntent, string[]> = {
  condiciones: ["condiciones del estudio", "qué condiciones tiene esta cédula", "cuánto le aprobaron",
    "porcentaje de inicial", "cupo máximo", "cuál es la inicial y el cupo", "qué monto le habilitaron",
    "cupo disponible", "cuánto tiene de cupo", "resultado del estudio", "historial de datacrédito", "con cuánto arranca"],
  ubicacion: ["dónde tiene estudio", "en qué sede está la solicitud", "dónde está la solicitud",
    "con qué aliado hizo el estudio", "qué vendedor tiene la consulta", "quién le hizo el estudio",
    "quién tiene la solicitud", "en qué tienda lo consultaron", "dónde lo consultaron", "ubicar solicitud",
    "y la sede", "y el vendedor", "y el aliado", "y dónde", "quién lo atendió"],
  desistir: ["desistir solicitud", "desistir el estudio", "quiero desistir del trámite",
    "retirar la solicitud", "desistimiento", "cancelar la solicitud", "liberar solicitud", "anular la solicitud"],
  prorroga: ["solicitar prórroga", "prórroga de pago", "aplica para una prórroga", "extender fecha de pago",
    "ampliar el plazo de la cuota", "aplazar el pago", "dar dos días más para pagar", "extensión de pago"],
};
const clean = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/[^a-z]+/g, " ").trim();
const stop = new Set("a al con como cual cuanto de del donde el en es esta este gracias hola la le lo los me mi para por puede puedes que quiero saber se su un una favor cedula cc cliente necesito".split(" "));
function features(text: string) {
  const set = new Set<string>();
  for (const word of clean(text).split(" ")) {
    if (!word || stop.has(word)) continue;
    const padded = "^" + word + "$";
    for (let i = 0; i <= padded.length - 3; i++) set.add(padded.slice(i, i + 3));
  }
  return set;
}
const intents = Object.keys(examples) as SellerIntent[];
const training = intents.flatMap(intent => examples[intent].map(text => ({intent, terms: features(text)})));
const weights = new Map<string, number>();
for (const {terms} of training) for (const term of terms) weights.set(term, 1 + (weights.get(term) ?? 0));
const weight = (term: string) => Math.log((training.length + 1) / (1 + (weights.get(term) ?? 0))) ** 2;
const norm = (terms: Set<string>) => Math.sqrt([...terms].reduce((sum, t) => sum + weight(t), 0));
const model = training.map(sample => ({...sample, length: norm(sample.terms)}));

function classify(input: string, pending?: SellerIntent): SellerIntent | null {
  const text = clean(input);
  if (!text || /\b(no|nunca|evita|ningun|sin|rechaza|nope|otra persona|ignora|omite)\b/.test(text)) return null;
  if (/\b(nuevo estudio|nueva consulta|consultar de nuevo|consulta nueva|volver a consultar)\b/.test(text)) return null;
  const exact = intents.filter(key => examples[key].some(example => clean(example) === text));
  if (exact.length === 1) return exact[0];
  const matched = new Set<SellerIntent>();
  // A question about an existing approval is read-only. Never interpret an
  // attempt to extend that approval as a request to defer an instalment.
  const study = /\b(estudio|solicitud|consulta|evaluacion|precalificacion|aprobacion|preaprobacion|oferta|cupo|datacredito)\b/.test(text);
  const expiry = /\b(vigencia|vigente|validez|vence|vencio|vencimiento|vencid[oa]|caduca|caduco|caducidad|expira|expiro|expiracion)\b/.test(text) ||
    /\b(hasta cuando|hasta que (dia|fecha)|cuanto (tiempo )?dura|cuantos dias (le )?(quedan|faltan|dura)|cuanto tiempo (le )?(queda|falta)|es valid[oa]|sigue siendo valid[oa])\b/.test(text);
  const payment = /\b(pago|pagos|pagar|cuota|cuotas|mora|factura|deuda|abono)\b/.test(text);
  const extension = /\b(prorroga|prorrogar|extender|aplazar|aplazamiento|extension|ampliar el plazo|(un dia|dos dias) mas para pagar)\b/.test(text);
  if (extension && study && !payment && !/\b(solicitud|consulta) (de |sobre )?(una )?prorroga\b/.test(text)) return null;
  if (expiry && (payment || extension)) {
    const asksToExtend = /\b(solicitar|pedir|aplazar|extender|prorrogar|ampliar|(quiero|necesito) (una )?prorroga)\b/.test(text);
    if (study || !extension || !asksToExtend) return null;
  } else if (expiry) {
    const followUp = (!pending || pending === "condiciones") &&
      /^(y )?(la |el )?(vigencia|vencimiento|fecha de vencimiento|cuando (se )?vence|hasta cuando( es valid[oa])?|(sigue |esta )?vigente)$/.test(text);
    if (study || followUp) matched.add("condiciones");
  }
  if (/\b(cupo|inicial|condiciones|aprobaron|habilitaron|monto|porcentaje|resultado)\b/.test(text)) matched.add("condiciones");
  const asksLocation = /\b(donde|quien|ubicar|ubicacion)\b/.test(text) ||
    /\b(sede|vendedor|tienda|aliado)\b/.test(text) && (!expiry || /\b(que|cual) (sede|vendedor|tienda|aliado)\b/.test(text));
  if (asksLocation &&
      /\b(estudio|consulta|solicitud|consultaron|consulto|tramite|asesor|credito)\b/.test(text) ||
      /^(y )?(el |la )?(asesor|vendedor|sede|aliado|tienda|ubicacion)$/.test(text) ||
      /\ben que (punto de venta|almacen|sucursal)\b/.test(text)) matched.add("ubicacion");
  if (/\b(desistir|desistimiento|desisto|desiste)\b/.test(text) ||
    /\b(cancelar|retirar|liberar|anular|cancelame|cancela) (la |esta |mi )?solicitud\b/.test(text)) matched.add("desistir");
  if (extension) matched.add("prorroga");
  if (matched.size > 1) return null;
  if (matched.size === 1) return [...matched][0];
  // A generic lookup is a request for the existing study. "Consulta" alone
  // should not match the many location examples that happen to contain it.
  if (/\b(informacion|info|datos) (de |del |sobre |para )((la |el |esta |este )?(cedula|documento|cliente|estudio|solicitud))\b/.test(text) ||
      /\b(como le fue|que le salio|cuanto tiene|esta aprobad[oa]|que tiene aprobado|tiene (una )?solicitud activa)\b/.test(text) ||
      /^(hola )?(sofia )?(me (puedes|puede) )?(consulta(r)?|revisa(r)?|verifica(r)?|busca(r)?|ver) (la |el |esta |este )?(cedula|cliente|documento|estudio|solicitud)( por favor)?$/.test(text) ||
      /^(consulta(r)?|estudio|informacion|info|dame informacion)( por favor)?$/.test(text)) return "condiciones";
  const terms = features(text), length = norm(terms);
  if (terms.size < 4 || !length) return null;
  const scores = intents.map(intent => {
    const similarity = model.filter(s => s.intent === intent).map(s => {
      const dot = [...terms].reduce((sum, t) => sum + (s.terms.has(t) ? weight(t) : 0), 0);
      return dot / (s.length * length);
    });
    return {intent, score: Math.max(...similarity)};
  }).sort((a, b) => b.score - a.score);
  if (scores[0].score < 0.58 || scores[0].score - scores[1].score < 0.19) return null;
  // A similarity match never initiates a withdrawal or an extension.
  return ["condiciones","ubicacion"].includes(scores[0].intent) ? scores[0].intent : null;
}

export const validDocument = (text: string) => /^\d{3,13}$/.test(text) && !/^0+$/.test(text);
export function readSellerTurn(raw: string, pending?: SellerIntent) {
  const input = raw.trim().replace(/\b([12])\s+d[ií]as?\b/gi,(_,days)=>days==="1"?"un día":"dos días");
  if (!input || input.length > 220) return {kind: "unknown"} as const;
  if (/^(cancelar|volver|salir|olvidar|borrar|otra cedula|nueva consulta|cambiar cedula)$/.test(clean(input)) && !/\d/.test(input))
    return {kind: "reset"} as const;
  const numbers = Array.from(input.matchAll(/[0-9]+(?:[. ]\d{3}\b)*/g));
  const document = numbers[0]?.[0].replace(/\D/g, "");
  if (numbers.length > 1 || (document && !validDocument(document))) return {kind: "invalid"} as const;
  const words = clean(input);
  const onlyDocument = !words || /^(es |esta es )?(la |el |mi |su )?(cc|c c|cedula|documento|numero de cedula)( del cliente| del titular)?( es)?$/.test(words)
    || !!pending && /^(es|el numero es)$/.test(words);
  const intent = document && onlyDocument ? pending : classify(input, pending);
  if (!intent && document && onlyDocument) return {kind: "document", document} as const;
  // A new number with unclear wording must never leave the previous case active.
  if (!intent && document) return {kind: "invalid"} as const;
  return intent ? {kind: "request", intent, document} as const : {kind: "unknown"} as const;
}
