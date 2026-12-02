import { describe, it, expect } from 'vitest';
import { calcularTendencia, inicioHistorial } from './spendingTrends';

const hoy = new Date(2026, 11, 2); // 2 dic 2026
const h = (player_id, field_name, old_value, new_value, changed_at) =>
  ({ player_id, field_name, old_value, new_value, changed_at });

describe('calcularTendencia', () => {
  it('devuelve 6 meses y el actual con los valores reales', () => {
    const players = [{ id: 1, viatico: 2600, complemento: 1000, contrato: false }];
    const r = calcularTendencia(players, [], hoy);
    expect(r).toHaveLength(6);
    expect(r[5]).toMatchObject({ viaticos: 2600, complementos: 1000, total: 3600 });
    expect(r[0]).toMatchObject({ viaticos: 2600, complementos: 1000 });
  });

  it('si solo cambió el complemento, el viático se mantiene en todos los meses', () => {
    const players = [{ id: 1, viatico: 2600, complemento: 3000, contrato: false }];
    const history = [h(1, 'complemento', '1000', '3000', '2026-11-15T12:00:00Z')];
    const r = calcularTendencia(players, history, hoy);
    expect(r.map(m => m.viaticos)).toEqual(Array(6).fill(2600));
    expect(r[4].complementos).toBe(3000); // nov (cambio dentro del mes)
    expect(r[3].complementos).toBe(1000); // oct
  });

  it('revierte varios cambios en orden', () => {
    const players = [{ id: 1, viatico: 2600, complemento: 500, contrato: false }];
    const history = [
      h(1, 'complemento', '100', '300', '2026-08-10T12:00:00Z'),
      h(1, 'complemento', '300', '500', '2026-10-10T12:00:00Z'),
    ];
    const r = calcularTendencia(players, history, hoy);
    // jul, ago, sep, oct, nov, dic
    expect(r.map(m => m.complementos)).toEqual([100, 300, 300, 500, 500, 500]);
  });

  it('un contrato firmado hace poco cuenta antes y no después', () => {
    const players = [{ id: 1, viatico: 2600, complemento: 1000, contrato: true }];
    const history = [h(1, 'contrato', 'false', 'true', '2026-11-20T12:00:00Z')];
    const r = calcularTendencia(players, history, hoy);
    expect(r[3].total).toBe(3600); // oct
    expect(r[4].total).toBe(0); // nov
    expect(r[5].total).toBe(0); // dic
  });

  it('ignora historial de jugadores que no están en la lista', () => {
    const players = [{ id: 1, viatico: 2600, complemento: 0, contrato: false }];
    const history = [h(99, 'viatico', '5000', '0', '2026-11-01T12:00:00Z')];
    const r = calcularTendencia(players, history, hoy);
    expect(r.every(m => m.total === 2600)).toBe(true);
  });

  it('valores viejos nulos cuentan como 0', () => {
    const players = [{ id: 1, viatico: 2600, complemento: 0, contrato: false }];
    const history = [h(1, 'viatico', null, '2600', '2026-11-01T12:00:00Z')];
    const r = calcularTendencia(players, history, hoy);
    expect(r[3].viaticos).toBe(0);
    expect(r[4].viaticos).toBe(2600);
  });
});

describe('inicioHistorial', () => {
  it('es el fin del mes anterior al más viejo mostrado', () => {
    const d = inicioHistorial(hoy);
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(5); // 30 jun
    expect(d.getDate()).toBe(30);
  });
});
