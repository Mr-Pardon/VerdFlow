import type { UnknownRecord } from "./protocol";
import { asRecord } from "./runtime";

export interface ActorPick {
  layer: string;
  actor: string;
  point: number[];
}

export function actorPick(event: UnknownRecord): ActorPick | null {
  const { ObjectID, MouseClickPoint } = event;
  const Id = event.Id ?? event.ID;
  if (event.Type !== "TileLayer" || typeof Id !== "string" || !Id
      || !((typeof ObjectID === "string" && ObjectID.length) || Number.isSafeInteger(ObjectID))
      || !Array.isArray(MouseClickPoint) || MouseClickPoint.length !== 3
      || !MouseClickPoint.every(v => typeof v === "number" && Number.isFinite(v))) return null;
  return { layer: Id, actor: String(ObjectID), point: [...MouseClickPoint] };
}

export function ensureActorPickActive(signal: Pick<AbortSignal, "aborted">) {
  // Explorer's embedded Chromium exposes aborted but not throwIfAborted.
  if (signal.aborted) throw new Error("拾取已取消");
}

export function rejectedActorFaces(raw: unknown, groups: readonly (readonly unknown[])[], pick: ActorPick): number[] {
  const count = groups.reduce((sum, group) => sum + group.length, 0);
  const doc = asRecord(raw);
  const rows = Array.isArray(raw) ? raw : doc?.intersects ?? (count === 1 ? [raw] : null);
  if (!Array.isArray(rows) || rows.length !== count) throw new Error("DTS 构件归属复核返回的采样数量不符。");
  const other = rows.map(row => {
    const hit = asRecord(Array.isArray(row) ? (row.length === 1 ? row[0] : null) : row);
    if (!hit) return false;
    const target = actorPick({ ...hit, MouseClickPoint: hit.LineIntersectPoint ?? hit.lineIntersectPoint });
    return !!target && (target.layer.toLowerCase() !== pick.layer.toLowerCase() || target.actor !== pick.actor);
  });
  let offset = 0;
  const rejected: number[] = [];
  groups.forEach((group, i) => {
    if (group.length && group.every((_, j) => other[offset + j])) rejected.push(i);
    offset += group.length;
  });
  return rejected;
}

