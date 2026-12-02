import { describe, it, expect } from 'vitest';
import { buildCurrentUser, hasDashboardAccess, normalizeEmail, PERMISSION_FLAGS } from './permissions';

describe('hasDashboardAccess', () => {
  it('entra con acceso a Jugadores', () => {
    expect(hasDashboardAccess({ role: 'delegado', can_access_players: true })).toBe(true);
  });
  it('entra con el rol finanzas aunque no tenga acceso a Jugadores', () => {
    expect(hasDashboardAccess({ role: 'finanzas', can_access_players: false })).toBe(true);
  });
  it('no entra sin acceso a Jugadores ni rol finanzas', () => {
    expect(hasDashboardAccess({ role: 'admin', can_access_players: false })).toBe(false);
  });
  it('no entra sin fila de permisos', () => {
    expect(hasDashboardAccess(null)).toBe(false);
    expect(hasDashboardAccess(undefined)).toBe(false);
  });
});

describe('normalizeEmail', () => {
  it('pasa a minúsculas y saca espacios', () => {
    expect(normalizeEmail('  Juan.Perez@Gmail.COM ')).toBe('juan.perez@gmail.com');
  });
  it('tolera null', () => {
    expect(normalizeEmail(null)).toBe('');
  });
});

describe('buildCurrentUser', () => {
  it('guarda el email en minúscula aunque se haya escrito con mayúsculas', () => {
    expect(buildCurrentUser('Juan@Club.uy', { role: 'admin' }).email).toBe('juan@club.uy');
  });

  it('mapea cada columna de permisos a su propiedad', () => {
    const fila = { role: 'presidente', categoria: ['4ta', '5ta'] };
    for (const columna of Object.keys(PERMISSION_FLAGS)) fila[columna] = true;
    const user = buildCurrentUser('a@b.uy', fila);

    expect(user).toMatchObject({ isAdmin: true, name: 'Administrator', role: 'presidente', categoria: ['4ta', '5ta'] });
    for (const propiedad of Object.values(PERMISSION_FLAGS)) expect(user[propiedad]).toBe(true);
    expect(user.canAccessViaticos).toBe(true);
    expect(user.canEditNameVisual).toBe(true);
    expect(user.canEditComision).toBe(true);
  });

  it('sin fila de permisos queda todo apagado, rol user y sin restricción de categoría', () => {
    const user = buildCurrentUser('a@b.uy', null);
    expect(user.role).toBe('user');
    expect(user.categoria).toEqual([]);
    for (const propiedad of Object.values(PERMISSION_FLAGS)) expect(user[propiedad]).toBe(false);
  });

  it('un flag null o ausente queda en false', () => {
    const user = buildCurrentUser('a@b.uy', { role: 'delegado', can_access_players: true, can_edit_players: null });
    expect(user.canAccessPlayers).toBe(true);
    expect(user.canEditPlayers).toBe(false);
    expect(user.canAccessTareas).toBe(false);
  });
});
