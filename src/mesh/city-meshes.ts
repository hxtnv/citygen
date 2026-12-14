import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  ShapeUtils,
  Vector2,
  Quaternion,
  Vector3,
} from "three";
import type { CityBuilding, CityData } from "../core/city";
import type { District } from "../core/blocks";
import { mulberry32 } from "../core/noise";
import { heightAt } from "../core/data";
import { KERB } from "../core/network";
import { clipConvex, RoadGeometry, type RoadSlot } from "./roads-geometry";

/** Colours for everything drawn. Any left out keeps its default. */
export interface CityPalette {
  ground: string;
  asphalt: string;
  dirt: string;
  sidewalk: string;
  concrete: string;
  shoulder: string;
  median: string;
  /** Building colours per district: a few each, picked at random per building. */
  districts: Partial<Record<District, string[]>>;
  roof: string;
  treeLeaves: string;
  treeTrunk: string;
}

export const DEFAULT_PALETTE: CityPalette = {
  ground: "#93a873",
  asphalt: "#3d3f44",
  dirt: "#7a6247",
  sidewalk: "#b9b5ac",
  concrete: "#9d9a93",
  shoulder: "#8a8676",
  median: "#6f9150",
  districts: {
    downtown: ["#c9d3dc", "#a9b8c6", "#d8d2c4", "#8e9fb1", "#e3e0d8", "#b7c4cf"],
    shops: ["#e0b48a", "#d99a7a", "#efd9a8", "#c9a27e", "#e6c9b5", "#b88b6a"],
    suburb: ["#f2ede4", "#e8d9c0", "#d6e0e6", "#f0e0d0", "#e3d3c3", "#cfd8c8"],
    industrial: ["#9aa0a6", "#b3a58f", "#8f9a8c", "#a7a39b"],
    park: ["#e8e0d0"],
    empty: ["#cccccc"],
  },
  roof: "#5a5d63",
  treeLeaves: "#6f9a4c",
  treeTrunk: "#6b4f35",
};

export interface CityMeshOptions {
  palette?: Partial<CityPalette>;
  /** Cast and receive shadows (default true). */
  shadows?: boolean;
  /** Draw the ground plane (default true). */
  ground?: boolean;
  /** Show reserved pedestrian alleys as contrasting paving (default true). */
  alleyPaving?: boolean;
}

/** Everything of a city as one group: ground, roads, buildings, trees. */
export function buildCityMeshes(city: CityData, options: CityMeshOptions = {}): Group {
  const palette = { ...DEFAULT_PALETTE, ...options.palette, districts: { ...DEFAULT_PALETTE.districts, ...options.palette?.districts } };
  const shadows = options.shadows ?? true;
  const group = new Group();
  group.name = "city";
  if (options.ground ?? true) group.add(buildGround(city, palette, shadows));
  group.add(buildRoadMeshes(city, palette, shadows));
  if (options.alleyPaving ?? true) {
    const paving = buildAlleyPaving(city, shadows);
    if (paving) group.add(paving);
  }
  group.add(buildBuildingMeshes(city.buildings, palette, shadows));
  if (city.trees.length) group.add(buildTreeMeshes(city.trees, palette, shadows));
  return group;
}

/** Clip each block triangle separately so concave edges never bridge across streets. */
function buildAlleyPaving(city: CityData, shadows: boolean): Mesh | undefined {
  const positions: number[] = [];
  const shapes = new Map(city.blocks.map(({ shape }) => [shape.key, shape.outline]));
  for (const { key, alley } of city.terrain.blocks ?? []) {
    const outline = shapes.get(key);
    if (!alley || !outline) continue;
    const triangles = ShapeUtils.triangulateShape(outline.map(([x, z]) => new Vector2(x, z)), []);
    for (const tri of triangles) {
      const poly = clipConvex(tri.map((i) => [...outline[i]!, 0, 0, 0]), alley);
      for (let i = 1; i + 1 < poly.length; i++) {
        for (const [x, z] of [poly[0]!, poly[i + 1]!, poly[i]!])
          positions.push(x, heightAt(city.terrain, x, z) + KERB + 0.01, z);
      }
    }
  }
  if (!positions.length) return;
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.computeVertexNormals();
  const paving = new Mesh(geometry, new MeshStandardMaterial({
    color: "#98765a", roughness: 1, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
  }));
  paving.name = "alley-paving";
  paving.receiveShadow = shadows;
  return paving;
}

/** A flat ground plane under the whole area. */
export function buildGround(city: CityData, palette: CityPalette = DEFAULT_PALETTE, shadows = true): Mesh {
  const { minX, maxX, minZ, maxZ } = city.bounds;
  const size = Math.max(maxX - minX, maxZ - minZ) * 4;
  const geometry = new PlaneGeometry(size, size);
  geometry.rotateX(-Math.PI / 2);
  // Pushed back in depth so road surfaces win over it at any distance (no z-fighting far away).
  const mesh = new Mesh(geometry, new MeshStandardMaterial({ color: palette.ground, roughness: 1, polygonOffset: true, polygonOffsetFactor: 4, polygonOffsetUnits: 4 }));
  mesh.name = "ground";
  mesh.position.set((minX + maxX) / 2, -0.05, (minZ + maxZ) / 2);
  mesh.receiveShadow = shadows;
  return mesh;
}

/**
 * The road network as merged meshes, one per surface: asphalt, painted lines (vertex coloured),
 * sidewalks and kerbs, junction paving, lawns. Procedural, no textures.
 */
export function buildRoadMeshes(city: CityData, palette: CityPalette = DEFAULT_PALETTE, shadows = true): Group {
  const arrays = new RoadGeometry(city.terrain).buildArrays();
  const group = new Group();
  group.name = "roads";
  // Each surface gets its own depth layer (polygon offset scales with depth precision, so it holds
  // far away where small height gaps between overlapping surfaces collapse): ground < lawns and
  // shoulders < asphalt < paving < paint.
  const flat = (color: string, layer: number, extra: Partial<ConstructorParameters<typeof MeshStandardMaterial>[0]> = {}): MeshStandardMaterial =>
    new MeshStandardMaterial({ color, roughness: 0.95, metalness: 0, polygonOffset: true, polygonOffsetFactor: -layer, polygonOffsetUnits: -layer * 2, ...extra });
  const materials: Record<RoadSlot, MeshStandardMaterial> = {
    roadside: flat("#ffffff", 0, { vertexColors: true }),
    shoulder: flat(palette.shoulder, 0),
    dirt: flat(palette.dirt, 0),
    median: flat(palette.median, 1),
    lots: flat(palette.asphalt, 1, { roughness: 0.9 }),
    asphalt: flat(palette.asphalt, 2, { roughness: 0.9 }),
    walk: flat(palette.sidewalk, 3),
    concrete: flat(palette.concrete, 3),
    paint: flat("#ffffff", 5, { vertexColors: true, roughness: 0.7 }),
  };
  for (const [slot, made] of Object.entries(arrays) as [RoadSlot, NonNullable<(typeof arrays)[RoadSlot]>][]) {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(made.position, 3));
    geometry.setAttribute("normal", new BufferAttribute(made.normal, 3));
    geometry.setAttribute("uv", new BufferAttribute(made.uv, 2));
    if (made.color) geometry.setAttribute("color", new BufferAttribute(made.color, 3));
    geometry.computeBoundingSphere();
    const mesh = new Mesh(geometry, materials[slot]);
    mesh.name = slot;
    mesh.receiveShadow = shadows;
    mesh.castShadow = shadows && (slot === "walk" || slot === "concrete");
    group.add(mesh);
  }
  return group;
}

/**
 * Buildings as boxes: one instanced mesh for the walls of every building, one for the roofs (a
 * slab a touch wider on top of shops and towers, a low pyramid-ish cap on houses), each instance
 * coloured from its district's palette.
 */
export function buildBuildingMeshes(buildings: readonly CityBuilding[], palette: CityPalette = DEFAULT_PALETTE, shadows = true): Group {
  const group = new Group();
  group.name = "buildings";
  if (buildings.length === 0) return group;
  const box = new BoxGeometry(1, 1, 1);
  box.translate(0, 0.5, 0);
  const count = buildings.reduce((sum, b) => sum + (b.wings?.length ?? 1), 0);
  const walls = new InstancedMesh(box, facadeMaterial(), count);
  const roofs = new InstancedMesh(box, new MeshStandardMaterial({ color: palette.roof, roughness: 0.9 }), count);
  const houses = buildings.filter((b) => b.kind === "house").length;
  const capGeometry = new ConeGeometry(Math.SQRT1_2, 1, 4, 1);
  capGeometry.rotateY(Math.PI / 4);
  capGeometry.translate(0, 0.5, 0);
  const caps = new InstancedMesh(capGeometry, new MeshStandardMaterial({ color: palette.roof, roughness: 0.9, flatShading: true }), Math.max(1, houses));
  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const color = new Color();
  let n = 0;
  let wall = 0;
  let c = 0;
  buildings.forEach((b, i) => {
    const roll = mulberry32(Math.round(b.x * 131 + b.z * 71) ^ i)();
    const colours = palette.districts[b.district] ?? ["#cccccc"];
    color.set(colours[Math.floor(roll * colours.length) % colours.length]!);
    q.setFromAxisAngle(up, b.yaw);
    for (const wing of b.wings ?? [{ x: 0, z: 0, width: b.width, depth: b.depth }]) {
      const position = new Vector3(wing.x, 0, wing.z).applyQuaternion(q).add(new Vector3(b.x, b.y, b.z));
      m.compose(position, q, new Vector3(wing.width, b.height, wing.depth));
      walls.setMatrixAt(wall, m);
      walls.setColorAt(wall++, color);
      if (b.kind !== "house") {
        position.y += b.height;
        const inset = b.wings ? 1 : 0.96;
        m.compose(position, q, new Vector3(wing.width * inset, 0.6, wing.depth * inset));
        roofs.setMatrixAt(n++, m);
      }
    }
    if (b.kind === "house") {
      m.compose(new Vector3(b.x, b.y + b.height, b.z), q, new Vector3(b.width * 1.08, Math.min(b.width, b.depth) * 0.4, b.depth * 1.08));
      caps.setMatrixAt(c++, m);
    }
  });
  roofs.count = n;
  caps.count = c;
  for (const mesh of [walls, roofs, caps]) {
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  walls.name = "walls";
  roofs.name = "roofs";
  caps.name = "house-roofs";
  return group;
}

/** Trees as instanced cones on trunks. */
export function buildTreeMeshes(trees: CityData["trees"], palette: CityPalette = DEFAULT_PALETTE, shadows = true): Group {
  const group = new Group();
  group.name = "trees";
  const trunkGeometry = new CylinderGeometry(0.18, 0.25, 2, 6);
  trunkGeometry.translate(0, 1, 0);
  const crownGeometry = new ConeGeometry(1.8, 4.5, 7);
  crownGeometry.translate(0, 3.8, 0);
  const trunks = new InstancedMesh(trunkGeometry, new MeshStandardMaterial({ color: palette.treeTrunk, roughness: 1 }), trees.length);
  const crowns = new InstancedMesh(crownGeometry, new MeshStandardMaterial({ color: palette.treeLeaves, roughness: 0.9, flatShading: true }), trees.length);
  const m = new Matrix4();
  const q = new Quaternion();
  const color = new Color();
  const base = new Color(palette.treeLeaves);
  trees.forEach((t, i) => {
    const s = t.scale;
    q.setFromAxisAngle(new Vector3(0, 1, 0), (t.x * 7.1 + t.z * 3.3) % (Math.PI * 2));
    m.compose(new Vector3(t.x, t.y, t.z), q, new Vector3(s, s, s));
    trunks.setMatrixAt(i, m);
    crowns.setMatrixAt(i, m);
    const shade = 0.85 + ((((t.x * 12.9898 + t.z * 78.233) % 1) + 1) % 1) * 0.3;
    crowns.setColorAt(i, color.copy(base).multiplyScalar(shade));
  });
  for (const mesh of [trunks, crowns]) {
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  return group;
}

/**
 * Walls with rows of windows: each instance's box measured in metres (its scale read off its
 * instance matrix), a window every 3.2 m along each wall and a floor every 3.4 m up, so they keep
 * their size whatever the building's.
 */
const FACADE_VARYINGS = ["#include <common>", "varying vec3 vFacade;", "varying vec3 vFacadeNormal;", "varying float vFacadeTop;"].join(String.fromCharCode(10));

function facadeMaterial(): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 0.85, metalness: 0.02 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <common>", FACADE_VARYINGS).replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 facadeScale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        #else
          vec3 facadeScale = vec3(1.0);
        #endif
        vFacade = position * facadeScale;
        vFacadeNormal = normal;
        vFacadeTop = facadeScale.y;`,
    );
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", FACADE_VARYINGS).replace(
      "#include <color_fragment>",
      `#include <color_fragment>
        if (abs(vFacadeNormal.y) < 0.5) {
          float along = abs(vFacadeNormal.x) > 0.5 ? vFacade.z : vFacade.x;
          float fu = fract(along / 3.2 + 0.5);
          float fv = fract(vFacade.y / 3.4);
          bool glass = vFacade.y > 1.0 && vFacade.y < vFacadeTop - 0.7 && fu > 0.22 && fu < 0.78 && fv > 0.32 && fv < 0.8;
          if (glass) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.17, 0.22), 0.82);
          // A darker band at the foot.
          if (vFacade.y < 0.5) diffuseColor.rgb *= 0.7;
        }`,
    );
  };
  return material;
}
