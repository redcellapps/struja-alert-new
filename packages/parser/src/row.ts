import { StreetIndex } from './gazetteer.ts';
import type { NisMunicipality, NisSettlement, NisStreet } from './osm.ts';
import { generateForms } from './forms.ts';
import { normalizeName } from './normalize.ts';
import { Resolver, type LadderStep } from './resolve.ts';
import type { Segment } from './split.ts';

export interface RowDeps {
  resolver: Resolver;
  settlements: StreetIndex;
  // Municipality of the EDS row (one of the five), if known.
  municipality: NisMunicipality | null;
  // raw_norm -> street id from confirmed aliases.
  aliases?: ReadonlyMap<string, string | number>;
  // raw_norm -> settlement from confirmed village aliases.
  settlementAliases?: ReadonlyMap<string, NisSettlement>;
  // normalized street name -> house numbers known in OSM.
  addressNumbers?: ReadonlyMap<string, ReadonlySet<number>>;
}

export interface CandidateRef {
  id: string | number;
  name: string;
  score: number;
  // The settlement of the street, to tell streets that share a name apart.
  settlement?: string;
}

export interface SegmentResolution {
  segment: Segment;
  kind: 'street' | 'village';
  by: LadderStep;
  street: NisStreet | null;
  settlement: NisSettlement | null;
  score: number | null;
  // Top candidates, filled when the ladder did not settle on one street.
  candidates: CandidateRef[];
}

/**
 * Resolves every segment of one EDS row. One row is one area fed by one substation, so the
 * streets already resolved on the row are the spatial context for the segments the cheaper steps
 * could not place: pass 1 has no context, pass 2 retries the unresolved ones with the row's streets.
 */
export function resolveRow(rowSegments: readonly Segment[], deps: RowDeps): SegmentResolution[] {
  const segments = rowSegments.flatMap((seg) => splitDashed(seg, deps));
  const out: SegmentResolution[] = segments.map((segment) => ({
    segment,
    kind: segment.village ? 'village' : 'street',
    by: 'unresolved',
    street: null,
    settlement: null,
    score: null,
    candidates: [],
  }));

  const anchors: NisStreet[] = [];
  // The streets each segment is still undecided between (names that several streets share).
  const undecided = new Map<number, NisStreet[]>();
  const ladder = (i: number, withAnchors: boolean, extra: readonly NisStreet[] = []) => {
    const res = out[i];
    if (!res || res.kind !== 'street') return;
    const r = deps.resolver.resolve(normalizeName(res.segment.name), {
      municipality: deps.municipality,
      ranges: res.segment.ranges,
      aliases: deps.aliases,
      addressNumbers: deps.addressNumbers,
      anchors: withAnchors ? [...anchors, ...extra] : undefined,
      settlement: res.segment.settlement ? normalizeName(res.segment.settlement) : undefined,
    });
    if (r.by === 'ambiguous')
      undecided.set(
        i,
        r.candidates.map((c) => c.street),
      );
    else undecided.delete(i);
    res.by = r.by;
    res.street = r.street;
    res.score = r.score;
    res.candidates = r.candidates.map((c) => ({
      id: c.street.id,
      name: c.street.name,
      score: c.score,
      ...(c.street.settlement ? { settlement: c.street.settlement } : {}),
    }));
  };

  segments.forEach((_, i) => {
    ladder(i, false);
    const street = out[i]?.street;
    if (street) anchors.push(street);
  });
  // Pass 2, twice: a street placed in the first round is itself context for a same-named one.
  for (let round = 0; round < 2; round++) {
    out.forEach((res, i) => {
      if (res.kind !== 'street' || res.street) return;
      ladder(i, true);
      if (res.street) anchors.push(res.street);
    });
  }
  // Names that are still ambiguous lean on each other: two same-named streets that lie next to each
  // other are the pair this row means (the candidates of the others count as context).
  for (const i of [...undecided.keys()]) {
    const res = out[i];
    if (!res || res.street) continue;
    const others = [...undecided.entries()].filter(([j]) => j !== i).flatMap(([, list]) => list);
    ladder(i, true, others);
    if (res.street) anchors.push(res.street);
  }

  // A name the street ladder could not place at all may be a settlement written like a street
  // ("делови Банцарева, Чукљеника, Доње Студене": villages of Niška Banja in the genitive, found
  // on the real pages of 28 Oct 2026). A real street always wins; only an unresolved segment with
  // no street accepted falls through to the settlement list and its reviewed aliases.
  out.forEach((res) => {
    if (res.kind !== 'street') return;
    const norm = normalizeName(res.segment.name);
    // A street that was only guessed (fuzzy, scored, placed, ambiguous) gives way to a settlement
    // whose name the segment is exactly, in some case form: "Мрамора" is the village Мрамор, not
    // the streets Мраморска. A street that is named so (in any form) always wins.
    if (res.street || res.by === 'ambiguous') {
      if (!['fuzzy', 'scored', 'placed', 'ambiguous'].includes(res.by)) return;
      if (isNameOfAny(res, norm)) return;
    }
    const pinned = deps.settlementAliases?.get(norm);
    const r = pinned ? null : deps.settlements.resolve(norm);
    if (pinned || (r?.street && (!res.street || r.by === 'exact' || r.by === 'form'))) {
      res.street = null;
      res.score = null;
      res.kind = 'village';
      res.candidates = [];
    }
  });

  // Villages and settlement parts resolve against the settlement list.
  out.forEach((res) => {
    if (res.kind !== 'village') return;
    const norm = normalizeName(res.segment.name);
    const pinned = deps.settlementAliases?.get(norm);
    if (pinned) {
      res.by = 'alias';
      res.settlement = pinned;
      res.score = 1;
      return;
    }
    const r = deps.settlements.resolve(norm);
    if (r.street) {
      res.by = r.by === 'form' ? 'form' : r.by === 'heuristic' ? 'heuristic' : 'exact';
      res.settlement = r.street as NisSettlement;
      res.score = 1;
    } else {
      const pool =
        r.by === 'ambiguous' ? r.matches.map((m) => ({ street: m, overlap: 1 })) : r.candidates;
      res.candidates = pool
        .slice(0, 5)
        .map((c) => ({ id: c.street.id, name: c.street.name, score: c.overlap }));
    }
  });
  return out;
}

// Does the segment read as the name of one of the streets the ladder is undecided between?
function isNameOfAny(res: SegmentResolution, norm: string): boolean {
  const names = [
    res.street?.name,
    ...(res.street?.altNorms ?? []),
    ...res.candidates.map((c) => c.name),
  ];
  return names.some((n) => n !== undefined && generateForms(normalizeName(n)).includes(norm));
}

/**
 * "Синдикални станови - Дурлан (4)": two streets joined by a dash, when the whole is no street
 * but each half is ("Зорана Радосављевића - Чупе" is one name and is left alone).
 */
function splitDashed(seg: Segment, deps: RowDeps): Segment[] {
  const m = /^(.+?)\s+[-–]\s+(.+)$/.exec(seg.name);
  if (!m || seg.village) return [seg];
  const ctx = { municipality: deps.municipality };
  const known = (name: string) => {
    const by = deps.resolver.resolve(normalizeName(name), ctx).by;
    return by !== 'unresolved' && by !== 'fuzzy' && by !== 'scored';
  };
  const whole = deps.resolver.resolve(normalizeName(seg.name), ctx).by;
  if (whole !== 'unresolved') return [seg];
  const left = (m[1] ?? '').trim();
  const right = (m[2] ?? '').trim();
  if (!known(left) || !known(right)) return [seg];
  // Each half keeps its own piece of the raw text (the review sheet keys a segment by it).
  const at = seg.raw.indexOf(right);
  return [
    { ...seg, raw: left, name: left, ranges: [] },
    { ...seg, raw: at >= 0 ? seg.raw.slice(at) : right, name: right },
  ];
}
