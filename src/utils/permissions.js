// Permisos de los usuarios del panel (Supabase Auth + fila de user_permissions).
// Lo usan el login y la recarga de la sesión en App.jsx: un solo lugar para la regla de
// acceso y para el mapeo de columnas a currentUser.
//
// Para agregar un permiso: la columna en la base, una línea en PERMISSION_FLAGS (y su
// test) y el gating de la pestaña en AdminDashboard.

// columna de user_permissions → propiedad de currentUser
export const PERMISSION_FLAGS = {
  can_access_players: 'canAccessPlayers',
  can_access_viatico: 'canAccessViaticos',
  can_access_widgets: 'canAccessWidgets',
  can_access_dirigentes: 'canAccessDirigentes',
  can_edit_players: 'canEditPlayers',
  editar_nombre_especial: 'canEditNameVisual',
  edit_torneo: 'canEditTorneo',
  view_torneo: 'canViewTorneo',
  can_view_comisiones: 'canViewComisiones',
  can_edit_comisiones: 'canEditComision',
  can_access_ropa: 'canAccessRopa',
  can_see_ropa_widgets: 'canSeeRopaWidgets',
  can_view_partidos: 'canViewPartidos',
  can_edit_partidos: 'canEditPartidos',
  can_edit_dirigentes: 'canEditDirigentes',
  can_access_tesorero: 'canAccessTesorero',
  can_view_tarjetas: 'canViewTarjetas',
  can_access_tareas: 'canAccessTareas',
  can_delete_tareas: 'canDeleteTareas',
};

/** Puede entrar al panel: con acceso a Jugadores, o con el rol finanzas (que solo ve Finanzas). */
export function hasDashboardAccess(permissions) {
  return permissions?.can_access_players === true || permissions?.role === 'finanzas';
}

/** Email tal como está en user_permissions y en los registros (requested_by, performed_by…). */
export function normalizeEmail(email) {
  return String(email ?? '').trim().toLowerCase();
}

/** Arma currentUser a partir del email y la fila de user_permissions (o null). */
export function buildCurrentUser(email, permissions) {
  const user = {
    email: normalizeEmail(email),
    isAdmin: true,
    name: 'Administrator',
    role: permissions?.role || 'user',
    categoria: permissions?.categoria || [],
  };
  for (const [columna, propiedad] of Object.entries(PERMISSION_FLAGS)) {
    user[propiedad] = permissions?.[columna] === true;
  }
  return user;
}
