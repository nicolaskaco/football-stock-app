// Autenticación de quien llama a una Edge Function desde la app: valida el JWT de la
// sesión y busca su rol en user_permissions con el cliente service role.
//
// La anon key también es un JWT válido, así que la verificación de JWT del gateway de
// Supabase no alcanza para saber que hay un usuario logueado: por eso se llama a
// auth.getUser() acá.

import { createClient, type SupabaseClient, type User } from "https://esm.sh/@supabase/supabase-js@2.120.0";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

export type Autorizado = { user: User; role: string; admin: SupabaseClient };

/**
 * Devuelve { user, role, admin } si quien llama tiene sesión y uno de los roles
 * permitidos, o una Response 401/403 lista para devolver.
 */
export async function requireRole(req: Request, roles: string[]): Promise<Autorizado | Response> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Falta la sesión" }, 401);

  const url = Deno.env.get("SUPABASE_URL")!;
  const callerClient = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: userError } = await callerClient.auth.getUser();
  if (userError || !user?.email) return json({ error: "Sesión inválida" }, 401);

  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: perm } = await admin
    .from("user_permissions")
    .select("role")
    .eq("email", user.email.toLowerCase())
    .maybeSingle();
  if (!perm || !roles.includes(perm.role)) {
    return json({ error: "Tu rol no tiene permiso para esta acción" }, 403);
  }

  return { user, role: perm.role, admin };
}

/** Lee un toggle público de app_settings (mismo helper SQL que usan las policies de anon). */
export async function publicFeatureEnabled(admin: SupabaseClient, key: string): Promise<boolean> {
  const { data, error } = await admin.rpc("public_feature_enabled", { p_key: key });
  if (error) {
    console.error("public_feature_enabled:", error.message);
    return false;
  }
  return data === true;
}
