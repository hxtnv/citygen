/** Rectangular wings in metres, relative to the centre of the building before yaw.
 * Local +Z faces the street. Wings share edges but never overlap in area. */
export interface BuildingWing {
  x: number;
  z: number;
  width: number;
  depth: number;
}

export type BuildingShape = "L" | "U" | "courtyard";

export interface ShapeOptions {
  lShaped?: boolean;
  uShaped?: boolean;
  courtyardBuildings?: boolean;
  /** Fraction of eligible street buildings to reshape, from 0 to 1. */
  shapeFrequency?: number;
}

/** Carve a recess out of an already validated frontage envelope. */
export function shapeBuilding(
  [lotWidth, lotDepth]: [number, number],
  width: number,
  depth: number,
  options: ShapeOptions,
  random: () => number,
): { shape: BuildingShape; wings: BuildingWing[] } | undefined {
  // Choose on the original lot, then size the wings to the final envelope.
  const choices: BuildingShape[] = [];
  if (options.lShaped && lotWidth >= 12 && lotDepth >= 12) choices.push("L");
  if (options.uShaped && lotWidth >= 16 && lotDepth >= 12) choices.push("U");
  if (options.courtyardBuildings && lotWidth >= 18 && lotDepth >= 16) choices.push("courtyard");
  if (!choices.length || random() >= (options.shapeFrequency ?? 0.65)) return;

  const shape = choices[Math.floor(random() * choices.length)]!;
  const wings: BuildingWing[] = [];
  const wing = (x: number, z: number, width: number, depth: number) => wings.push({ x, z, width, depth });
  const side = Math.min(7, width * 0.3);
  const back = Math.min(7, depth * 0.32);
  const offset = (width - side) / 2;
  if (shape === "L") {
    // A broad rear bar and one return opening towards the street.
    const bar = depth * 0.5;
    wing(0, (bar - depth) / 2, width, bar);
    wing((random() < 0.5 ? -1 : 1) * width / 4, bar / 2, width / 2, depth - bar);
  } else {
    wing(0, (back - depth) / 2, width, back);
    for (const sign of [-1, 1]) wing(sign * offset, back / 2, side, depth - back);
    if (shape === "courtyard") {
      // Close the front except for a three-metre outdoor passage.
      const gate = 3;
      const span = (width - 2 * side - gate) / 2;
      for (const sign of [-1, 1]) wing(sign * (gate + span) / 2, (depth - back) / 2, span, back);
    }
  }
  return { shape, wings };
}
