import { expect, test } from "bun:test";
import { buildCityMeshes } from "../src/index";
import { boxKit, generateCity } from "../src/core";
import { fillBlock, footprint, overlaps, type BlockShape } from "../src/core/blocks";
import { flatTerrain } from "../src/core/data";

const keys = ["fitWidths", "fitDepths", "cornerFirst", "attachedRows", "alignFronts", "pedestrianAlleys"] as const;
const densityKeys = ["fillInteriors", "fillUnusedLots", "expandFootprints"] as const;
const frontageOnly = Object.fromEntries(keys.map((key) => [key, true]));
const all = { ...frontageOnly, ...Object.fromEntries(densityKeys.map((key) => [key, true])) };
const city = { seed: 5, block: 75, core: 0.95, downtown: 0.46, parks: 0.28, parking: 0.05, irregular: 0.65, density: 1, crossStreet: false };

test("each frontage control works alone and preserves zoning and other districts", () => {
  const base = generateCity(city);
  const outside = (c: typeof base) => c.buildings.filter((b) => !b.block || !["shops", "downtown"].includes(b.district));
  for (const key of [...keys, ...densityKeys]) {
    expect(base.settings[key]).toBe(false);
    const changed = generateCity({ ...city, [key]: true });
    expect(changed.plan).toEqual(base.plan);
    expect(changed.blocks).toEqual(base.blocks);
    expect(outside(changed)).toEqual(outside(base));
    const footprints = (c: typeof base) => c.buildings.map(({ x, z, width, depth, yaw }) => [x, z, width, depth, yaw]);
    expect(footprints(changed)).not.toEqual(footprints(base));
  }
});

test("a supplied kit retains its authored sizes", () => {
  const kit = boxKit();
  const sizes = new Map(kit.buildings.map((b) => [b.id, b.size]));
  for (const b of generateCity({ ...city, kit, ...all }).buildings)
    expect([b.width, b.depth]).toEqual(sizes.get(b.id));
});

test("all 64 combinations respect parcels, reservations and the optional passage", () => {
  checkParcels(keys, {});
});

test("all 8 density combinations respect reservations and pedestrian alleys", () => {
  checkParcels(densityKeys, frontageOnly);
});

function checkParcels(flags: readonly string[], base: Record<string, boolean>): void {
  const terrain = flatTerrain({ width: 100, depth: 80, spacing: 1, layers: [] });
  const block: BlockShape = {
    key: "test", nodes: [], sides: [], area: 4800, centre: [40, 30], height: 0,
    outline: [[0, 0], [80, 0], [80, 60], [0, 60]],
  };
  const kit = boxKit();
  const lot = footprint(22, 22, 0, 1, 8, 8);
  const passage = footprint(40, 30, 0, 1, 3, 60);
  for (let mask = 0; mask < 2 ** flags.length; mask++) {
    const frontage: Record<string, boolean> = { ...base, ...Object.fromEntries(flags.map((key, i) => [key, !!(mask & (1 << i))])) };
    const options = { frontage, reserved: [lot] };
    const fill = fillBlock(terrain, kit, block, "downtown", 17, options);
    expect(fill.stamps.length).toBeGreaterThan(0);
    expect(fillBlock(terrain, kit, block, "downtown", 17, options)).toEqual(fill);
    const occupied = frontage.pedestrianAlleys ? [lot, passage] : [lot];
    for (const stamp of fill.stamps) {
      const size = kit.buildings.find((b) => b.id === stamp.block)!.size;
      const [w, d] = stamp.size ?? size;
      if (!frontage.fitWidths) expect(w).toBe(size[0]);
      if (!frontage.fitDepths) expect(d).toBe(size[1]);
      const quad = footprint(stamp.at[0], stamp.at[2], Math.sin(stamp.yaw!), Math.cos(stamp.yaw!), w, d);
      expect(quad.every(([x, z]) => x >= -1e-8 && x <= 80 + 1e-8 && z >= -1e-8 && z <= 60 + 1e-8)).toBe(true);
      expect(occupied.some((other) => overlaps(quad, other))).toBe(false);
      occupied.push(quad);
    }
  }
}

test("density passes add buildings or grow existing footprints without losing street rows", () => {
  const settings = { ...city, ...frontageOnly };
  const base = generateCity(settings).buildings;
  for (const key of ["fillInteriors", "fillUnusedLots"] as const)
    expect(generateCity({ ...settings, [key]: true }).buildings.length).toBeGreaterThan(base.length);
  const expanded = generateCity({ ...settings, expandFootprints: true }).buildings;
  expect(expanded.length).toBe(base.length);
  const area = (bs: typeof base) => bs.reduce((sum, b) => sum + b.width * b.depth, 0);
  expect(area(expanded)).toBeGreaterThan(area(base));
});

test("width fitting reaches the far end of an axis-aligned street", () => {
  const terrain = flatTerrain({ width: 30, depth: 20, spacing: 1, layers: [] });
  const block: BlockShape = {
    key: "test", nodes: [], sides: [], area: 300, centre: [10, 7.5], height: 0,
    outline: [[0, 0], [20, 0], [20, 15], [0, 15]],
  };
  const { stamps } = fillBlock(terrain, boxKit(), block, "shops", 2, {
    frontage: { fitWidths: true, attachedRows: true, alignFronts: true },
  });
  expect(stamps.some((s) => s.at[0] + s.size![0] / 2 > 19.99)).toBe(true);
});

test("priority visits all four corners before infill", () => {
  const terrain = flatTerrain({ width: 100, depth: 80, spacing: 1, layers: [] });
  const block: BlockShape = {
    key: "test", nodes: [], sides: [], area: 4800, centre: [40, 30], height: 0,
    outline: [[0, 0], [80, 0], [80, 60], [0, 60]],
  };
  const { stamps } = fillBlock(terrain, boxKit(), block, "shops", 2, {
    frontage: { cornerFirst: true, attachedRows: true, alignFronts: true },
  });
  for (const [x, z] of block.outline)
    expect(stamps.slice(0, 4).some((s) => Math.hypot(s.at[0] - x, s.at[2] - z) < 16)).toBe(true);
});

test("ineligible blocks keep their heights when alleys are enabled", () => {
  const small = (pedestrianAlleys: boolean) => generateCity({ seed: 6, block: 55, pedestrianAlleys })
    .buildings.filter((b) => b.block === "3-4-5-6");
  expect(small(false).length).toBeGreaterThan(0);
  expect(small(true)).toEqual(small(false));
});

test("alley paving can be hidden independently of reservations", () => {
  const generated = generateCity({ ...city, pedestrianAlleys: true });
  const shown = buildCityMeshes(generated);
  expect(shown.getObjectByName("alley-paving")).toBeDefined();
  expect(buildCityMeshes(generated, { alleyPaving: false }).getObjectByName("alley-paving")).toBeUndefined();
  expect(buildCityMeshes(generateCity(city)).getObjectByName("alley-paving")).toBeUndefined();
});
