-- Seguridad de los accesos públicos (sin login, rol anon).
--
-- 1. anon ya no puede leer employees, distributions, inventory ni activity_log.
--    Antes cualquiera con la anon key (pública, viene en el bundle) podía leer la
--    cédula, el id y el celular de los funcionarios, que son justo las credenciales
--    del login de funcionarios. Ese login ahora recibe sus distribuciones desde la
--    Edge Function validate-employee (service role), así que anon no necesita leer nada.
-- 2. Los tres accesos públicos (/jugador, /formulario y login de funcionarios) se
--    prenden y apagan con app_settings, y la base lo hace cumplir: el helper
--    public_feature_enabled() lo usan las policies de insert de anon y las Edge Functions.
--    Los tres arrancan apagados.

BEGIN;

-- ── 1. Helper para leer los toggles públicos ────────────────────────────────
-- SECURITY DEFINER porque anon no puede leer app_settings. Solo responde por una
-- lista fija de claves, así no expone el resto de la configuración.
CREATE OR REPLACE FUNCTION public.public_feature_enabled(p_key text)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public
AS $$
  SELECT p_key IN ('portal_jugador_enabled', 'formulario_publico_enabled', 'login_funcionarios_enabled')
     AND EXISTS (
       SELECT 1 FROM public.app_settings
       WHERE key = p_key AND value = 'true'
     );
$$;

REVOKE ALL ON FUNCTION public.public_feature_enabled(text) FROM public;
GRANT EXECUTE ON FUNCTION public.public_feature_enabled(text) TO anon, authenticated, service_role;

-- ── 2. Sin lectura anónima ──────────────────────────────────────────────────
DROP POLICY IF EXISTS anon_read ON public.employees;
DROP POLICY IF EXISTS anon_read ON public.distributions;
DROP POLICY IF EXISTS anon_read ON public.inventory;

-- Ningún flujo anon lee ni escribe estas tablas: se le saca todo (también INSERT en
-- activity_log, para que nadie pueda inventar entradas de auditoría).
REVOKE ALL ON public.employees     FROM anon;
REVOKE ALL ON public.distributions FROM anon;
REVOKE ALL ON public.inventory     FROM anon;
REVOKE ALL ON public.activity_log  FROM anon;

-- ── 3. Cuestionario del portal /jugador ─────────────────────────────────────
-- Se borran todas las policies de INSERT o ALL para anon/public de las dos tablas
-- públicas (antes eran check (true)), sin depender de sus nombres, y se crean las nuevas.
-- Las permisivas se combinan con OR: si quedara una vieja, el toggle no tendría efecto.
DO $$
DECLARE pol record;
BEGIN
  FOR pol IN
    SELECT policyname, tablename FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('player_questionnaire', 'player_responses')
      AND cmd IN ('INSERT', 'ALL')
      AND (roles && ARRAY['anon', 'public']::name[])
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', pol.policyname, pol.tablename);
  END LOOP;
END $$;

-- Sin RLS las policies no se aplican (no hace nada si ya estaba activo)
ALTER TABLE public.player_questionnaire ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_responses     ENABLE ROW LEVEL SECURITY;

-- anon solo inserta: no lee ni modifica respuestas (datos de menores)
REVOKE SELECT, UPDATE, DELETE, TRUNCATE ON public.player_questionnaire FROM anon;
REVOKE SELECT, UPDATE, DELETE, TRUNCATE ON public.player_responses     FROM anon;

CREATE POLICY portal_jugador_insert
  ON public.player_questionnaire
  FOR INSERT
  TO anon
  WITH CHECK ( public.public_feature_enabled('portal_jugador_enabled') );

-- ── 4. Formulario público /formulario ───────────────────────────────────────
CREATE POLICY formulario_publico_insert
  ON public.player_responses
  FOR INSERT
  TO anon
  WITH CHECK ( public.public_feature_enabled('formulario_publico_enabled') );

-- ── 5. Los tres accesos arrancan apagados ───────────────────────────────────
INSERT INTO public.app_settings (key, value) VALUES
  ('portal_jugador_enabled', 'false'),
  ('formulario_publico_enabled', 'false'),
  ('login_funcionarios_enabled', 'false')
ON CONFLICT (key) DO NOTHING;

COMMIT;
