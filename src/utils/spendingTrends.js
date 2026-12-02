// Tendencia de Gastos: reconstruye viático/complemento de los últimos meses
// partiendo de los valores actuales y revirtiendo los cambios de player_history.

export const SPENDING_FIELDS = ['viatico', 'complemento', 'contrato'];

const parseCampo = (field, value) => {
  if (field === 'contrato') return value === 'true';
  return parseInt(value, 10) || 0;
};

// Fin (23:59:59.999) del mes que está `offset` meses antes de `hoy`.
export const finDeMes = (hoy, offset) =>
  new Date(hoy.getFullYear(), hoy.getMonth() - offset + 1, 0, 23, 59, 59, 999);

// Fin del mes anterior al más viejo mostrado: solo hacen falta los cambios posteriores.
export const inicioHistorial = (hoy, meses = 6) => finDeMes(hoy, meses);

/**
 * @param players jugadores visibles (valores actuales)
 * @param history filas de player_history (viatico/complemento/contrato)
 * @param hoy fecha de referencia
 * @returns [{ month, viaticos, complementos, total }] del más viejo al actual
 */
export function calcularTendencia(players, history, hoy = new Date(), meses = 6) {
  const cambiosPorJugador = new Map();
  for (const h of history || []) {
    if (!SPENDING_FIELDS.includes(h.field_name)) continue;
    if (!cambiosPorJugador.has(h.player_id)) cambiosPorJugador.set(h.player_id, []);
    cambiosPorJugador.get(h.player_id).push({ ...h, ts: new Date(h.changed_at) });
  }
  // Del más nuevo al más viejo, para revertir en orden.
  for (const lista of cambiosPorJugador.values()) lista.sort((a, b) => b.ts - a.ts);

  const resultado = [];
  for (let i = meses - 1; i >= 0; i--) {
    const fin = finDeMes(hoy, i);
    const month = new Date(hoy.getFullYear(), hoy.getMonth() - i, 1)
      .toLocaleDateString('es-UY', { month: 'short', year: 'numeric' });

    let viaticos = 0;
    let complementos = 0;
    for (const p of players) {
      const estado = {
        viatico: p.viatico || 0,
        complemento: p.complemento || 0,
        contrato: !!p.contrato,
      };
      for (const c of cambiosPorJugador.get(p.id) || []) {
        if (c.ts <= fin) break;
        estado[c.field_name] = parseCampo(c.field_name, c.old_value);
      }
      if (!estado.contrato) {
        viaticos += estado.viatico;
        complementos += estado.complemento;
      }
    }
    resultado.push({ month, viaticos, complementos, total: viaticos + complementos });
  }
  return resultado;
}
