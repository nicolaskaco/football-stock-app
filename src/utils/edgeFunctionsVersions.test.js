import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Las Edge Functions importan supabase-js desde esm.sh. Tienen que usar la misma versión
// que la app (package.json, fijada exacta, sin ^), fija: con "@2" cada deploy agarraba una
// versión distinta. Si subís supabase-js en la app, cambiá el import en todas las funciones y
// redeployalas.

const raiz = join(import.meta.dirname, '../../supabase/functions');
const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8'));
const versionApp = pkg.dependencies['@supabase/supabase-js'];

const archivosTs = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const ruta = join(dir, e.name);
  if (e.isDirectory()) return archivosTs(ruta);
  return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [ruta] : [];
});

// Cualquier import de supabase-js (esm.sh, npm:, jsr:, con o sin versión): lo que sigue al
// nombre del paquete tiene que ser exactamente "@<versión>"
const imports = archivosTs(raiz).flatMap((ruta) =>
  [...readFileSync(ruta, 'utf8').matchAll(/@supabase\/supabase-js(@[^"'/\s]*)?/g)]
    .map((m) => [ruta.slice(raiz.length + 1), m[1] ?? '(sin versión)'])
);

describe('supabase-js en las Edge Functions', () => {
  it('la app lo fija en una versión exacta', () => {
    expect(versionApp).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('hay funciones que lo importan', () => {
    expect(imports.length).toBeGreaterThan(0);
  });

  it.each(imports)('%s usa la versión de package.json', (_archivo, version) => {
    expect(version).toBe(`@${versionApp}`);
  });
});
