export type MetaAutomationEnv = Record<string, string | undefined>;
export const VENCEHOY_TEMPLATE_BODY = "👋 ¡Hola {{1}}! Te recordamos que hoy vence tu cuota de FINSER PAY. Puedes consultar el detalle en nuestro portal. Si ya realizaste el pago, ¡gracias!";
export const VENCEHOY_META_TEMPLATE_ID = "1694330599059537";
export const VENCEHOY_TEMPLATE_IMAGE_URL = "https://d2kcea25wd6k9c.cloudfront.net/template_images/7496b9a3-2fe6-4e28-8411-7d54ee788b2c/22f038bc-15da-4fbd-8492-e1b7ba61891d-23653b52-8e3c-41c1-8772-869e19d68dcb-FINSER_PAY__Tu_cuota_vence_hoy.png";
export const PRORROGA_ACTIVADA_TEMPLATE_BODY = [
  "🔓 *FINSER PAY | PRÓRROGA ACTIVADA*",
  "",
  "Hola, *{{1}}* 👋",
  "",
  "✅ Su solicitud de prórroga por *{{2}} días* fue activada exitosamente.",
  "",
  "⚠️ *IMPORTANTE:* Recuerde que, si incumple con el acuerdo de pago establecido durante la prórroga, *no podrá volver a solicitar una nueva prórroga durante los próximos 3 meses.*",
  "",
  "💚 *FINSER PAY*",
].join("\n");
export const PRORROGA_ACTIVADA_V2_TEMPLATE_BODY = PRORROGA_ACTIVADA_TEMPLATE_BODY.replace(
  "\n\n⚠️ *IMPORTANTE:*",
  "\n\n📅 *Fecha de vencimiento de la prórroga:* {{3}}\n\n⚠️ *IMPORTANTE:*",
);
export const PRORROGA_INCUMPLIDA_TEMPLATE_BODY = [
  "Hola, {{1}}. Hemos identificado que no cumpliste con el compromiso de pago de tu última prórroga.",
  "",
  "Por este motivo, la posibilidad de solicitar nuevas prórrogas estará restringida durante {{2}} días, hasta el {{3}}.",
  "",
  "Recuerda que el cumplimiento de tus compromisos de pago te permite continuar disfrutando de nuestros beneficios.",
  "",
  "FINSER PAY.",
].join("\n");
export const PRORROGA_ACTIVADA_V3_TEMPLATE_BODY = [
  "🔓 *FINSER PAY | PRÓRROGA ACTIVADA*",
  "",
  "Hola, *{{1}}* 👋",
  "",
  "✅ Su solicitud de prórroga por *{{2}} días* fue activada exitosamente.",
  "",
  "📅 *Fecha de vencimiento de la prórroga:* {{3}}",
  "",
  "Dispone de {{4}} días calendario después del vencimiento para cumplir el compromiso de pago completo. Durante ese período no podrá recibir una nueva prórroga.",
  "",
  "Si no cumple dentro de ese plazo, no podrá solicitar nuevas prórrogas durante {{5}} días calendario desde la determinación del incumplimiento, aunque pague después.",
  "",
  "💚 *FINSER PAY*",
].join("\n");
export const FINSER_WELCOME_PLAN_TEMPLATE = "finser_bienvenida_plan_v1" as const;
export const FINSER_WELCOME_PLAN_V2_TEMPLATE = "finser_bienvenida_plan_v2" as const;
export const FINSER_WELCOME_PLAN_V3_TEMPLATE = "finser_bienvenida_plan_v4" as const;
export const FINSER_WELCOME_PLAN_V5_TEMPLATE = "finser_bienvenida_plan_v5" as const;
export const FINSER_WELCOME_CONECTAMOS_TEMPLATE = "finser_bienvenida_conectamos_v1" as const;
export const FINSER_WELCOME_PERMISSION_TEMPLATE = "finser_permiso_plan_v1" as const;
export const FINSER_WELCOME_PERMISSION_META_ID = "2338416367053944";
export const FINSER_WELCOME_PLAN_V2_META_ID = "2020158952294000";
export const FINSER_WELCOME_PLAN_V5_META_ID = "1848082876428300";
export const FINSER_WELCOME_PERMISSION_BODY = [
  "FINSER PAY", "",
  "Tu crédito está activo. ¿Autorizas que te enviemos por este WhatsApp el resumen de tu crédito y tu plan de pagos en PDF?", "",
  "Puedes elegir una opción.",
].join("\n");
export const FINSER_WELCOME_PERMISSION_BUTTONS = ["SÍ, ENVIAR MI PLAN", "NO, GRACIAS"] as const;
type GeneralWelcomeTemplate = typeof FINSER_WELCOME_PLAN_V3_TEMPLATE | typeof FINSER_WELCOME_PLAN_V5_TEMPLATE;
export type WelcomePlanTemplate = typeof FINSER_WELCOME_PLAN_TEMPLATE | typeof FINSER_WELCOME_PLAN_V2_TEMPLATE | GeneralWelcomeTemplate | typeof FINSER_WELCOME_CONECTAMOS_TEMPLATE;
export function isGeneralWelcomeTemplate(value: unknown): value is GeneralWelcomeTemplate {
  return value === FINSER_WELCOME_PLAN_V3_TEMPLATE || value === FINSER_WELCOME_PLAN_V5_TEMPLATE;
}
// The V3 routing protocol includes both general designs and the dedicated ally format.
export function isWelcomePlanV3Template(value: unknown): value is GeneralWelcomeTemplate | typeof FINSER_WELCOME_CONECTAMOS_TEMPLATE {
  return isGeneralWelcomeTemplate(value) || value === FINSER_WELCOME_CONECTAMOS_TEMPLATE;
}
export function isWelcomePlanSummaryTemplate(value: unknown): value is Exclude<WelcomePlanTemplate, typeof FINSER_WELCOME_PLAN_TEMPLATE> {
  return value === FINSER_WELCOME_PLAN_V2_TEMPLATE || isWelcomePlanV3Template(value);
}
export function isWelcomePlanTemplate(value: unknown): value is WelcomePlanTemplate {
  return value === FINSER_WELCOME_PLAN_TEMPLATE || isWelcomePlanSummaryTemplate(value);
}
export function selectedWelcomePlanTemplate(env: MetaAutomationEnv): Exclude<WelcomePlanTemplate, typeof FINSER_WELCOME_CONECTAMOS_TEMPLATE> | null {
  const value = env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE ?? FINSER_WELCOME_PLAN_TEMPLATE;
  return value === FINSER_WELCOME_PLAN_TEMPLATE || value === FINSER_WELCOME_PLAN_V2_TEMPLATE || isGeneralWelcomeTemplate(value) ? value : null;
}
/** An explicit deployment pin is required in addition to approval of the exact Meta definition. */
export function welcomePlanMetaId(template: WelcomePlanTemplate, env: MetaAutomationEnv): string | null {
  if (template === FINSER_WELCOME_PLAN_V2_TEMPLATE) return FINSER_WELCOME_PLAN_V2_META_ID;
  if (template === FINSER_WELCOME_PLAN_V5_TEMPLATE)
    return env.WHATSAPP_FINSER_WELCOME_PLAN_V5_META_ID === FINSER_WELCOME_PLAN_V5_META_ID ? FINSER_WELCOME_PLAN_V5_META_ID : null;
  const value = template === FINSER_WELCOME_PLAN_V3_TEMPLATE ? env.WHATSAPP_FINSER_WELCOME_PLAN_V3_META_ID
    : template === FINSER_WELCOME_CONECTAMOS_TEMPLATE ? env.WHATSAPP_FINSER_WELCOME_CONECTAMOS_META_ID : undefined;
  return typeof value === "string" && /^[1-9]\d{4,29}$/.test(value) && ![FINSER_WELCOME_PLAN_V2_META_ID,FINSER_WELCOME_PLAN_V5_META_ID,FINSER_WELCOME_PERMISSION_META_ID].includes(value) ? value : null;
}
export const FINSER_WELCOME_PLAN_NAMES = ["nombre","cantidad_cuotas","frecuencia","valor_primera_cuota","primer_vencimiento"] as const;
export const FINSER_WELCOME_PLAN_BODY = [
  "Hola {{nombre}}, ¡bienvenido a FINSER PAY!", "", "Tu crédito ha sido activado. Adjuntamos tu plan de pagos.", "",
  "Plan: {{cantidad_cuotas}} cuotas {{frecuencia}}.",
  "Valor de la primera cuota: {{valor_primera_cuota}}.", "Primer vencimiento: {{primer_vencimiento}}.", "",
  "Puedes consultar tu crédito y realizar pagos en la APP FINSER PAY, o en Efecty, convenio 113950, usando tu cédula como referencia.", "",
  "Si necesitas ayuda, escríbenos por este chat.",
].join("\n");
export const FINSER_WELCOME_PLAN_BUTTON = Object.freeze({type:"URL",text:"APP FINSER PAY",url:"https://finserpay.com/clientes"});
export const FINSER_WELCOME_PLAN_V2_NAMES = ["nombre","inicial","valor_credito","valor_cuota","plazo","total_pagar","primer_vencimiento"] as const;
export const FINSER_WELCOME_PLAN_V2_BODY = [
  "Hola {{nombre}}, ¡bienvenido a FINSER PAY! 💚", "",
  "Tu crédito está activo. Adjuntamos tu plan de pagos.", "",
  "Inicial: {{inicial}}", "Valor del crédito: {{valor_credito}}", "Valor de la cuota: {{valor_cuota}}",
  "Plazo: {{plazo}}", "Total a pagar en cuotas: {{total_pagar}}", "Primer vencimiento: {{primer_vencimiento}}", "",
  "Puedes pagar por Bre-B con la llave 902052909 de FINSER PAY, desde la APP FINSER PAY o en Efecty con el convenio 113950 y tu cédula como referencia.", "",
  "Si tienes preguntas, escríbenos por este chat.",
].join("\n");
export const FINSER_WELCOME_PLAN_V3_NAMES = ["nombre","referencia","imei","inicial","valor_credito","valor_cuota","plazo","total_pagar","fechas_pago","primer_vencimiento"] as const;
export const FINSER_WELCOME_PLAN_V3_BODY = [
  "💚 *¡BIENVENIDO A FINSER PAY!*", "",
  "Hola, *{{nombre}}* 👋", "",
  "¡Tu crédito ya está activo! Gracias por confiar en nosotros. Adjuntamos tu plan de pagos para que puedas consultar tus próximas cuotas.", "",
  "━━━━━━━━━━━━━━━━", "📋 *RESUMEN DE TU CRÉDITO*", "━━━━━━━━━━━━━━━━", "",
  "▪️ Referencia: *{{referencia}}*", "▪️ IMEI: *{{imei}}*",
  "▪️ Cuota inicial: *{{inicial}}*", "▪️ Valor del crédito: *{{valor_credito}}*", "▪️ Valor de la cuota: *{{valor_cuota}}*",
  "▪️ Plazo: *{{plazo}}*", "▪️ Total a pagar en cuotas: *{{total_pagar}}*", "",
  "📅 *FECHAS DE PAGO*", "",
  "• {{fechas_pago}}.", "• Primer vencimiento: *{{primer_vencimiento}}.*", "",
  "━━━━━━━━━━━━━━━━", "💳 *MEDIOS DE PAGO*", "━━━━━━━━━━━━━━━━", "",
  "🟣 *Bre-B*", "Llave: 902052909", "Titular: FINSER PAY", "",
  "🟡 *Efecty*", "Convenio: 113950", "Referencia: Tu número de cédula.", "",
  "💬 Si tienes alguna pregunta, estamos para ayudarte a través de este chat.", "",
  "*FINSER PAY* 💚", "Innovación Financiera",
].join("\n");
export const FINSER_WELCOME_PLAN_V5_BODY = FINSER_WELCOME_PLAN_V3_BODY.replaceAll("━━━━━━━━━━━━━━━━", "━━━━━━━━━");
export const FINSER_WELCOME_CONECTAMOS_NAMES = ["nombre","fechas_pago","primer_vencimiento","referencia","inicial","valor_credito","valor_cuota","plazo"] as const;
export const FINSER_WELCOME_CONECTAMOS_BODY = [
  "👋 ¡Hola {{nombre}}!", "",
  "¡Bienvenido a FINSER PAY! Gracias por confiar en nosotros para financiar tu nuevo celular. Nos alegra acompañarte en esta compra.", "",
  "🗓️ Recuerda que tus fechas de pago son {{fechas_pago}}.", "*Primer pago:* {{primer_vencimiento}}", "",
  "- *Referencia:* {{referencia}}", "- *Inicial:* {{inicial}}", "- *Crédito:* {{valor_credito}}",
  "- *Valor cuota:* {{valor_cuota}}", "- *Plazo:* {{plazo}}", "",
  "Desde el botón APP FINSER PAY puedes consultar tu crédito y realizar tus pagos. También puedes pagar en Efecty, convenio 113950, usando tu número de cédula como referencia.", "",
  "Si necesitas ayuda, escríbenos por este chat. ¡Disfruta tu nuevo celular!",
].join("\n");
export const WELCOME_PLAN_CONTENT = {
  [FINSER_WELCOME_PLAN_TEMPLATE]: { body: FINSER_WELCOME_PLAN_BODY, names: FINSER_WELCOME_PLAN_NAMES },
  [FINSER_WELCOME_PLAN_V2_TEMPLATE]: { body: FINSER_WELCOME_PLAN_V2_BODY, names: FINSER_WELCOME_PLAN_V2_NAMES },
  [FINSER_WELCOME_PLAN_V3_TEMPLATE]: { body: FINSER_WELCOME_PLAN_V3_BODY, names: FINSER_WELCOME_PLAN_V3_NAMES },
  [FINSER_WELCOME_PLAN_V5_TEMPLATE]: { body: FINSER_WELCOME_PLAN_V5_BODY, names: FINSER_WELCOME_PLAN_V3_NAMES },
  [FINSER_WELCOME_CONECTAMOS_TEMPLATE]: { body: FINSER_WELCOME_CONECTAMOS_BODY, names: FINSER_WELCOME_CONECTAMOS_NAMES },
} as const;
export const META_AUTOMATION_TEMPLATES = Object.freeze({
  bienvenida: { language: "es", parameters: 1, imageEnv: null },
  [FINSER_WELCOME_PLAN_TEMPLATE]: { language: "es", parameters: 5, imageEnv: null },
  [FINSER_WELCOME_PLAN_V2_TEMPLATE]: { language: "es", parameters: FINSER_WELCOME_PLAN_V2_NAMES.length, imageEnv: null },
  [FINSER_WELCOME_PLAN_V3_TEMPLATE]: { language: "es", parameters: FINSER_WELCOME_PLAN_V3_NAMES.length, imageEnv: null },
  [FINSER_WELCOME_PLAN_V5_TEMPLATE]: { language: "es", parameters: FINSER_WELCOME_PLAN_V3_NAMES.length, imageEnv: null },
  [FINSER_WELCOME_CONECTAMOS_TEMPLATE]: { language: "es", parameters: FINSER_WELCOME_CONECTAMOS_NAMES.length, imageEnv: null },
  [FINSER_WELCOME_PERMISSION_TEMPLATE]: { language: "es", parameters: 0, imageEnv: null },
  "1_dia_falta": { language: "es", parameters: 2, imageEnv: null },
  hoyvence: { language: "es", parameters: 2, imageEnv: null },
  vencehoy: { language: "es", parameters: 1, imageEnv: "WHATSAPP_AUTOMATIONS_VENCEHOY_HEADER_IMAGE_URL" },
  data: { language: "es", parameters: 1, imageEnv: null },
  "2dias": { language: "es", parameters: 1, imageEnv: "WHATSAPP_AUTOMATIONS_2DIAS_HEADER_IMAGE_URL" },
  cuotavencida: { language: "es_AR", parameters: 1, imageEnv: "WHATSAPP_AUTOMATIONS_CUOTAVENCIDA_HEADER_IMAGE_URL" },
  bloqueo: { language: "es", parameters: 0, imageEnv: "WHATSAPP_AUTOMATIONS_BLOQUEO_HEADER_IMAGE_URL" },
  prorroga_activada: { language: "es", parameters: 2, imageEnv: null },
  prorroga_activada_v2: { language: "es", parameters: 3, imageEnv: null },
  prorroga_activada_v3: { language: "es", parameters: 5, imageEnv: null },
  prorroga_incumplida: { language: "es", parameters: 3, imageEnv: null },
} as const);
export type MetaAutomationTemplate = keyof typeof META_AUTOMATION_TEMPLATES;
export const META_AUTOMATION_SCOPE = Object.freeze({ phoneNumberId: "1162059967000416", wabaId: "2148284059050848" });
export function metaAutomationHeaderUrl(value: string, template: MetaAutomationTemplate): string | null {
  if (!META_AUTOMATION_TEMPLATES[template]?.imageEnv) return null;
  if (template === "vencehoy" && value === VENCEHOY_TEMPLATE_IMAGE_URL) return value;
  try {
    const url = new URL(value);
    return url.origin === "https://finserpay.com" && !url.username && !url.password && !url.search && !url.hash
      && url.pathname === `/whatsapp/templates/${template}.png` ? url.href : null;
  } catch { return null; }
}

export function isMetaAutomationConfigured(env: MetaAutomationEnv = process.env, template?: MetaAutomationTemplate): boolean {
  if (env.WHATSAPP_AUTOMATIONS_PROVIDER !== "meta" || env.WHATSAPP_ATTENTION_SEND_ENABLED !== "true"
    || env.WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED !== "true" || env.WHATSAPP_GRAPH_API_VERSION !== "v25.0"
    || env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID !== META_AUTOMATION_SCOPE.phoneNumberId
    || env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID !== META_AUTOMATION_SCOPE.wabaId
    || !env.WHATSAPP_ATTENTION_ACCESS_TOKEN?.trim()) return false;
  if (isWelcomePlanTemplate(template) || template === FINSER_WELCOME_PERMISSION_TEMPLATE) {
    const requiredVersion = template === FINSER_WELCOME_PERMISSION_TEMPLATE ? FINSER_WELCOME_PLAN_V2_TEMPLATE : template;
    const selected = selectedWelcomePlanTemplate(env);
    const selectedMatches = requiredVersion === selected || (isGeneralWelcomeTemplate(selected)
      && (requiredVersion === FINSER_WELCOME_PLAN_V2_TEMPLATE || requiredVersion === FINSER_WELCOME_CONECTAMOS_TEMPLATE));
    if (!selectedMatches || env.WHATSAPP_FINSER_WELCOME_PLAN_ENABLED !== "true"
      || env.WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED !== "true") return false;
    if (isWelcomePlanV3Template(template)) {
      if (!isGeneralWelcomeTemplate(selected)) return false;
      const generalId = welcomePlanMetaId(selected, env);
      const allyId = welcomePlanMetaId(FINSER_WELCOME_CONECTAMOS_TEMPLATE, env);
      if (!generalId || !allyId || generalId === allyId) return false;
      if (selected === FINSER_WELCOME_PLAN_V5_TEMPLATE) {
        const previous = welcomePlanMetaId(FINSER_WELCOME_PLAN_V3_TEMPLATE, env);
        if (!previous || previous === generalId || previous === allyId) return false;
      }
    }
  }
  const imageEnv = template && META_AUTOMATION_TEMPLATES[template]?.imageEnv;
  return !imageEnv || Boolean(template && metaAutomationHeaderUrl(env[imageEnv] || "",template));
}
export const isWhatsAppAutomationMetaConfigured = isMetaAutomationConfigured;
