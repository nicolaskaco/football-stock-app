import { describe, it, expect } from 'vitest';
import { armarPartidosJornada, compararJornadas, escenarioDeCategoria } from './jornadas';
import { esJornadaUnaCategoria, fechaPartido, fechaPartidoDefaultEnJornada } from './dateUtils';

const jornada = { id: 'j1', fecha: '2026-12-06' };

describe('escenarioDeCategoria', () => {
  it('invierte 6ta y 7ma, salvo en cancha neutral', () => {
    expect(escenarioDeCategoria('Local', '5ta')).toBe('Local');
    expect(escenarioDeCategoria('Local', '7ma')).toBe('Visitante');
    expect(escenarioDeCategoria('Visitante', '6ta')).toBe('Local');
    expect(escenarioDeCategoria('Neutral', '6ta')).toBe('Neutral');
  });
});

describe('armarPartidosJornada', () => {
  it('jornada común: 5 partidos, inversión en 6ta/7ma y la 4ta el día anterior', () => {
    const partidos = armarPartidosJornada(jornada, 'Local');
    expect(partidos).toHaveLength(5);
    const por = Object.fromEntries(partidos.map((p) => [p.categoria, p]));
    expect(por['5ta']).toMatchObject({ escenario: 'Local', cesped: 'Sintético', fecha: '2026-12-06', jornada_id: 'j1' });
    expect(por['7ma']).toMatchObject({ escenario: 'Visitante', cesped: 'Natural' });
    expect(por['4ta'].fecha).toBe('2026-12-05');
  });

  it('Semifinal/Final: un solo partido, sin inversión y en la fecha de la jornada', () => {
    const partidos = armarPartidosJornada(jornada, 'Local', '7ma');
    expect(partidos).toEqual([{ jornada_id: 'j1', categoria: '7ma', fecha: '2026-12-06', escenario: 'Local', cesped: 'Sintético' }]);
    expect(armarPartidosJornada(jornada, 'Neutral', '4ta')[0]).toMatchObject({ fecha: '2026-12-06', escenario: 'Neutral', cesped: 'Natural' });
  });
});

describe('fecha por defecto en jornadas de una categoría', () => {
  const final4ta = { fecha: '2026-12-06', partidos: [{ categoria: '4ta' }] };
  const comun = { fecha: '2026-12-06', partidos: ['4ta', '5ta', 'S16', '6ta', '7ma'].map((categoria) => ({ categoria })) };

  it('la 4ta de una final juega el día de la jornada; en una común, el día anterior', () => {
    expect(esJornadaUnaCategoria(final4ta)).toBe(true);
    expect(fechaPartidoDefaultEnJornada(final4ta, '4ta')).toBe('2026-12-06');
    expect(fechaPartidoDefaultEnJornada(comun, '4ta')).toBe('2026-12-05');
    expect(fechaPartido({ categoria: '4ta', fecha: null }, final4ta)).toBe('2026-12-06');
  });
});

describe('fase de la definición', () => {
  it('Semifinal y Final no tienen fase y van después del Clausura', async () => {
    const { esDefinicion, faseLabel, ordenFase } = await import('./jornadas');
    expect(esDefinicion('Final')).toBe(true);
    expect(esDefinicion('3')).toBe(false);
    expect(faseLabel({ fase: null })).toBe('Definición');
    expect(faseLabel({ fase: 'Apertura' })).toBe('Apertura');
    expect(ordenFase('Apertura')).toBeLessThan(ordenFase('Clausura'));
    expect(ordenFase(null)).toBeGreaterThan(ordenFase('Clausura'));
  });
});

describe('compararJornadas', () => {
  const semi = (id, fecha, categoria) =>
    ({ id, fase: null, numero_jornada: 'Semifinal', fecha, partidos: [{ categoria }] });
  const ids = (lista) => [...lista].sort(compararJornadas).map(j => j.id);

  it('semifinales por fecha y, en la misma fecha, por categoría', () => {
    // Vienen de la base con fecha descendente
    const lista = [
      semi('sab-5ta', '2026-12-05', '5ta'),
      semi('vie-6ta', '2026-12-04', '6ta'),
      semi('vie-4ta', '2026-12-04', '4ta'),
    ];
    expect(ids(lista)).toEqual(['vie-4ta', 'vie-6ta', 'sab-5ta']);
  });

  it('respeta el orden 4ta, 5ta, S16, 6ta, 7ma', () => {
    const lista = ['7ma', '6ta', 'S16', '5ta', '4ta'].map(c => semi(c, '2026-12-04', c));
    expect(ids(lista)).toEqual(['4ta', '5ta', 'S16', '6ta', '7ma']);
  });

  it('fase y N° de jornada mandan antes que la fecha', () => {
    const lista = [
      { id: 'final', fase: null, numero_jornada: 'Final', fecha: '2026-12-01', partidos: [{ categoria: '4ta' }] },
      semi('semi', '2026-12-10', '4ta'),
      { id: 'c2', fase: 'Clausura', numero_jornada: '2', fecha: '2026-09-01', partidos: [] },
      { id: 'c1', fase: 'Clausura', numero_jornada: '1', fecha: '2026-09-08', partidos: [] },
      { id: 'a15', fase: 'Apertura', numero_jornada: '15', fecha: '2026-06-01', partidos: [] },
    ];
    expect(ids(lista)).toEqual(['a15', 'c1', 'c2', 'semi', 'final']);
  });

  it('sin fecha va al final', () => {
    const lista = [semi('sin', null, '4ta'), semi('con', '2026-12-04', '7ma')];
    expect(ids(lista)).toEqual(['con', 'sin']);
  });
});
