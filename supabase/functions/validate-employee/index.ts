// Login de funcionarios (cédula + número de funcionario) desde LoginView.
//
// Hasta diciembre de 2026 esta función estaba desplegada pero no versionada; esta es la
// versión del repo. Cambios respecto de la desplegada:
//  - Respeta el toggle app_settings.login_funcionarios_enabled (apagado por defecto).
//  - Devuelve también las distribuciones del funcionario y los artículos de inventario
//    que tiene, leídos con service role. Así el navegador no lee distributions ni
//    inventory como anon (anon ya no tiene SELECT en esas tablas).
//  - Devuelve solo los campos del funcionario que usa EmployeeView.
//
// Se despliega con la verificación de JWT por defecto: la llama alguien sin sesión de
// Supabase Auth, con la anon key, que también es un JWT válido.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.120.0";
import { corsHeaders, json, publicFeatureEnabled } from "../_shared/auth.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CREDENCIALES_INVALIDAS = "Credenciales inválidas. Verificá tu cédula y número de funcionario.";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  let govId: unknown;
  let employeeId: unknown;
  try {
    ({ gov_id: govId, employee_id: employeeId } = await req.json());
  } catch {
    return json({ error: "Body inválido" }, 400);
  }

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  if (!(await publicFeatureEnabled(admin, "login_funcionarios_enabled"))) {
    return json({ error: "El acceso de funcionarios no está habilitado." }, 403);
  }

  if (typeof govId !== "string" || !govId.trim() || typeof employeeId !== "string" || !UUID_RE.test(employeeId.trim())) {
    return json({ error: CREDENCIALES_INVALIDAS }, 401);
  }

  try {
    const { data: employee, error } = await admin
      .from("employees")
      .select("id, name, role, photo_url, upper_size, lower_size")
      .eq("gov_id", govId.trim())
      .eq("id", employeeId.trim())
      .maybeSingle();

    if (error) throw error;
    if (!employee) return json({ error: CREDENCIALES_INVALIDAS }, 401);

    const { data: distributions, error: distError } = await admin
      .from("distributions")
      .select("*, inventory:item_id (id, name, category, size, quantity, min_stock, created_at)")
      .eq("employee_id", employee.id)
      .order("created_at", { ascending: false });

    if (distError) throw distError;

    // Artículos únicos (un funcionario puede tener varias entregas del mismo artículo)
    const inventoryMap = new Map();
    for (const { inventory: item } of distributions ?? []) {
      if (item && !inventoryMap.has(item.id)) inventoryMap.set(item.id, item);
    }

    return json({
      employee,
      distributions: (distributions ?? []).map(({ inventory: _item, ...dist }) => dist),
      inventory: Array.from(inventoryMap.values()),
    });
  } catch (err) {
    console.error("validate-employee:", err);
    return json({ error: "Error al validar el funcionario." }, 500);
  }
});
