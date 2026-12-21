import { readdirSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildNisGazetteer,
  buildSettlementAreas,
  nisMunicipality,
  resolveRow,
  Resolver,
  splitUlice,
  StreetIndex,
  type MunicipalitySnapshot,
  type NisGazetteer,
  type NisSettlement,
} from '../src/index.ts';

// Real EDS rows from the 21 Dec 2026 gate measurement (fixtures-collect, 22 Oct to 21 Dec): the misses it listed.
const OSM = new URL('../../../fixtures/osm/', import.meta.url);
const json = (name: string) => JSON.parse(readFileSync(new URL(name, OSM), 'utf8'));
const ALIASES = new URL('../data/aliases.json', import.meta.url);

let gaz: NisGazetteer;
let resolver: Resolver;
let settlements: StreetIndex;
let settlementAliases: Map<string, NisSettlement>;

beforeAll(() => {
  const admin = json('nis-admin-areas.json').elements.filter(
    (e: { tags: Record<string, string> }) => e.tags.admin_level === '8',
  );
  const nameOf = new Map<string, string>(
    admin.map((e: { id: number; tags: Record<string, string> }) => [
      String(e.id),
      e.tags['name:sr-Latn'] ?? e.tags.name ?? '',
    ]),
  );
  const muns: MunicipalitySnapshot[] = readdirSync(OSM)
    .filter((f) => /^nis-municipality-\d+\.json$/.test(f))
    .map((f) => {
      const els = json(f).elements;
      return {
        name: nameOf.get(/(\d+)/.exec(f)?.[1] ?? '') ?? '',
        streetWayIds: els
          .filter((e: { type: string; tags?: unknown }) => e.type === 'way' && !e.tags)
          .map((e: { id: number }) => e.id),
        places: els.filter((e: { tags?: { place?: string } }) => e.tags?.place),
      };
    });
  gaz = buildNisGazetteer(
    json('nis-streets.json').elements,
    muns,
    buildSettlementAreas(json('nis-settlement-areas.json').elements),
  );
  resolver = new Resolver(gaz.streets);
  settlements = new StreetIndex(gaz.settlements);
  // The reviewed village aliases of the seed file, as the server and the label builder load them.
  const seed = JSON.parse(readFileSync(ALIASES, 'utf8')) as {
    raw_norm: string;
    settlement?: string;
    reviewed?: boolean;
  }[];
  settlementAliases = new Map(
    seed.flatMap((a) => {
      if (!a.settlement || !a.reviewed) return [];
      const p = gaz.settlements.find((s) => s.name === a.settlement);
      return p ? [[a.raw_norm, p] as const] : [];
    }),
  );
});

const resolve = (opstina: string, cell: string) =>
  resolveRow(splitUlice(cell), {
    resolver,
    settlements,
    settlementAliases,
    municipality: nisMunicipality(opstina),
  });
const one = (opstina: string, cell: string) => resolve(opstina, cell)[0]!;

describe('settlements written in the genitive (10 Nov to 27 Nov 2026)', () => {
  it('"делови Доњег Матејевца, Горњег Матејевца, Коломаце, Кнез Села" is four villages', () => {
    const out = resolve(
      'Пантелеј',
      'делови Доњег Матејевца, Горњег Матејевца, Коломаце, Кнез Села;',
    );
    expect(out.map((r) => r.kind)).toEqual(['village', 'village', 'village', 'village']);
    expect(out.map((r) => r.settlement?.name)).toEqual([
      'Доњи Матејевац',
      'Горњи Матејевац',
      'Коломаце',
      'Кнез Село',
    ]);
  });

  it('"део Доњег Међурова" and "Део Горњег Међурова" are the neuter villages', () => {
    expect(one('Палилула - Ниш', 'део Доњег Међурова;').settlement?.name).toBe('Доње Међурово');
    expect(one('Палилула - Ниш', 'Део Горњег Међурова;').settlement?.name).toBe('Горње Међурово');
  });

  it('"делови Мрамора" is the village Мрамор, not the streets Мраморска', () => {
    const r = one('Палилула - Ниш', 'делови Мрамора;');
    expect(r).toMatchObject({ kind: 'village', street: null });
    expect(r.settlement?.name).toBe('Мрамор');
  });

  it('a street named with an old name is not a rival: "Лепеничке" is Лепеничка', () => {
    const r = one(
      'Пантелеј',
      'делови улице Лепеничке (1-25,бб), Књажевачке (155), Србињске (1,1а,3);',
    );
    expect(r.street?.name).toBe('Лепеничка');
    expect(r.by).not.toBe('unresolved');
  });
});

describe('a street and where it is (30 Oct, 12 Nov 2026)', () => {
  it('"део улице Ђорђа Стаменковића у Доњој Врежини" is the street in that village', () => {
    const r = one('Пантелеј', 'део улице Ђорђа Стаменковића у Доњој Врежини;');
    expect(r.segment).toMatchObject({ name: 'Ђорђа Стаменковића', settlement: 'Доњој Врежини' });
    expect(r.street?.name).toBe('Ђорђа Стаменковића');
    expect(r.street?.settlement).toBe('Доња Врежина');
  });

  it('"Доњи Комрен - делови улица Младости, ..." is Младости of Доњи Комрен', () => {
    const [first, second] = resolve(
      'Црвени крст',
      'Доњи Комрен - делови улица Младости, Брачке (24), Драгачевске (19,25);',
    );
    expect(first?.segment).toMatchObject({ name: 'Младости', settlement: 'Доњи Комрен' });
    expect(first?.street).toMatchObject({ name: 'Младости', settlement: 'Доњи Комрен' });
    expect(second?.street?.name).toBe('Брачка');
  });

  it('"део Горичке улице" is the street Горичка', () => {
    expect(one('Палилула - Ниш', 'део Горичке улице;').street?.name).toBe('Горичка');
  });

  it('"Синдикални станови - Дурлан (4)" is two streets, the number belongs to Дурлан', () => {
    const out = resolve(
      'Пантелеј',
      'делови Алексе Маркишића (1-28), Синдикални станови - Дурлан (4), Живорада Костића Моравца (18,24,35);',
    );
    const names = out.map((r) => r.street?.name);
    expect(names).toEqual([
      'Алексе Маркишића',
      'Синдикални станови',
      'Дурлан',
      'Живорада Костића Моравца',
    ]);
    expect(out[1]?.segment.ranges).toHaveLength(0);
    expect(out[2]?.segment.ranges.map((x) => x.raw)).toEqual(['4']);
  });

  it('"Зорана Радосављевића – Чупе" stays one name', () => {
    const out = resolve('Пантелеј', 'Зорана Радосављевића – Чупе;');
    expect(out).toHaveLength(1);
    expect(out[0]?.candidates.map((c) => c.name).concat(out[0]?.street?.name ?? '')).toContain(
      'Зорана Радосављевића Чупе',
    );
  });
});

describe('numbers in names (Palilula, 23 Nov 2026)', () => {
  it('"Кованлучке трећи прилаз" is Кованлучка 3. прилаз', () => {
    expect(one('Палилула - Ниш', 'Кованлучке трећи прилаз (7а,9а,17);').street?.name).toBe(
      'Кованлучка 3. прилаз',
    );
  });
  it('"Габровачког пута 2.део" is Габровачки пут 2. део', () => {
    expect(one('Палилула - Ниш', 'Габровачког пута 2.део;').street?.name).toBe(
      'Габровачки пут 2. део',
    );
  });
});

describe('a settlement in brackets (Palilula, 13 Nov 2026)', () => {
  it('"делови улице Победе (Габровац)" is Победе of Габровац', () => {
    const r = one('Палилула - Ниш', 'делови улице Победе (Габровац);');
    expect(r.street).toMatchObject({ name: 'Победе', settlement: 'Габровац' });
  });
});
