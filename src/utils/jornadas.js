import { CATEGORIAS_ESCENARIO_INVERTIDO, CATEGORIAS_PARTIDO, FASES_CAMPEONATO, JORNADAS_UNA_CATEGORIA, NUMEROS_JORNADA } from './constants';
import { fechaPartidoDefault } from './dateUtils';

/**
 * Escenario de una categoría a partir del escenario base de la jornada:
 * 6ta y 7ma juegan al revés (Local ↔ Visitante). Neutral es neutral para todas.
 */
export function escenarioDeCategoria(escenarioBase, categoria) {
  if (escenarioBase === 'Neutral' || !CATEGORIAS_ESCENARIO_INVERTIDO.includes(categoria)) return escenarioBase;
  return escenarioBase === 'Local' ? 'Visitante' : 'Local';
}

/**
 * Filas de `partidos` para una jornada recién creada.
 *  - Sin `categoria`: los 5 partidos, con el escenario invertido en 6ta/7ma y la fecha
 *    por defecto de cada categoría (la 4ta el día anterior).
 *  - Con `categoria` (Semifinal / Final): un solo partido, con el escenario elegido tal cual
 *    y la fecha de la jornada.
 * Césped por defecto: Sintético de local, Natural de visitante o en cancha neutral.
 */
export function armarPartidosJornada(jornada, escenarioBase, categoria = null) {
  const fila = (cat, escenario, fecha) => ({
    jornada_id: jornada.id,
    categoria: cat,
    fecha,
    escenario,
    cesped: escenario === 'Local' ? 'Sintético' : 'Natural',
  });
  if (categoria) return [fila(categoria, escenarioBase, fechaPartidoDefault(jornada.fecha, null))];
  return CATEGORIAS_PARTIDO.map((cat) =>
    fila(cat, escenarioDeCategoria(escenarioBase, cat), fechaPartidoDefault(jornada.fecha, cat)));
}

/**
 * Semifinal y Final definen el campeonato entre los ganadores del Apertura y el Clausura (y la
 * tabla anual): no son de ninguna de las dos fases y se guardan con `fase` null.
 */
export const esDefinicion = (numeroJornada) => JORNADAS_UNA_CATEGORIA.includes(numeroJornada);

/** Fase para mostrar: 'Definición' cuando la jornada no tiene fase (Semifinal / Final). */
export const faseLabel = (jornada) => jornada?.fase || 'Definición';

/** Orden de fase: Apertura, Clausura y después las jornadas sin fase (la definición). */
export const ordenFase = (fase) => (FASES_CAMPEONATO.includes(fase) ? FASES_CAMPEONATO.indexOf(fase) : FASES_CAMPEONATO.length);

const posicionNumero = (numero) => {
  const i = NUMEROS_JORNADA.indexOf(String(numero));
  return i === -1 ? NUMEROS_JORNADA.length : i;
};

// Jornada de una sola categoría (Semifinal / Final): orden de su categoría.
// Las jornadas de las 5 categorías van antes (-1).
const posicionCategoria = (jornada) => {
  const partidos = jornada.partidos || [];
  if (partidos.length !== 1) return -1;
  const i = CATEGORIAS_PARTIDO.indexOf(partidos[0].categoria);
  return i === -1 ? CATEGORIAS_PARTIDO.length : i;
};

/**
 * Orden por defecto de las jornadas: fase (Apertura, Clausura, definición), N° de jornada
 * (Semifinal y Final después de la 15), fecha ascendente y, con la misma fecha,
 * la categoría (4ta, 5ta, S16, 6ta, 7ma). Sin número o sin fecha van al final.
 */
export function compararJornadas(a, b) {
  const fase = ordenFase(a.fase) - ordenFase(b.fase);
  if (fase !== 0) return fase;
  const numero = posicionNumero(a.numero_jornada) - posicionNumero(b.numero_jornada);
  if (numero !== 0) return numero;
  if (a.fecha !== b.fecha) {
    if (!a.fecha) return 1;
    if (!b.fecha) return -1;
    return a.fecha < b.fecha ? -1 : 1;
  }
  return posicionCategoria(a) - posicionCategoria(b);
}
