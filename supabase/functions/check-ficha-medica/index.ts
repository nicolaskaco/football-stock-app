// Consulta manual del carné de deportista en la SND desde la app (FichaMedicaWidget y
// Jugadores). Solo admin: sin este control, cualquiera con la anon key podía usar la
// función para consultar la SND con cualquier documento.
// El chequeo nocturno (refresh-fichas-medicas) usa _shared/snd.ts directamente.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { consultarSND } from "../_shared/snd.ts";
import { corsHeaders, json, requireRole } from "../_shared/auth.ts";

const TIPOS_DOCUMENTO = [1, 2, 3];

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const auth = await requireRole(req, ["admin"]);
  if (auth instanceof Response) return auth;

  let documento: unknown;
  let idtipodocumento: unknown;
  try {
    ({ documento, idtipodocumento = 1 } = await req.json());
  } catch {
    return json({ error: "Body inválido" }, 400);
  }
  if (typeof documento !== "string" || !documento.trim() || documento.length > 30) {
    return json({ error: "Documento inválido" }, 400);
  }
  if (!TIPOS_DOCUMENTO.includes(Number(idtipodocumento))) {
    return json({ error: "Tipo de documento inválido" }, 400);
  }

  try {
    const result = await consultarSND(documento.trim(), Number(idtipodocumento));
    return json(result);
  } catch (err) {
    // SND caído o con error: 502 con CORS para que la app lo muestre como error
    return json({ error: String(err) }, 502);
  }
});
