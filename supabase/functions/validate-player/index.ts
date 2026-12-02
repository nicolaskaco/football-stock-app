// Login del portal /jugador (cédula como única credencial). Respeta el toggle
// app_settings.portal_jugador_enabled (apagado por defecto) y devuelve solo id y nombre.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.0";
import { publicFeatureEnabled } from "../_shared/auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const ok = (body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    // Use service-role client — bypasses RLS so we can look up any player
    const adminClient = createClient(supabaseUrl, serviceRoleKey);

    if (!(await publicFeatureEnabled(adminClient, "portal_jugador_enabled"))) {
      return ok({ error: "El formulario no está disponible." });
    }

    const { gov_id } = await req.json();

    if (typeof gov_id !== "string" || !gov_id.trim()) {
      return ok({ error: "Cédula requerida." });
    }

    // Look up the player by gov_id (cedula is the credential)
    const { data: players, error: playerError } = await adminClient
      .from("players")
      .select("id, name")
      .eq("gov_id", gov_id.trim())
      .eq("hide_player", false)
      .limit(1);

    if (playerError) {
      return ok({ error: "Error al buscar el jugador." });
    }

    if (!players || players.length === 0) {
      return ok({ error: "Cédula no encontrada. Contactá al club si hay un error." });
    }

    const player = players[0];

    // Check whether the questionnaire has already been submitted
    const { data: existing, error: qError } = await adminClient
      .from("player_questionnaire")
      .select("id, completed_at")
      .eq("player_id", player.id)
      .maybeSingle();

    if (qError) {
      return ok({ error: "Error al verificar el formulario." });
    }

    return ok({
      player: {
        id: player.id,
        name: player.name,
      },
      already_submitted: existing !== null,
    });
  } catch (err) {
    console.error("validate-player:", err);
    return ok({ error: "Error inesperado. Probá de nuevo más tarde." });
  }
});
