# SPEC.md — App interna CAP v4

Internal management system for Club Atlético Peñarol (CAP) formative divisions.

--- 

## 1. Project Overview

| Field | Value |
|-------|-------|
| App name | App interna CAP v4 |
| Organization | Club Atlético Peñarol |
| Purpose | Manage players, staff, inventory, tournaments, board members, and campeonato juvenil matches for formative divisions |
| Language | Spanish (Uruguayan locale — `es-UY`) |
| Deployment | Vercel |
| Version | 0.0.0 |

### Tech Stack

| Layer | Technology |
|-------|-----------|
| Framework | React 19 |
| Build tool | Vite 7 |
| Styling | Tailwind CSS 3 |
| Routing | React Router v7 |
| Backend/DB | Supabase (PostgreSQL + Auth + Storage + Edge Functions) |
| Icons | lucide-react |
| Excel export/import | xlsx (SheetJS 0.20.3 from `cdn.sheetjs.com`: npm only publishes 0.18.5, which has prototype-pollution and ReDoS bugs when reading user files. Not tracked by `npm audit`: check for new versions by hand) |
| PDF generation | jspdf + jspdf-autotable |
| Charts | recharts |
| Runtime | Node 22.12+ or 24 (`engines`; CI on Node 22). Tests: Vitest 5 |
| Edge Functions | Deno, supabase-js pinned to the app's version (`@2.120.0`), checked by `src/utils/edgeFunctionsVersions.test.js` |

---

## 2. Architecture

The app is a **Single-Page Application (SPA)** with client-side routing.

### Top-Level Views

```
/               → App.jsx (session check)
  login         → LoginView
  dashboard     → AdminDashboard (admin users)
  employee-view → EmployeeView (staff self-service)
  set-password  → SetPassword (invite & password-recovery flow)
/formulario     → PlayerFormPublic (public, no auth)
/jugador        → PlayerPortal → PlayerLoginView → PlayerQuestionnaire (public, no auth)
```

### Data Flow

- All Supabase interactions go through `src/utils/database.js`
- Global state (employees, inventory, distributions, players, dirigentes, torneos, comisiones, rivales, jornadas, pendingChangeRequests, injuries, appSettings) is held in `App.jsx` and passed down as props
- React Context used only for cross-cutting concerns: `ToastContext` (notifications) and `DarkModeContext` (theme toggle)
- All domain state uses pure prop drilling (no Redux)
- On login, `loadData()` fetches all entities in parallel via `Promise.all`

### Key Files

| File | Role |
|------|------|
| [src/App.jsx](src/App.jsx) | Root component — routing, session management, global state |
| [src/supabaseClient.js](src/supabaseClient.js) | Supabase client initialization |
| [src/main.jsx](src/main.jsx) | React entry point |
| [src/utils/database.js](src/utils/database.js) | All Supabase data access methods |
| [src/utils/constants.js](src/utils/constants.js) | Centralized enums and constant lists |
| [src/utils/dateUtils.js](src/utils/dateUtils.js) | Centralized date formatting helpers |
| [src/utils/playerStats.js](src/utils/playerStats.js) | Estadísticas Jugadores engine (see §8) |
| [src/utils/suspensions.js](src/utils/suspensions.js) | Suspension and running yellow-counter logic (see §8) |
| [src/utils/storage.js](src/utils/storage.js) | Legacy localStorage wrapper (unused) |
| [src/utils/pdfExport.js](src/utils/pdfExport.js) | PDF dashboard report generation |
| [src/context/DarkModeContext.jsx](src/context/DarkModeContext.jsx) | Dark mode state + localStorage persistence |
| [src/PasswordReset.jsx](src/PasswordReset.jsx) | Password reset page |
| [src/components/SetPassword.jsx](src/components/SetPassword.jsx) | Password setup form shown when a user follows an invite or recovery link |

---

## 3. Authentication & User Roles

### Three Login Modes

**Admin login** (email + password):
1. `supabase.auth.signInWithPassword()` against Supabase Auth, with the email trimmed and lowercased
2. Fetches `user_permissions` row by the email **Auth returns** (`data.user.email`, lowercase), not the typed one: the rows and every stored email (`requested_by`, `performed_by`…) are lowercase, so a typed `Juan@…` used to find no row and open an empty dashboard
3. Routes to `AdminDashboard`
4. Login requires `can_access_players = true` **or** `role = 'finanzas'` (`hasDashboardAccess` in `src/utils/permissions.js`), checked both on login (`handleLogin`, which signs out and shows "Tu usuario no tiene acceso al panel" otherwise) and on reload (`checkSession`). `buildCurrentUser` from the same file builds `currentUser` in both paths. A `finanzas` user skips `loadData()` and only loads `finanzasPlayers` through the `get_players_finanzas` RPC (`loadInitialData` in `App.jsx`)

**Funcionario (staff) login** (gov ID + employee ID). **Off by default**: toggle `app_settings.login_funcionarios_enabled` (Configuración → Accesos públicos). Off, `LoginView` hides the Administrador/Funcionario selector (it asks `database.getPublicFeature()` on mount) and `validate-employee` rejects the call.
1. Calls Supabase Edge Function `validate-employee` (source in `supabase/functions/validate-employee/`)
2. The function returns `{ employee, distributions, inventory }`: only the employee's fields that `EmployeeView` uses, their distributions and the inventory items in them, read with the service role. The browser never reads `employees`, `distributions` or `inventory` as `anon`
3. Routes to `EmployeeView`

**Player login** (gov ID as credential) — route `/jugador`. **Off by default**: toggle `app_settings.portal_jugador_enabled` (Configuración → Accesos públicos). Off, `PublicFeatureGate` shows "Formulario no disponible", `validate-player` rejects the call and the `player_questionnaire` insert policy rejects the row.
1. Calls Supabase Edge Function `validate-player` with `gov_id`; it returns only the player's `id` and `name`
2. If player not found → error message
3. If found and questionnaire already submitted → shows confirmation screen
4. If found and not yet submitted → routes to `PlayerQuestionnaire`
5. This is a standalone `PlayerPortal` component at the `/jugador` public route — entirely separate from the admin login UI

### Admin User Invite Flow

Admins can invite new users directly from `ConfiguracionTab` → `UserManagementSection`. No email is sent, bypassing the Supabase free-tier 2 emails/hour limit.

1. Admin fills `UserInviteForm`: email, role, permission flags, and optional category restrictions.
2. Frontend calls `database.inviteUser()`, which invokes the `invite-user` Edge Function with the caller's JWT.
3. The Edge Function:
   - Validates the caller is an `admin` via `user_permissions`.
   - Calls `auth.admin.generateLink({ type: 'invite', email })` — returns the invite URL **without sending an email**.
   - Extracts `hashed_token` from the response and builds a custom link: `<app-origin>/#type=invite&token_hash=<hashed_token>`. Using the URL hash fragment prevents WhatsApp's link-preview crawler from consuming the one-time token (hash is never sent in HTTP requests).
   - Inserts/upserts the `user_permissions` row with the chosen role and flags.
   - Returns `invite_link` in the JSON response.
4. The UI shows a modal with the invite link and a "Copiar Enlace" button so the admin can share it via WhatsApp or any other channel.
5. When the invitee opens the link, `App.jsx` detects `type=invite` and `token_hash` in the URL hash. It calls `supabase.auth.verifyOtp({ token_hash, type: 'invite' })` client-side to exchange the token for a session, then the `onAuthStateChange` listener routes the user to `SetPassword`. Legacy direct `action_link` behaviour (without `token_hash`) is kept as a fallback via `getSession()`.
6. After the user sets their password the hash is cleared and `checkSession()` refreshes the view.

**Edge Function:** `supabase/functions/invite-user/index.ts`  
**Deployed with:** `--no-verify-jwt` (the function performs its own caller-identity check internally using the `Authorization` header)

### Password Recovery Flow

`App.jsx` handles standard password recovery links via the same `onAuthStateChange` listener: the `PASSWORD_RECOVERY` event routes the user to `SetPassword`.

**Self-service reset:** Clicking "Olvidó contraseña?" on the admin login (`LoginView`) routes to `PasswordReset` (`src/PasswordReset.jsx`), which calls `supabase.auth.resetPasswordForEmail(email, { redirectTo })` directly — the standard Supabase email-based recovery link, subject to Supabase's free-tier email rate limit.

**Admin-generated reset link:** To avoid the email rate limit, admins can generate a one-time reset link for any user directly from `UserManagementSection` (KeyRound button per row), without sending an email — mirroring the invite-link pattern:
1. Frontend calls `database.generatePasswordResetLink(email)`, which invokes the `reset-password-link` Edge Function with the caller's JWT.
2. The Edge Function verifies the caller is an `admin` via `user_permissions`, then calls `auth.admin.generateLink({ type: 'recovery', email })` and builds a hash-fragment link `<app-origin>/#type=recovery&token_hash=<hashed_token>` (same WhatsApp-crawler-safe technique as the invite flow). The link expires in 24 hours.
3. The admin sees a modal with the link and a "Copiar Enlace" button.
4. When opened, `App.jsx` detects `type=recovery` + `token_hash` in the URL hash and calls `supabase.auth.verifyOtp({ token_hash, type: 'recovery' })`; the resulting `PASSWORD_RECOVERY` event (via the same `onAuthStateChange` listener) routes to `SetPassword`.

**Edge Function:** `supabase/functions/reset-password-link/index.ts` — deployed with caller-identity verification performed internally (same pattern as `invite-user`).

### Change Password (logged-in user)

Any admin-dashboard user (every Supabase Auth role, `finanzas` included) can change their own password from the KeyRound button in the `AdminDashboard` header. It opens `ChangePasswordForm` (`src/forms/ChangePasswordForm.jsx`) in the shared modal, with current password, new password and confirmation fields (minimum 6 characters, must match, must differ from the current one). `database.changePassword(email, currentPassword, newPassword)` re-verifies the current password with `signInWithPassword` and then calls `supabase.auth.updateUser({ password })`. On success it logs a `password_changed` activity and shows a toast. Funcionarios and players have no password, so this does not apply to them.

### Roles

Stored as `user_permissions.role`:

| Role | Description |
|------|-------------|
| `admin` | Full system access |
| `ejecutivo` | Management-level access |
| `presidente` | Presidential access |
| `presidente_categoria` | Category manager — must submit change requests for financial edits |
| `delegado` | Limited role — can view Solicitudes tab (read-only); no approve/reject/create; access to other tabs controlled by permission flags |
| `comision` | Limited role — same access model as `delegado` |
| `coordinador` | Limited role — same access model as `delegado` |
| `finanzas` | Read-only finance staff. Fixed access (permission flags and `categoria` are ignored and saved as false/null): only the **Finanzas** tab, no Resumen or NotificationCenter. Enforced in the DB — see [Rol finanzas](#rol-finanzas) |
| (default) | Limited view-only, controlled by permission flags |

### Permission Flags (`user_permissions` table)

| Flag | Controls access to |
|------|--------------------|
| `can_access_players` | Jugadores tab |
| `can_edit_players` | Edit player records |
| `can_access_viatico` | Viáticos tab |
| `can_access_widgets` | Analytics widgets on Overview |
| `can_access_dirigentes` | Dirigentes tab (view) |
| `can_edit_dirigentes` | Add/edit/delete in DirigentesTab |
| `can_access_ropa` | Inventory, Funcionarios, Distribuciones, Reportes tabs |
| `editar_nombre_especial` | Edit visual name (`name_visual`) |
| `view_torneo` | Torneos tab |
| `edit_torneo` | Edit tournament records |
| `can_view_comisiones` | Comisiones tab |
| `can_edit_comisiones` | Edit committee records |
| `can_view_partidos` | Rivales + Partidos tabs |
| `can_edit_partidos` | Create/edit jornadas, partidos, rivales |
| `can_see_ropa_widgets` | Inventory/distribution widgets on OverviewTab |
| `can_view_tarjetas` | Tarjetas tab + Suspensiones widget on OverviewTab |
| `can_access_tesorero` | Tesorero tab (Congelar Viáticos toggle + viático Excel export) |
| `can_access_tareas` | Tareas tab (full read + write access) |
| `can_delete_tareas` | Show delete button on Tareas cards and list view (default: false) |
| `categoria[]` | Array — restricts access to specific player categories |

The "Solicitudes" tab is visible to roles: `admin`, `ejecutivo`, `presidente`, `presidente_categoria`, `delegado`, `comision`, `coordinador` (read-only for the last three — approve/reject/create buttons hidden). The `user_permissions_role_check` DB constraint enumerates all valid roles including `coordinador` and `finanzas`.

---

## 4. Database Schema

### Tables

| Table | Purpose |
|-------|---------|
| `players` | Player records: personal info, financials, boarding, clothing sizes. Notable columns: `tipo_documento` (text, default `'Cédula de Identidad'`), `complemento_override` (integer, nullable), `complemento_override_expira` (date, nullable), `status` (text, default `'activo'`, CHECK in `activo`/`cedido`/`transferido`/`egresado`/`dado de baja`), `status_comment` (text, nullable — free-text reason for a non-active status), `incluir_viatico_export` (boolean, default `false` — marks a contracted player as a "caso especial" to include in the Tesorero viático export with their complemento). **Cuenta de cobro de viáticos**: `cuenta_titular_tipo` (CHECK `jugador`/`familiar`), `cuenta_banco` (CHECK `Prex`/`Mi Dinero`), `cuenta_numero`, `cuenta_titular_nombre`, `cuenta_titular_documento` (the last two only for `familiar`, i.e. a padre/madre/tutor account). `bank` / `bank_account` are **legacy**: kept in the DB but no longer shown in the UI. `comet_id` (text, nullable, unique when set): the player's ID in COMET (AUF), learned when a COMET match report is imported or typed in PlayerForm. `ficha_medica_chequeada_at` (timestamptz, nullable): last automatic SND check (written only by `refresh-fichas-medicas`). `foto_path` (text, nullable): path of the player photo in the `player-photos` bucket; written only by `database.uploadPlayerPhoto` / `removePlayerPhoto` (`updatePlayer` strips it from the payload) |
| `player_history` | Audit log of changes to `contrato`, `viatico`, `complemento`, `vianda`, `casita`, `ficha_medica_hasta` and the viático account fields (`cuenta_*`) |
| `player_change_requests` | Approval workflow for financial field modifications |
| `player_documents` | Document metadata — file paths in `player-documents` storage bucket |
| `player_responses` | Public form submissions from `/formulario` |
| `player_questionnaire` | One-time player self-service questionnaire answers (family, housing, education, health, transport, documents). `unique(player_id)` enforces one submission per player. |
| `employees` | Staff members (funcionarios) |
| `inventory` | Clothing items: name, category, size, quantity, min_stock |
| `distributions` | Clothing distribution records per employee |
| `dirigentes` | Club board members / officials |
| `torneos` | Tournaments. Notable columns: `posicion_resultado` (integer 1–16, nullable), `resultado_playoff` (text `'campeon'`/`'subcampeon'`, nullable), `comentario_resultado` (text, nullable) |
| `torneo_players` | M2M: torneos ↔ players |
| `torneo_dirigentes` | M2M: torneos ↔ dirigentes |
| `torneo_funcionarios` | M2M: torneos ↔ employees |
| `comisiones` | Committees |
| `comision_dirigentes` | M2M: comisiones ↔ dirigentes |
| `rivales` | Rival teams catalog for the campeonato juvenil |
| `jornadas` | A matchday grouping 5 category matches vs. the same rival |
| `partidos` | Individual match per category (child of jornada) |
| `partido_players` | Players convoked per partido (titulares + suplentes) |
| `partido_eventos` | Match events (goals, yellow/red cards) per partido |
| `partido_suspension_ajustes` | Manual admin overrides of the automatic suspension for one player in one partido |
| `app_settings` | Global key-value feature flags toggled via ConfiguracionTab. `portal_jugador_enabled`, `formulario_publico_enabled` and `login_funcionarios_enabled` (all off by default) can be read without login only through the `public_feature_enabled(p_key)` SECURITY DEFINER RPC, which answers only for those three keys |
| `player_injuries` | Injury log per player: tipo, severidad, dates (inicio, retorno estimado, alta) |
| `sprints` | Weekly time-boxes for task management. `fecha_inicio` has a UNIQUE constraint — upsert-safe. |
| `tareas` | Tasks for the Tareas module (see §6 Tareas). FK `sprint_id → sprints.id ON DELETE SET NULL`. |
| `activity_log` | App-wide audit trail written by `database.logActivity()`: `action_type`, `performed_by` (email), `target_type`, `target_id`, `details` (jsonb), `created_at`. Shown in the Actividad tab |
| `user_permissions` | Role and permission flags per user email. RLS enabled: `users_select_own` (a user can read their own row), `admins_select_all`/`admins_update`/`admins_delete` (admins can read/update/delete any row, gated by the `current_user_is_admin()` SECURITY DEFINER helper to avoid RLS recursion). No INSERT policy — row creation goes through the `invite-user` Edge Function's service-role client, which bypasses RLS. `telegram_user_id` / `telegram_link_code` / `telegram_link_expira` link the user to the Telegram query bot (written only by the `generar_codigo_telegram()` / `desvincular_telegram()` RPCs and the `telegram-bot` function). |

### Campeonato Juvenil Tables Detail

#### `rivales`
| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `name` | text | Rival team name |
| `badge_path` | text | Path of the team badge inside the `rival-badges` bucket (nullable) |
| `created_at` | timestamptz | |

#### `jornadas`
| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `rival_id` | uuid FK → rivales | ON DELETE RESTRICT |
| `torneo_id` | uuid FK → torneos | nullable — ON DELETE SET NULL |
| `fecha` | date | Match date |
| `fase` | text | `'Apertura'` \| `'Clausura'`; null for Semifinal / Final (the championship decider between the Apertura and Clausura winners and the annual table), shown as "Definición" (`faseLabel`) and sorted after Clausura (`ordenFase`). Nullable since migration `20261126_jornadas_fase_definicion.sql` |
| `numero_jornada` | text | nullable — `'1'`–`'15'`, `'Semifinal'`, `'Final'` |
| `created_at` | timestamptz | |

#### `partidos`
| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `jornada_id` | uuid FK → jornadas | ON DELETE CASCADE |
| `categoria` | text | One of `CATEGORIAS_PARTIDO` |
| `fecha` | date | nullable — day the partido was (or will be) played. Defaults from the jornada: `fechaPartidoDefault()` = jornada date minus `DIAS_ANTES_JORNADA[categoria]` (4ta one day before, the rest the same day). In a single-category jornada (one partido, see Semifinal / Final) the default is the jornada date itself (`fechaPartidoDefaultEnJornada`). Set on create, moved with the jornada when its date changes (unless it was edited by hand), editable in PartidoForm for postponed/rescheduled partidos. Backfilled for all existing partidos. Null falls back to the default. Suspensions are ordered by this date |
| `escenario` | text | `'Local'` \| `'Visitante'` \| `'Neutral'` (cancha neutral, usual in semifinals and finals). Neutral stores the score like Local: CAP's goals go in `goles_local` (`capEsLocal` in `playerStats.js`). Enforced by `partidos_escenario_check` (migration `20261126_escenario_neutral.sql`) |
| `cesped` | text | `'Natural'` \| `'Sintético'` (default: Local→Sintético, Visitante and Neutral→Natural) |
| `cancha` | text | nullable — one of `CANCHAS_LOCAL`; only set when `escenario = 'Local'`, otherwise null |
| `goles_local` | integer | nullable — filled after the match |
| `goles_visitante` | integer | nullable — filled after the match |
| `comentario` | text | nullable — freetext match notes |
| `arbitro` | text | nullable — referee name |
| `primer_linea` | text | nullable — first linesman name |
| `segundo_linea` | text | nullable — second linesman name |
| `duracion` | smallint | nullable — match length in minutes. Null = minutes in/out not tracked for this partido (it doesn't count toward minutes played) |
| `created_at` | timestamptz | |

#### `partido_players`
| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `partido_id` | uuid FK → partidos | ON DELETE CASCADE |
| `player_id` | uuid FK → players | ON DELETE CASCADE |
| `tipo` | text | `'titular'` \| `'suplente'` |
| `posicion` | text | nullable — only for titulares |
| `orden` | integer | 1–11 for titulares, 1–10 for suplentes |
| `minuto_entrada` | smallint | nullable — suplentes only: minute they came on (null = didn't play) |
| `minuto_salida` | smallint | nullable — minute they were substituted off (null = played until the end) |

#### `partido_eventos`
| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `partido_id` | uuid FK → partidos | ON DELETE CASCADE |
| `player_id` | uuid FK → players | ON DELETE CASCADE |
| `tipo` | text | `'gol'` \| `'amarilla'` \| `'roja'` |
| `minuto` | integer | nullable — minute the event occurred |
| `fechas_suspension` | integer | default 1 — number of games suspended (only for `'roja'`) |

Used by `EstadisticasTab` to compute per-player totals (goals, cards) and standings.

#### `partido_suspension_ajustes`
| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `partido_id` | uuid FK → partidos | ON DELETE CASCADE |
| `player_id` | uuid FK → players | ON DELETE CASCADE |
| `accion` | text | `'quitar'` (player is NOT suspended for this partido) \| `'agregar'` (player IS suspended for it) |
| `motivo` | text | nullable — free text (tribunal, partido perdido por puntos…) |
| `created_at` | timestamptz | |

UNIQUE (`partido_id`, `player_id`). RLS: read for every authenticated user, write for admins only (`current_user_is_admin()`), plus `deny_finanzas`. Loaded nested under `partidos` in `getJornadas`.

### Audit-Tracked Player Fields

Changes to `contrato`, `viatico`, `complemento`, `vianda`, `casita` and the viático account fields (`cuenta_titular_tipo`, `cuenta_titular_nombre`, `cuenta_titular_documento`, `cuenta_banco`, `cuenta_numero`) are automatically written to `player_history` (old value, new value, changed_by email, timestamp) on every `database.updatePlayer()` call. The account fields are also tracked by the Google Form import (`database.bulkUpdateCuentaViatico()`), attributed to the user who ran it. `complemento_override` and `complemento_override_expira` are **not** audit-tracked — they are transient by design. Fields absent from a partial-update payload (e.g. inline single-field edits) are skipped entirely rather than compared, preventing false history entries from partial saves.

### Row-Level Security (RLS) — `players` table

Three policies work together on the `players` table:

| Policy | Applies to | Effect |
|--------|-----------|--------|
| `admin_all` | Users with `role = 'admin'` | Full read/write access to all players |
| `Allow players access based on categoria` | All other authenticated users | Access restricted to players whose `categoria` matches the user's `user_permissions.categoria` array (NULL / `{}` = all categories) |
| `Allow players via partido access` | All authenticated users | Any player who appears in `partido_players` is visible regardless of their own category — allows all users to see full match lineups and scorers |

> **Important:** Supabase evaluates RLS policies with OR logic — a row is returned if *any* policy allows it. The `admin_all` policy is intentionally scoped to `role = 'admin'` so it does not bypass the categoria restriction for other roles.

### Rol finanzas

Migration `20261006_add_finanzas_role.sql`. The `finanzas` role never reads tables directly:

- `current_user_is_finanzas()`: SECURITY DEFINER helper, same shape as `current_user_is_admin()`.
- **`deny_finanzas`**: a RESTRICTIVE policy (`FOR ALL TO authenticated`, `NOT current_user_is_finanzas()`) on every `public` table except `user_permissions` (a user must read their own row at login) and `activity_log` (restrictive on SELECT/UPDATE/DELETE only, so login and export events can still be inserted). Restrictive policies are ANDed with the permissive ones, so existing policies are untouched. The same applies to `storage.objects` for the `player-documents` bucket. **Every new table must add its own `deny_finanzas` policy** (see CLAUDE.md).
- `get_players_finanzas()`: SECURITY DEFINER RPC, only for `finanzas` or `admin`. Returns JSON with active (`status` null/`activo`), non-hidden players and only these columns: `id, name, name_visual, date_of_birth, tipo_documento, gov_id, categoria, viatico, complemento, contrato, complemento_override, complemento_override_expira, incluir_viatico_export, cuenta_titular_tipo, cuenta_titular_nombre, cuenta_titular_documento, cuenta_banco, cuenta_numero, comentario_viatico`.
- `get_player_history_finanzas(p_player_id)`: same guard. Returns the `viatico`/`complemento`/`contrato` and `cuenta_*` entries of `player_history` without `changed_by`.
- `database.getPlayersFinanzas()` / `database.getPlayerHistoryFinanzas(id)` wrap the RPCs.

### Anonymous access (`anon` role)

Migration `20261202_seguridad_accesos_publicos.sql`. The anon key ships in the bundle, so anything `anon` can read is public:

- `anon` cannot read any row. `employees`, `distributions`, `inventory` and `activity_log` used to be readable (the funcionario credentials, cédula + id, were in `employees`); the migration revokes every privilege of `anon` on them, and the funcionario login now gets its data from `validate-employee`. Checked on 2026-12-02 by querying every table the app uses with the anon key: no rows.
- The only `anon` writes are the inserts of `/jugador` (`player_questionnaire`, policy `portal_jugador_insert`) and `/formulario` (`player_responses`, policy `formulario_publico_insert`), and both require their toggle through `public_feature_enabled()`. `anon` has no SELECT/UPDATE/DELETE on those two tables.
- The `player-documents` bucket and the `player_documents` table only accept `authenticated` writes, so the document uploads of the `/jugador` questionnaire (`database.uploadDocument` as `anon`) fail. Known and accepted while the portal is off; if it is used again, the submission should go through an Edge Function.
- Turning any of the three public toggles on or off is logged in Actividad as `acceso_publico` (`{ clave, habilitado }`).
- `anon` can call `public_feature_enabled(p_key)` and the Edge Functions that validate their own access.
- **No new table may grant anything to `anon`** (see CLAUDE.md).

### Storage

Bucket: `player-documents` (private)
- Files stored at path: `{player_id}/{document_type}_{timestamp}.{ext}`
- Access via signed URLs (1-hour expiry via `createSignedUrl`)

Bucket: `rival-badges` (public)
- Rival team badges, stored at path `{rival_id}/{timestamp}.{ext}`; the path is saved in `rivales.badge_path`
- Served through the public URL (`database.getRivalBadgeUrl(path)`, no signing). Limits enforced by the bucket: 512 KB, PNG / JPG / WEBP / SVG
- Write policies on `storage.objects`: insert/update/delete only for users with `can_edit_partidos` (never `finanzas`)

Bucket: `player-photos` (private, migration `20261126_player_photos.sql`)
- Player photos (minors), stored at path `{player_id}/{timestamp}.webp`; the path is saved in `players.foto_path`. Each upload gets a new path and the previous file is deleted.
- The browser crops the image to a centered square and shrinks it to 400×400 WebP (JPEG if the browser can't encode WebP) before uploading (`comprimirFoto` in `src/utils/playerPhotos.js`), so each photo weighs ~30–50 KB. Bucket limits: 1 MB, WebP / JPEG / PNG.
- Read through signed URLs valid for 12 hours. `crearResolvedorFotos` batches the requests of the same tick into a single `createSignedUrls` call (`database.getPlayerPhotoUrls`) and caches the links in memory and `sessionStorage` until one hour before they expire, so the browser cache can reuse the image. A signed URL works without a session, so the links never go to `localStorage` and `olvidarFotosGuardadas()` clears them on logout.
- Policies on `storage.objects`: SELECT when the player of the folder is visible to the user (the subquery goes through the `players` RLS; it uses `objects.name`, because a bare `name` would resolve to `players.name`). Insert/update/delete go through the `SECURITY DEFINER` function `puede_editar_foto_jugador(player_id)`: `role = 'admin'`, or `can_edit_players` with the player's `categoria` in the user's categories (seeing the player in a lineup is not enough). Never `finanzas`.
- `uploadPlayerPhoto` / `removePlayerPhoto` check that the `players` update actually changed a row (`.select('id')`) before deleting the previous file, and log `player_photo_uploaded` / `player_photo_removed` in `activity_log`.
- **Toggle**: `app_settings.jugadores_fotos_enabled` (Configuración → "Fotos de jugadores", starts off). Off, nothing is rendered and every view keeps its previous layout. On, `PlayerAvatar` (`src/components/ui/PlayerAvatar.jsx`) shows the photo or a silhouette in: Jugadores (desktop table and mobile card), Viático, the player and viático modals (`PlayerPhotoHeader`, with "Quitar foto"), Estadísticas Jugador (search, chips, ficha, comparison), the comparison modal from Jugadores, the partido lineup, and the injured / birthday widgets. Users with `can_edit_players` upload or replace the photo by tapping it in Jugadores, Viático and the modals.

---

## 5. Navigation & Modules

### Admin Dashboard Tabs

| Tab ID | Label | Visible When |
|--------|-------|--------------|
| `overview` | Resumen | Always, except `role = 'finanzas'` |
| `inventory` | Inventario | `can_access_ropa` **and** `inventario_tab_enabled` app setting |
| `employees` | Funcionarios | `can_access_ropa` |
| `players` | Jugadores | `can_access_players` |
| `players_viatico` | Viáticos | `can_access_viatico` |
| `tesorero` | Tesorero | `can_access_tesorero` |
| `change_requests` | Solicitudes | role in `[admin, ejecutivo, presidente, presidente_categoria, delegado, comision, coordinador]` |
| `tareas` | Tareas | `can_access_tareas` |
| `dirigentes` | Dirigentes | `can_access_dirigentes` |
| `distributions` | Distribuciones | `can_access_ropa` **and** `distribuciones_tab_enabled` app setting |
| `torneos` | Torneos | `view_torneo` |
| `comisiones` | Comisiones | `can_view_comisiones` |
| `rivales` | Rivales | `can_view_partidos` **and** `rivales_tab_enabled` app setting |
| `partidos` | Partidos | `can_view_partidos` |
| `reports` | Reportes | `can_access_ropa` **and** `reportes_tab_enabled` app setting |
| `estadisticas` | Estadísticas | `can_view_partidos` **and** `estadisticas_tab_enabled` app setting |
| `estadisticas_jugadores` | Estadísticas Jugadores | `can_view_partidos` **and** `estadisticas_jugadores_tab_enabled` app setting |
| `tarjetas` | Tarjetas | `can_view_tarjetas` |
| `configuracion` | Configuración (includes User Management) | `role = 'admin'` only |
| `activity_log` | Actividad | `role = 'admin'` only |
| `finanzas` | Finanzas | `role` in `[finanzas, admin]`. It is the home tab for `finanzas` |

App settings (`app_settings` table) are loaded at login into `appSettings` global state in `App.jsx`. Admins toggle them via `ConfiguracionTab`. The `tabEnabled(key)` helper in `AdminDashboard` checks `appSettings[key] === 'true'`.

### Components

#### Tab Components
| Component | Description |
|-----------|-------------|
| [AdminDashboard.jsx](src/components/AdminDashboard.jsx) | Tab shell + permission gating. On desktop (`sm+`) renders a horizontal scrollable tab bar; on mobile, the tab bar is hidden and replaced by a hamburger icon + active tab label in the nav bar that opens a slide-in drawer. Clicking the logo/title navigates to the Resumen tab. On mobile, users with `canAccessPlayers` also get a magnifier (Search) button in the nav bar that opens Jugadores with the search box cleared and focused (`PlayersTab` is remounted via `key` and receives `autoFocusSearch`). The mobile nav bar keeps only the hamburger, the logo, the active tab label (it uses the free width, truncated with "…"), search and notifications. The account actions move to a **Cuenta** section at the bottom of the drawer: the user's email, Modo oscuro/claro, Cambiar contraseña, Bot de Telegram (not for `finanzas`) and Cerrar sesión. |
| [OverviewTab.jsx](src/components/OverviewTab.jsx) | Dashboard with stat cards, optional widgets, and CalendarioView for `can_view_partidos` users |
| [PlayersTab.jsx](src/components/PlayersTab.jsx) | Player CRUD, document upload, history modal. Ficha Médica check (individual and bulk) maps `tipo_documento` → `idtipodocumento` (Cédula de Identidad=1, Pasaporte=2, Otro=3); only strips non-digits for Cédulas. Sticky Nombre column on horizontal scroll. Clicking a player name opens a read-only `PlayerForm` modal. Search by name ignores accents (`normalizeSearchText`, `utils/textUtils.js`). Below `sm` the table is replaced by a list of `PlayerMobileCard` cards (`name_visual || name` plus the legal name in parentheses when they differ, status/injury icons, categoría badge, posición, total, celular as a `tel:` link, row actions) with an "Ordenar…" selector and a "Todos (N)" select-all checkbox; modals, icons, the categoría badge, total and actions are shared helpers used by both the table and the cards. Bulk actions (change category, toggle casita, hide, import from XLSX). Injury icon (Swiss cross) shown next to player name when injured. Injury CRUD button (admin only). "Comparar" button (indigo, Users icon) appears when 2-3 players are selected, opens `PlayerComparisonModal`. Admin-only status filter dropdown (defaults to "Solo activos"): filters by `status` field — `activo` (default), `cedido`, `transferido`, `egresado`, `dado de baja`. Color-coded `StatusBadge` shown next to player name for non-active statuses; its tooltip includes the `status_comment` when set. Admin-only "Edición inline" toggle (persisted to `localStorage['cap_inline_edit']`) enables click-to-edit cells (via `InlineEditCell`) for celular, posición, categoría, departamento, casita, and representante directly in the table, saving through `database.updatePlayer()` on blur/select/Enter. |
| [PlayersTabViatico.jsx](src/components/PlayersTabViatico.jsx) | Financial fields view with change-request flow. Complemento column shows the effective value (override if active) with a yellow "temp" badge and tooltip showing the expiry date. Sticky Nombre column on horizontal scroll. Clicking a player name opens a read-only `PlayerFormViatico` modal. Search ignores accents (`normalizeSearchText`). Only shows players with `status = 'activo'` (hides cedidos, transferidos, egresados, dados de baja). Cuenta column shows banco · número, plus the titular when it's a padre/madre/tutor account. "Importar cuentas (Google Form)" button (admin/ejecutivo/presidente) opens `CuentaViaticoImportModal`. |
| [ChangeRequestsTab.jsx](src/components/ChangeRequestsTab.jsx) | Approval/rejection UI for financial change requests. When viáticos are frozen, approve/reject buttons are hidden and a `ViaticosCongeladosBanner` is shown. |
| [InventoryTab.jsx](src/components/InventoryTab.jsx) | Inventory CRUD, low-stock alerts, bulk stock adjustment via multi-select |
| [DistributionsTab.jsx](src/components/DistributionsTab.jsx) | Distribution CRUD with return tracking |
| [EmployeesTab.jsx](src/components/EmployeesTab.jsx) | Staff CRUD with photo and clothing size tracking |
| [DirigentesTab.jsx](src/components/DirigentesTab.jsx) | Board member CRUD. Add/edit/delete buttons gated behind `can_edit_dirigentes` permission flag. Sticky Nombre column on horizontal scroll; name truncates on mobile. |
| [TorneosTab.jsx](src/components/TorneosTab.jsx) | Tournament list and management. Result badge column: gold **Campeón**, gray **Subcampeón**, or ordinal position (1er, 2do, etc.) |
| [TorneoDetailView.jsx](src/components/TorneoDetailView.jsx) | Detailed tournament view with participants |
| [ComisionesTab.jsx](src/components/ComisionesTab.jsx) | Committee list and management. Sticky Nombre column on horizontal scroll; tap name on mobile to expand truncated text. |
| [ComisionDetailView.jsx](src/components/ComisionDetailView.jsx) | Committee detail with member list |
| [RivalesTab.jsx](src/components/RivalesTab.jsx) | Rival team CRUD + Excel bulk import. Shows each rival's badge. "Subir escudos" uploads many badge images at once, matching each file name to a rival name (ignoring case, accents and spaces) with a preview of matched, unmatched and invalid files before confirming. |
| [PartidosTab.jsx](src/components/PartidosTab.jsx) | Jornadas list (Lista / Calendario toggle) with Nueva Jornada + edit/delete actions and **Cargar COMETs** (automatic COMET load for the last jornada, see *COMET Match Report Import*); list view shows escenario + result badge per category. Mobile-friendly header: button label collapses to "Nueva" on small screens. Year filter dropdown (defaults to current year) filters jornadas in both list and calendar views. Default order (`compararJornadas` in `src/utils/jornadas.js`) is fase (Apertura → Clausura → definición), N° de jornada (Semifinal and Final after 15), fecha ascending and, on the same date, categoría (4ta, 5ta, S16, 6ta, 7ma) for single-category jornadas; Fecha, Rival and Pts are sortable (desktop headers, "Ordenar por" selector on mobile): first click sorts, second reverses, third returns to the default order. Ties always fall back to the default order, and jornadas with no score go last when sorting by Pts. |
| [PartidoDetailView.jsx](src/components/PartidoDetailView.jsx) | Jornada detail: 5 category cards with lineup, color-coded result badge, comment, and event minutes (e.g. `⚽45'`, `🟨72'`). **Importar COMETs** button for bulk-importing the jornada's COMET reports (see *COMET Match Report Import*) |
| [CalendarioView.jsx](src/components/CalendarioView.jsx) | Month/week calendar showing jornadas with color-coded category dots; used in PartidosTab and OverviewTab |
| [FinanzasTab.jsx](src/components/FinanzasTab.jsx) | Read-only table for the `finanzas` role (also visible to admins) built from `finanzasPlayers` (RPC, active players of every category). Names show `name_visual` (falling back to `name`); search matches both names, and the Excel exports keep the legal `name`. On mobile the 13-column table becomes expandable cards (nombre, categoría, total; tapping shows the detail and "Ver historial"), the stats sit in one row, filters/sort are collapsible and export buttons use short labels. Columns: Nombre (sticky; click opens `PlayerHistoryModal` with `getPlayerHistoryFinanzas`), Fecha nac., Documento (+ tipo when not cédula), Categoría, Viático, Complemento (yellow "temp" badge when an override is active), Contrato (amber "Caso especial" badge when `incluir_viatico_export`), Override (amount + válido hasta), Total (same amount as the Tesorero export: `calculateTotal`, or the complemento for a caso especial), Titular (Jugador, or padre/madre/tutor name · documento), Banco, Cuenta, Comentario. Search by nombre/documento, **multi-select category chips** (all selected by default; "Todas" selects every category, or clears them all when they're already selected; clicking a chip toggles just that category), a **"Mostrar jugadores con contrato"** checkbox (off by default; casos especiales are always shown), sortable columns, summary cards (jugadores, con contrato, total). **Exportar Viáticos**: the same workbook as Tesorero's Exportar Viáticos (shared `exportViaticosFormativas` in `src/utils/viaticoExport.js`, ignores the table filters), named `Viaticos_Formativas_<Mes>_<Año>.xlsx` (e.g. `Viaticos_Formativas_Octubre_2026.xlsx`); logs `export_viaticos_finanzas`. **Exportar a Excel** (`Finanzas-Jugadores-DD-MM-YYYY.xlsx`) with the visible rows; logs `export_finanzas` |
| [TesoreroTab.jsx](src/components/TesoreroTab.jsx) | Tesorero view with four features: (1) **Congelar Viáticos** toggle (same `viaticos_congelados` app setting also shown in ConfiguracionTab) — when enabled the card turns amber and a configurable contact name input appears; (2) **Exportar Viáticos** — generates a multi-sheet Excel workbook (`Viaticos-Formativas-DD-MM-YYYY.xlsx`) with one sheet per formative category (Sub 19/17/16/15/14/13), sorted by name, excluding 3era and (by default) contracted players; only active players (`status = 'activo'` or null) are included. The workbook opens with a **Resumen** sheet (amount per category and medio de pago, a TOTAL row, and player counts per medio). Category sheet columns: Nombre, Cédula, Total Viático, Categoría, Banco, Número de cuenta, Nombre del titular, Documento del titular (the titular columns are only filled for padre/madre/tutor accounts; players with no account show `SIN CUENTA` in Banco). Each sheet includes a `TOTAL` / SUM formula row 3 rows below the last data row. An amber warning above the button lists the exportable players without an account. (3) **Casos especiales** — lists contracted (`contrato = true`) active players in formative categories with a toggle (`incluir_viatico_export` field) that, when enabled, includes that player in the export sheet with their complemento as "Total Viático". (4) **Resumen de pagos** — one card per medio de pago (**Prex**, **Mi Dinero**, **Efectivo**) with amount, player count and % of the total, the grand total, and a collapsible "Ver por categoría" table. **Efectivo** = the player has no `cuenta_banco` or `cuenta_numero` (same rule as `SIN CUENTA`). It uses the same population and amounts as the export, so the screen and the Excel always agree. |
| [ReportsTab.jsx](src/components/ReportsTab.jsx) | Excel export for distributions/inventory |
| [EstadisticasTab.jsx](src/components/EstadisticasTab.jsx) | Player/match statistics; sub-tabs: General, Goleadores, Tarjetas, Minutos, Por Rival, Por Cancha, Gráficos, Árbitros; top-scorer podium; filterable by category and phase. Player rows come from `getEstadisticasJugadores` (`playerStats.js`, see *Minutos* below): **PJ is matches actually played** (titular, or suplente who came in), with **Sin jugar** (convocado who didn't come in) apart; the Conv YY columns still count every convocatoria. General adds Sin jugar, Min and % Min; Goleadores adds Min, Min/Gol and G/90; Tarjetas adds Min. The **Minutos** sub-tab shows a rotation card per visible category (`getRotacion`: partidos with minutes, players used, how many played more than 50% of the minutes, substitutions per partido, average minute of the first substitution, and the player with most minutes) and a sortable table (PJ, Completos, Reemplazado with average exit minute, Ingresos with average entry minute, Sin jugar, Min, % Min). Below the player sub-tabs a note counts partidos with a lineup but no substitutions loaded (no `duracion`), which add no minutes. Sorting puts rows without a value (e.g. Min/Gol with no goals) last in either direction. **Por Rival** (`PorRivalView.jsx`) shows one collapsible row per rival, in fixture order (N° de jornada) by default and sortable by Rival, PJ, Apertura, Clausura or Total: escudo, PJ, G-E-P and CAP's points over the possible ones (3 per win, 1 per draw, every category added up) for Apertura, Clausura and the total, with a totals row at the end. Points are colored by the share of possible points, with the same thresholds as the Pts column in Partidos (green above 10/15, red below 7/15, so 10/15 is neutral-to-good while 10/30 is red). Expanding a rival shows a category × jornada grid (Apertura and Clausura side by side) with escenario, score, goal scorers and points per category; on mobile, rivals are cards and the detail stacks one block per jornada. Only partidos with a score count, `Semifinal` / `Final` jornadas appear in the detail but add no points, and the sub-tab has the category filter only (no phase filter). Gráficos sub-tab renders GoalTrendChart, CardDistributionChart, AgeCurveChart, and RivalPerformanceChart. Árbitros sub-tab shows ArbitroPerformanceChart and ArbitroStatsTable (PJ, G, E, P with rival names, cards, effectiveness %); clicking the PJ count for a referee opens a modal listing every match they officiated (rival, fecha, número de jornada, torneo, categoría, escenario, color-coded result badge, card counts), sorted newest first. |
| [TareasTab.jsx](src/components/TareasTab.jsx) | Task management (see §6 Tareas). Kanban and list views. Sprint management panel (create, rollover). Toolbar filters: sprint selector, assignee dropdown (shows only people with tasks in the selected sprint), and free-text search. Requires `can_access_tareas`. |
| [TarjetasTab.jsx](src/components/TarjetasTab.jsx) | Accumulated yellow and red cards per player for the current calendar year, grouped by match category. Category filter (URL param `t_cat`). SUSPENDIDO badge when a player has a red card in the last jornada or crosses a yellow card milestone (every 5th). Excel export with one sheet per category. Requires `can_view_tarjetas` permission. Rows sorted by priority: red card + suspended first, yellow card + suspended second, red card not suspended third, yellow card not suspended last; within each group sorted by card count descending. |
| [ConfiguracionTab.jsx](src/components/ConfiguracionTab.jsx) | Admin-only toggle switches to enable/disable feature tabs; writes to `app_settings` via `database.updateAppSetting()`. Includes a **Congelar Viáticos** toggle — when enabled, all viatico/complemento/contrato fields are disabled app-wide, solicitud creation is blocked, and approve/reject actions in ChangeRequestsTab are hidden. A configurable contact name (stored in `app_settings`) is shown in freeze banners. A **Accesos públicos** card toggles `/jugador`, `/formulario` and the funcionario login (all off by default; see §3). Also renders `UserManagementSection` for inviting and managing admin users. |
| [ActivityLogTab.jsx](src/components/ActivityLogTab.jsx) | Admin-only audit timeline (see §6 Activity Log). Merges `activity_log`, `player_history` and resolved change requests, with type/user/date filters and a "Cargar más" button. |
| [UserManagementSection.jsx](src/components/UserManagementSection.jsx) | Collapsible section inside ConfiguracionTab. Displays a table of all `user_permissions` rows (email, role badge, permission count, category restrictions). Provides invite, edit-permissions, and delete actions. After a successful invite the admin sees a modal with a copyable invite link. |
| [SetPassword.jsx](src/components/SetPassword.jsx) | Full-page password setup form shown after an invite or password-recovery link is opened. Validates minimum 6 characters and confirmation match; calls `supabase.auth.updateUser({ password })`. Styled with the black/yellow CAP theme. |
| [NotificationCenter.jsx](src/components/NotificationCenter.jsx) | Bell icon with unread-count badge in the nav bar. Opens a dropdown panel listing notifications by type: cumpleaños (players & dirigentes within 7 days), fichas médicas vencidas/por vencer, solicitudes de cambio pendientes, and lesiones activas. Unread state persisted to `localStorage`. Clicking a notification navigates to the relevant tab. Admins see all four types (filtered by `categoria`); Funcionarios only see cumpleaños. |
| [EmployeeView.jsx](src/components/EmployeeView.jsx) | Staff self-service: view own clothing distributions |
| [LoginView.jsx](src/components/LoginView.jsx) | Dual-mode login (admin / funcionario) |
| [PlayerLoginView.jsx](src/components/PlayerLoginView.jsx) | Player login screen at `/jugador` — single gov_id input, calls `validate-player` Edge Function. Black/yellow CAP theme. |

#### Dashboard Widgets (OverviewTab — requires `can_access_widgets`)
| Widget | Description |
|--------|-------------|
| [BirthdayWidget.jsx](src/components/BirthdayWidget.jsx) | Upcoming birthdays for players and dirigentes (7-day window); scoped to `currentUser.categoria` so `presidente_categoria` users only see their categories |
| [FichaMedicaWidget.jsx](src/components/FichaMedicaWidget.jsx) | Players with expired or expiring-soon (≤ 30 days) ficha médica, ordered by date; color-coded red (expired) / orange (soon). Visible to all named roles (`admin`, `ejecutivo`, `presidente`, `presidente_categoria`, `delegado`, `comision`) with `can_access_widgets`. Category filter pills. Clicking a row opens a detail modal. **SND refresh button (individual and bulk) is admin-only** — other roles see the widget read-only. |
| [SpendingTrendsWidget.jsx](src/components/SpendingTrendsWidget.jsx) | Viático + complemento of the last 6 months (players without contract). The current month uses the players' current values; each past month starts from those values and reverts, with `old_value`, the `viatico`/`complemento`/`contrato` changes in `player_history` made after that month ended (`calcularTendencia` in `src/utils/spendingTrends.js`, data from `database.getSpendingHistory`). Uses the base complemento (overrides are not tracked). Known limit: players who joined or left during the period count with their current status in every month, because `status` is not in `player_history` |
| [CategoryDistributionWidget.jsx](src/components/CategoryDistributionWidget.jsx) | Player count by category; rendered as a recharts donut chart (PieChart with innerRadius) |
| [AgeDistributionWidget.jsx](src/components/AgeDistributionWidget.jsx) | Player age breakdown |
| [DepartamentoWidget.jsx](src/components/DepartamentoWidget.jsx) | Geographic distribution of players |
| [MostDistributedWidget.jsx](src/components/MostDistributedWidget.jsx) | Top distributed clothing items |
| [PendingChangeRequestsWidget.jsx](src/components/PendingChangeRequestsWidget.jsx) | Count of pending financial change requests with SLA age badge (admin home) |
| [InjuredPlayersWidget.jsx](src/components/InjuredPlayersWidget.jsx) | Active (open) injuries summary. Admin-only. Category filter pills. Sorted by category order then injury start date ascending. |
| [SuspensionWidget.jsx](src/components/SuspensionWidget.jsx) | Players with 2+ accumulated yellow cards and currently suspended players. Category filter pills. Suspended players shown first with red styling; at-risk players with yellow styling. Clicking a player name opens `PlayerCardHistoryModal`. Requires `can_view_tarjetas` permission. |

> All player-based analytics widgets (`SpendingTrends`, `CategoryDistribution`, `AgeDistribution`, `Departamento`) receive a `visiblePlayers` array derived in `OverviewTab` — first filtered to active players only (`status` null or `'activo'`), then further filtered by `currentUser.categoria` when the user has category restrictions. This prevents cross-category players (visible via the partido RLS policy) and non-active players from leaking into home page statistics.

#### Forms
| Form | Description |
|------|-------------|
| [PlayerForm.jsx](src/forms/PlayerForm.jsx) | Full player add/edit (admin). Layout: row 1 = Nombre \| Categoría; row 2 = Tipo Documento dropdown (Cédula de Identidad / Pasaporte / Otro, stored as `tipo_documento`) \| Número de Documento. Status dropdown (activo/cedido/transferido/egresado/dado de baja) in Información Básica section. Shows "Override Temporal de Complemento" section in read-only mode (edit from Viático tab). Includes a "Lesiones" related list at the bottom showing all injuries for the player (oldest first) with tipo, severidad badge, dates, and description. Includes a "Historial de Partidos" related list (current year) showing all matches the player participated in: fecha, jornada (`Apertura · J5`, `Clausura · Final`), rival, resultado, titular/suplente, minutes played in that partido (`0'` if he didn't come in, `-` without substitutions loaded; ⏱ on mobile), goles and tarjetas. Jornadas the player is suspended for (upcoming ones included) appear as their own red row with a "Suspendido" badge, the reason and the team's result; the title shows the partidos count plus the suspensions. On mobile each row is a card. The stats summary (current year: PJ = partidos jugados, as in Estadísticas / Minutos / Goles / Amarillas / Rojas; Minutos shows "—" without partidos with substitutions loaded) and "Convocatorias por año" (per category: total, titular/suplente and the minutes played, e.g. `4ta: 12 (8T / 4S) · 870'`) appear **before** the Historial de Partidos. |
| [PlayerFormViatico.jsx](src/forms/PlayerFormViatico.jsx) | Financial fields form for viatico tab. Includes "Override Temporal de Complemento" section: editable only by `admin`, `ejecutivo`, `presidente`; other roles see it read-only. Override auto-clears when `contrato` is activated. |
| [PlayerFormPublic.jsx](src/forms/PlayerFormPublic.jsx) | Public-facing player registration at `/formulario` |
| [PlayerQuestionnaire.jsx](src/forms/PlayerQuestionnaire.jsx) | One-time self-service questionnaire at `/jugador`. ~40 questions across 9 sections: Contacto, Documentos, Salud, Llegada al club, Transporte al entrenamiento, Centro educativo, Entorno familiar y social, Padre/Madre, Vivienda. Includes file uploads for cedula, pasaportes, and foto carnet (reuses `database.uploadDocument()`). Multiselect chips for `comparte_tiempo_con` and `acceso_hogar`. Submission blocked after first save via `unique(player_id)` DB constraint. |
| [EmployeeForm.jsx](src/forms/EmployeeForm.jsx) | Staff add/edit |
| [InventoryForm.jsx](src/forms/InventoryForm.jsx) | Inventory item add/edit |
| [DistributionForm.jsx](src/forms/DistributionForm.jsx) | Distribution record add/edit |
| [DirigenteForm.jsx](src/forms/DirigenteForm.jsx) | Board member add/edit |
| [TorneoForm.jsx](src/forms/TorneoForm.jsx) | Tournament add/edit (multi-select players/dirigentes/staff). Player list has a category filter and a "Seleccionar todos / Deseleccionar todos" button that bulk-selects/deselects all currently visible (filtered) players. "Resultado del Torneo" section: position (1–16), playoff result (Campeón/Subcampeón, only when position = 1), and optional result comment. |
| [ComisionForm.jsx](src/forms/ComisionForm.jsx) | Committee add/edit |
| [RivalForm.jsx](src/forms/RivalForm.jsx) | Rival team add/edit: name and badge image (upload, replace, remove) |
| [JornadaForm.jsx](src/forms/JornadaForm.jsx) | Jornada create/edit: rival, fecha, fase, numero_jornada; create mode adds escenario base → 5 partidos, each with its default `fecha` (4ta the day before). Changing the jornada's fecha moves the partidos still on their default date; hand-edited ones keep theirs |
| [PartidoForm.jsx](src/forms/PartidoForm.jsx) | Individual partido: 11 titulares + posición, 10 suplentes, resultado (escenario-aware), comentario. On submit, eventos (goals/cards) are filtered to only include players currently in the lineup — removing a player from the lineup also removes their events. Injured players shown with 🏥 prefix and injury type in select dropdowns. Cross-category players shown with ⚠️ prefix and yellow background. Suspended players (active red card suspension, or running yellow counter reached 5 in the previous jornada) are disabled with 🚫 prefix and red background. Optional minute input per goal and card event. "Fecha del partido" date input (defaults to the categoría's default date; shows "Reprogramado" + "Restablecer" when changed). Admins get a collapsible "Ajustes de suspensión" section: "Habilitar" a player suspended automatically (`quitar`) or add a manual suspension (`agregar`), each with an optional motivo; the lineup selects reflect the ajustes live, and saving logs an `ajuste_suspension` activity. Minute in/out per slot (titulares: sale; suplentes: entra/sale) plus `duracion` (defaults to `DURACION_PARTIDO_DEFAULT[categoria]` when any minute is entered). "Importar planilla COMET" opens `CometImportPanel` (see *COMET Match Report Import*). Only players with `status = 'activo'` (or null) are offered; a non-active player already saved in a slot stays selected and is labeled with their status (e.g. `— CEDIDO`, gray background). |
| [InjuryForm.jsx](src/forms/InjuryForm.jsx) | Injury registration/editing: tipo (Lesión muscular, Fractura, Esguince, Contusión, Tendinitis, Ligamentos cruzados, Meniscos, Otro), severidad (leve/moderada/grave), descripción, fecha_inicio, fecha_retorno_estimada, fecha_alta. Admin-only. |
| [TareaForm.jsx](src/forms/TareaForm.jsx) | Task add/edit. Fields: título (required), descripción (textarea), prioridad (Urgente/Muy Alta/Alta/Media/Baja), estado (Sin Asignar/Sin Comenzar/En Progreso/Completado), asignado a (Dirigente or Funcionario — combined `<optgroup>` select; auto-advances estado from "Sin Asignar" to "Sin Comenzar" when an assignee is chosen), sprint (defaults to active sprint via `defaultSprintId` prop), fecha estimada. |
| [UserInviteForm.jsx](src/forms/UserInviteForm.jsx) | Invite / edit-permissions form. Fields: email (disabled in edit mode), role dropdown, 18 grouped permission checkboxes with select-all/none per group, and category chip multi-select. Used by `UserManagementSection` for both invite and edit flows. |

#### Modals & Utilities
| Component | Description |
|-----------|-------------|
| [Modal.jsx](src/components/Modal.jsx) | Generic modal shell. Max height `90dvh`, vertical scroll only (`overflow-x-hidden`, `overscroll-contain`), and locks body scroll while open |
| [PlayerCardHistoryModal.jsx](src/components/PlayerCardHistoryModal.jsx) | Opened from SuspensionWidget: the current-year partidos of one category where the player got a yellow or red card (fecha, jornada, rival, categoría, resultado, 🟨, 🟥), built with `getPlayerCardHistory`. Rows up to the last reset (red card or 5th yellow) are dimmed; if the player is currently suspended (not manually), the cards behind the suspension are highlighted in red and the header shows the reason instead of the 0/5 counter |
| [PlayerMobileCard.jsx](src/components/PlayerMobileCard.jsx) | Mobile (`< sm`) card for one player in PlayersTab; receives the shared status icons, categoría badge, total and actions from PlayersTab |
| [ConfirmModal.jsx](src/components/ConfirmModal.jsx) | Confirmation dialog |
| [AlertModal.jsx](src/components/AlertModal.jsx) | Informational alerts |
| [PromptModal.jsx](src/components/PromptModal.jsx) | Text input prompt dialog |
| [ChangeRequestModal.jsx](src/components/ChangeRequestModal.jsx) | Financial change request submission form |
| [PlayerHistoryModal.jsx](src/components/PlayerHistoryModal.jsx) | Audit trail viewer for player field changes; includes per-field filter buttons when history spans multiple fields. Optional `fetchHistory` prop (FinanzasTab passes the finanzas RPC); "Modificado por" is hidden when records have no `changed_by` |
| [PlayerQuestionnaireModal.jsx](src/components/PlayerQuestionnaireModal.jsx) | Viewer for a player's questionnaire responses, opened from both read-only and edit player modals. Groups all answers into 11 sections; booleans show Sí/No badges; semicolon-separated multiselects display as comma-joined lists. In edit mode, includes a "Sincronizar datos" button that opens `QuestionnaireFieldSync` for selectively syncing answers into the player record. |
| [QuestionnaireFieldSync.jsx](src/components/QuestionnaireFieldSync.jsx) | Review-and-confirm UI for syncing questionnaire answers into player fields. Shows mappable fields split into two groups: empty player fields (pre-checked) and conflicts with existing values (unchecked, shows both values side-by-side). |
| [BulkActionModal.jsx](src/components/BulkActionModal.jsx) | Generic before→after preview modal for bulk player/inventory operations |
| [CuentaViaticoImportModal.jsx](src/components/CuentaViaticoImportModal.jsx) | Imports the viático payment accounts from the Google Form responses export (.csv/.xlsx). Columns matched by header ignoring accents/case/spaces (`Cédula de identidad`, `¿La cuenta bancaria es propia…?`, `Nombre completo del titular`, `Documento del titular`). The form repeats `Banco` / `Número de cuenta`: the first pair is the player's own account and the second the titular's (a `del titular` suffix is also accepted). Matches players by cédula ignoring dots/dashes; for duplicate responses the most recent `Marca temporal` wins (rows aren't always in order). Warnings (non-blocking): titular documento equals the player's cédula, player answered more than once. Preview statuses: Nuevo (pre-checked), Cambia (unchecked), Sin cambios, No encontrado, Inválido (bank not Prex/Mi Dinero, missing number or titular). Saves via `database.bulkUpdateCuentaViatico` and logs `import_cuentas_viatico`. |
| [CuentaViaticoFields.jsx](src/components/ui/CuentaViaticoFields.jsx) | "Información Bancaria" fields shared by PlayerForm and PlayerFormViatico. Edit: tipo de cuenta, banco (Prex/Mi Dinero), número, and titular nombre/documento when the account belongs to a padre/madre/tutor. Read-only: Banco + Cuenta for own account; titular name + Banco + Cuenta for a familiar account. |
| [ImportPreviewModal.jsx](src/components/ImportPreviewModal.jsx) | XLSX import with field auto-mapping, row validation (required fields, category/position checks, duplicate detection), green/red preview rows |
| [PlayerComparisonModal.jsx](src/components/PlayerComparisonModal.jsx) | Side-by-side comparison for 2-3 players: Datos Personales, Estado, Financiero, Estadísticas de Partido, goal timeline LineChart. Best values highlighted in green via `getBestIndices()` (`playerStats.js`, through the shared `CompareRow`). Export to Excel (`.xlsx`) or copy to clipboard as tab-separated text |
| [ExportConfigModal.jsx](src/components/ExportConfigModal.jsx) | Excel export field selector |
| [DocumentUpload.jsx](src/components/DocumentUpload.jsx) | Supabase Storage document upload/download. On mobile: one-column grid, full-width styled file input and truncated document rows |
| [NameVisualEditor.jsx](src/components/NameVisualEditor.jsx) | Visual name editing (dual-name system) |
| [ViaticosCongeladosBanner.jsx](src/components/ViaticosCongeladosBanner.jsx) | Amber banner shown in PlayerForm, PlayerFormViatico, PlayersTabViatico, and ChangeRequestsTab when viáticos are frozen. Displays a configurable contact name from `app_settings`. |
| [StatCard.jsx](src/components/StatCard.jsx) | Reusable stat summary card |
| [Toast.jsx](src/components/Toast.jsx) | Toast notification display |
| [ui/FilterButtonGroup.jsx](src/components/ui/FilterButtonGroup.jsx) | Generic toggle-button filter bar; props: `options: string[]`, `value`, `onChange`, `label?`, `allLabel?` |
| [ui/SearchInput.jsx](src/components/ui/SearchInput.jsx) | Controlled text search input; `onChange` receives the string value (not the DOM event); base styles baked in, layout class passed as `className` prop (default: `flex-1`); optional `autoFocus` (default `false`) |
| [ui/SortIcon.jsx](src/components/ui/SortIcon.jsx) | Sort direction arrow for table headers; shows neutral icon when column is unsorted, blue up/down arrow when active; requires `columnKey` and `sortConfig` props |
| [ui/ViandaIcons.jsx](src/components/ui/ViandaIcons.jsx) | Renders `Utensils` icons equal to the player's `vianda` count, capped at 10; returns null when count ≤ 0 |
| [ui/FichaMedicaIcon.jsx](src/components/ui/FichaMedicaIcon.jsx) | Stethoscope icon colored by ficha médica expiry status (red=expired, orange=expiring, green=valid) |
| [ui/InjuryIcon.jsx](src/components/ui/InjuryIcon.jsx) | Swiss-cross SVG icon colored by injury severity (yellow=leve, orange=moderada, red=grave); tooltip shows injury type and estimated return date |
| [ui/StatusBadge.jsx](src/components/ui/StatusBadge.jsx) | Color-coded badge for player status: amber (cedido), blue (transferido), gray (egresado), red (dado de baja). Returns null for `activo` status. |
| [ui/InlineEditCell.jsx](src/components/ui/InlineEditCell.jsx) | Click-to-edit `<td>` cell used by PlayersTab's "Edición inline" mode. Supports `text`, `select`, and `boolean` types; boolean toggles immediately on click, text/select enter an editable state on click and save on blur/Enter/change; Escape cancels. No-op save if the value didn't change. |

---

## 6. Special Features

### Dual-Name System

Players have two name fields:
- `name` — legal name (always stored and displayed internally)
- `name_visual` — custom display name (optional; shown in place of `name` where applicable)

Only users with `editar_nombre_especial = true` can edit `name_visual`, via the `NameVisualEditor` component.

### Financial Change Request Workflow

Applies when `currentUser.role === 'presidente_categoria'` attempts to edit `viatico`, `complemento`, or `contrato`:

1. A `player_change_requests` row is inserted with `status: 'pending'`. The "Solicitar Cambio de Viáticos/Contrato" button is accessible from the read-only player modal in both **PlayersTab** and **PlayersTabViatico** — it closes the read-only view and opens `ChangeRequestModal`.
   - The Complemento field is normally disabled once `contrato = true` (contracted players don't receive viático/complemento) — in `ChangeRequestModal`, `PlayerForm`, and `PlayersTabViatico`. This lock is lifted when the player has `incluir_viatico_export = true` (a "caso especial" — see TesoreroTab), allowing complemento edits alongside an active contract.
2. A reviewer (admin / ejecutivo / presidente) sees it in the "Solicitudes" tab and via the `PendingChangeRequestsWidget`
3. **Approve**: player's financial fields are updated, request notes appended to `comentario_viatico`, history record created
4. **Reject**: request marked `rejected`, player unchanged

#### Duplicate prevention

Only **1 pending request per player** is allowed at a time:
- `pendingChangeRequests` is loaded into global state at startup and refreshed after each new solicitud. A `pendingPlayerIds` Set derived from this data disables the "Solicitar Cambio" button for players that already have a pending request — the button is replaced by a gray "Solicitud pendiente en revisión" label.
- In `PlayersTabViatico`'s row action area, the edit icon is similarly replaced with an "En revisión" label.
- A submit-time check (`database.hasPendingChangeRequest(playerId)`) acts as a safety net for race conditions and throws a user-facing Spanish error if a pending request already exists.

#### Edit & delete own pending solicitudes

`presidente_categoria` users can edit or delete their own pending solicitudes before they are reviewed:
- **Edit**: An inline edit button appears next to the player name on each pending card in `ChangeRequestsTab` (only for cards created by the current user, while still `pending`). Clicking it re-opens `ChangeRequestModal` pre-populated with the original values. On submit, the existing row is overwritten via `database.updateChangeRequest()`.
- **Delete**: A delete (trash) button appears on cards owned by the current user. Clicking it triggers a confirmation modal; on confirm, the row is removed via `database.deleteChangeRequest()` and global state is refreshed.
- Reviewers (admin / ejecutivo / presidente) do not see the edit/delete buttons — only the creator can use them.

#### Change Request UX features (ChangeRequestsTab)

- **SLA age badge**: each pending card shows a colored age pill — green (< 3 days), yellow (3–6 days), red (≥ 7 days) — calculated via `daysSince()` from `dateUtils.js`
- **Diff highlighting**: fields that changed are shown with red strikethrough (old) → green (new); fields that did not change are shown in muted gray with "(sin cambio)"
- **Bulk actions**: reviewers can select multiple pending requests via checkboxes and approve or reject them all at once. Bulk reject prompts for shared review notes via `PromptModal`. A sticky bottom bar appears while any requests are selected.

### Player Document Management

- Documents uploaded to Supabase Storage bucket `player-documents` (private)
- Metadata saved to `player_documents` table
- Downloads via signed URLs with 1-hour expiry
- Types: any document type string (e.g. cedula, contrato, foto)

### Player Self-Service Questionnaire

- Route: `/jugador` (no authentication required — standalone public route)
- Styled with black/yellow CAP colors; club logo (`public/logo.jpeg`) on login screen
- Players log in using their `gov_id` (cedula) as the sole credential
- After login, the `PlayerPortal` state machine (in `App.jsx`) manages three states: login → form → thank-you
- Questionnaire is **one-time only** — enforced by `unique(player_id)` on `player_questionnaire` table; attempting to re-submit shows a "Ya completaste el formulario" screen
- File uploads (cedula photo, pasaporte UY, pasaporte EXT, foto carnet) reuse the existing `database.uploadDocument()` → `player-documents` bucket → `player_documents` table. Multiple files per type are supported (timestamped paths). Uploaded files appear in the admin's `DocumentUpload` component alongside existing files.
- Questionnaire sections and data stored in `player_questionnaire`:

| Section | Key fields |
|---------|-----------|
| Datos personales | `fecha_nacimiento` (DATE, dd/mm/yyyy display) |
| Contacto | `email`, `telefono` |
| Documentos | `tiene_pasaporte_uy`, `tiene_pasaporte_ext`, `pais_pasaporte_ext`; file uploads: `gov_id`, `passport_uy`, `passport_ext`, `foto_carnet` |
| Salud | `tiene_prestador_salud`, `prestador_salud_cual`, `tiene_emergencia_movil`, `emergencia_movil_cual` |
| Llegada al club | `anio_llegada_club`, `liga_proviene`, `club_proviene`, `mediante_quien_llego`, `quien_capto`, `tiene_agente`, `agente_info` |
| Transporte al entrenamiento | `transporte_entrenamiento`, `transporte_entrenamiento_otro`, `tiempo_entrenamiento` |
| Centro educativo | `centro_educativo_tipo`, `centro_educativo_nombre`, `transporte_educativo`, `transporte_educativo_otro`, `tiempo_educativo`, `nivel_educativo`, `repitio_anio`, `repitio_nivel` |
| Entorno familiar y social | `antecedentes_adiciones`, `composicion_familiar`, `convivencia_descripcion`, `comparte_tiempo_con` (semicolon-separated multiselect) |
| Padre / tutor | `padre_nombre`, `padre_celular`, `padre_ocupacion`, `padre_nivel_educativo`, `padre_edad` |
| Madre / tutora | `madre_nombre`, `madre_celular`, `madre_ocupacion`, `madre_nivel_educativo`, `madre_edad` |
| Vivienda | `departamento`, `barrio`, `direccion`, `tenencia_vivienda`, `condiciones_habitabilidad`, `material_techo`, `material_paredes`, `material_piso`, `num_habitaciones`, `acceso_hogar` (semicolon-separated multiselect) |
| Comentarios | `comentario_extra` |

**Database methods:**
- `database.validatePlayer(govId)` — invokes `validate-player` Edge Function
- `database.submitPlayerQuestionnaire(playerId, answers)` — inserts into `player_questionnaire`
- `database.getPlayerQuestionnaire(playerId)` — fetches the questionnaire row for a player (returns `null` if not submitted)
- `database.syncQuestionnaireToPlayer(playerId, fieldsToUpdate)` — updates the `players` row with a subset of mapped questionnaire values

**Admin player modal (read-only and edit):**
- A link "Ver respuestas del cuestionario" appears below the **Historial de Partidos** section in `PlayerForm.jsx` (both read-only and edit modes)
- The link is grayed out / disabled with text "Sin cuestionario completado" if the player hasn't submitted
- Clicking opens `PlayerQuestionnaireModal` — groups all responses into the same 11 sections listed above; booleans render as Sí/No badges; semicolon-separated multiselects are displayed as comma-joined lists; empty fields show "—"

**Questionnaire-to-player field sync (edit mode only):**
- A "Sincronizar datos" button appears in the questionnaire modal header when viewing in edit mode
- Clicking opens `QuestionnaireFieldSync`, a review-and-confirm panel with checkboxes for each mappable field
- Fields where the player record is empty are pre-checked; fields with existing values show both the questionnaire value (green) and current player value (strikethrough) side-by-side, unchecked by default
- Admin selects which fields to apply and clicks "Aplicar seleccionados"
- After sync, the player form updates locally and the players list refreshes via `onDataChange`

**Field mapping (questionnaire → players):**

| Questionnaire Key | Player Column | Label |
|---|---|---|
| `fecha_nacimiento` | `date_of_birth` | Fecha de nacimiento |
| `email` | `email` | Email |
| `telefono` | `celular` | Celular |
| `padre_nombre` | `padre_nombre` | Nombre del padre |
| `padre_celular` | `padre_telefono` | Celular del padre |
| `madre_nombre` | `madre_nombre` | Nombre de la madre |
| `madre_celular` | `madre_telefono` | Celular de la madre |
| `tiene_pasaporte_uy` | `pasaporte_uy` | Pasaporte uruguayo |
| `tiene_pasaporte_ext` | `pasaporte_ext` | Pasaporte extranjero |
| `pais_pasaporte_ext` | `tipo_pasaporte_ext` | Pais pasaporte extranjero |
| `anio_llegada_club` | `fecha_llegada` | Fecha de llegada (año) |
| `departamento` | `departamento` | Departamento |
| `agente_info` | `representante` | Representante |
| `quien_capto` | `captador` | Captador |

### Public Player Registration Form

- Route: `/formulario` (no authentication required). **Off by default**: toggle `app_settings.formulario_publico_enabled` (Configuración → Accesos públicos). Off, `PublicFeatureGate` shows "Formulario no disponible" and the `player_responses` insert policy for `anon` rejects the row
- Fields: full name, date of birth, email, category, representative name, department
- Supported categories: 3era, 4ta, 5ta, S16, 6ta, 7ma, Sub13
- Departments: all 19 Uruguayan departments + Argentina, Brasil, Colombia, España, Venezuela
- Submissions saved to `player_responses` table (reviewed manually by admin)

### Complemento Override Temporal

Allows temporarily changing a player's `complemento` for a specific date range without modifying the base value.

- Two nullable columns on `players`: `complemento_override` (integer) and `complemento_override_expira` (date)
- `calculateTotal()` and `getComplementoEfectivo()` use the override when it is set and `complemento_override_expira` is today or in the future; they fall back to `complemento` automatically once expired — no cron job or manual intervention needed
- Editable via "Override Temporal de Complemento" section in `PlayerFormViatico` — restricted to `admin`, `ejecutivo`, `presidente`; all other roles see it read-only
- `PlayerForm` shows the section read-only with a note to edit from the Viático tab
- `PlayersTabViatico` displays a yellow "temp" badge on the Complemento column when an active override is in effect
- When a player's `contrato` is activated, any active override is automatically cleared
- Override fields are **not** audit-tracked in `player_history`

### Ficha Médica SND Integration

Players have a `ficha_medica_hasta` (date) column that records when their SND sports medical license expires.

- **`database.checkFichaMedica(cedula, tipoDocumento)`** — calls the `check-ficha-medica` Supabase Edge Function (proxy to SND). **Admin only**: the function checks the caller's session and role (`requireRole` in `_shared/auth.ts`), and the check buttons in FichaMedicaWidget and PlayersTab (individual and bulk) are only rendered for admins; other roles still see the widget. Returns a `fichas` array of license records, each with `deporte` and `hasta` (DD/MM/YYYY).
- The app always filters for an **exact FÚTBOL match**: `['FÚTBOL', 'FUTBOL'].includes(f.deporte.toUpperCase())` — no fallback to other sports.
- **`database.saveFichaMedicaHasta(playerId, hastaStr, currentUserEmail)`** — converts `hastaStr` from DD/MM/YYYY to YYYY-MM-DD and writes it to `players.ficha_medica_hasta`. Before writing, it fetches the existing value; if the new date differs, it inserts a `player_history` audit record showing the old → new date. If the value is unchanged, no history record is created.
- When SND returns the same date already saved, FichaMedicaWidget shows "Sin cambios en SND: vence DD/MM/YYYY" in amber (instead of the green success message) and nothing is written. The bulk refresh results group these players under "Sin Cambios".
- **PlayersTab** supports individual and bulk ficha checks for all filtered players. Admins have an additional filter option **"Sin ficha médica"** that shows all players across every category (including 3era) whose `ficha_medica_hasta` is null or in the past.
- **FichaMedicaWidget** (home page) shows expired / expiring-soon players and lets admins trigger a per-player refresh directly from the modal.
- **Automatic nightly check** (`refresh-fichas-medicas` Edge Function, scheduled by `pg_cron`, migration `20261124_cron_fichas_medicas.sql`):
  - **Schedule**: runs every 20 min between 03:00 and 05:40 (Uruguay).
  - **Who it checks**: each run takes up to 40 players that meet all of these:
    - active and not hidden;
    - have a document;
    - ficha missing, expired or expiring within 30 days;
    - not checked yet in the current night, which starts at 05:00 UTC (`players.ficha_medica_chequeada_at`, never-checked first). A manual run during the day does not take the next night's check away. A manual call with body `{"forzar": true}` also rechecks players already checked that night (its row has `forzado: true`).
  - **Errors**: each SND request has a 15 s timeout, and each run stops starting new players after 120 s. A player whose request fails is still marked as checked, so a document that SND always rejects can't block the queue; it is retried the next night.
  - **App saves**: `database.updatePlayer` drops `ficha_medica_hasta` and `ficha_medica_chequeada_at` from the payload. Saving a player opened before the nightly run doesn't undo the new date.
  - **What it writes**: it calls SND (shared code in `supabase/functions/_shared/snd.ts`, also used by `check-ficha-medica`) and writes `ficha_medica_hasta` only when the FÚTBOL date changed. Every change goes to `player_history` with `changed_by = 'Sistema (SND automático)'`.
  - **Activity log**: each run that processes someone logs a `ficha_medica_auto` row in `activity_log` with the counts and the detail. The row is created before the first player and updated after each one (`terminado: false` until the run ends, then `true`), so a run the platform cuts short still leaves its row, shown as "en curso" for its first 5 minutes and "cortado antes de terminar" after that. The first run of the night (06:00 UTC) also logs a row when nobody is pending (`sin_pendientes: true`, "Sin fichas pendientes"), so every night leaves a trace. If the `players` query fails, the run logs a row with `error` ("Error: …") and returns 500. It shows in Actividad as "Chequeo automático de fichas SND".
  - **Security**: the function is deployed with `--no-verify-jwt` and only accepts requests whose `x-cron-secret` header matches its `CRON_SECRET`. The cron reads the secret and the project URL from Vault (`cron_secret`, `project_url`).
- **PlayerHistoryModal** displays "Ficha Médica" field changes with dates formatted as DD/MM/YYYY. A "Ficha Médica" filter button appears in the per-field filter row when ficha history entries exist.

### Bulk Operations

Multiple bulk action features are available for admin users:

- **PlayersTab bulk actions**: select multiple players via checkboxes, then use the dropdown menu to change category, toggle casita, or hide players. All bulk actions show a before→after preview via `BulkActionModal` before applying.
- **PlayersTab XLSX import**: import players from Excel via `ImportPreviewModal`; auto-maps columns, validates required fields, detects duplicates, and shows green/red preview rows before inserting.
- **InventoryTab bulk stock adjustment**: select items via checkboxes, enter a quantity adjustment, preview changes, and apply.

### Injury & Availability Log

Tracks player injuries for availability management. Admin-only feature (`role = 'admin'`).

- **`player_injuries` table**: `id` (uuid), `player_id` (FK → players), `tipo` (text), `severidad` (leve/moderada/grave), `descripcion`, `fecha_inicio` (date), `fecha_retorno_estimada` (date, nullable), `fecha_alta` (date, nullable), `created_by` (email), `created_at` (timestamptz). An injury is considered active (open) when `fecha_alta IS NULL`.
- **Injury types**: Lesión muscular, Fractura, Esguince, Contusión, Tendinitis, Ligamentos cruzados, Meniscos, Otro.
- **PlayersTab**: Swiss-cross icon (InjuryIcon) shown next to player name when actively injured, colored by severity. Admin users see a cross button per row to register a new injury or edit/discharge an existing one.
- **PartidoForm**: Injured players shown with 🏥 prefix and injury type in the player select dropdowns (titulares and suplentes). Cross-category players shown with ⚠️ prefix and yellow background. Suspended players disabled with 🚫 prefix and red background. Only Activo players are offered; non-active players already saved in a lineup are kept and labeled with their status.
- **InjuredPlayersWidget**: Overview widget showing all active injuries, with category filter pills and sorted by category then injury start date. Admin-only.
- **Database methods**: `getInjuries()`, `addInjury()`, `updateInjury()`, `dischargeInjury()` — discharge sets `fecha_alta` to today.

### Advanced Analytics with Charts

Interactive charts powered by `recharts` for match statistics and dashboard widgets.

- **GoalTrendChart**: LineChart showing goals per jornada, one line per category (colored using `CATEGORIAS_PARTIDO` palette).
- **CardDistributionChart**: BarChart of amarillas vs rojas per category.
- **AgeCurveChart**: Stacked BarChart of player age distribution per category; respects `categoriaFiltro` prop for filtering.
- **RivalPerformanceChart**: Horizontal stacked BarChart of wins/draws/losses per rival.
- **GolesPorTramoChart**: BarChart of counts per minute band (`TRAMOS`) — one series in the player ficha, 2-3 grouped series in the comparison; colors from `useChartPalette`. Used by Estadísticas Jugadores.
- **ArbitroPerformanceChart**: Horizontal stacked BarChart of wins/draws/losses per referee. Custom tooltip shows rival team name(s) for each result category (e.g. "Ganados: 1 (Nacional)").
- **EstadisticasTab "Gráficos" sub-tab**: Renders all 4 charts above, shares category and phase filters with the existing sub-tabs.
- **EstadisticasTab "Árbitros" sub-tab**: Renders ArbitroPerformanceChart and ArbitroStatsTable. Table columns: Árbitro, PJ (clickable — opens a per-referee match list modal), G (with rival names), E (with rival names), P (with rival names), amarillas, rojas, Efect. %. Filterable by category. Chart tooltip shows rival names per result type. Sortable columns (including Efect. %, which sorts by the computed effectiveness value rather than PJ).
- **EstadisticasTab "Por Cancha" sub-tab**: Shows win/draw/loss counts and goal effectiveness grouped by venue. Rows: Ciudad Deportiva, Las Acacias, CAR (each as Local), a Local Total summary, and Visitante (all away matches combined). Each row (including Local Total and Visitante) is split by `cesped` into indented Natural / Sintético sub-rows **only when it has matches on both surfaces**; with a single surface the row shows a badge with that type instead. Matches without `cesped` count toward the row total but not toward any sub-row. Respects existing phase and category filters.
- **Efectividad (%) formula**: used in both `ArbitroStatsTable` and `CanchaStatsTable` — `(Victorias×3 + Empates) / (PJ×3) × 100`, i.e. the standard 3-point win system normalized to a percentage.
- **CategoryDistributionWidget**: Replaced horizontal bar with a recharts donut chart (PieChart with `innerRadius`).
- Chart components located in `src/components/charts/`.

### Player Comparison Tool

Side-by-side comparison modal for 2-3 selected players.

- **PlayerComparisonModal**: Displays comparison across sections:
  - Datos Personales (edad, categoría, posición, departamento)
  - Estado (contrato, residencia, ficha médica, lesión activa)
  - Financiero (viático, complemento, total)
  - Estadísticas de Partido (PJ, titular, suplente, goles, amarillas, rojas, G/PJ)
  - Goal timeline LineChart (per-player lines overlaid)
- **Best value highlighting**: `getBestIndices()` (in `playerStats.js`, used through the shared `CompareRow`) auto-highlights the best value in each row in green.
- **PlayersTab integration**: "Comparar" button (indigo, `Users` icon) appears when 2-3 players are selected via checkboxes.
- **AdminDashboard**: Passes `jornadas` prop to PlayersTab for the comparison chart data.
- **Export to Excel**: Generates a `.xlsx` file named `comparacion_Player1_vs_Player2.xlsx` containing all comparison sections.
- **Copy to clipboard**: Copies the comparison as tab-separated text via `navigator.clipboard.writeText()`.

### Estadísticas Jugadores (Individual Player Analytics)

Dedicated tab (`estadisticas_jugadores`) for deep per-player analysis. Search a player to see their full profile, or select 2-3 to compare side by side. Gated by `can_view_partidos` **and** the `estadisticas_jugadores_tab_enabled` app setting.

All figures are computed in the browser from the existing `jornadas` payload — **no new queries or tables**. The engine is `src/utils/playerStats.js`; see §8 for its exports.

- **Filters** (all persisted in URL params so a view is shareable): `ej_cat` (categoría), `ej_year` (año), `ej_q` (búsqueda), `ej_p` (hasta 3 player ids seleccionados).
- **Search list** only offers players who actually played matches under the current filters, further restricted to the categories in `currentUser.categoria` when set.
- **PlayerFichaView** (1 player selected) — sections:
  - *Lo básico*: partidos jugados (with "N convocado sin jugar" below), goles, G/PJ, amarillas, rojas, % titularidad.
  - *Minutos* (only with partidos that have minutes): minutos and % of the category's minutes, completos, reemplazado (average exit minute), ingresos (average entry minute), minutos por gol and goles cada 90'.
  - *Análisis por minuto*: goles y tarjetas por tramo (0-15 / 16-30 / 31-45 / 46-60 / 61-75 / 76-90+) como gráfico de barras, 1er vs. 2do tiempo, minuto promedio de gol.
  - *Cruces con el resultado*: récord G/E/P con él en cancha, y % de puntos (3 por victoria, 1 por empate, con el G-E-P como subtítulo) cuando marca / no marca, de titular / suplente, con tarjeta / sin tarjeta. Además, % de puntos **sin estar convocado**: partidos de su categoría de juego (`categoria_juego || categoria`) en los que no figura en `partido_players`, desde su primera convocatoria en esa categoría. Cuenta cualquier ausencia, ignora el filtro de categoría de la pestaña (respeta el de año) y se muestra al lado de **% de puntos estando convocado** (titular o suplente) en esa misma categoría y período, para comparar directamente.
  - *Cruces con el contexto*: tablas por escenario (Local/Visitante), césped (Natural/Sintético), las 4 combinaciones escenario×césped, e historial contra cada rival. On mobile each row becomes a stacked card (label, then PJ / G-E-P / % Puntos, then Goles / G/PJ / 🟨 / 🟥), so no horizontal scroll.
  - *Rachas y logros*: rachas actual y máxima (con gol, sin tarjeta, invicto), dobletes, hat-tricks, goles desde el banco, y los goles 10/25/50/100.
  - *Disciplina*: amarillas acumuladas y cuánto falta para la suspensión, leído de `suspensions.js` (año en curso, ignora el filtro de año).
- Every figure in the ficha and the comparison that speaks of "con él en cancha" (totals, minute bands, crosses, streaks) uses only the partidos he **played** (`jugo` in the log); minutes and *sin jugar* use every convocatoria. The "sin estar convocado / estando convocado" pair keeps counting convocatorias.
- **PlayerCompareView** (2-3 players) — the same metrics, including a *Minutos* section, (percentages as % de puntos) in a side-by-side table with best-value highlighting, a grouped minute-band chart, and Excel / clipboard export. On mobile (`< sm`) the table becomes a stacked view: a player legend (color avatar + name) on top, then each stat on its own line with every player's value below it, marked with that player's color; percentages show `n=X` (and `*` for a small sample) on a second line. Copiar/Excel buttons are icon-only on mobile.

**Sample-size guard**: `app_settings.stats_min_muestra` (default `5`, configurable in ConfiguracionTab) sets the minimum number of matches before a percentage is shown as reliable. Every percentage is always rendered with its `(n=X)`; below the threshold it is dimmed and flagged "muestra chica", so a "100% de puntos en sintético" over 1 match cannot be read as meaningful.

**Data limitations** (reflected in the UI, not worked around):
- `partido_eventos.minuto` is nullable and `PartidoForm` stores minute 0 as null, so minute-based sections only count events that have a minute and display how many were excluded.
- Matches without a scoreline (`goles_local`/`goles_visitante` null) count toward PJ and goles but are excluded from every G/E/P cross.
- Minutes played only count partidos with `duracion` set (those with substitutions loaded, usually through the COMET import): titular = `(minuto_salida ?? roja ?? duracion)`, suplente = that minus `minuto_entrada` (0 if he didn't come in). A partido without `duracion` counts as played (minutes unknown), and so does a suplente who scored even if his entry minute is missing (`jugo`). Cards count in the ficha totals even when he didn't come in (a yellow on the bench counts toward suspensions). Definitions (`getMinutos`): *completo* = titular who played the whole `duracion` without leaving or being sent off; *reemplazado* = titular with `minuto_salida`; *ingreso* = suplente who came in; *% minutos* = minutes over the `duracion` of the partidos of the categories where he was convocado (`minutosPosibles`), within the year/category filter; *minutos por gol* and *goles cada 90'* use only partidos with minutes, and G/90 needs at least 90'. Assists are not computed.

### COMET Match Report Import

The AUF sends a COMET "Informe del partido" PDF per match. In PartidoForm, **Importar planilla COMET** opens `CometImportPanel`:
- `utils/cometReportParser.js` reads the PDF in the browser with `pdfjs-dist` (legacy build, lazy-loaded) using text positions. It extracts marcador, escenario (from Peñarol's side), torneo, `fase` (Apertura/Clausura, from the torneo), `numeroFecha` (the report's `Fecha: N`, i.e. the jornada number), árbitros (COMET's `APELLIDO1 APELLIDO2, NOMBRE1 NOMBRE2` is converted to `Nombre1 Apellido1`, keeping particles like `De Los` / `San`, to match the partidos loaded by hand), titulares/banco (dorsal, name, COMET ID), cambios (by dorsal), tarjetas and goles. Only Peñarol's data is returned. If the parsed goals (plus own goals in favor) don't add up to Peñarol's score, a warning asks to load them by hand. It reads two formats (`formato`):
  - **`web`**: the COMET page printed from the browser. Two columns (left = local, right = visitante) and centered section titles. Goals and cards are listed as minute + "dorsal NAME" in the team's column; a card without a minute shows a code (e.g. `AM`) and is imported with a null minute. Cards to cuerpo técnico members (no dorsal) are ignored. Some prints have no COMET ID in the lineup (the incidence minutes appear instead): rows then have `cometId: null` and match by name. An own goal (`Autogol`) is not always in the same column, so it is attributed by the player: if the dorsal and first surname belong to Peñarol's lineup it was against, otherwise it counts in favor (no scorer). A score with a trailing `*` is accepted.
  - **`itext`**: the PDF COMET exported before (most of Apertura 2026). One lineup table (11 titulares, then the suplentes after a gap); each substitution is on the incoming suplente's row as `(10) 84` (came in for dorsal 10 at 84'). Goals come from the `Resultado` / `Goleador/Min` / `PEN/AG` grid: each column is a goal, the side whose score went up scored it, `AG` is an own goal. Cards come from the `Tarjetas amarillas:` / `Tarjetas rojas:` paragraphs (`PEÑAROL: 8 NAME (28 - motivo); …`); `Después del partido` gives a null minute. `Expulsiones:` / `Advertencias:` are for officials and ignored. IDs like `3576649/39761623` keep the first number.
- `utils/cometMatch.js` matches each row by `players.comet_id`, then by accent-insensitive surname/name tokens (status `id` / `nombre` / `dudoso` / `sin_match`). A player whose `comet_id` differs from the row's is never matched by name, unless the report has no ID. The preview allows correcting each match and choosing whether to save the COMET ID (rows without an ID have nothing to save).
- **Aplicar** replaces titulares, suplentes, minutes in/out, cards (and goals when parsed), score, escenario and árbitros in the form; unmatched rows stay as empty, highlighted slots. Each titular's position is filled automatically (`utils/posicionSugerida.js`): (1) the one they already had in this partido; (2) otherwise their most frequent position as titular in their last 5 other partidos (tie → the most recent); (3) otherwise their ficha position mapped through `POSICION_FICHA_A_PARTIDO` (Arquero → Arquero, Zaguero → Zaguero derecho, Lateral → Lateral derecho, Volante → Volante defensivo, Extremo → Extremo derecho, Delantero → Delantero centro), taking the next candidate when the first is already used (second zaguero/lateral/extremo → izquierdo, second volante → Volante ofensivo). A warning summarizes how many positions came from each source. The lineup is then sorted by position. Nothing is saved until **Guardar Partido**; then `database.setPlayersCometIds` stores the learned IDs.
- The apply logic lives in `utils/cometApply.js` (`aplicarComet`) and the form-state ↔ `updatePartido` conversion in `utils/partidoFormState.js` (`armarPartidoParaGuardar`). Both the single import and the bulk import use them.

#### Bulk import per jornada

In the jornada detail (`PartidoDetailView`), users who can edit see **Importar COMETs**, which opens `CometBulkImportPanel`:
- You pick several PDFs at once. Each one goes to the partido of its category. The category comes from the file name first (`categoriaDeArchivo`: `4ta`, `5A`, `6ª`, `quinta`, `Sub16`/`S16`…; `null` if none or more than one appears), and otherwise from the report's torneo (`categoriaDelTorneo`). The category can be changed by hand on each card.
- Each card shows the score, how many players matched and its warnings. A file is **blocked** when the PDF can't be read, it has no category, the jornada has no partido for that category, there are two PDFs for the same category, or any player is unassigned. It gets a **warning** when the file name and the torneo disagree, the date doesn't match `fechaPartido`, the partido already has a lineup (it will be replaced), there are doubtful matches, plus the same warnings as the single import (positions, suspended players who played, goals missing).
- "Revisar jugadores" expands the same match table as the single import (`CometMatchTable`).
- A card is included by default when it has no blockers and no doubtful matches. **Guardar N partidos** saves the included ones in order with `updatePartido` (suspension ajustes untouched), logs `import_planilla_comet` per partido with `masivo: true` and `archivo`, stores each partido's learned COMET IDs right after saving it, and reopens the jornada detail. If one fails, the ones already saved stay saved and an error toast names the category.
- Shared code: `utils/cometLote.js` (`leerInforme`, `evaluarInformes`, `armarGuardado`) and `utils/cometGuardar.js` (`guardarImportComet`).

#### Automatic load ("Cargar COMETs")

In PartidosTab, users with `canEditPartidos` see **Cargar COMETs** (`CometAutoImportButton`). One click loads the COMET reports of the last jornada from a local folder:
- **Folder**: uses the File System Access API (Chrome/Edge desktop). The first time it asks for the folder. The handle is kept in this browser's IndexedDB (`utils/cometCarpeta.js`), so later clicks only need Chrome's "Permitir", if anything. "Elegir otra carpeta" in the result modal only changes the saved folder; then you press the button again. Browsers without the API fall back to the manual bulk panel.
- **Jornada**: the latest one already started (its earliest partido date, e.g. 4ta the day before, is ≤ today; if all are future, the nearest one). Jornadas are re-read from the DB on each click.
- **Files**: `.pdf` files in the folder (no subfolders) modified from 7 days before the jornada. A report counts only if its rival (the team that isn't Peñarol) matches `jornada.rivales.name` (`rivalCoincide`: accent-insensitive words, ignoring generic ones like club / atlético / football / fc / de; every word of the app's name must appear; a longer name like "Cerro Largo" also matches "Cerro", and the date check sends that case to review). The others are counted as ignored.
- **Classification** (same evaluation as the bulk panel):
  - **Ya cargado**: the partido has a lineup and a result. It is not touched, so running the button twice is harmless.
  - **Para revisar**: any blocker, doubtful matches, a date mismatch, a category mismatch between file name and torneo, parser warnings, a suspended player who played, more suplentes than fit (10), or a lineup already loaded without a result.
  - **Automatic**: everything else. It is saved right away with `guardarImportComet` and the activity log gets `automatico: true`.
- **Result modal**: a summary (guardados, ya cargados, para revisar with the reason, reports of other rivals ignored, and PDFs that aren't COMET reports or couldn't be read). The partidos to review appear below, already read, in the bulk panel, unchecked. The user approves them with "Guardar N partidos".
- Warnings: category in the torneo name (e.g. `5A`) or date differing from the partido, suspended players who played, more than 10 suplentes.

#### Historical import ("Importar histórico")

In PartidosTab (desktop only), users with `canEditPartidos` see **Importar histórico** (`CometHistoricoImportButton`), to load the reports of old partidos in one go:
- **Folder**: `<input webkitdirectory>` (any desktop browser). You pick the folder of one category, or the parent folder with one subfolder per category; PDFs in subfolders are read. Subfolders named like `1era` / `3era` (not app categories) are skipped without reading. The category comes from the file name, else the report's torneo, else the folder name (`leerInforme(file, players, { carpeta })`).
- **Jornada** (`utils/cometHistorico.js`, `asignarPartido`): same rival (`rivalCoincide`), same `fase`, same year and a partido of that category; the one whose `numero_jornada` equals the report's `numeroFecha` wins. Otherwise the closest by `fechaPartido` within ±3 days, and it goes to review (`porFecha`). Otherwise *sin jornada* or *ambigua*. The fase comes from the report, so a misnamed file still lands right. Reports are grouped per jornada (`agruparPorJornada`) and processed in date order.
- **Differences** (`diferenciasConPlanilla`): for a partido that already has a lineup, compares it with what the report would leave: titulares/suplentes in and out, goals per player, yellow and red cards (minutes don't count) and the result/escenario when already loaded. New substitutions, minutes, árbitros and COMET IDs are not differences.
- **Classification** (`clasificarHistorico`, with `evaluarInformes(..., { historico: true })`, where a suspended player who played is only a warning, since COMET is the official record):
  - **Automatic**: no lineup yet, or a lineup equal to the report (adds substitutions and minutes), and no review reasons. Saved with `guardarImportComet(..., { automatico: true, historico: true })`.
  - **Ya completo**: has minutes and no differences. Not touched, so importing the same folder twice is harmless.
  - **Para revisar**: blockers (e.g. two PDFs for the same partido, unassigned players), warnings, or differences with the loaded lineup.
- **Result modal**: one card per jornada (fase · J · rival · fecha) with guardados (planilla nueva / +N cambios con minutos), ya completos and para revisar with the reason and the differences as colored chips (green added, red removed, amber changed). **Revisar** opens `CometBulkImportPanel` (`historico`, `diferencias`) with those reports unchecked; approving replaces the lineup with the report's and returns to the summary with that jornada marked as reviewed. Reports without a partido are listed with the file, the match and the reason.

### Player Status

Players have a `status` field that tracks their current state: `activo` (default), `cedido`, `transferido`, `egresado`, `dado de baja`.

- **PlayerForm**: Status dropdown in the "Información Básica" section. When the status is not `activo`, a "Comentario sobre el Estado" textarea appears (`status_comment`, optional).
- **PlayersTab**: Admin-only filter dropdown (defaults to "Solo activos"), persisted in URL via `p_status` param. Color-coded `StatusBadge` next to player name for non-active statuses (amber=cedido, blue=transferido, gray=egresado, red=dado de baja); hovering it shows the status and its `status_comment`.
- **PlayersTabViatico**: Only shows active players (hides non-active automatically).
- **PartidoForm**: Only `activo` (or null) players are offered in titular/suplente slots. A non-active player already saved in a lineup stays selected and is labeled with `PLAYER_STATUS_LABELS` (e.g. `— CEDIDO`, gray background).
- **`database.getPlayers()`** and the ficha médica query filter server-side to `status is null or status = 'activo'`. **OverviewTab** widgets and **TesoreroTab**'s export/casos-especiales also restrict to active players.

### Suspension Logic

Automatic suspension tracking based on card accumulation. A player is suspended for jornada J if:
- They received a **red card** in a prior jornada and the suspension still covers J. Red cards carry a `fechas_suspension` count (default 1). A red card at jornada index `i` with `fechas_suspension=N` suspends the player for jornadas `i+1` through `i+N`. The reason shows remaining games (e.g., "Roja (3 fechas)", "Roja (última fecha)").
- Their **running yellow card counter** reached 5 in the immediately previous jornada. The counter fires at 5 and immediately resets to 0, so the next suspension needs 5 fresh yellows.

**Order = the date each partido was played, per category.** "Previous/next jornada" is not the fixture order: for each category, the jornadas are ordered by `partidos.fecha` of that category's partido (ties: jornada date, then `numero_jornada`). A postponed partido (e.g. 7ma of J10 played after J11) counts where it was actually played, so a 5th yellow in J11 is served in the replayed J10 and the player is cleared for J12. Other categories of the same jornadas are not affected.

**Manual ajustes** (`partido_suspension_ajustes`, admin only, edited in PartidoForm) win over the automatic result for that one partido: `quitar` clears the player, `agregar` suspends them with reason `Manual` / `Manual: <motivo>`. They don't move or extend other suspensions and don't change the yellow counter.

Yellow cards accumulate across the full calendar year (no Apertura/Clausura reset), **but any red card resets the player's counter to 0** — including yellows the player received in that same partido (the `minuto` field is optional, so it is not used for ordering). Cards count toward the match's category, not the player's home category.

**Current suspensions** (SuspensionWidget, TarjetasTab, PlayersTab, EstadisticasJugadoresTab) are computed, per category, for the jornada right after the **last jornada whose partido is loaded** (in that category's played-date order) — a partido is loaded when it has both scores and at least one player in the lineup. Today's date is not used: a jornada that already took place but isn't loaded yet still shows its suspended players, the same ones its PartidoForm lineup blocks. Once the result and lineup are loaded, the reference moves on and served suspensions disappear. If the last loaded jornada is the last one created, a virtual next jornada is used.

- **`src/utils/suspensions.js`**: Core logic — `getSuspensionMap()` for a specific jornada, `getCurrentSuspensionsByCategory()` for all categories, `getYellowCountsByCategory()` for the running counters the UI displays, `getPlayerSuspensions()` for every jornada one player is suspended for.
- **PartidoForm**: Suspended players are disabled in lineup dropdowns with 🚫 prefix, red background, and "SUSPENDIDO (reason)" label. When recording a red card, a "fechas" input lets coaches set the suspension length (default 1).
- **PlayerForm** (Historial de Partidos): each jornada the player is suspended for (past and already-loaded upcoming ones) is a red row with a "Suspendido" badge and the reason ("Roja · fecha 1 de 2", "Roja", "5ª amarilla").
- **TarjetasTab**: "SUSPENDIDO" badge with reason shown in the Estado column (includes remaining game count for multi-game suspensions). The Amarillas column (and the Excel export) shows the **running counter since the player's last reset**, not the raw yearly total.
- **SuspensionWidget** (OverviewTab): Shows players with 2+ yellows and currently suspended players; category filter pills; requires `can_view_tarjetas`. Clicking a name opens `PlayerCardHistoryModal` with the cards behind the counter or the suspension (`getPlayerCardHistory`). The 🟨 figure is the same running counter used for the suspension decision, so a player whose counter was wiped by a red card drops out of the list. The widget shows **no red-card count** — it only answers who is unavailable for the next match, and an already-served red (e.g. from jornada 1) says nothing about that; an active red suspension is conveyed by the SUSPENDIDO badge and its "Roja (N fechas)" reason instead.

Raw lifetime card totals are still shown as-is in the statistics surfaces (`EstadisticasTab`, `PlayerForm`, `PlayerComparisonModal`, `CardDistributionChart`) — those report what happened, not what counts toward a suspension.

### Age Eligibility Alerts

Configurable minimum birth year per category, stored in `app_settings` as `ano_min_<categoria>` keys (e.g., `ano_min_4ta = 2007` means only players born in 2007 or later are eligible). Admins configure these in `ConfiguracionTab` → "Año mínimo de nacimiento por categoría". Leaving a category empty disables the check.

- **`src/utils/ageEligibility.js`**: Core logic — `getMinBirthYearForCategory()` and `isPlayerOverAge()`. Compares `player.date_of_birth` year against the configured minimum.
- **PlayersTab**: Amber warning triangle (`OverAgeIcon`) shown next to player name when their birth year is before the minimum for their effective category (`categoria_juego || categoria`).
- **PartidoForm**: Over-age players (checked against the **match category**, not the player's home category) are **not offered** in lineup dropdowns. A player saved in a lineup before becoming over-age stays in their slot, labeled `⚠️ EXCEDE EDAD (nac. YYYY, mín: YYYY)` with an orange background.
- **ConfiguracionTab**: Grid of year inputs (one per category from `CATEGORIAS`), debounce-saved to `app_settings`.

### Player Match History

Embedded section in `PlayerForm` showing all matches a player participated in.

- **PlayerForm**: "Historial de Partidos" section at the bottom of the form, listing all `partido_players` records plus a red "Suspendido" row for each jornada the player is suspended for.
- **Data per match**: fecha, rival, resultado (color-coded), titular/suplente, goles and tarjetas in that match.
- **Data source**: Joins `partido_players` → `partidos` → `jornadas` → `rivales` + `partido_eventos` for events.

### Parte de disponibilidad (pre-jornada)

"Parte de disponibilidad" button in the jornada detail (`PartidoDetailView`). Anyone who can open the jornada sees it, not only editors. It opens `ParteDisponibilidadModal`, built by `buildParteDisponibilidad` in `src/utils/disponibilidad.js`.
- **Sections**: one per partido of the jornada, in `CATEGORIAS_PARTIDO` order, limited to `currentUser.categoria` when it is set.
- **Plantel**: active players whose `categoria_juego` (or `categoria`) is the partido's category. Players who usually play in another category are not included.
- **No disponible** when at least one of these applies (a player can have several):
  - 🚫 suspended: `getSuspensionMap` with the partido's stored ajustes;
  - 🏥 active injury, with its estimated return date. Only admins see the injury type; everyone else sees just "Lesionado";
  - 🩺 ficha médica missing or expired on the partido's `fecha`: `isFichaVencida`;
  - ⚠️ over-age: `isPlayerOverAge`.
- **Disponibles**: the rest. Only their count is shown, in the screen, the text and the PDF; the list of names is too long.
- **Actions**:
  - "Copiar texto": `parteComoTexto`, ready to paste in WhatsApp or Telegram;
  - "PDF": `exportParteDisponibilidadPDF` in `pdfExport.js`. It uses the same header as the dashboard PDF and the motivos go without emojis.
  - "Enviar a Telegram": only for `admin`, `ejecutivo`, `presidente` and `presidente_categoria`. It asks for confirmation and then sends the parte to the club group through `database.sendTelegram`. The parte sent to the group is always built with `detalleLesion: false`, even when an admin sends it, so it never carries the injury type.
  - "Volver a la jornada" reopens the detail.
- **Automatic send when a jornada is created**: the "Nueva Jornada" form shows the checkbox "Enviar el parte de disponibilidad al grupo de Telegram" to the same roles. It starts checked when the jornada date is today or later (local time), so loading past jornadas does not post to the group. After the jornada is created, `PartidosTab` re-reads the jornadas (suspensions need the full calendar, including the new one), builds the parte with the creator's categories and `detalleLesion: false`, and sends it. If the send fails, the jornada stays created and a toast says it can be resent from the jornada detail.

### Telegram

Bot that posts to the club's Telegram group. Shared code is in `supabase/functions/_shared/telegram.ts`: it sends HTML with `parse_mode`, escapes text and splits messages longer than 4000 characters by line. The bot token and the group id are function secrets (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`) and never reach the repo or the frontend.

**`send-telegram` Edge Function** (JWT verified):
- Checks the caller's role in `user_permissions`. Only `admin`, `ejecutivo`, `presidente` and `presidente_categoria` can send; any other role gets 403.
- Sends `{ html }` to the group (20 000 characters max). The function only checks the role: what the message says is up to the caller. That is why the parte strips the injury type in the client.
- Long messages go out in several parts. Sending is not atomic: if one part fails, the earlier ones were already sent.
- Logs `telegram_envio` in `activity_log`, with the first line of the message.
- Called through `database.sendTelegram(html)`. `textoATelegramHTML` (in `textUtils.js`) converts the WhatsApp-style `*bold*` text to Telegram HTML.

**`weekly-digest` Edge Function** (Monday weekly summary):
- **Trigger**: called by `pg_cron` on Mondays at 08:00 Uruguay time (migration `20261125_cron_weekly_digest.sql`), with the same `x-cron-secret` and Vault secrets as the SND check.
- **Toggle**: it only sends when `app_settings.telegram_digest_enabled = 'true'`. The setting starts off, and admins switch it in Configuración → "Resumen semanal por Telegram".
- **Content**:
  - ficha médica expired or expiring in 30 days, per category (3era–7ma), with names and dates; players without a ficha are only counted;
  - weekly totals of the automatic SND check, plus the nights with nothing pending and the runs that failed (a week with no rows shows "no corrió");
  - active injuries whose estimated return already passed, without the injury type;
  - change requests pending for 7 days or more;
  - inventory items with `quantity <= min_stock`.
  
  Suspensions are left out: they are computed in the frontend and go in the parte pre-jornada.
- **Activity log**: logs `telegram_resumen`.
- **Preview**: `?preview=1` returns the HTML without sending or logging.

**`parte-semanal` Edge Function** (Wednesday parte):
- **Trigger**: called by `pg_cron` on Wednesdays at 12:59 Uruguay time (15:59 UTC, migration `20261125_cron_parte_semanal.sql`), with the same `x-cron-secret` and Vault secrets as `weekly-digest`.
- **Toggle**: it only sends when `app_settings.parte_semanal_enabled = 'true'`. The setting starts on, and admins switch it in Configuración → "Parte semanal por Telegram".
- **Content**: the same text as the bot's `/parte` (it reuses `proximaJornada` and `parte` from `telegram-bot/comandos.ts`), for every category with a pending partido in the next jornada and without the injury type. When there is no next jornada it sends "No hay siguiente partido cargado en la app."
- **Activity log**: logs `telegram_parte_auto` (`hay_jornada`, `jornada_id`).
- **Preview**: `?preview=1` returns the HTML without sending or logging.
- Changes to `/parte` in `comandos.ts` also change this message: redeploy both functions.

**`fichas-cambios` Edge Function** (daily ficha changes):
- **Trigger**: called by `pg_cron` every day at 06:00 Uruguay time (09:00 UTC, migration `20261125_cron_fichas_cambios.sql`), after the `fichas-snd` batches (03:00–05:40), with the same `x-cron-secret` and Vault secrets as `weekly-digest`.
- **Toggle**: it only sends when `app_settings.telegram_fichas_cambios_enabled = 'true'`. The setting starts on, and admins switch it in Configuración → "Cambios de fichas médicas por Telegram".
- **Content**: the `ficha_medica_hasta` changes that `refresh-fichas-medicas` wrote to `player_history` (`changed_by = 'Sistema (SND automático)'`) in the last 12 hours, grouped by category, as "old date → new date" ("sin ficha" when empty). A player changed more than once shows the first and the last date. Hidden players are left out. Manual changes from the app are not included.
- **No changes**: it sends nothing.
- **Activity log**: logs `telegram_fichas_cambios` (`cambios`).
- **Preview**: `?preview=1` returns the HTML (or `html: null`) without sending or logging.

**`telegram-bot` Edge Function** (query bot, `--no-verify-jwt`):
- **Webhook**: Telegram calls it for every message sent to the bot. It only runs when the `X-Telegram-Bot-Api-Secret-Token` header matches the `TELEGRAM_WEBHOOK_SECRET` secret (registered with `setWebhook`). It always answers 200, so Telegram doesn't retry.
- **Where it answers**:
  - private chats;
  - the **club group**, only when the chat id equals `TELEGRAM_CHAT_ID`, the same group `send-telegram` posts to. Other groups are ignored.

  In the group:
  - it only handles commands meant for this bot. Plain chat and `/cmd@otherbot` are ignored; the bot's username comes from the optional `TELEGRAM_BOT_USERNAME` secret, which `npm run telegram:setup` loads;
  - it replies quoting the user's message;
  - unlinked users get a one-line hint to link from the app;
  - `/vincular` is refused, and a code posted there is voided immediately;
  - unknown commands (e.g. from other bots) are ignored silently.

  ⚠️ In the group, **everyone sees the answer**, including data about minors. Each answer still follows the asking user's permissions.
- **Linked users only**: a message is answered only if `user_permissions.telegram_user_id` matches the sender's Telegram id. To link: the header button **Bot de Telegram** (`TelegramVinculoPanel`, every dashboard user except `finanzas`) calls the `generar_codigo_telegram()` RPC. The RPC returns a one-time 8-character hex code valid for 10 minutes. The user sends `/vincular <código>` to the bot, or opens `t.me/<bot>?start=<código>` when `VITE_TELEGRAM_BOT_USERNAME` is set. One Telegram account links to a single app user, so linking again moves it. Once linked, the panel shows example commands (tap to copy) and, with `VITE_TELEGRAM_BOT_USERNAME`, an **Abrir el bot** link (`t.me/<bot>`). "Desvincular" calls `desvincular_telegram()`. Both RPCs are `SECURITY DEFINER`, because only admins can update `user_permissions` (migration `20261127_telegram_bot_consultas.sql`; only the SHA-256 of the code is stored, so admins reading `user_permissions` can't use someone else's code).
- **Permissions**: the function uses the service-role client, so `telegram-bot/comandos.ts` applies the app's rules itself:
  - player commands need `can_access_players` and only show the user's categories (same rule as the `players` RLS: admin or empty `categoria` = all);
  - partido commands need `can_view_partidos`;
  - `/fichas` needs `can_access_widgets` plus a FichaMedicaWidget role;
  - `/tareas` needs `can_access_tareas`;
  - `finanzas` is always refused;
  - the injury type is shown only to admins;
  - document, viático, celular and representante (`/jugador`, `/ficha`) are answered **only in private chats**. In the group, `/jugador` leaves them out and `/ficha` asks to be sent by private message. The viático line also needs `can_access_viatico`.
- **Player photos** (`/jugador` and `/ficha` only): when `app_settings.jugadores_fotos_enabled = 'true'` and at least one matched player has `foto_path`, the answer becomes one message per player, in order: the photo (downloaded from `player-photos` with the service role and sent with `sendPhoto`) with that player's block as caption. A block longer than Telegram's 1024-character caption goes as the name caption plus a separate text message (`planFoto`). Players without a photo get a text message. The group footer goes at the end of the last message. If a photo can't be downloaded or sent, that block goes as text. `foto_path` is read in a separate query that tolerates errors, so `/jugador` keeps working without the column. Photos also go to the group with `/jugador` (`/ficha` stays private-only). The `telegram_consulta` log adds `fotos` (how many were sent). Every other command is unchanged.
- **Menu order**: `/pregunta` first, then `/ayuda`, then the rest in `COMANDOS` order (`ORDEN_MENU` / `ordenMenu()` in `logica.ts`). Both the Telegram menu (`npm run telegram:setup -- --solo-comandos`) and `/ayuda` use it. The script writes the menu to `default`, `all_private_chats` and `all_group_chats`, plus `chat` and `chat_administrators` of the club group when `TELEGRAM_CHAT_ID` is set, and deletes `all_chat_administrators`. Telegram shows the most specific scope, so a stale menu there would hide the new one. `--estado` lists each scope's count and first command.
- **Missing argument (ForceReply)**: tapping a command in Telegram's menu sends it without arguments. For the commands that need one (`PIDE_DATO`: `/nacidos`, `/categoria`, `/jugador`, `/ficha`, `/contra`, `/pregunta`), an empty command gets the reply "✍️ /comando: <pregunta>" with `force_reply` (`selective`, with an example as placeholder; in the group it replies to the user's message, so only that user gets the reply box). The user's reply to that message is processed as `/comando <reply>` (`comandoDesdeRespuesta`, keyed on the message coming from the bot's own id, the number before `:` in `TELEGRAM_BOT_TOKEN`). Nothing is stored, and the empty-command prompt is not logged. Commands with an optional argument still answer directly.
- **`/pregunta <texto>` (AI search, Claude Haiku 5.5)**: natural-language player searches ("jugadores con más de 7 amarillas", "nacidos entre enero y junio de 2009"). The model only translates the question into a filter: one Messages API call with structured outputs (`output_config.format` = `ESQUEMA_RESPUESTA_IA`, effort `low`). The schema has no union types and no optional fields, which keeps it under structured outputs' limits of 16 unions and 24 optional fields. "No value" is a sentinel that `validarFiltro` turns into null: `-1` for numbers, `""` for text and dates, `"cualquiera"` for yes/no fields, `"ninguna"`/`"ninguno"` for enums in `telegram-bot/pregunta.ts`. It never sees data and has no tools. `filtros.ts` (pure, tested) validates the filter against a whitelist and the user's permissions, then applies it in code.
  - **Who**: roles `admin`, `ejecutivo`, `presidente` (not `presidente_categoria`) with `can_access_players`. It works in private chats and in the group.
  - **Filters**:
    - player: nombre (same match as `/jugador`: word prefix, ignoring accents, on `name` or `name_visual`), categoría, categoría de juego, posición, birth (years, month range, date range), edad, cumpleaños (month), estado, departamento, casita, vianda;
    - ficha médica (vencida / por vencer / sin ficha), only for the roles that see fichas;
    - statistics of the year (or another year): goles, amarillas, rojas, minutos, convocatorias, titular, suspended today. These need `can_view_partidos`; they come from `getEstadisticasJugadores` and `getCurrentSuspensionsByCategory`, summing every category played;
    - viático: the total that is paid (= `montoViatico` of the Tesorero/Finanzas export: viático + complemento efectivo; a contract counts 0 and a caso especial its base complemento), viático, complemento, contrato, caso especial. Private chats only, and only with `can_access_viatico`.
    - Injuries are not supported.
  - **Defaults**: current year, active players only unless other states are asked for, at most 30 results ("y N más"), sorted by the filtered value (alphabetical when there is none). Sorting from highest to lowest by goles, amarillas or rojas with no range ("con más goles") implies at least 1, so players with 0 are left out. Partidos, titularidades and minutos still include players with 0. The answer starts with the criterion it applied.
  - **Answers it refuses**: opinion questions, injuries, calculations or anything outside the filters. The bot says it can't answer and shows examples.
  - **Controls**: `app_settings.bot_ia_enabled` (Configuración → "Preguntas con IA en el bot", starts off) and `bot_ia_limite_diario` (default 30 per user per day, counted from `telegram_pregunta` rows since 00:00 Uruguay time).
  - **Setup**: the `ANTHROPIC_API_KEY` function secret, from a platform.claude.com account with prepaid credit. The Claude Pro subscription does not include API access. About USD 0.001 per question.
  - **Activity log**: `telegram_pregunta` (question, validated filter, result count, input/output tokens, chat, model). It replaces `telegram_consulta` for this command.
- **Commands** (plain parsing in `telegram-bot/logica.ts`, tested with Vitest; categories accept `5ta`, `5`, `quinta`, `sub16`…):

  | Command | Answer |
  |---|---|
  | `/nacidos <año> [cat]` | Players born that year, grouped by category |
  | `/categoria <cat>` | Active roster, with position and birth year |
  | `/jugador <nombre>` | Player profile (accent-insensitive search): category, position, age, viático, celular and representante (`-` when empty), status, active injury, and the year's call-ups, goals and cards. Viático follows the app (`montoViatico` / `calculateTotal`): viático + complemento efectivo (with the breakdown and a temporary override note), `Contrato`, or `Contrato + Complemento $ X` for a caso especial (`incluir_viatico_export`, with the base complemento, as paid in the Tesorero / Finanzas export) |
  | `/ficha <nombre>` | Everything in `/jugador`, plus the document (label from `tipo_documento`: Cédula / Pasaporte / Documento), the ficha médica and the minutes played this year (`minutosJugados` = `calcMinutos`, only partidos with `duracion`). Private chats only. Aliases: `/jugador_completo`, `/jugador-completo` (the command name accepts `-`, turned into `_`) |
  | `/lesionados [cat]` | Open injuries, flagging an overdue estimated return |
  | `/cumples` | Birthdays in the next 7 days |
  | `/proximo [cat]` | Next jornada with the partidos still to play |
  | `/parte [cat]` | Parte de disponibilidad of the next jornada (same jornada as `/proximo`, only its partidos still to play), with the app's own code: `buildParteDisponibilidad` + `parteComoTexto` + `textoATelegramHTML`, over the full jornadas payload (same `select` as `database.getJornadas`), active non-hidden players, open injuries and `app_settings`. The jornada is the next one with partidos still to play **in the user's categories** (`user_permissions.categoria`, as `ParteDisponibilidadModal` passes them, or the requested one), and only those categories are listed; players are limited like the `players` RLS (their categories or present in a planilla); injuries are ordered like `getInjuries` (newest first). The injury type only for an admin in a private chat; in the group never, like the parte the app sends. Needs `can_view_partidos`; in the group only `ROLES_TELEGRAM` (the roles that can send the parte from the app), the rest are told to ask in private |
  | `/resultado [cat]` | Last jornada with a result, with scorers |
  | `/contra <rival>` | G/E/P and goals per category against that rival, plus the last 6 jornadas |
  | `/goleadores [cat] [año]` | Top scorers of the year |
  | `/tarjetas [cat] [año]` | Yellow and red cards of the year |
  | `/minutos [cat] [año]` | Players ordered by minutes played in the year, with partidos as titular and as suplente, using the app's `getEstadisticasJugadores`, the same per-player stats as the Estadísticas tables. Only partidos with `duracion` have minutes; in those, suplente counts only partidos where the player came in, and in partidos without `duracion` every call-up to the bench counts. Only the user's categories (`categoriasVisibles`, like Estadísticas); asking for another one is rejected. With a category, the whole list plus a "Sin minutos cargados" line; without one, the top 5 of each category. Ties: more titular, then name. Alias: `/minuto`. Needs `can_view_partidos` |
  | `/fichas [cat]` | Fichas médicas expired, expiring within 30 days, or missing |
  | `/tareas` | Open tareas by estado and prioridad |
  | `/ayuda` | Only the commands the user can use |

  **Shared app code**: `/parte` imports `supabase/functions/_shared/app/*.js`, verbatim copies of `src/utils` modules (`constants`, `dateUtils`, `ageEligibility`, `suspensions`, `playerStats`, `disponibilidad`, `textUtils`; their relative imports carry the `.js` extension so Deno resolves them). `npm run sync:shared` (`scripts/sync-shared.mjs`) regenerates them, and `src/utils/sharedSync.test.js` fails in CI when a copy is stale. `/minutos` also uses them (`playerStats.getEstadisticasJugadores`). Suspensions and yellow-card counts (`/suspendidos`, `/amarillas`) can reuse the same modules but are not offered yet.
- **Setup script** (`scripts/telegram-setup.mjs`, `npm run telegram:setup`): asks for the bot token and the webhook secret, or reads them from `TELEGRAM_BOT_TOKEN` / `TELEGRAM_WEBHOOK_SECRET`, without printing or saving them. If the secret is left empty, it generates a new one and loads it with `supabase secrets set --project-ref`. The project comes from `supabase/.temp/project-ref`, or is asked for. Then it:
  - shows the bot's `@username`;
  - registers the webhook, `TELEGRAM_BOT_USERNAME` and the command menu, built from `COMANDOS` in `logica.ts` so it matches the bot. `setMyCommands` writes `default`, `all_private_chats` and `all_group_chats`, plus `chat` and `chat_administrators` of the club group when `TELEGRAM_CHAT_ID` is set. It deletes `all_chat_administrators` and the `language_code: es` menus, which would otherwise hide it. A failure in one scope (wrong group id, bot not in the group) is reported without stopping;
  - shows `getWebhookInfo` and, for each scope, `getMyCommands` (count and first command);
  - checks that the function rejects a request without the secret.

  Options, one at a time: `--estado` (read-only), `--solo-comandos` (after adding a command), `--nuevo-secreto` (rotates the secret), `--apagar` (`deleteWebhook`). Unknown options are rejected. Needs Node ≥ 22.18, because it imports the `.ts` file directly.
- **Activity log**: every query logs `telegram_consulta` (the command, up to 100 characters of arguments and `chat`: `grupo` or `privado`). Linking and unlinking log `telegram_vinculo` (`details.vinculado` true/false).
- **Not covered**: the bot ignores the `app_settings` tab toggles (e.g. `estadisticas_tab_enabled`): `/goleadores`, `/tarjetas`, `/minutos` and `/contra` only need `can_view_partidos`, since the same data is visible in Partidos. Queries aren't paginated (PostgREST returns at most 1000 rows).

### Dashboard PDF Export

Generate a PDF report snapshot of the dashboard widgets for sharing in meetings without app access.

- **`src/utils/pdfExport.js`**: Utility using `jspdf` + `jspdf-autotable` (named import `autoTable`).
- **Header**: Club Atlético Peñarol branding with institutional colors (yellow `#D4A017` + dark gray `#1F2937`).
- **Report sections**: Jugadores Lesionados, Fichas Médicas (vencidas/por vencer), Cumpleaños Próximos, Distribución por Categoría.
- **Category scoping**: Respects `currentUser.categoria` to filter data.
- **Trigger**: "Exportar PDF" button (`FileDown` icon) on `OverviewTab`.
- **Output filename**: `Reporte-Dashboard-DD-MM-YYYY.pdf`.

### Dark Mode

Class-based dark theme with user preference persistence.

- **`src/context/DarkModeContext.jsx`**: React Context + Provider managing `dark` boolean state. Persists to `localStorage` under key `cap-dark-mode`. **Dark mode is on by default**: when the key isn't set, the app starts dark. Toggles `dark` class on `document.documentElement`.
- **`tailwind.config.js`**: `darkMode: 'class'` config entry.
- **Toggle**: Moon/Sun button in the nav bars of `AdminDashboard` and `EmployeeView` using `useDarkMode()` hook.
- **`src/index.css`**: Global CSS overrides in `@layer base` for dark mode:
  - Backgrounds (`bg-white` → slate-800, `bg-gray-50` → slate-900, etc.)
  - Text colors (`text-gray-*` → slate equivalents)
  - Borders (`border-gray-*`, plus colored variants like orange, red, yellow, blue, green, zinc)
  - Gradient stops (gray and colored `-50` variants)
  - Colored badge backgrounds and text (`-50`, `-100` bg variants; `-700/-800` text → `-400`)
  - Form controls (input, select, textarea)
  - Recharts SVG text, grid lines, tooltip
  - Scrollbar styling (webkit)
  - Group-hover and hover states
- **Transitions**: Smooth CSS transitions (0.2s for background/border, 0.15s for color).
- **Gotcha**: the `index.css` overrides (e.g. `.dark .bg-amber-50`, `.dark .text-gray-900`) come after `@tailwind utilities` with the same specificity as `dark:` variants, so a `dark:` class on an overridden utility loses. Use the `!` modifier (`dark:!bg-black`, as in TesoreroTab's sin-cuenta warnings) or avoid the overridden class (`text-black` instead of `text-gray-900` on yellow labels, as in PartidoDetailView).
- **Chart palettes**: `useChartPalette()` swaps the player-comparison series colors in dark mode (the near-black series becomes a light neutral).

### Responsive / Mobile Optimizations

Optimized layouts for small screens across tabs, modals, and forms.

- **AdminDashboard**: On mobile (`< sm`), horizontal tab bar is hidden; replaced by hamburger icon + active tab label in the nav bar that opens a slide-in drawer for navigation. The account actions (dark mode, password, Telegram, logout) live in the drawer's Cuenta section, so the nav bar fits on 360 px screens.
- **AdminDashboard**: magnifier button in the mobile nav bar jumps to the Jugadores search (see §5).
- **PlayersTab**: below `sm`, cards (`PlayerMobileCard`) instead of the table, with an "Ordenar…" selector and "Todos (N)" select-all.
- **PlayersTabViatico**: Sticky Nombre column on horizontal scroll.
- **FinanzasTab**: expandable cards, collapsible filters/sort and short export labels on mobile.
- **PlayerForm**: responsive padding, the stats summary in a 3-column grid (5 across from `sm`), and `min-w-0` grids so nothing overflows horizontally; the Historial de Partidos rows become cards.
- **DirigentesTab / ComisionesTab**: Sticky Nombre column with text truncation on mobile; tap to expand.
- **PartidosTab**: "Nueva Jornada" button label collapses to "Nueva" on small screens; below `lg` jornadas are shown as cards instead of the table.
- **TorneoDetailView**: "Excel Jugadores" and "Exportar PDF" buttons stack below the torneo title on mobile (`flex-col sm:flex-row`); title scales to `text-2xl` on mobile, `text-3xl` on sm+.
- **TorneosTab**: Clicking the torneo name in the table opens `TorneoDetailView` (same as the info icon), with hover underline + purple color to indicate the link.
- **Estadísticas Jugadores**: compare view and the ficha's *Cruces con el contexto* tables switch to stacked cards below `sm` (see §6 Estadísticas Jugadores).
- **Forms and modals**: Responsive padding (`px-4 sm:px-6 lg:px-8`), vertical scroll only within modals (`90dvh`, no horizontal scroll, body scroll locked). `index.css` removes the native iOS min-width of date inputs (and gives empty ones a minimum height) so they don't overflow.

### Low-Stock Alerts

`database.checkLowStock()` returns the inventory items where `quantity <= min_stock` (filtered in JS, because PostgREST cannot compare two columns).

### Activity Log

Admin-only **Actividad** tab (`ActivityLogTab`) showing a single timeline built from three sources:

| Source | Event types |
|--------|-------------|
| `activity_log` | `login` (App.jsx, on admin login), `permission_change` (`database.updateUserPermissions`), `bulk_approve` / `bulk_reject` (ChangeRequestsTab), `import_cuentas_viatico` (PlayersTabViatico, after a Google Form import), `import_planilla_comet` (PartidoDetailView, when a partido saved from a COMET import; the bulk import adds `masivo: true` and `archivo`, the automatic load also adds `automatico: true`, and the historical import adds `historico: true`), `ajuste_suspension` (PartidoDetailView, manual suspension adjustment), `ficha_medica_auto` (`refresh-fichas-medicas` Edge Function, nightly SND check: counts plus the detail per player), `telegram_envio` (`send-telegram`), `telegram_resumen` (`weekly-digest`), `telegram_parte_auto` (`parte-semanal`), `telegram_fichas_cambios` (`fichas-cambios`), `player_photo_uploaded` / `player_photo_removed` (`database.uploadPlayerPhoto` / `removePlayerPhoto`), `acceso_publico` (ConfiguracionTab, when a public-access toggle changes), `telegram_consulta` / `telegram_vinculo` / `telegram_pregunta` (`telegram-bot`) |
| `player_history` | `field_change` — audited player field changes (see §4 Audit-Tracked Player Fields) |
| `player_change_requests` (status ≠ `pending`) | `approved` / `rejected` solicitudes, with the new viático/complemento/contrato values |

Type filter chips group related types (`FILTER_GROUPS`): Inicio de sesión, Campos de jugador, Fotos de jugador (subida + quitada), Solicitudes (aprobada + rechazada), Operaciones masivas, Permisos, Importaciones (cuentas + COMET), Suspensiones, Fichas SND, Telegram (envíos: `telegram_envio`, `telegram_resumen`, `telegram_parte_auto`, `telegram_fichas_cambios`) and Bot de Telegram (`telegram_consulta`, `telegram_pregunta`, `telegram_vinculo`). All are active by default; with every chip active, clicking one keeps only that group, after that clicks toggle groups, and removing the last one goes back to all. "Limpiar filtros" resets everything.

New auditable actions call `database.logActivity(actionType, performedBy, targetType, targetId, details)` fire-and-forget and need a label/badge entry in `ActivityLogTab` and a place in one of its `FILTER_GROUPS` (otherwise they have no chip).

- **Paging**: loads 50 rows per source, newest first, and a **Cargar más** button fetches the next 50 from each source that still has rows. Because the sources cover different time spans, only events at or above the newest "oldest loaded" timestamp among sources that still have more rows are shown, so the merged list is always in strict time order. Events are de-duplicated by id across pages.
- **Filters** run in the database, not on the loaded rows: type chips (a source with no selected types is not queried), user (`performed_by` / `changed_by` / `reviewed_by`) and Desde/hasta dates (local days converted to timestamps). Changing a filter reloads from the first page. The user dropdown lists every `user_permissions` email plus any performer seen in the loaded events (e.g. `Unknown`, ex-users).
- Database methods: `getActivityLog`, `getPlayerHistoryAll`, `getResolvedChangeRequests`, all taking `{ limit, offset, fromDate, toDate, performer }` plus `actionTypes` / `statuses` respectively.

### In-App Notification Center

A unified notification hub accessible from a bell icon in the nav bar of both `AdminDashboard` and `EmployeeView`.

- **Notification types**:
  - **Cumpleaños** — upcoming birthdays for players and dirigentes within 7 days.
  - **Fichas Médicas** — players with expired or expiring-soon (≤ 30 days) sports medical licenses.
  - **Solicitudes pendientes** — pending financial change requests awaiting approval.
  - **Lesiones activas** — players currently injured.
- **Severity styling**: border colors — red (crítico), orange (advertencia), yellow (info) — with unread dot indicators.
- **Read/unread tracking**: persisted to `localStorage`; "Marcar todas como leídas" button clears all.
- **Direct navigation**: clicking a notification switches to the relevant tab.
- **Permissions**: Admins see all four types filtered by their `categoria`; Funcionarios only see cumpleaños.
- **Dark mode**: styles applied via `.notification-panel` class in `index.css`.

### Admin User Management

Full CRUD for admin-level users managed from `ConfiguracionTab`. See [Admin User Invite Flow](#admin-user-invite-flow) for the invite sequence.

**Database methods (`database.js`):**

| Method | Description |
|--------|-------------|
| `listUserPermissions()` | Returns all rows in `user_permissions` ordered by email |
| `inviteUser(email, role, permissions)` | Calls the `invite-user` Edge Function; returns `{ invite_link, user_id }` |
| `generatePasswordResetLink(email)` | Calls the `reset-password-link` Edge Function; returns `{ reset_link }` |
| `changePassword(email, currentPassword, newPassword)` | Re-verifies the current password, then updates it for the logged-in user via `supabase.auth.updateUser` |
| `updateUserPermissions(email, updates)` | Updates role and permission flags for an existing user |
| `deleteUserPermissions(email)` | Removes the user's `user_permissions` row (revokes dashboard access) |

**Supabase Edge Functions:**

| Function | Description |
|----------|-------------|
| `invite-user` | Verifies caller is admin, calls `auth.admin.generateLink({ type: 'invite' })`, upserts `user_permissions`, returns `invite_link` |
| `reset-password-link` | Verifies caller is admin, calls `auth.admin.generateLink({ type: 'recovery' })`, returns a hash-fragment `reset_link` (24h expiry) — does not send an email |
| `validate-employee` | Validates funcionario credentials and returns `{ employee, distributions, inventory }`. Rejects the call when `login_funcionarios_enabled` is off |
| `validate-player` | Looks up player by `gov_id`, returns `{ id, name }` + `already_submitted` flag (checks `player_questionnaire` table). Rejects the call when `portal_jugador_enabled` is off. Deployed with `--no-verify-jwt`. |
| `check-ficha-medica` | Proxies to SND API to retrieve sports medical license records by document number. Admin only (`requireRole`) |
| `send-telegram`, `weekly-digest`, `parte-semanal`, `fichas-cambios`, `refresh-fichas-medicas`, `telegram-bot` | See §6 Telegram and Ficha Médica SND Integration |

`_shared/auth.ts` holds `requireRole(req, roles)` (validates the session with `auth.getUser()` and the role in `user_permissions`; the anon key is also a valid JWT, so the gateway's JWT check alone does not prove there is a logged-in user) and `publicFeatureEnabled(admin, key)`. Used by `check-ficha-medica`, `send-telegram`, `validate-employee` and `validate-player`.

### Campeonato Juvenil — Partidos Module

Manages the internal youth football championship (Apertura / Clausura, round-robin format).

**Categories participating:** `4ta`, `5ta`, `S16`, `6ta`, `7ma`

#### Jornada management

A "Jornada" groups 5 matches (one per category) played on the same date against the same rival. **Semifinal** and **Final** jornadas (`JORNADAS_UNA_CATEGORIA`) are the exception: each one has a single partido, because in the playoffs each category plays on its own, often on the same day as others but against different rivals. Several categories in finals on the same day = one jornada per category, each with its rival.

**Creating a jornada** — user selects:
- Rival (from the `rivales` catalog)
- Fecha
- Fase (Apertura / Clausura). Not asked for Semifinal / Final: they belong to neither phase and are saved with `fase = null` (also when editing one)
- Número de jornada (`1`–`15`, `Semifinal`, `Final`)
- For Semifinal / Final only: **Categoría** (one of `CATEGORIAS_PARTIDO`, required). The button reads "Crear Jornada (1 partido)".
- Escenario base (Local / Visitante / Neutral)

The partidos are built by `armarPartidosJornada` (`utils/jornadas.js`) and inserted by `database.addJornada(jornadaData, escenarioBase, { categoria })`.

**Editing a jornada** — same fields except escenario and categoría (existing partidos are not recreated, added or removed).

In a regular jornada the escenario is automatically derived per category (`escenarioDeCategoria`):

| Escenario base | 4ta | 5ta | S16 | 6ta | 7ma |
|----------------|-----|-----|-----|-----|-----|
| Local | Local | Local | Local | Visitante | Visitante |
| Visitante | Visitante | Visitante | Visitante | Local | Local |
| Neutral | Neutral | Neutral | Neutral | Neutral | Neutral |

In a Semifinal / Final the chosen escenario applies as is (no inversion for 6ta/7ma).

Default césped: `Sintético` for Local matches, `Natural` for Visitante and Neutral. The cancha field is only for Local.

#### Individual partido editing

Each of the 5 partidos in a jornada is edited independently via `PartidoForm`:
- **Titulares**: up to 11 slots, each with a player dropdown (filtered by category) + position dropdown. Positions are never filled in automatically (the shirt number doesn't always match the position played). Choosing a position immediately moves the player to their place in the formation order (`POSICIONES_PARTIDO`: Arquero, Lateral derecho, Zaguero derecho, Zaguero izquierdo, Lateral izquierdo, Volante defensivo ×2, Extremo derecho, Volante ofensivo, Extremo izquierdo, Delantero centro). The sort is stable, so repeated positions keep their relative order; players without a position go after those with one, and empty slots go last. The saved `orden` follows this order. Clearing the slot (X) also clears its position.
- **Suplentes**: up to 10 slots, player dropdown only
- **Category filter**: defaults to the partido's own category; can be expanded to include other categories (e.g. 3era, 5ta playing up in 4ta). Players from other categories are labeled with their category in parentheses.
- **Resultado**: always displayed as Peñarol (left) vs. Rival (right), regardless of escenario. Inputs bind to `goles_local`/`goles_visitante` correctly based on escenario (Neutral like Local).
- **COMET import on a Neutral partido**: the report always puts Peñarol on one side; the import keeps `Neutral` and stores CAP's goals in `goles_local`.
- **Comentario**: optional freetext field for match notes.
- Duplicate player prevention: a player already picked in any titular or suplente slot is removed from the other slots' dropdowns (and comes back when that slot is cleared).
- **Who is offered**: only active players of the enabled categories who are **not over-age** for the match category (see §6 Age Eligibility). Suspended players are still listed but disabled, so the reason is visible. A player whose SND ficha médica is missing or expired on the partido's `fecha` (`isFichaVencida`) is marked `🩺 … — FICHA VENCIDA` in the dropdowns, and the convocados in that situation are listed in an amber box above the lineup. This warns but does not block. A player already saved in a slot who falls outside these filters stays visible in that slot only.
- After saving, the modal returns automatically to the jornada detail view with refreshed data.

#### Result display

`PartidoDetailView` shows a color-coded badge per partido:
- 🟢 Green — Peñarol won
- 🔴 Red — Peñarol lost
- ⚫ Gray — draw
- No badge — match not yet played

#### Lista view (PartidosTab)

A year filter dropdown (defaults to current year) scopes all jornadas to the selected year in both list and calendar views.

The default list view shows a table with columns: N° · Fase · Fecha · Rival · Pts · Torneo · one column per category (4ta · 5ta · S16 · 6ta · 7ma) · Acciones. Below `lg`, each jornada is a card instead.

**Pts** (tooltip "Puntos") is CAP's total for the jornada (3 per win, 1 per draw, every category added up) over the possible points: `X/15` in a regular jornada, `X/3` in a single-category Semifinal / Final. Green above 10/15 of the possible points, red below 7/15, and `—` when no score is loaded yet. The default order puts Semifinal and Final after jornada 15; several Semifinales (or Finales) go by date, and on the same date by categoría (4ta, 5ta, S16, 6ta, 7ma). TorneoDetailView uses the same order.

Each category cell displays:
- **Escenario badge** — Local (green), Visitante (blue) or Neutral (purple); `—` when the jornada has no partido of that category (Semifinal / Final)
- **Result circle** — only shown when a result has been recorded:
  - 🟢 **G** (green) — Ganamos
  - 🔴 **P** (red) — Perdimos
  - ⚫ **E** (gray) — Empate

#### Calendar view

`PartidosTab` has a **Lista / Calendario** toggle. The calendar (`CalendarioView`) also appears on the home page (OverviewTab) for users with `can_view_partidos`.

- Default view: current month
- Toggle to week view
- Each day cell shows: rival name + 5 colored dots (one per category in order: 4ta · 5ta · S16 · 6ta · 7ma)
  - 🟢 Green = win, 🔴 Red = loss, ⚫ Gray = draw, ⬜ Light gray = no result
- Clicking a jornada opens `PartidoDetailView` (edit capability respects `can_edit_partidos`)

#### Rivals management

- Separate "Rivales" tab (CRUD)
- Supports **Excel bulk import**: upload a `.xlsx` file with rival names in column A (row 1 is always skipped as header); a preview panel shows new vs. already-existing rivals before confirming

---

### Tareas (Task Management)

A JIRA-like task management module gated behind the `can_access_tareas` permission. All users with the permission have full read + write access. Deleting tasks additionally requires the `can_delete_tareas` permission (default: false) — the trash icon is hidden when absent.

#### Data model

**`sprints` table**
| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `nombre` | text | Auto-generated label, e.g. `"Semana 24 Mar – 30 Mar"` |
| `fecha_inicio` | date | UNIQUE constraint — used as upsert conflict key |
| `fecha_fin` | date | |
| `created_at` | timestamptz | |

**`tareas` table**
| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `titulo` | text NOT NULL | |
| `descripcion` | text | nullable |
| `prioridad` | text | `'Urgente'` \| `'Muy Alta'` \| `'Alta'` \| `'Media'` \| `'Baja'` (default `'Media'`) |
| `estado` | text | `'Sin Asignar'` \| `'Sin Comenzar'` \| `'En Progreso'` \| `'Completado'` (default `'Sin Asignar'`) |
| `asignado_tipo` | text | `'dirigente'` \| `'funcionario'` \| NULL |
| `asignado_id` | uuid | FK to `dirigentes.id` or `employees.id` (denormalized — no DB FK constraint) |
| `asignado_nombre` | text | Denormalized name for display performance |
| `fecha_estimada_completo` | date | nullable |
| `sprint_id` | uuid FK → sprints | ON DELETE SET NULL |
| `created_at` | timestamptz | |
| `updated_at` | timestamptz | Auto-updated by `tareas_updated_at` trigger |

Both tables have RLS enabled with permissive read + write policies for `authenticated` users.

#### Sprints

- **Active sprint** — the sprint whose `fecha_inicio ≤ today ≤ fecha_fin`. Computed client-side; no `is_active` DB column.
- **Auto-creation** — on `TareasTab` mount, `database.getOrCreateCurrentSprint()` upserts the sprint for the current Monday–Sunday week (locale label in `es-UY`). Because `fecha_inicio` has a UNIQUE constraint, concurrent calls are idempotent.
- **Manual creation** — via the "Gestionar Sprints" panel: user picks a date range; the name is auto-generated from the dates.
- **Rollover** — per-sprint button in the sprint panel. Moves all non-`Completado` tasks from a sprint to the next sprint chronologically. If no next sprint exists, one is auto-created for the week following the source sprint's `fecha_fin`.
- Sprint selector in the tab header marks the active sprint with ★.

#### Views

**Kanban** (default)
- 4 columns in left-to-right order: Sin Asignar · Sin Comenzar · En Progreso · Completado
- Column header colors: gray / purple / amber / green
- Within each column, tasks sort by priority descending: Urgente → Muy Alta → Alta → Media → Baja
- HTML5 drag & drop (`draggable` + `onDragStart`/`onDragOver`/`onDrop`) — no library
- Optimistic UI: status updates locally before the DB write; rolls back on error

**List**
- Table columns: Título · Prioridad · Estado · Asignado a · Fecha estimada · Sprint · Acciones
- Overdue tasks (fecha_estimada < today and not Completado) shown in red

#### Task cards (Kanban)
- Title, truncated description (2 lines max), priority badge (Urgente=purple, Muy Alta=orange, Alta=red, Media=yellow, Baja=green), assignee name, due date
- Clicking the task title opens the TareaForm edit modal (same UX as clicking a player name in PlayersTab)
- Overdue date shown in red with "— vencida" suffix
- Edit (pencil) and Delete (trash) icon buttons

#### Filter & state persistence
URL params (prefix `tk_`) survive navigation:
| Param | Values | Default |
|-------|--------|---------|
| `tk_sprint` | sprint UUID | auto-set to active sprint on mount |
| `tk_view` | `kanban` \| `list` | `kanban` |
| `tk_search` | string | — |
| `tk_asignado` | assignee UUID \| `__sin_asignar__` | — |

Search matches on título, descripción, and asignado_nombre.

**Assignee filter dropdown** — positioned after the sprint selector in the toolbar. Shows only the Dirigentes and Funcionarios who actually have tasks assigned in the currently selected sprint (or across all sprints when "Todos los sprints" is active). Options are sorted alphabetically. "Sin Asignar" appears only when there are unassigned tasks in the current scope. The sentinel value `__sin_asignar__` matches tasks with no assignee. When switching sprints, the filter auto-resets to "Todos los asignados" if the previously selected assignee has no tasks in the new sprint.

#### Sprint management panel
Toggled by the "Sprints ▾" button in the header. Shows:
- List of all sprints (newest first) with: active indicator, date range, incomplete task count, Rollover button (only when incomplete > 0)
- Inline "Crear nuevo Sprint" form with fecha_inicio + fecha_fin date pickers

#### Key database functions

| Function | Description |
|----------|-------------|
| `database.getTareas()` | Fetch all tareas with nested sprint data |
| `database.addTarea(tarea)` | Insert tarea |
| `database.updateTarea(id, updates)` | Partial update |
| `database.deleteTarea(id)` | Delete |
| `database.getSprints()` | All sprints ordered by fecha_inicio DESC |
| `database.getOrCreateCurrentSprint()` | Upsert sprint for current calendar week |
| `database.addSprint({ fecha_inicio, fecha_fin })` | Create sprint from date range (auto-named) |
| `database.rolloverIncompleteTareas(fromId, toId)` | Bulk-move non-Completado tasks between sprints |

---

## 7. Data Export

- Format: Excel (`.xlsx`) via the `xlsx` library
- Available in: PlayersTab, PlayersTabViatico, DistributionsTab, ReportsTab, TorneoDetailView, TarjetasTab, TesoreroTab (Resumen sheet + one sheet per formative category, see §5), Estadísticas Jugadores compare view (also copy to clipboard)
- Player exports (PlayersTab, PlayersTabViatico) use the viático payment account columns — Titular, Documento titular, Banco, Número de cuenta — instead of the legacy Banco / Cuenta Bancaria
- **Imports**: PlayersTab general XLSX import (`ImportPreviewModal`, no longer maps bank fields) and the viático accounts import from the Google Form (`CuentaViaticoImportModal`, admin/ejecutivo/presidente)
- `ExportConfigModal` lets the user select which fields to include before downloading
- RivalesTab supports Excel **import** (column A = rival names; row 1 always skipped as header)

---

## 8. Utilities

### Constants (`src/utils/constants.js`)

All shared enums are centralized here — never defined inline in components:

| Export | Values |
|--------|--------|
| `CATEGORIAS` | `['3era', '4ta', '5ta', 'S16', '6ta', '7ma', 'Sub13']` |
| `CATEGORIAS_PARTIDO` | `['4ta', '5ta', 'S16', '6ta', '7ma']` |
| `NUMEROS_JORNADA` | `['1'…'15', 'Semifinal', 'Final']` |
| `CATEGORIAS_ESCENARIO_INVERTIDO` | `['6ta', '7ma']` |
| `FASES_CAMPEONATO` | `['Apertura', 'Clausura']` |
| `ESCENARIOS` | `['Local', 'Visitante', 'Neutral']` |
| `JORNADAS_UNA_CATEGORIA` | `['Semifinal', 'Final']` (created for one category) |
| `CESPED_TIPOS` | `['Natural', 'Sintético']` |
| `POSICIONES_JUGADOR` | `['Arquero', 'Zaguero', 'Lateral', 'Volante', 'Extremo', 'Delantero']` |
| `POSICIONES_PARTIDO` | 10 specific match positions (Arquero, Lateral derecho/izquierdo, Zaguero derecho/izquierdo, Volante defensivo, Extremo derecho, Volante ofensivo, Extremo izquierdo, Delantero centro). Their order is the lineup order PartidoForm sorts titulares by |
| `DEPARTAMENTOS` | All 19 Uruguayan departments + foreign countries |
| `BANCOS` | **Legacy** (old `bank` column): Itau, Prex, Mi Dinero, BROU, Santander, Scotia, HSBC, Otro |
| `BANCOS_VIATICO` | `['Prex', 'Mi Dinero']`: banks enabled for paying viáticos |
| `CUENTA_TITULAR_TIPOS` | `jugador` (cuenta propia) / `familiar` (padre, madre o tutor) |
| `CUENTA_VIATICO_FIELDS` | The 5 `cuenta_*` player columns |
| `TALLAS_ROPA` | `['S', 'M', 'L', 'XL', 'XXL']` |
| `CATEGORIAS_INVENTARIO` | Clothing categories |
| `CHANGE_REQUEST_STATUS` | `{ PENDING, APPROVED, REJECTED }` |
| `PLAYER_STATUSES` | `['activo', 'cedido', 'transferido', 'egresado', 'dado de baja']` |
| `PLAYER_STATUS_LABELS` | Display labels for non-active statuses (`'dado de baja'` → `Baja`); used by PartidoForm for saved non-active players |

### Player Utilities (`src/utils/playerUtils.js`)

| Export | Description |
|--------|-------------|
| `calculateTotal(player)` | Returns viatico + effective complemento sum; returns 0 for players with `contrato = true`. Uses `complemento_override` instead of `complemento` when the override is set and `complemento_override_expira` is today or in the future. |
| `getComplementoEfectivo(player)` | Returns `{ valor: number, activo: boolean }` — the effective complemento value and whether a temporary override is currently active. |

### Date Utilities (`src/utils/dateUtils.js`)

| Export | Description |
|--------|-------------|
| `formatDate(str)` | `DD/MM/YYYY` |
| `formatDateLong(str)` | Full month name (es-UY) |
| `formatDateTime(str)` | `DD/MM/YYYY HH:MM` |
| `formatBirthday(str)` | `DD/MM` (no year, timezone-safe) |
| `todayISO()` | `YYYY-MM-DD` for date inputs |
| `parseDOB(str)` | Date from `YYYY-MM-DD` without timezone drift |
| `calculateAge(isoDate)` | Timezone-safe age in years from an ISO date string; returns `'-'` for null input |
| `daysSince(str)` | Full calendar days since a date (midnight-to-midnight, local time); returns 0 for future/null; used for SLA age badges |
| `isFichaVencida(player, fecha)` | `true` if `ficha_medica_hasta` is null or earlier than `fecha` (`YYYY-MM-DD`, default today). Valid through its last day |

### Suspension Utilities (`src/utils/suspensions.js`)

| Export | Description |
|--------|-------------|
| `getSuspensionMap(jornadas, targetJornadaId, categoria, { ajustes }?)` | Returns `Map<playerId, { reason, manual? }>` for players suspended for a specific jornada + category, with that partido's manual ajustes applied (`ajustes` replaces the stored ones; PartidoForm passes `[]` for the automatic result and its in-progress list for the live one). Jornadas are ordered by the category's `partidos.fecha`. A player is suspended if a prior red card's `fechas_suspension` range still covers this jornada, or their running yellow counter reached 5 in the previous jornada. Yellow cards accumulate across the full calendar year, but any red card resets the counter to 0 (same-partido yellows included). Reason includes remaining games for multi-game suspensions. |
| `getCurrentSuspensionsByCategory(jornadas)` | Returns `Map<categoria, Map<playerId, { reason }>>` for all categories. "Current" = suspended for the jornada after the last loaded partido of that category (played-date order). If that is the last one, a virtual next jornada is used. |
| `getYellowCountsByCategory(jornadas)` | Returns `Map<categoria, Map<playerId, number>>` with each player's **current running yellow counter** after red-card resets. This is the figure `SuspensionWidget` and `TarjetasTab` must display — the raw yearly total is not what counts toward the 5-yellow suspension. |
| `getPlayerCardHistory(jornadas, playerId, categoria)` | Returns `[{ jornada, partido, amarillas, rojas, vigente, causa }]`: current-year partidos of one category where the player got a card, in timeline order. `vigente` is false for the partido of the last reset (red card or 5th yellow) and everything before it, so the vigente yellows add up to `getYellowCountsByCategory`. `causa` marks the partidos that produced that last reset. Used by `PlayerCardHistoryModal`. |
| `getPlayerSuspensions(jornadas, playerId)` | Returns `[{ jornadaId, categoria, reason }]`: every current-year jornada (already loaded, upcoming included) the player is suspended for, with the same rules as `getSuspensionMap`. A red card with N fechas yields N entries (`Roja · fecha k de N`, or `Roja` when N = 1); every 5th-yellow milestone yields one `5ª amarilla` entry. Red wins over yellow for the same jornada + category; manual ajustes win over both (`quitar` removes the entry, `agregar` adds a `Manual` one). Used by the PlayerForm match history. |

### Player Stats Utilities (`src/utils/playerStats.js`)

Pure, hook-free engine behind the **Estadísticas Jugadores** tab. Everything derives from a single per-player match log, so no selector re-walks `jornadas`.

| Export | Description |
|--------|-------------|
| `resolveMarcador(partido)` | Returns `{ capGoles, rivalGoles, resultado }` orienting the scoreline to CAP via `escenario`. `resultado` is `'G'｜'E'｜'P'｜null` (null when either score is missing). **Shared with `EstadisticasTab`** so both surfaces use one definition. |
| `jornadaLabel({ fase, numero_jornada })` | `"Apertura · J5"`; Semifinal / Final are shown without the "J". |
| `partidoInfo(jornada, partido)` | Row data for a match-history row (fecha, fase, número de jornada, rival, categoría, resultado, marcador). `partido` may be missing (a suspension in a jornada with no partido loaded). Shared by PlayerForm and PlayerCardHistoryModal. |
| `buildPlayerMatchLog(jornadas, playerId, { categoria, year })` | The core: chronologically ascending array of that player's matches, each carrying context (rival, escenario, cesped, cancha), the scoreline, `tipo` (titular/suplente) and their goles/tarjetas with minutes. `categoria` filters by the **match** category, matching `EstadisticasTab`. |
| `getTotales(log)` | PJ, titular, suplente, `pctTitularidad`, goles, amarillas, rojas, `golesPorPartido`. |
| `getTramos(log)` / `getTiempos(log)` | Goals and cards per minute band (`TRAMOS`) / per half, each with a `sinMinuto` count of events excluded for having no minute. |
| `getMinutoPromedioGol(log)` | `{ promedio, n }` over goals that have a minute. |
| `getRecord(log)` | `{ pj, g, e, p, pctVictorias, pctPuntos }`. The UI shows `pctPuntos` (`(3g + e) / 3pj`) everywhere — ficha, context tables and compare view — because it doesn't treat a draw as a loss. **`pj` counts only matches with a scoreline** — it is the sample size the UI must show next to the percentage. |
| `getCuandoMarca` / `getPorTipo` / `getConTarjeta` | Paired `Record`s splitting the log by whether he scored, started, or was booked. |
| `getRecordSinConvocar(jornadas, playerId, categoria, { year })` | `Record` of the matches in `categoria` where the player was **not** in `partido_players`, counting only from his first convocatoria in that category. The only selector that walks `jornadas` instead of the log. |
| `getPorEscenario` / `getPorCesped` / `getCombinaciones` / `getPorRival` | Context blocks: `Record` + goles + `golesPorPartido` + tarjetas, plus `pjTotal` (all matches, including those without a scoreline). |
| `getRachas(log)` | `{ actual, maxima }` for consecutive matches scoring, without a card, and unbeaten. Matches with no scoreline neither break nor extend the unbeaten streak. |
| `getHitos(log)` | Dobletes, hat-tricks, goals off the bench, the match where goal 10/25/50/100 landed, and `proximoHito`. |
| `getDisciplina(yellowCounts, suspensions, playerId, categorias)` | Formats the maps from `suspensions.js` into per-category `{ amarillas, faltan, suspension }`. Does **not** recount cards. |
| `getBestIndices(values, type)` | Indices of the best values in a comparison row (`'max'` or `'min'`); `null` when all values are equal. Used by `CompareRow` (PlayerComparisonModal) and PlayerCompareView. |
| `getCategoriasJugadas(log)` | Distinct match categories in a log. |
| `TRAMOS`, `AMARILLAS_PARA_SUSPENSION`, `ESCENARIOS`, `CESPEDES`, `fmtPct`, `fmtRatio`, `fmtMinuto`, `fmtRecord` | Shared constants and formatters. |

### Text Utilities (`src/utils/textUtils.js`)

| Export | Description |
|--------|-------------|
| `normalizeSearchText(s)` | Lowercases and strips accents/diaeresis (`"Martín"` → `"martin"`) for accent-insensitive search. Used by PlayersTab and PlayersTabViatico. |

### Age Eligibility Utilities (`src/utils/ageEligibility.js`)

| Export | Description |
|--------|-------------|
| `getMinBirthYearForCategory(categoria, appSettings)` | Returns the configured minimum birth year (integer) for a category from `appSettings['ano_min_' + categoria]`, or `null` if not configured. |
| `isPlayerOverAge(player, categoria, appSettings)` | Returns `{ overAge: boolean, birthYear: number|null, minYear: number|null }`. Compares `player.date_of_birth` year against min year. Returns `overAge: false` if no birth date or no min year configured. |

### Hooks (`src/hooks/`)

| Hook | Description |
|------|-------------|
| `useMutation.js` | Wraps async operations with loading state, error handling, and toast feedback; returns `{ execute, isSaving }` |
| `useAlertModal.js` | Manages `AlertModal` state; returns `{ alertModal, showAlert(title, message, type), closeAlert }` |
| `useDebouncedSearch.js` | Syncs a local `inputValue` to a URL search param after a 300ms debounce; returns `[inputValue, setInputValue]` |
| `useTableSort.jsx` | Table sort state for `EstadisticasTab`; exports `SORT_DEFAULTS`, `thClass`, and `useTableSort(initialKey, initialDir)` returning `{ handleSort, sortFn, SortIcon, sortKey, sortDir }` |
| `useMountEffect.js` | `useMountEffect(fn)` — runs `fn` once on mount. The sanctioned way to do mount-time work (e.g. a tab or widget fetching its own data) under the no-`useEffect` rule |
| `useFormDirty.js` | `useFormDirty(formData, initialValue, onDirtyChange)` — reports to the parent whether a form differs from its initial value (powers the unsaved-changes guard on modals) |
| `useChartPalette.js` | `useChartPalette()` returns the 3-series player-comparison palette for the active theme; also exports `CHART_PALETTE_LIGHT`, `CHART_PALETTE_DARK` and `contrastText(hex)` |

---

## 9. Deployment

| Setting | Value |
|---------|-------|
| Platform | Vercel |
| Config file | `vercel.json` |
| Dev server | `npm run dev` → `vite` |
| Production build | `npm run build` → `vite build` |
| Preview | `npm run preview` → `vite preview` |

> **Environment variables:** Supabase credentials are loaded from `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` via `import.meta.env`. Set these in `.env.local` for local development (see `.env.example` for the required keys) and in the Vercel project dashboard (Settings → Environment Variables) for production.

---

## 10. Project File Structure

```
football-stock-app/
├── index.html
├── vite.config.js
├── tailwind.config.js
├── postcss.config.js
├── eslint.config.js
├── vercel.json
├── package.json
├── .env.example                   # Required env var keys (committed, no values)
├── CLAUDE.md                      # Agent/dev guide (patterns, constraints, workflow)
├── SPEC.md                        ← this file
├── ROADMAP.md
├── Summary App.md                 ← legacy feature summary
├── .claude/docs/                  # architectural_patterns.md, feature_backlog.md
├── .claude/agents/                # revisor (read-only pre-PR review subagent)
├── .githooks/                     # Block commits and pushes to main
├── public/
│   ├── logo.jpeg
│   └── apple-touch-icon.png
├── src/
│   ├── App.jsx                    # Root: routing, session, global state
│   ├── main.jsx                   # React entry point
│   ├── supabaseClient.js          # Supabase client
│   ├── PasswordReset.jsx          # Password reset page
│   ├── App.css
│   ├── index.css                  # Tailwind + dark-mode overrides
│   ├── logo.jpeg
│   ├── components/                # UI components (tabs, widgets, modals)
│   │   ├── ui/
│   │   │   ├── FilterButtonGroup.jsx    # Shared toggle-button filter bar
│   │   │   ├── SearchInput.jsx          # Shared debounced search input
│   │   │   ├── SortIcon.jsx             # Shared sort direction arrow
│   │   │   ├── ViandaIcons.jsx          # Shared vianda icon renderer
│   │   │   ├── FichaMedicaIcon.jsx      # Ficha médica status icon
│   │   │   ├── InjuryIcon.jsx           # Swiss-cross injury severity icon
│   │   │   ├── OverAgeIcon.jsx          # Over-age warning triangle
│   │   │   ├── SuspensionIcon.jsx       # Suspension indicator
│   │   │   ├── StatusBadge.jsx          # Player status badge (cedido/transferido/etc.) + status_comment tooltip
│   │   │   ├── InlineEditCell.jsx       # Click-to-edit table cell (PlayersTab inline editing)
│   │   │   └── CuentaViaticoFields.jsx  # "Información Bancaria" (cuenta de cobro) fields
│   │   ├── charts/
│   │   │   ├── GoalTrendChart.jsx         # Goals per jornada line chart
│   │   │   ├── CardDistributionChart.jsx  # Cards by category bar chart
│   │   │   ├── AgeCurveChart.jsx          # Age distribution stacked bar chart
│   │   │   ├── RivalPerformanceChart.jsx  # W/D/L per rival horizontal bar chart
│   │   │   ├── ArbitroPerformanceChart.jsx # W/D/L per referee horizontal bar chart
│   │   │   └── GolesPorTramoChart.jsx     # Per-minute-band bars (Estadísticas Jugadores)
│   │   ├── playerstats/               # Estadísticas Jugadores views
│   │   │   ├── PlayerFichaView.jsx    # Single-player ficha
│   │   │   ├── PlayerCompareView.jsx  # 2-3 player comparison (table / mobile stacked)
│   │   │   ├── CompareRow.jsx         # Row / SectionHeader shared with PlayerComparisonModal
│   │   │   └── StatCard.jsx           # Stat and % cards with sample-size guard
│   │   ├── AdminDashboard.jsx
│   │   ├── LoginView.jsx
│   │   ├── PlayerLoginView.jsx          # Player login screen for /jugador
│   │   ├── EmployeeView.jsx
│   │   ├── OverviewTab.jsx
│   │   ├── PlayersTab.jsx
│   │   ├── PlayersTabViatico.jsx
│   │   ├── ChangeRequestsTab.jsx
│   │   ├── InventoryTab.jsx
│   │   ├── DistributionsTab.jsx
│   │   ├── EmployeesTab.jsx
│   │   ├── DirigentesTab.jsx
│   │   ├── TorneosTab.jsx
│   │   ├── TorneoDetailView.jsx
│   │   ├── ComisionesTab.jsx
│   │   ├── ComisionDetailView.jsx
│   │   ├── RivalesTab.jsx
│   │   ├── PartidosTab.jsx
│   │   ├── PartidoDetailView.jsx
│   │   ├── CalendarioView.jsx
│   │   ├── ReportsTab.jsx
│   │   ├── TesoreroTab.jsx              # Congelar viáticos, export, casos especiales, resumen de pagos
│   │   ├── EstadisticasTab.jsx
│   │   ├── EstadisticasJugadoresTab.jsx # Per-player analytics tab (ficha / comparison)
│   │   ├── TareasTab.jsx                # Task management (Kanban + list, sprint panel)
│   │   ├── TarjetasTab.jsx
│   │   ├── ActivityLogTab.jsx           # Admin audit timeline (Actividad)
│   │   ├── ConfiguracionTab.jsx
│   │   ├── BirthdayWidget.jsx
│   │   ├── FichaMedicaWidget.jsx
│   │   ├── SpendingTrendsWidget.jsx
│   │   ├── CategoryDistributionWidget.jsx
│   │   ├── AgeDistributionWidget.jsx
│   │   ├── DepartamentoWidget.jsx
│   │   ├── MostDistributedWidget.jsx
│   │   ├── PendingChangeRequestsWidget.jsx
│   │   ├── InjuredPlayersWidget.jsx
│   │   ├── SuspensionWidget.jsx
│   │   ├── NotificationCenter.jsx       # Bell icon + notification dropdown panel
│   │   ├── SetPassword.jsx              # Password setup for invite / recovery flow
│   │   ├── UserManagementSection.jsx    # User invite + permission management UI
│   │   ├── ViaticosCongeladosBanner.jsx # Banner shown while viáticos are frozen
│   │   ├── Modal.jsx
│   │   ├── ConfirmModal.jsx
│   │   ├── AlertModal.jsx
│   │   ├── PromptModal.jsx
│   │   ├── ChangeRequestModal.jsx
│   │   ├── PlayerHistoryModal.jsx
│   │   ├── PlayerQuestionnaireModal.jsx
│   │   ├── QuestionnaireFieldSync.jsx
│   │   ├── BulkActionModal.jsx
│   │   ├── ImportPreviewModal.jsx
│   │   ├── CuentaViaticoImportModal.jsx # Viático accounts import from the Google Form
│   │   ├── ExportConfigModal.jsx
│   │   ├── PlayerComparisonModal.jsx
│   │   ├── DocumentUpload.jsx
│   │   ├── PlayerCardHistoryModal.jsx # Cards of a player (from SuspensionWidget)
│   │   ├── PlayerMobileCard.jsx       # Mobile card for PlayersTab
│   │   ├── NameVisualEditor.jsx
│   │   ├── StatCard.jsx
│   │   └── Toast.jsx
│   ├── forms/                     # Data entry forms
│   │   ├── PlayerForm.jsx
│   │   ├── PlayerFormViatico.jsx
│   │   ├── PlayerFormPublic.jsx
│   │   ├── PlayerQuestionnaire.jsx      # One-time player self-service questionnaire
│   │   ├── EmployeeForm.jsx
│   │   ├── InventoryForm.jsx
│   │   ├── DistributionForm.jsx
│   │   ├── DirigenteForm.jsx
│   │   ├── TorneoForm.jsx
│   │   ├── ComisionForm.jsx
│   │   ├── RivalForm.jsx
│   │   ├── JornadaForm.jsx
│   │   ├── PartidoForm.jsx
│   │   ├── InjuryForm.jsx
│   │   ├── TareaForm.jsx              # Task add/edit form
│   │   └── UserInviteForm.jsx         # Invite / permission form for admin user management
│   ├── context/
│   │   ├── ToastContext.jsx       # Toast notification context + provider
│   │   └── DarkModeContext.jsx    # Dark mode state + localStorage persistence
│   ├── hooks/
│   │   ├── useMutation.js         # Async mutation helper with toast feedback
│   │   ├── useAlertModal.js       # AlertModal state manager
│   │   ├── useDebouncedSearch.js  # Debounced URL-param search input
│   │   ├── useTableSort.jsx       # Table sort state for EstadisticasTab
│   │   ├── useMountEffect.js      # Run once on mount (no-useEffect rule)
│   │   ├── useFormDirty.js        # Unsaved-changes reporting for forms
│   │   └── useChartPalette.js     # Theme-aware comparison chart colors
│   └── utils/
│       ├── constants.js           # All shared enums and constant lists
│       ├── database.js            # All Supabase data access methods
│       ├── dateUtils.js           # Date formatting and age calculation helpers
│       ├── pdfExport.js           # Dashboard PDF report generation
│       ├── playerUtils.js         # Player business logic (calculateTotal)
│       ├── playerStats.js         # Estadísticas Jugadores engine
│       ├── suspensions.js         # Suspension logic (red card / 5th yellow; red resets the counter)
│       ├── ageEligibility.js      # Over-age detection per category (configurable max age)
│       ├── textUtils.js           # normalizeSearchText (accent-insensitive search)
│       └── storage.js             # Legacy localStorage wrapper (largely unused)
└── supabase/
    ├── migrations/                # Recent migrations only (YYYYMMDD_description.sql); base schema is in §4
    │   ├── 20260312_add_arbitros_to_partidos.sql
    │   ├── 20260330_add_padres_to_players.sql
    │   ├── 20260415_add_player_questionnaire.sql
    │   ├── 20260505_enable_rls_user_permissions.sql
    │   ├── 20260601_add_incluir_viatico_export.sql
    │   ├── 20260729170948_add_coordinador_role.sql
    │   ├── 20260903_add_status_comment_to_players.sql
    │   └── 20261002_add_cuenta_viatico_to_players.sql
    └── functions/
        ├── invite-user/           # Generate invite link + upsert user_permissions (no email sent)
        │   └── index.ts
        ├── reset-password-link/   # Generate admin password-reset link (no email sent)
        │   └── index.ts
        ├── validate-player/       # Player credential validation + already_submitted check
        ├── check-ficha-medica/    # SND API proxy for sports medical license lookup
        └── validate-employee/     # Funcionario credential validation (deployed; source not in repo)
```
