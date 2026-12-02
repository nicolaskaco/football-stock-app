// Envía un mensaje al grupo de Telegram del club desde la app (por ejemplo el parte de
// disponibilidad). Requiere un usuario logueado con rol admin, ejecutivo, presidente o
// presidente_categoria. Se despliega con la verificación de JWT por defecto.
//
// Body: { html: string }: texto con parse_mode HTML de Telegram (<b>, <i>, escapado).
// El contenido es responsabilidad de quien llama: la función solo controla el rol.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { sendTelegram } from "../_shared/telegram.ts";
import { corsHeaders, json, requireRole } from "../_shared/auth.ts";

const ROLES_PERMITIDOS = ["admin", "ejecutivo", "presidente", "presidente_categoria"];
const MAX_CARACTERES = 20_000;

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const auth = await requireRole(req, ROLES_PERMITIDOS);
  if (auth instanceof Response) return auth;
  const { user, admin } = auth;

  let html: unknown;
  try {
    ({ html } = await req.json());
  } catch {
    return json({ error: "Body inválido" }, 400);
  }
  if (typeof html !== "string" || !html.trim()) return json({ error: "Mensaje vacío" }, 400);
  if (html.length > MAX_CARACTERES) return json({ error: "Mensaje demasiado largo" }, 400);

  try {
    await sendTelegram(html);
  } catch (err) {
    console.error("send-telegram:", err);
    return json({ error: String(err instanceof Error ? err.message : err) }, 502);
  }

  const resumen = html.replace(/<[^>]+>/g, "").split("\n")[0]
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .slice(0, 120);
  const { error: logErr } = await admin.from("activity_log").insert([{
    action_type: "telegram_envio",
    performed_by: user.email,
    target_type: "telegram",
    details: { caracteres: html.length, resumen },
  }]);
  if (logErr) console.error("activity_log:", logErr.message);

  return json({ ok: true });
});
