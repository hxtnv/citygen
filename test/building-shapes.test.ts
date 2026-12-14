import { expect, test } from "bun:test";
import { boxKit, buildCityMeshes, generateCity, type BuildingWing } from "../src/index";
import { InstancedMesh, Matrix4, Vector3 } from "three";

const site = { seed: 5, block: 75, core: 0.95, downtown: 0.46, parks: 0.28, parking: 0.05,
  irregular: 0.65, density: 1, crossStreet: false, fitWidths: true, fitDepths: true,
  cornerFirst: true, attachedRows: true, alignFronts: true, pedestrianAlleys: true };
const shapes = { lShaped: true, uShaped: true, courtyardBuildings: true, shapeFrequency: 1 };

test("all shape combinations preserve placement, zoning, vegetation and heights", () => {
  const base = generateCity(site);
  const keys = ["lShaped", "uShaped", "courtyardBuildings"];
  const types = ["L", "U", "courtyard"];
  for (let mask = 0; mask < 8; mask++) {
    const options = Object.fromEntries(keys.map((key, i) => [key, !!(mask & (1 << i))]));
    const city = generateCity({ ...site, ...options, shapeFrequency: 1 });
    expect(city.buildings.map(({ shape, wings, ...b }) => b)).toEqual(base.buildings);
    expect(city.blocks).toEqual(base.blocks);
    expect(city.trees).toEqual(base.trees);
    const seen = new Set(city.buildings.map((b) => b.shape));
    keys.forEach((k, i) => expect(seen.has(types[i])).toBe(options[k]));
  }
  expect(generateCity({ ...site, ...shapes, shapeFrequency: 0 }).buildings).toEqual(base.buildings);
  expect(generateCity({ ...site, ...shapes, kit: boxKit() }).buildings)
    .toEqual(generateCity({ ...site, kit: boxKit() }).buildings);
});

function intersects(a: BuildingWing, b: BuildingWing) {
  return Math.abs(a.x - b.x) < (a.width + b.width) / 2 - 1e-8 &&
    Math.abs(a.z - b.z) < (a.depth + b.depth) / 2 - 1e-8;
}

test("wings fit their envelopes and leave a street entrance to every court", () => {
  const city = generateCity({ ...site, ...shapes });
  expect(generateCity({ ...site, ...shapes }).buildings).toEqual(city.buildings);
  for (const b of city.buildings) {
    if (!b.wings) continue;
    expect(b.wings.length).toBe(b.shape === "L" ? 2 : b.shape === "U" ? 3 : 5);
    expect(b.block).not.toBe("");
    expect(["downtown", "shops"]).toContain(b.district);
    for (const [i, wing] of b.wings.entries()) {
      expect(Math.min(wing.width, wing.depth)).toBeGreaterThan(0);
      expect(Math.abs(wing.x) + wing.width / 2).toBeLessThanOrEqual(b.width / 2 + 1e-8);
      expect(Math.abs(wing.z) + wing.depth / 2).toBeLessThanOrEqual(b.depth / 2 + 1e-8);
      expect(b.wings.slice(0, i).some((other) => intersects(wing, other))).toBe(false);
      if (b.shape !== "L")
        expect(intersects(wing, { x: 0, z: b.depth / 4, width: 3, depth: b.depth / 2 })).toBe(false);
    }
  }
});

test("expansion preserves the shape and handedness of each building and never reduces built area", () => {
  const settings = { ...site, ...shapes, fillInteriors: true, fillUnusedLots: true };
  const before = generateCity(settings).buildings;
  const after = generateCity({ ...settings, expandFootprints: true }).buildings;
  const area = (b: typeof before[number]) =>
    b.wings?.reduce((sum, wing) => sum + wing.width * wing.depth, 0) ?? b.width * b.depth;

  expect(after.length).toBe(before.length);
  expect(after.some((b, i) => area(b) > area(before[i]!))).toBe(true);
  for (const [i, b] of before.entries()) {
    const expanded = after[i]!;
    expect(expanded.shape).toBe(b.shape);
    expect(expanded.yaw).toBe(b.yaw);
    if (b.shape === "L") expect(Math.sign(expanded.wings![1]!.x)).toBe(Math.sign(b.wings![1]!.x));
    expect(area(expanded)).toBeGreaterThanOrEqual(area(b) - 1e-8);
  }
});

test("wall instances follow rotated wing centres", () => {
  const city = generateCity({ ...site, ...shapes, angle: 0.37 });
  const walls = buildCityMeshes(city).getObjectByName("walls") as InstancedMesh;
  let index = 0;
  for (const b of city.buildings) {
    if (!b.wings) { index++; continue; }
    for (const wing of b.wings) {
      const m = new Matrix4();
      walls.getMatrixAt(index++, m);
      const p = new Vector3().setFromMatrixPosition(m);
      expect(p.x).toBeCloseTo(b.x + Math.cos(b.yaw) * wing.x + Math.sin(b.yaw) * wing.z, 4);
      expect(p.z).toBeCloseTo(b.z - Math.sin(b.yaw) * wing.x + Math.cos(b.yaw) * wing.z, 4);
    }
  }
  expect(index).toBeGreaterThan(city.buildings.length);
  expect(index).toBe(walls.count);
});
